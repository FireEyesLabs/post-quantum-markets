/**
 * The pay-by-name client (brief §7.1). Before paying an agent by its ENS name it checks, on
 * Sepolia:
 *
 * 1. `QuantumSafeCheck`: every name from the agent's up to the fleet name is owned and controlled
 *    only by `PQAccount`s;
 * 2. the identity records carry a valid post-quantum signature from the account that owns the
 *    name (ERC-1271, Falcon-512 verified on chain in an `eth_call`);
 * 3. the `pqm.pq-key` record names the key the authorizer actually holds for that account;
 * 4. the key matches the one pinned the first time this client saw the name (trust on first use).
 *
 * Any failure refuses the payment. ENSIP-28 operated accounts are verified and reported, but a
 * verified operated account is not a payment address (ENSIP-28); payment goes to the signed
 * Hedera account record.
 */
import {
  type Address,
  type Hex,
  type PublicClient,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  hexToString,
  isAddressEqual,
  keccak256,
  labelhash,
  namehash,
  recoverTypedDataAddress,
  stringToBytes,
  zeroAddress,
} from "viem";

import {
  pqAccountAbi,
  pqAuthorizerAbi,
  quantumSafeCheckAbi,
  registryAbi,
  resolverAbi,
  universalResolverAbi,
} from "./abis.js";
import {
  MAX_CONSENT_SECONDS,
  PQM_KEYS,
  accountProofKey,
  accountsKey,
  consentTypedData,
  decodeAccountList,
  decodeConsentProof,
  dnsEncode,
  evmCoinType,
  parsePqKey,
  parseSignedRefs,
  recordBytes,
  recordsDigest,
  type RecordRef,
} from "./records.js";

/** Addresses the client needs, all on one chain. */
export interface EnsDeployment {
  readonly chainId: number;
  readonly universalResolver: Address;
  readonly ethRegistry: Address;
  readonly quantumSafeCheck: Address;
}

/** What the client pins per name on first use. */
export interface Pin {
  readonly subject: Hex;
  readonly keyCodeHash: Hex;
}

export interface PinStore {
  get(name: string): Promise<Pin | undefined>;
  set(name: string, pin: Pin): Promise<void>;
}

export interface OperatedAccount {
  readonly chainId: number;
  readonly account: Address;
  readonly verified: boolean;
  readonly reason: string | null;
}

export interface AgentReport {
  readonly name: string;
  readonly owner: Address | null;
  readonly quantumSafe: { readonly ok: boolean; readonly reason: string };
  readonly recordsSigned: { readonly ok: boolean; readonly reason: string };
  readonly pqKey: { readonly ok: boolean; readonly reason: string; readonly pin: Pin | null };
  /** `not-checked` when the caller keeps no pins (a shared web page) or an earlier check failed. */
  readonly trust: "pinned-now" | "matches-pin" | "pin-mismatch" | "not-checked";
  /** Signed records, by reference string (`text:pqm.hedera`, …). */
  readonly records: Readonly<Record<string, string>>;
  readonly hederaAccount: string | null;
  readonly hederaEvmAddress: Address | null;
  readonly payment: readonly string[];
  readonly operatedAccounts: readonly OperatedAccount[];
  readonly status: string | null;
  readonly payable: boolean;
  readonly refusals: readonly string[];
}

const ERC1271_MAGIC = "0x1626ba7e";
/** Records a payment depends on; the signature must cover all of them. */
export const REQUIRED_SIGNED = [
  `text:${PQM_KEYS.hedera}`,
  `text:${PQM_KEYS.payment}`,
  `text:${PQM_KEYS.pqKey}`,
] as const;

/** Reads one record through the Universal Resolver. Missing records read as empty. */
async function readRecord(
  client: PublicClient,
  d: EnsDeployment,
  name: string,
  ref: RecordRef,
): Promise<Hex> {
  const node = namehash(name);
  const data =
    ref.kind === "text"
      ? encodeFunctionData({ abi: resolverAbi, functionName: "text", args: [node, ref.key] })
      : ref.kind === "data"
        ? encodeFunctionData({ abi: resolverAbi, functionName: "data", args: [node, ref.key] })
        : encodeFunctionData({
            abi: resolverAbi,
            functionName: "addr",
            args: [node, ref.coinType],
          });
  const [result] = await client.readContract({
    address: d.universalResolver,
    abi: universalResolverAbi,
    functionName: "resolve",
    args: [dnsEncode(name), data],
  });
  if (ref.kind === "text") {
    const [text] = decodeAbiParameters([{ type: "string" }], result);
    return recordBytes(ref, text);
  }
  const [bytes] = decodeAbiParameters([{ type: "bytes" }], result);
  return bytes;
}

const hexToText = (hex: Hex): string => (hex === "0x" ? "" : hexToString(hex));

/** Owner of every name from the leaf up to the second-level name, leaf first. */
async function owners(
  client: PublicClient,
  d: EnsDeployment,
  labels: readonly string[],
): Promise<(Address | null)[]> {
  const out: (Address | null)[] = new Array<Address | null>(labels.length).fill(null);
  let registry: Address = d.ethRegistry;
  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i] ?? "";
    const owner = await client.readContract({
      address: registry,
      abi: registryAbi,
      functionName: "getOwner",
      args: [BigInt(labelhash(label))],
    });
    out[i] = owner === zeroAddress ? null : owner;
    if (i === 0) break;
    registry = await client.readContract({
      address: registry,
      abi: registryAbi,
      functionName: "getSubregistry",
      args: [label],
    });
    if (registry === zeroAddress) break;
  }
  return out;
}

/** The per-key resolver resource `QuantumSafeCheck` checks for a record. */
export function recordResource(ref: RecordRef): bigint {
  return BigInt(
    ref.kind === "addr"
      ? keccak256(encodeAbiParameters([{ type: "uint256" }], [ref.coinType]))
      : keccak256(stringToBytes(ref.key)),
  );
}

/** Runs every check on `name`. Never throws for a bad name; the report says why. */
export async function inspectAgent(
  client: PublicClient,
  d: EnsDeployment,
  name: string,
  pins: PinStore | null,
  now: bigint = BigInt(Math.floor(Date.now() / 1_000)),
): Promise<AgentReport> {
  const refusals: string[] = [];
  const labels = name.toLowerCase().split(".");
  if (labels.pop() !== "eth" || labels.length < 1 || labels.some((l) => l === "")) {
    return refuse(name, ["not a .eth name"]);
  }

  // 1. Ownership and roles, up to the fleet name.
  const levelOwners = await owners(client, d, labels);
  const owner = levelOwners[0] ?? null;
  const signedList = hexToText(
    await readRecord(client, d, name, { kind: "text", key: PQM_KEYS.signed }),
  );
  let refs: RecordRef[] = [];
  try {
    refs = parseSignedRefs(signedList);
  } catch (error) {
    refusals.push(`signed list: ${(error as Error).message}`);
  }
  const candidates = [...new Set(levelOwners.filter((o): o is Address => o !== null))].sort(
    (a, b) => (BigInt(a) < BigInt(b) ? -1 : 1),
  );
  const keys = [...refs, { kind: "text", key: PQM_KEYS.recordsSig } as const].map(recordResource);
  const [safe, safeReason] = await client.readContract({
    address: d.quantumSafeCheck,
    abi: quantumSafeCheckAbi,
    functionName: "check",
    args: [labels, candidates, keys],
  });
  const quantumSafe = { ok: safe, reason: safe ? "every level is PQ-controlled" : safeReason };
  if (!safe) refusals.push(`not quantum-safe: ${safeReason}`);

  // 2. Signed records.
  const values = await Promise.all(refs.map((ref) => readRecord(client, d, name, ref)));
  const records: Record<string, string> = {};
  refs.forEach((ref, i) => {
    const value = values[i] ?? "0x";
    records[ref.kind === "addr" ? `addr:${ref.coinType}` : `${ref.kind}:${ref.key}`] =
      ref.kind === "text" ? hexToText(value) : value;
  });
  const signature = hexToText(
    await readRecord(client, d, name, { kind: "text", key: PQM_KEYS.recordsSig }),
  );
  let recordsSigned = { ok: false, reason: "no owner" };
  const missing = REQUIRED_SIGNED.filter((r) => !(r in records));
  if (owner !== null) {
    if (missing.length > 0) {
      recordsSigned = { ok: false, reason: `not signed: ${missing.join(", ")}` };
    } else if (!/^0x[0-9a-f]+$/i.test(signature)) {
      recordsSigned = { ok: false, reason: "no records signature" };
    } else {
      const digest = recordsDigest({
        chainId: BigInt(d.chainId),
        name,
        account: owner,
        refs,
        values,
      });
      const magic = await client
        .readContract({
          address: owner,
          abi: pqAccountAbi,
          functionName: "isValidSignature",
          args: [digest, signature as Hex],
        })
        .catch(() => "0xffffffff");
      recordsSigned =
        magic === ERC1271_MAGIC
          ? { ok: true, reason: "Falcon-512 signature valid for the owning account" }
          : { ok: false, reason: "records signature does not verify for the owner" };
    }
  }
  if (!recordsSigned.ok) refusals.push(`records: ${recordsSigned.reason}`);

  // 3. The key record names the key the authorizer holds for the owner.
  let pqKey: AgentReport["pqKey"] = { ok: false, reason: "not checked", pin: null };
  const keyRecord = records[`text:${PQM_KEYS.pqKey}`];
  if (owner !== null && keyRecord !== undefined) {
    try {
      const parsed = parsePqKey(keyRecord);
      const subject: Hex | null = await client
        .readContract({ address: owner, abi: pqAccountAbi, functionName: "SUBJECT" })
        .catch(() => null);
      if (subject === null) throw new Error("the owner is not a PQAccount, so it has no key");
      const authorizer = await client.readContract({
        address: owner,
        abi: pqAccountAbi,
        functionName: "AUTHORIZER",
      });
      const onChain = await client.readContract({
        address: authorizer,
        abi: pqAuthorizerAbi,
        functionName: "getSubject",
        args: [subject],
      });
      const code = await client.getCode({ address: onChain.falconKey });
      const codeHash = code === undefined ? null : keccak256(code);
      if (subject.toLowerCase() !== parsed.subject) {
        pqKey = { ok: false, reason: "key record names another subject", pin: null };
      } else if (
        !isAddressEqual(authorizer, parsed.authorizer) ||
        parsed.authorizerChainId !== d.chainId
      ) {
        pqKey = { ok: false, reason: "key record names another authorizer", pin: null };
      } else if (codeHash?.toLowerCase() !== parsed.keyHash) {
        pqKey = { ok: false, reason: "key record does not match the authorizer's key", pin: null };
      } else {
        pqKey = {
          ok: true,
          reason: "matches the authorizer",
          pin: { subject, keyCodeHash: parsed.keyHash },
        };
      }
    } catch (error) {
      pqKey = { ok: false, reason: (error as Error).message, pin: null };
    }
  }
  if (!pqKey.ok) refusals.push(`key: ${pqKey.reason}`);

  // 4. Trust on first use.
  let trust: AgentReport["trust"] = "not-checked";
  const fullyVerified = quantumSafe.ok && recordsSigned.ok && pqKey.ok && pqKey.pin !== null;
  if (pins !== null && fullyVerified && pqKey.pin !== null) {
    const pinned = await pins.get(name);
    if (pinned === undefined) {
      await pins.set(name, pqKey.pin);
      trust = "pinned-now";
    } else if (
      pinned.subject.toLowerCase() === pqKey.pin.subject.toLowerCase() &&
      pinned.keyCodeHash.toLowerCase() === pqKey.pin.keyCodeHash.toLowerCase()
    ) {
      trust = "matches-pin";
    } else {
      trust = "pin-mismatch";
      refusals.push("key differs from the one pinned on first use");
    }
  }

  // Payment details, from signed records only.
  const hederaRecord = records[`text:${PQM_KEYS.hedera}`] ?? null;
  const hederaAccount =
    /^hedera:(mainnet|testnet):(0\.0\.\d+)$/.exec(hederaRecord ?? "")?.[0] ?? null;
  if (hederaAccount === null) refusals.push("no valid Hedera account record");
  const evm = Object.entries(records).find(
    ([k]) => k === `addr:${evmCoinType(296)}` || k === `addr:${evmCoinType(295)}`,
  )?.[1];
  const hederaEvmAddress = evm !== undefined && evm.length === 42 ? getAddress(evm) : null;
  const payment = (records[`text:${PQM_KEYS.payment}`] ?? "").split(",").filter((s) => s !== "");

  const operatedAccounts = await readOperatedAccounts(client, d, name, now);
  const statusHex: Hex = await readRecord(client, d, name, {
    kind: "text",
    key: PQM_KEYS.status,
  }).catch((): Hex => "0x");
  const status = statusHex === "0x" ? null : hexToText(statusHex);

  return {
    name,
    owner,
    quantumSafe,
    recordsSigned,
    pqKey,
    trust,
    records,
    hederaAccount,
    hederaEvmAddress,
    payment,
    operatedAccounts,
    status,
    payable: refusals.length === 0,
    refusals,
  };
}

function refuse(name: string, refusals: string[]): AgentReport {
  return {
    name,
    owner: null,
    quantumSafe: { ok: false, reason: "not checked" },
    recordsSigned: { ok: false, reason: "not checked" },
    pqKey: { ok: false, reason: "not checked", pin: null },
    trust: "not-checked",
    records: {},
    hederaAccount: null,
    hederaEvmAddress: null,
    payment: [],
    operatedAccounts: [],
    status: null,
    payable: false,
    refusals,
  };
}

/**
 * ENSIP-28 operated accounts on the chains the name lists. Consents from EOAs are checked with
 * `ecrecover`; contract accounts (ERC-1271) are verified only on this client's own chain.
 */
export async function readOperatedAccounts(
  client: PublicClient,
  d: EnsDeployment,
  name: string,
  now: bigint,
  chainIds: readonly number[] = [296, d.chainId],
): Promise<OperatedAccount[]> {
  const out: OperatedAccount[] = [];
  for (const chainId of chainIds) {
    const list = await readRecord(client, d, name, { kind: "data", key: accountsKey(chainId) });
    let accounts: Address[];
    try {
      accounts = decodeAccountList(list);
    } catch {
      continue;
    }
    for (const account of accounts) {
      out.push(await verifyConsent(client, d, name, chainId, account, now));
    }
  }
  return out;
}

async function verifyConsent(
  client: PublicClient,
  d: EnsDeployment,
  name: string,
  chainId: number,
  account: Address,
  now: bigint,
): Promise<OperatedAccount> {
  const fail = (reason: string): OperatedAccount => ({ chainId, account, verified: false, reason });
  const raw = await readRecord(client, d, name, {
    kind: "data",
    key: accountProofKey(chainId, account),
  });
  if (raw === "0x") return fail("no consent record");
  let proof: { expiresAt: bigint; signature: Hex };
  try {
    proof = decodeConsentProof(raw);
  } catch {
    return fail("malformed consent record");
  }
  if (proof.expiresAt === 0n || proof.signature === "0x") return fail("empty consent");
  if (now >= proof.expiresAt) return fail("consent expired");
  if (proof.expiresAt - now > MAX_CONSENT_SECONDS) return fail("consent longer than two years");
  const typed = consentTypedData({
    recordsChainId: d.chainId,
    name,
    accountChainId: chainId,
    account,
    expiresAt: proof.expiresAt,
  });
  if (chainId === d.chainId) {
    const code = await client.getCode({ address: account });
    if (code !== undefined && code !== "0x") {
      const magic = await client
        .readContract({
          address: account,
          abi: pqAccountAbi,
          functionName: "isValidSignature",
          args: [hashTypedData(typed), proof.signature],
        })
        .catch(() => "0xffffffff");
      return magic === ERC1271_MAGIC
        ? { chainId, account, verified: true, reason: null }
        : fail("ERC-1271 consent rejected");
    }
  }
  try {
    const signer = await recoverTypedDataAddress({ ...typed, signature: proof.signature });
    return isAddressEqual(signer, account)
      ? { chainId, account, verified: true, reason: null }
      : fail("consent signed by another key");
  } catch {
    return fail("consent signature unreadable");
  }
}

/** A pin store kept in memory, for tests and one-off runs. */
export class MemoryPinStore implements PinStore {
  readonly pins = new Map<string, Pin>();
  get(name: string): Promise<Pin | undefined> {
    return Promise.resolve(this.pins.get(name));
  }
  set(name: string, pin: Pin): Promise<void> {
    this.pins.set(name, pin);
    return Promise.resolve();
  }
}

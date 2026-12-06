/**
 * Record formats for the fleet's ENS names (brief §7.1, DECISIONS D-49).
 *
 * Standard keys are used where a draft ENSIP defines one:
 * - ENSIP-25 `agent-registration[<ERC-7930 registry>][<agentId>]`, value `"1"`
 * - ENSIP-26 `agent-context` and `agent-endpoint[<protocol>]`
 * - ENSIP-28 `accounts[<chainId>]` and `accounts[<chainId>][<account>]` data records, with an
 *   EIP-712 consent signed by each listed account
 *
 * Everything else uses `pqm.*` text keys. The identity records are signed by the name's own
 * post-quantum key: `pqm.records-sig` holds a Falcon-512 signature, checked through the owning
 * `PQAccount`'s ERC-1271, over a digest of the records listed in `pqm.signed`.
 */
import {
  type Address,
  type Hex,
  bytesToHex,
  concatHex,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  keccak256,
  namehash,
  numberToHex,
  size,
  stringToBytes,
  stringToHex,
  decodeAbiParameters,
} from "viem";

/** `pqm.*` text keys. */
export const PQM_KEYS = {
  /** The agent's Hedera account, as `hedera:<network>:<0.0.N>`. */
  hedera: "pqm.hedera",
  /** Accepted payment assets, most preferred first, as comma-separated CAIP-19 IDs. */
  payment: "pqm.payment",
  /** HCS topics, as `<name>=<0.0.N>` pairs separated by commas. */
  topics: "pqm.hcs",
  /** The agent's HCS-14 universal agent ID. */
  uaid: "pqm.uaid",
  /**
   * The post-quantum key: `falcon-512;subject=<id>;key=<code hash>;authorizer=eip155:<chain>:<addr>`.
   * `key` is the code hash of the key's SSTORE2 pointer (`falconKeyCodeHash`), which anyone can
   * compare with the pointer the authorizer holds for the subject.
   */
  pqKey: "pqm.pq-key",
  /** The records covered by `pqm.records-sig`, as comma-separated record references. */
  signed: "pqm.signed",
  /** Falcon-512 signature (ZKNOX encoding, hex) over `recordsDigest`. */
  recordsSig: "pqm.records-sig",
  /** Live state, set by the agent; not signed. */
  status: "status",
} as const;

/** ENSIP-26 keys. */
export const AGENT_CONTEXT = "agent-context";
export const agentEndpointKey = (protocol: "mcp" | "a2a" | "web" | "x402"): string =>
  `agent-endpoint[${protocol}]`;

/** A record the signature covers. */
export type RecordRef =
  | { readonly kind: "text"; readonly key: string }
  | { readonly kind: "data"; readonly key: string }
  | { readonly kind: "addr"; readonly coinType: bigint };

export function refToString(ref: RecordRef): string {
  return ref.kind === "addr" ? `addr:${ref.coinType}` : `${ref.kind}:${ref.key}`;
}

/** Parses `pqm.signed`. Throws on anything malformed. */
export function parseSignedRefs(value: string): RecordRef[] {
  if (value === "") return [];
  return value.split(",").map((part) => {
    const colon = part.indexOf(":");
    const kind = part.slice(0, colon);
    const rest = part.slice(colon + 1);
    if (colon <= 0 || rest === "") throw new Error(`bad record reference "${part}"`);
    if (kind === "text" || kind === "data") return { kind, key: rest };
    if (kind === "addr" && /^\d+$/.test(rest)) return { kind, coinType: BigInt(rest) };
    throw new Error(`bad record reference "${part}"`);
  });
}

export function formatSignedRefs(refs: readonly RecordRef[]): string {
  for (const ref of refs) {
    if (ref.kind !== "addr" && (ref.key.includes(",") || ref.key === "")) {
      throw new Error(`key "${ref.key}" cannot be listed`);
    }
  }
  return refs.map(refToString).join(",");
}

/** Raw bytes of a record value, as the digest commits to them. */
export function recordBytes(ref: RecordRef, value: string): Hex {
  if (ref.kind === "text") return stringToHex(value);
  if (!/^0x([0-9a-fA-F]{2})*$/.test(value)) throw new Error("binary record value is not hex");
  return value as Hex;
}

export const RECORDS_TAG = keccak256(stringToBytes("pqm.ens.records.v1"));

/**
 * The hash the name's post-quantum key signs. It binds the records to the chain, the name, and
 * the account that owns the name, so a copied signature fails on any other name or account.
 */
export function recordsDigest(args: {
  chainId: bigint;
  name: string;
  account: Address;
  refs: readonly RecordRef[];
  values: readonly Hex[];
}): Hex {
  if (args.refs.length !== args.values.length) throw new Error("refs and values differ in length");
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "bytes32" },
        { type: "address" },
        { type: "string[]" },
        { type: "bytes[]" },
      ],
      [
        RECORDS_TAG,
        args.chainId,
        namehash(args.name),
        args.account,
        args.refs.map(refToString),
        [...args.values],
      ],
    ),
  );
}

/** DNS wire format of a name, as ENSv2 setters take it. */
export function dnsEncode(name: string): Hex {
  const parts: Hex[] = [];
  for (const label of name.split(".")) {
    const bytes = stringToBytes(label);
    if (bytes.length === 0 || bytes.length > 255) throw new Error(`bad label in "${name}"`);
    parts.push(numberToHex(bytes.length, { size: 1 }), bytesToHex(bytes));
  }
  parts.push("0x00");
  return concatHex(parts);
}

/** ENSIP-11 coin type of an EVM chain. */
export const evmCoinType = (chainId: number): bigint => BigInt((0x80000000 | chainId) >>> 0);

/** ERC-7930 interoperable address of an EVM contract, as ENSIP-25 keys use it. */
export function erc7930Evm(chainId: number, address: Address): Hex {
  let reference = chainId.toString(16);
  if (reference.length % 2 === 1) reference = `0${reference}`;
  const chainRef: Hex = `0x${reference}`;
  return concatHex([
    "0x0001", // version 1
    "0x0000", // chain type: eip155
    numberToHex(size(chainRef), { size: 1 }),
    chainRef,
    "0x14", // address length
    address.toLowerCase() as Hex,
  ]);
}

/** ENSIP-25 key linking a name to its entry in an agent registry. */
export function agentRegistrationKey(chainId: number, registry: Address, agentId: bigint): string {
  return `agent-registration[${erc7930Evm(chainId, registry)}][${agentId}]`;
}

// ---------------------------------------------------------------------------------------------
// ENSIP-28: accounts the name operates, with each account's signed consent
// ---------------------------------------------------------------------------------------------

export const accountsKey = (chainId: number): string => `accounts[${chainId}]`;
export const accountProofKey = (chainId: number, account: Address): string =>
  `accounts[${chainId}][${account.toLowerCase()}]`;
export const ACCOUNTS_CHAINS = "accounts-chains";
/** ENSIP-28 caps a consent at two years. */
export const MAX_CONSENT_SECONDS = 2n * 365n * 24n * 3_600n;

/** EIP-712 typed data the listed account signs (ENSIP-28). `recordsChainId` is where the name's records live. */
export function consentTypedData(args: {
  recordsChainId: number;
  name: string;
  accountChainId: number;
  account: Address;
  expiresAt: bigint;
}) {
  return {
    domain: { name: "ENS Name Owned Accounts", version: "1", chainId: args.recordsChainId },
    types: {
      Consent: [
        { name: "node", type: "bytes32" },
        { name: "accountChainId", type: "uint256" },
        { name: "account", type: "address" },
        { name: "expiresAt", type: "uint256" },
      ],
    },
    primaryType: "Consent" as const,
    message: {
      node: namehash(args.name),
      accountChainId: BigInt(args.accountChainId),
      account: getAddress(args.account),
      expiresAt: args.expiresAt,
    },
  };
}

export const consentDigest = (args: Parameters<typeof consentTypedData>[0]): Hex =>
  hashTypedData(consentTypedData(args));

export function encodeAccountList(accounts: readonly Address[]): Hex {
  return encodeAbiParameters(
    accounts.map(() => ({ type: "address" })),
    accounts,
  );
}

export function decodeAccountList(value: Hex): Address[] {
  if (value === "0x") return [];
  if ((size(value) & 31) !== 0) throw new Error("account list is not a multiple of 32 bytes");
  const out: Address[] = [];
  for (let i = 0; i < size(value) / 32; i++) {
    const word = value.slice(2 + i * 64, 2 + (i + 1) * 64);
    if (!/^0{24}/.test(word)) throw new Error("account list word is not an address");
    out.push(getAddress(`0x${word.slice(24)}`));
  }
  return out;
}

export function encodeChainList(chainIds: readonly number[]): Hex {
  return encodeAbiParameters(
    chainIds.map(() => ({ type: "uint256" })),
    chainIds.map(BigInt),
  );
}

export function encodeConsentProof(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
}

export function decodeConsentProof(value: Hex): { expiresAt: bigint; signature: Hex } {
  const [expiresAt, signature] = decodeAbiParameters(
    [{ type: "uint256" }, { type: "bytes" }],
    value,
  );
  return { expiresAt, signature };
}

// ---------------------------------------------------------------------------------------------
// pqm.pq-key
// ---------------------------------------------------------------------------------------------

export interface PqKeyRecord {
  readonly algorithm: "falcon-512";
  readonly subject: Hex;
  readonly keyHash: Hex;
  readonly authorizerChainId: number;
  readonly authorizer: Address;
}

export function formatPqKey(r: PqKeyRecord): string {
  return `${r.algorithm};subject=${r.subject};key=${r.keyHash};authorizer=eip155:${r.authorizerChainId}:${r.authorizer}`;
}

export function parsePqKey(value: string): PqKeyRecord {
  const m =
    /^falcon-512;subject=(0x[0-9a-fA-F]{64});key=(0x[0-9a-fA-F]{64});authorizer=eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(
      value,
    );
  if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined || m[4] === undefined) {
    throw new Error("malformed pqm.pq-key record");
  }
  return {
    algorithm: "falcon-512",
    subject: m[1].toLowerCase() as Hex,
    keyHash: m[2].toLowerCase() as Hex,
    authorizerChainId: Number(m[3]),
    authorizer: getAddress(m[4]),
  };
}

/**
 * Deploys the agent fleet's quantum-safe ENS names on Sepolia (brief §7.1, DECISIONS D-49).
 *
 * Every step checks the chain first and is skipped if already done, so the script can be rerun
 * at any time; it also re-signs and updates records whose desired value changed (for example a
 * new `agent.publicUrl`). Results go to `packages/shared/config/ens-sepolia.json` (public data).
 *
 * Custody (SECURITY.md, "ENS names"):
 * - `pqmarkets.eth` and the fleet registry's root roles belong to the **operator's** `PQAccount`,
 *   controlled by the operator's offline Falcon key. This script never holds them: it registers
 *   the name to the account's deterministic address and queues two signing requests for the
 *   operator (the key's registration on Sepolia, then a batch registering the agent names).
 * - Each agent's keys come from `AGENT_PQ_SEED`. An agent's account owns its subname with **no
 *   registry roles** and holds every role on its own resolver: it can edit its own records and
 *   nothing else.
 *
 * Steps:
 * 1. Agent subjects on `PQAuthorizer`, `PQAccountFactory`, `QuantumSafeCheck`, `PQNameMigrator`
 *    and one `PQAccount` per agent.
 * 2. ERC-8004 identity entries, moved to each agent's account.
 * 3. One `PermissionedResolver` per agent, its records signed by the agent's key.
 * 4. The operator's root resolver and the fleet `UserRegistry`, then `pqmarkets.eth` registered
 *    to the operator's account address.
 * 5. The operator's requests: queued on the agent's inbox, relayed here once signed.
 * 6. Record updates (endpoints from `agent.publicUrl`), signed by each agent's key.
 * 7. The two demo names the pay-by-name client must refuse.
 *
 * Usage: pnpm --filter @pqm/ops exec tsx src/ens-fleet.ts
 * Testnet only: it refuses any chain other than Sepolia.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  ACCOUNTS_CHAINS,
  AGENT_CONTEXT,
  PQM_KEYS,
  REGISTRY_ROLES,
  RESOLVER_ALL_ROLES,
  accountProofKey,
  accountsKey,
  agentEndpointKey,
  agentRegistrationKey,
  agentRegistryAbi,
  consentTypedData,
  decodeConsentProof,
  dnsEncode,
  encodeAccountList,
  encodeChainList,
  encodeConsentProof,
  erc20Abi,
  ethRegistrarAbi,
  evmCoinType,
  formatPqKey,
  formatSignedRefs,
  nameMigratorAbi,
  pqAccountAbi,
  pqAccountFactoryAbi,
  pqAuthorizerAbi,
  recordBytes,
  recordsDigest,
  registryAbi,
  resolverAbi,
  verifiableFactoryAbi,
  type RecordRef,
} from "@pqm/ens";
import {
  accountErc1271Digest,
  accountExecuteAction,
  authorizationDigest,
  deriveAgentKeys,
  falconKeyCodeHash,
  falconKeyEncoding,
  falconKeyHash,
  falconSign,
  falconZknoxSignature,
  mlDsaKeyCodeHash,
  registerAction,
  subjectId as computeSubjectId,
  type AgentKeys,
} from "@pqm/pq";
import {
  SIGNING_REQUEST_FORMAT,
  serializeRequest,
  signatureResponseSchema,
  type SigningRequest,
} from "@pqm/shared";
import {
  type Abi,
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  decodeFunctionResult,
  encodeFunctionData,
  hexToBytes,
  hexToString,
  http,
  isAddressEqual,
  keccak256,
  labelhash,
  namehash,
  parseEventLogs,
  stringToBytes,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import {
  AGENT_DEV_VARS,
  REPO,
  loadConfig,
  loadDeployer,
  log,
  readEnvFile,
  writeEnvFile,
} from "./common.js";

// ---------------------------------------------------------------------------------------------
// Fixed addresses (DECISIONS D-48) and choices
// ---------------------------------------------------------------------------------------------

const CHAIN_ID = 11_155_111;
const RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const STATE_PATH = resolve(REPO, "packages/shared/config/ens-sepolia.json");
const ENS = {
  registrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  universalResolver: "0x24e1d8e068620b647ca097f961a61055f4f42d72",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  userRegistryImpl: "0x0822d199699f0a9d378617817a1439663234a126",
  resolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const satisfies Record<string, Address>;
const AUTHORIZER: Address = "0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3";
/** ERC-8004 identity registry on Sepolia. */
const AGENT_REGISTRY: Address = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const HEDERA_TESTNET = 296;

const FLEET = "pqmarkets";
const AGENTS = ["scout", "strategist", "risk", "mm"] as const;
type Agent = (typeof AGENTS)[number];
const ROLES: Record<Agent, string> = {
  scout: "Scout: gathers free market data (Chainlink on Hedera, news feeds) for the fleet.",
  strategist: "Strategist: turns the data into a market mode and a liquidity range.",
  risk: "Risk: enforces loss limits, the capital cap and the survival tiers; can halt the fleet.",
  mm: "Market maker: provides HBAR/USDC liquidity on SaucerSwap V2 and sells its market signal over x402.",
};
const LOOKALIKE = "pqrnarkets";
const IMPOSTOR = "pqmarkets-mm";
const YEAR = 365n * 24n * 3_600n;
const MIN_DURATION = 28n * 24n * 3_600n;
/** A consent is renewed when it has less than this left. */
const CONSENT_RENEW_BEFORE = 180n * 24n * 3_600n;
/** The operator's roles on the fleet registry: create and renew names, and repoint or revoke a compromised agent's. */
const OPERATOR_REGISTRY_ROLES =
  REGISTRY_ROLES.REGISTRAR |
  REGISTRY_ROLES.RENEW |
  REGISTRY_ROLES.SET_PARENT |
  REGISTRY_ROLES.SET_RESOLVER |
  REGISTRY_ROLES.UNREGISTER;
/** An agent's roles on its own name: none. It edits its records through its own resolver. */
const AGENT_NAME_ROLES = 0n;
const REQUEST_REGISTER = "ens-operator-register";
const REQUEST_SUBNAMES = "ens-fleet-subnames";

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

interface Identity {
  subject: Hex;
  account: Address | null;
  resolver: Address | null;
  agentId: string | null;
}
interface State {
  network: "sepolia";
  chainId: number;
  ens: typeof ENS;
  authorizer: Address;
  agentRegistry: Address;
  contracts: {
    factory: Address | null;
    quantumSafeCheck: Address | null;
    migrator: Address | null;
  };
  operator: { subjectId: Hex | null; account: Address | null };
  fleet: {
    name: string;
    registry: Address | null;
    resolver: Address | null;
    expiry: string | null;
  };
  identities: Record<string, Identity>;
  demo: { lookalike: string; impostor: string; lookalikeResolver: Address | null };
  retired?: Record<string, string>;
  transactions: Record<string, Hex>;
}

function loadState(): State {
  if (!existsSync(STATE_PATH)) throw new Error(`${STATE_PATH} is missing`);
  return JSON.parse(readFileSync(STATE_PATH, "utf8")) as State;
}
const state = loadState();
const save = (): void => {
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
};

// ---------------------------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------------------------

const deployer = loadDeployer().account;
const transport = http(RPC);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account: deployer });
const hederaConfig = loadConfig();
const publicUrl = hederaConfig.agent.publicUrl;

async function send(
  label: string,
  request: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] },
): Promise<Hex> {
  const { request: simulated } = await pub.simulateContract({ ...request, account: deployer });
  const hash = await wallet.writeContract(simulated as never);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  state.transactions[label] = hash;
  save();
  log(`  ${label}: ${hash} (${receipt.gasUsed.toString()} gas)`);
  return hash;
}

async function call<T>(request: {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}): Promise<T> {
  return (await pub.readContract(request)) as T;
}

/** The agent Worker's admin API, for queueing the operator's requests. */
async function workerAdmin(path: string, init: RequestInit = {}): Promise<Response> {
  const token = readEnvFile(AGENT_DEV_VARS).ADMIN_TOKEN;
  if (publicUrl === null || token === undefined) {
    throw new Error("agent.publicUrl or ADMIN_TOKEN missing");
  }
  return fetch(`${publicUrl}/admin${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
}

// ---------------------------------------------------------------------------------------------
// Agent keys (AGENT_PQ_SEED)
// ---------------------------------------------------------------------------------------------

function masterSeed(): Uint8Array {
  const vars = readEnvFile(AGENT_DEV_VARS);
  let seed = vars.AGENT_PQ_SEED;
  if (seed === undefined) {
    seed = toHex(randomBytes(32));
    writeEnvFile(AGENT_DEV_VARS, { ...vars, AGENT_PQ_SEED: seed });
    log("Created AGENT_PQ_SEED in apps/agent/.dev.vars; push it with push-secrets.ts");
  }
  return hexToBytes(seed as Hex);
}

const seed = masterSeed();
const keyCache = new Map<string, AgentKeys>();
function keys(label: string): AgentKeys {
  let k = keyCache.get(label);
  if (k === undefined) {
    k = deriveAgentKeys(seed, label);
    keyCache.set(label, k);
  }
  return k;
}

/** Agent key labels. `impostor` is the demo name's own key. */
const KEY_LABELS = [...AGENTS, "impostor"] as const;
type KeyLabel = (typeof KEY_LABELS)[number];
const nameOf = (label: KeyLabel): string =>
  label === "impostor" ? `${IMPOSTOR}.eth` : `${label}.${FLEET}.eth`;

function subjectOf(label: KeyLabel): Hex {
  const k = keys(label);
  return computeSubjectId(falconKeyHash(k.falcon.publicKey), mlDsaKeyCodeHash(k.mlDsa.publicKey));
}

function falcon(label: KeyLabel, digest: Hex): Hex {
  return falconZknoxSignature(falconSign(hexToBytes(digest), keys(label).falcon.secretKey));
}

function identity(label: KeyLabel): Identity {
  const id = state.identities[label];
  if (id === undefined) throw new Error(`no identity for ${label}`);
  return id;
}
function accountOf(label: KeyLabel): Address {
  const a = identity(label).account;
  if (a === null) throw new Error(`no account for ${label}`);
  return a;
}
function resolverOf(label: KeyLabel): Address {
  const r = identity(label).resolver;
  if (r === null) throw new Error(`no resolver for ${label}`);
  return r;
}

// ---------------------------------------------------------------------------------------------
// 1-2. Subjects, contracts, accounts, ERC-8004 entries
// ---------------------------------------------------------------------------------------------

async function registerSubjects(): Promise<void> {
  log("Agent subjects");
  for (const label of KEY_LABELS) {
    const subject = subjectOf(label);
    state.identities[label] ??= { subject, account: null, resolver: null, agentId: null };
    const onChain = await call<{ falconKey: Address }>({
      address: AUTHORIZER,
      abi: pqAuthorizerAbi,
      functionName: "getSubject",
      args: [subject],
    });
    if (onChain.falconKey !== zeroAddress) continue;
    const k = keys(label);
    const pk = k.falcon.publicKey;
    const backup = mlDsaKeyCodeHash(k.mlDsa.publicKey);
    const digest = authorizationDigest({
      chainId: BigInt(CHAIN_ID),
      authorizer: AUTHORIZER,
      consumer: AUTHORIZER,
      subjectId: subject,
      actionHash: registerAction(falconKeyHash(pk), backup),
      nonce: 0n,
    });
    await send(`subject:${label}`, {
      address: AUTHORIZER,
      abi: pqAuthorizerAbi,
      functionName: "register",
      args: [falconKeyEncoding(pk), backup, falcon(label, digest)],
    });
  }
  save();
}

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(
    readFileSync(resolve(REPO, `contracts/out/${file}/${name}.json`), "utf8"),
  ) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
}

async function deploy(
  label: string,
  file: string,
  name: string,
  args: readonly unknown[],
): Promise<Address> {
  const { abi, bytecode } = artifact(file, name);
  const hash = await wallet.deployContract({ abi, bytecode, args });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || receipt.contractAddress == null) {
    throw new Error(`${label} deployment failed: ${hash}`);
  }
  state.transactions[label] = hash;
  log(`  ${label}: ${receipt.contractAddress} (${hash})`);
  return receipt.contractAddress;
}

async function deployContracts(): Promise<void> {
  log("Contracts");
  const c = state.contracts;
  c.factory ??= await deploy("deploy:PQAccountFactory", "PQAccount.sol", "PQAccountFactory", [
    AUTHORIZER,
  ]);
  save();
  c.quantumSafeCheck ??= await deploy(
    "deploy:QuantumSafeCheck",
    "QuantumSafeCheck.sol",
    "QuantumSafeCheck",
    [c.factory, ENS.ethRegistry],
  );
  save();
  c.migrator ??= await deploy("deploy:PQNameMigrator", "PQNameMigrator.sol", "PQNameMigrator", [
    c.factory,
  ]);
  save();
}

function factory(): Address {
  const f = state.contracts.factory;
  if (f === null) throw new Error("no factory");
  return f;
}

async function predictAccount(subject: Hex): Promise<Address> {
  return call<Address>({
    address: factory(),
    abi: pqAccountFactoryAbi,
    functionName: "predict",
    args: [subject, zeroHash],
  });
}

async function ensureAccount(label: string, subject: Hex): Promise<Address> {
  const predicted = await predictAccount(subject);
  const exists = await call<boolean>({
    address: factory(),
    abi: pqAccountFactoryAbi,
    functionName: "isAccount",
    args: [predicted],
  });
  if (!exists) {
    await send(`account:${label}`, {
      address: factory(),
      abi: pqAccountFactoryAbi,
      functionName: "create",
      args: [subject, zeroHash],
    });
  }
  return predicted;
}

async function createAccounts(): Promise<void> {
  log("Agent accounts");
  for (const label of KEY_LABELS) {
    identity(label).account = await ensureAccount(label, identity(label).subject);
    save();
  }
}

function registrationFile(label: Agent): string {
  const doc = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: nameOf(label),
    description: `${ROLES[label]} Part of the Post-Quantum Markets agent fleet; its name is controlled only by post-quantum (Falcon-512) accounts.`,
    services: [{ name: "ENS", endpoint: nameOf(label), version: "v1" }],
    active: true,
    supportedTrust: [],
  };
  return `data:application/json;base64,${Buffer.from(JSON.stringify(doc)).toString("base64")}`;
}

async function registerAgentEntries(): Promise<void> {
  log("ERC-8004 entries");
  for (const label of AGENTS) {
    const id = identity(label);
    const account = accountOf(label);
    if (id.agentId === null) {
      const hash = await send(`erc8004:${label}`, {
        address: AGENT_REGISTRY,
        abi: agentRegistryAbi,
        functionName: "register",
        args: [registrationFile(label)],
      });
      const receipt = await pub.getTransactionReceipt({ hash });
      const minted = parseEventLogs({
        abi: agentRegistryAbi,
        logs: receipt.logs,
        eventName: "Transfer",
      }).find((e) => isAddressEqual(e.address, AGENT_REGISTRY) && e.args.from === zeroAddress);
      if (minted === undefined) throw new Error("no ERC-8004 mint event");
      id.agentId = minted.args.tokenId.toString();
      save();
    }
    const owner = await call<Address>({
      address: AGENT_REGISTRY,
      abi: agentRegistryAbi,
      functionName: "ownerOf",
      args: [BigInt(id.agentId)],
    });
    if (!isAddressEqual(owner, account)) {
      await send(`erc8004-transfer:${label}`, {
        address: AGENT_REGISTRY,
        abi: agentRegistryAbi,
        functionName: "safeTransferFrom",
        args: [deployer.address, account, BigInt(id.agentId)],
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// 3 and 6. Agent records
// ---------------------------------------------------------------------------------------------

interface Value {
  ref: RecordRef;
  value: Hex;
}

const refId = (ref: RecordRef): string =>
  ref.kind === "addr" ? `addr:${ref.coinType.toString()}` : `${ref.kind}:${ref.key}`;

function agentSigner() {
  const key = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY as Hex | undefined;
  if (key === undefined) throw new Error("apps/agent/.dev.vars has no AGENT_PRIVATE_KEY");
  const signer = privateKeyToAccount(key);
  if (!isAddressEqual(signer.address, hederaConfig.agent.evmAddress ?? zeroAddress)) {
    throw new Error("AGENT_PRIVATE_KEY does not match the agent's configured EVM address");
  }
  return signer;
}

/**
 * Reads one record from `resolver`. `PermissionedResolver` answers only through the extended
 * `resolve(name, data)` (ENSIP-10); a direct `text` call reverts.
 */
async function readRecord(resolver: Address, name: string, ref: RecordRef): Promise<Hex> {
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
  const answer = await call<Hex>({
    address: resolver,
    abi: resolverAbi,
    functionName: "resolve",
    args: [dnsEncode(name), data],
  });
  if (ref.kind === "text") {
    const value = decodeFunctionResult({ abi: resolverAbi, functionName: "text", data: answer });
    return recordBytes(ref, value);
  }
  return decodeFunctionResult({ abi: resolverAbi, functionName: ref.kind, data: answer });
}

/** The ENSIP-28 records for `name`, reusing the consent on chain while it has six months left. */
async function consentFor(resolver: Address | null, name: string): Promise<Value[]> {
  const signer = agentSigner();
  const proofRef: RecordRef = {
    kind: "data",
    key: accountProofKey(HEDERA_TESTNET, signer.address),
  };
  const now = BigInt(Math.floor(Date.now() / 1_000));
  let proof: Hex | null = null;
  if (resolver !== null) {
    const existing = await readRecord(resolver, name, proofRef);
    if (existing !== "0x" && decodeConsentProof(existing).expiresAt - now > CONSENT_RENEW_BEFORE) {
      proof = existing;
    }
  }
  if (proof === null) {
    const expiresAt = now + YEAR;
    const signature = await signer.signTypedData(
      consentTypedData({
        recordsChainId: CHAIN_ID,
        name,
        accountChainId: HEDERA_TESTNET,
        account: signer.address,
        expiresAt,
      }),
    );
    proof = encodeConsentProof(expiresAt, signature);
  }
  return [
    { ref: { kind: "data", key: ACCOUNTS_CHAINS }, value: encodeChainList([HEDERA_TESTNET]) },
    {
      ref: { kind: "data", key: accountsKey(HEDERA_TESTNET) },
      value: encodeAccountList([signer.address]),
    },
    { ref: proofRef, value: proof },
  ];
}

const text = (key: string, value: string): Value => ({
  ref: { kind: "text", key },
  value: recordBytes({ kind: "text", key }, value),
});

type Endpoints = Partial<Record<"web" | "x402", string>>;

/** The signed records an agent's name should carry. */
async function desiredRecords(args: {
  name: string;
  keyLabel: KeyLabel;
  context: string;
  agentId: string | null;
  endpoints: Endpoints;
  resolver: Address | null;
  overrides?: Record<string, string>;
}): Promise<Value[]> {
  const agent = hederaConfig.agent;
  if (agent.accountId === null || agent.evmAddress === null) {
    throw new Error("agent not configured");
  }
  const usdc = hederaConfig.tokens.find((t) => t.symbol === "USDC")?.entityId;
  if (usdc == null) throw new Error("USDC not configured");
  const k = keys(args.keyLabel);
  const values: Value[] = [
    text(AGENT_CONTEXT, args.context),
    ...Object.entries(args.endpoints).map(([protocol, url]) =>
      text(agentEndpointKey(protocol as "web" | "x402"), url),
    ),
    text(PQM_KEYS.hedera, `hedera:testnet:${agent.accountId}`),
    text(PQM_KEYS.payment, `hedera:testnet/hts:${usdc},hedera:testnet/slip44:3030`),
    text(
      PQM_KEYS.topics,
      `ledger=${hederaConfig.topics.ledger ?? ""},decisions=${hederaConfig.topics.decisions ?? ""}`,
    ),
    text(PQM_KEYS.uaid, agent.uaid ?? ""),
    text(
      PQM_KEYS.pqKey,
      formatPqKey({
        algorithm: "falcon-512",
        subject: subjectOf(args.keyLabel),
        keyHash: falconKeyCodeHash(k.falcon.publicKey),
        authorizerChainId: CHAIN_ID,
        authorizer: AUTHORIZER,
      }),
    ),
  ];
  if (args.agentId !== null) {
    values.push(text(agentRegistrationKey(CHAIN_ID, AGENT_REGISTRY, BigInt(args.agentId)), "1"));
  }
  values.push(...(await consentFor(args.resolver, args.name)));
  values.push({
    ref: { kind: "addr", coinType: evmCoinType(HEDERA_TESTNET) },
    value: agent.evmAddress,
  });
  for (const [key, value] of Object.entries(args.overrides ?? {})) {
    const i = values.findIndex((v) => v.ref.kind === "text" && v.ref.key === key);
    if (i >= 0) values[i] = text(key, value);
  }
  return values;
}

/**
 * Resolver calls that write `values` (or only those in `only`), the signed list and a signature
 * by `signer`'s key for `owner`. With `copySignatureFrom`, the signature is copied from another
 * name instead (the tampered demo).
 */
async function recordCalls(args: {
  name: string;
  values: readonly Value[];
  signer: KeyLabel;
  owner: Address;
  only?: ReadonlySet<string>;
  copySignatureFrom?: { resolver: Address; name: string };
}): Promise<Hex[]> {
  const signedRef: RecordRef = { kind: "text", key: PQM_KEYS.signed };
  const refs = [...args.values.map((v) => v.ref), signedRef];
  const signed = formatSignedRefs(refs);
  const values = [...args.values.map((v) => v.value), recordBytes(signedRef, signed)];
  let signature: string;
  if (args.copySignatureFrom === undefined) {
    const digest = recordsDigest({
      chainId: BigInt(CHAIN_ID),
      name: args.name,
      account: args.owner,
      refs,
      values,
    });
    signature = falcon(args.signer, accountErc1271Digest(BigInt(CHAIN_ID), args.owner, digest));
  } else {
    signature = hexToString(
      await readRecord(args.copySignatureFrom.resolver, args.copySignatureFrom.name, {
        kind: "text",
        key: PQM_KEYS.recordsSig,
      }),
    );
  }
  const dns = dnsEncode(args.name);
  const calls: Hex[] = [];
  for (const { ref, value } of args.values) {
    if (args.only !== undefined && !args.only.has(refId(ref))) continue;
    if (ref.kind === "text") {
      calls.push(
        encodeFunctionData({
          abi: resolverAbi,
          functionName: "setText",
          args: [dns, ref.key, value === "0x" ? "" : hexToString(value)],
        }),
      );
    } else if (ref.kind === "data") {
      calls.push(
        encodeFunctionData({
          abi: resolverAbi,
          functionName: "setData",
          args: [dns, ref.key, value],
        }),
      );
    } else {
      calls.push(
        encodeFunctionData({
          abi: resolverAbi,
          functionName: "setAddress",
          args: [dns, ref.coinType, value],
        }),
      );
    }
  }
  calls.push(
    encodeFunctionData({
      abi: resolverAbi,
      functionName: "setText",
      args: [dns, PQM_KEYS.signed, signed],
    }),
    encodeFunctionData({
      abi: resolverAbi,
      functionName: "setText",
      args: [dns, PQM_KEYS.recordsSig, signature],
    }),
  );
  return calls;
}

async function deployProxy(
  label: string,
  implementation: Address,
  salt: string,
  init: Hex,
): Promise<Address> {
  const request = {
    address: ENS.verifiableFactory,
    abi: verifiableFactoryAbi,
    functionName: "deployProxy",
    args: [implementation, BigInt(keccak256(stringToBytes(`pqm ${salt}`))), init],
  } as const;
  const { result } = await pub.simulateContract({ ...request, account: deployer });
  const code = await pub.getCode({ address: result });
  if (code === undefined || code === "0x") await send(label, request);
  return result;
}

async function deployResolver(
  label: string,
  holder: Address,
  calls: Hex[],
  salt = `resolver v1 ${label}`,
): Promise<Address> {
  const init = encodeFunctionData({
    abi: resolverAbi,
    functionName: "initialize",
    args: [[{ account: holder, roleBitmap: RESOLVER_ALL_ROLES }], calls],
  });
  return deployProxy(`resolver:${label}`, ENS.resolverImpl, salt, init);
}

/** Endpoint records, all derived from `agent.publicUrl` (D-46). */
function endpointsFor(label: KeyLabel | "fleet"): Endpoints {
  if (publicUrl === null) return {};
  const name = label === "fleet" ? `${FLEET}.eth` : nameOf(label);
  return {
    web: `${publicUrl}/ens?name=${name}`,
    ...(label === "mm" ? { x402: `${publicUrl}/signal/HBAR-USDC` } : {}),
  };
}

const contextFor = (label: Agent): string => `# ${nameOf(label)}\n${ROLES[label]}`;

async function agentValues(label: Agent): Promise<Value[]> {
  return desiredRecords({
    name: nameOf(label),
    keyLabel: label,
    context: contextFor(label),
    agentId: identity(label).agentId,
    endpoints: endpointsFor(label),
    resolver: identity(label).resolver,
  });
}

async function deployAgentResolvers(): Promise<void> {
  log("Agent resolvers");
  for (const label of AGENTS) {
    const id = identity(label);
    if (id.resolver !== null) continue;
    const calls = await recordCalls({
      name: nameOf(label),
      values: await agentValues(label),
      signer: label,
      owner: accountOf(label),
    });
    id.resolver = await deployResolver(label, accountOf(label), calls);
    save();
  }
}

/** Signs and relays a batch from an agent's account. */
async function execute(
  label: KeyLabel,
  txLabel: string,
  calls: { target: Address; value: bigint; data: Hex }[],
): Promise<void> {
  const account = accountOf(label);
  const { nonce } = await call<{ nonce: bigint }>({
    address: AUTHORIZER,
    abi: pqAuthorizerAbi,
    functionName: "getSubject",
    args: [identity(label).subject],
  });
  const digest = authorizationDigest({
    chainId: BigInt(CHAIN_ID),
    authorizer: AUTHORIZER,
    consumer: account,
    subjectId: identity(label).subject,
    actionHash: accountExecuteAction(calls),
    nonce,
  });
  await send(txLabel, {
    address: account,
    abi: pqAccountAbi,
    functionName: "execute",
    args: [calls, nonce, falcon(label, digest)],
  });
}

/** Re-signs and rewrites an agent's records when any desired value differs from the chain. */
async function updateAgentRecords(): Promise<void> {
  log("Agent records");
  for (const label of AGENTS) {
    const name = nameOf(label);
    const resolver = resolverOf(label);
    const values = await agentValues(label);
    const changed = new Set<string>();
    for (const { ref, value } of values) {
      const current = await readRecord(resolver, name, ref);
      if (current.toLowerCase() !== value.toLowerCase()) changed.add(refId(ref));
    }
    if (changed.size === 0) continue;
    log(`  ${name}: ${[...changed].join(", ")}`);
    const calls = await recordCalls({
      name,
      values,
      signer: label,
      owner: accountOf(label),
      only: changed,
    });
    calls.push(
      encodeFunctionData({
        abi: resolverAbi,
        functionName: "setText",
        args: [dnsEncode(name), PQM_KEYS.status, "live on Hedera testnet"],
      }),
    );
    await execute(
      label,
      `records:${label}:${Date.now().toString(36)}`,
      calls.map((data) => ({ target: resolver, value: 0n, data })),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 4-5. The operator's root
// ---------------------------------------------------------------------------------------------

interface OperatorKeys {
  subject: Hex;
  encoding: Hex;
  keyHash: Hex;
  backup: Hex;
}

/** The operator's public keys, read from the Hedera `PQAuthorizer` where they are registered. */
async function operatorKeys(): Promise<OperatorKeys> {
  const subject = hederaConfig.operator.subjectId;
  const authorizer = hederaConfig.contracts.authorizer;
  if (subject === null || authorizer === null) throw new Error("operator not registered on Hedera");
  const hedera = createPublicClient({ transport: http(hederaConfig.hedera.rpcUrls[0]) });
  const s = (await hedera.readContract({
    address: authorizer,
    abi: pqAuthorizerAbi,
    functionName: "getSubject",
    args: [subject],
  })) as { falconKey: Address; backupKeyCodeHash: Hex };
  const code = await hedera.getCode({ address: s.falconKey });
  if (code === undefined || !code.startsWith("0x00"))
    throw new Error("unexpected key pointer code");
  const encoding: Hex = `0x${code.slice(4)}`;
  const keyHash = keccak256(encoding);
  if (computeSubjectId(keyHash, s.backupKeyCodeHash) !== subject.toLowerCase()) {
    throw new Error("operator keys read from Hedera do not match the configured subject");
  }
  return { subject, encoding, keyHash, backup: s.backupKeyCodeHash };
}

function operatorAccount(): Address {
  const a = state.operator.account;
  if (a === null) throw new Error("no operator account");
  return a;
}

async function setUpRoot(op: OperatorKeys): Promise<void> {
  log("Operator root");
  state.operator.subjectId = op.subject;
  state.operator.account = await predictAccount(op.subject);
  save();
  const account = operatorAccount();
  log(`  operator account (deterministic): ${account}`);

  if (state.fleet.resolver === null) {
    const dns = dnsEncode(`${FLEET}.eth`);
    const set = (key: string, value: string): Hex =>
      encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, key, value] });
    const calls = [
      set(
        AGENT_CONTEXT,
        "# Post-Quantum Markets\nA self-funding market-making agent fleet on Hedera. Every name in this fleet is owned and controlled only by post-quantum (Falcon-512) smart accounts, and the fleet name by the operator's offline key. Check with QuantumSafeCheck before paying.",
      ),
      ...Object.entries(endpointsFor("fleet")).map(([p, url]) =>
        set(agentEndpointKey(p as "web"), url),
      ),
      set(
        PQM_KEYS.pqKey,
        formatPqKey({
          algorithm: "falcon-512",
          subject: op.subject,
          // The SSTORE2 pointer's code is 0x00 followed by the key encoding.
          keyHash: keccak256(`0x00${op.encoding.slice(2)}`),
          authorizerChainId: CHAIN_ID,
          authorizer: AUTHORIZER,
        }),
      ),
      set(PQM_KEYS.status, "operator-controlled"),
    ];
    state.fleet.resolver = await deployResolver(
      "fleet",
      account,
      calls,
      "resolver v2 fleet (operator)",
    );
    save();
  }
  if (state.fleet.registry === null) {
    const init = encodeFunctionData({
      abi: registryAbi,
      functionName: "initialize",
      args: [[{ account, roleBitmap: OPERATOR_REGISTRY_ROLES }]],
    });
    state.fleet.registry = await deployProxy(
      "registry:fleet",
      ENS.userRegistryImpl,
      "fleet registry v2 (operator)",
      init,
    );
    save();
  }
  await registerEth(FLEET, account, state.fleet.resolver, state.fleet.registry, YEAR);
  const expiry = await call<bigint>({
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "getExpiry",
    args: [BigInt(labelhash(FLEET))],
  });
  state.fleet.expiry = expiry.toString();
  save();
}

function subnameCalls(): { target: Address; value: bigint; data: Hex }[] {
  const registry = state.fleet.registry;
  const expiry = state.fleet.expiry;
  if (registry === null || expiry === null) throw new Error("fleet not registered");
  return [
    {
      target: registry,
      value: 0n,
      data: encodeFunctionData({
        abi: registryAbi,
        functionName: "setParent",
        args: [ENS.ethRegistry, FLEET],
      }),
    },
    ...AGENTS.map((label) => ({
      target: registry,
      value: 0n,
      data: encodeFunctionData({
        abi: registryAbi,
        functionName: "register",
        args: [
          label,
          accountOf(label),
          zeroAddress,
          resolverOf(label),
          AGENT_NAME_ROLES,
          BigInt(expiry),
        ],
      }),
    })),
  ];
}

function operatorRequests(op: OperatorKeys): SigningRequest[] {
  const createdAt = new Date().toISOString();
  const base = {
    format: SIGNING_REQUEST_FORMAT,
    network: "sepolia",
    chainId: CHAIN_ID,
    authorizer: AUTHORIZER,
    subjectId: op.subject,
    createdAt,
  } as const;
  return [
    {
      ...base,
      id: REQUEST_REGISTER,
      consumer: AUTHORIZER,
      nonce: 0n,
      action: { type: "register", falconKeyHash: op.keyHash, backupKeyCodeHash: op.backup },
    },
    {
      ...base,
      id: REQUEST_SUBNAMES,
      consumer: operatorAccount(),
      // The registration consumes nonce 0.
      nonce: 1n,
      action: { type: "account.execute", calls: subnameCalls() },
    },
  ];
}

/** Queues the operator's two requests, and relays them once the operator has signed both. */
async function operatorSignatures(op: OperatorKeys): Promise<void> {
  log("Operator requests");
  const mmOwner = await call<Address>({
    address: state.fleet.registry ?? zeroAddress,
    abi: registryAbi,
    functionName: "getOwner",
    args: [BigInt(labelhash("mm"))],
  }).catch(() => zeroAddress);
  if (mmOwner !== zeroAddress) {
    log("  agent names already registered");
    return;
  }
  const signatures: Partial<Record<string, Hex>> = {};
  for (const request of operatorRequests(op)) {
    const existing = await workerAdmin(`/requests/${request.id}`);
    if (existing.status === 404) {
      const res = await workerAdmin("/requests/external", {
        method: "POST",
        body: serializeRequest(request),
      });
      const body = (await res.json()) as { summary?: string; error?: string };
      if (!res.ok)
        throw new Error(`queueing ${request.id} failed: ${body.error ?? res.statusText}`);
      log(`  queued ${request.id}: ${body.summary ?? ""}`);
      continue;
    }
    if (!existing.ok) throw new Error(`reading ${request.id} failed: ${existing.statusText}`);
    const stored = (await existing.json()) as { status: string; signature?: string };
    if (stored.status === "signed" && stored.signature !== undefined) {
      const response = signatureResponseSchema.parse(JSON.parse(stored.signature));
      signatures[request.id] = response.signature as Hex;
    } else {
      log(`  ${request.id}: ${stored.status}`);
    }
  }
  const registerSig = signatures[REQUEST_REGISTER];
  const subnamesSig = signatures[REQUEST_SUBNAMES];
  if (registerSig === undefined || subnamesSig === undefined) {
    log("  waiting for the operator's signatures (docs/OPERATOR_TODO.md)");
    return;
  }
  const onChain = await call<{ falconKey: Address }>({
    address: AUTHORIZER,
    abi: pqAuthorizerAbi,
    functionName: "getSubject",
    args: [op.subject],
  });
  if (onChain.falconKey === zeroAddress) {
    const hash = await send("operator:register", {
      address: AUTHORIZER,
      abi: pqAuthorizerAbi,
      functionName: "register",
      args: [op.encoding, op.backup, registerSig],
    });
    await workerAdmin(`/requests/${REQUEST_REGISTER}/relayed`, {
      method: "POST",
      body: JSON.stringify({ txHash: hash, ok: true }),
    });
  }
  await ensureAccount("operator", op.subject);
  const hash = await send("operator:register-subnames", {
    address: operatorAccount(),
    abi: pqAccountAbi,
    functionName: "execute",
    args: [subnameCalls(), 1n, subnamesSig],
  });
  await workerAdmin(`/requests/${REQUEST_SUBNAMES}/relayed`, {
    method: "POST",
    body: JSON.stringify({ txHash: hash, ok: true }),
  });
}

// ---------------------------------------------------------------------------------------------
// .eth registration
// ---------------------------------------------------------------------------------------------

async function ensureUsdc(amount: bigint): Promise<void> {
  const balance = await call<bigint>({
    address: ENS.mockUsdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [deployer.address],
  });
  if (balance < amount) {
    await send("mockusdc:mint", {
      address: ENS.mockUsdc,
      abi: erc20Abi,
      functionName: "mint",
      args: [deployer.address, amount * 2n],
    });
  }
  const allowance = await call<bigint>({
    address: ENS.mockUsdc,
    abi: erc20Abi,
    functionName: "allowance",
    args: [deployer.address, ENS.registrar],
  });
  if (allowance < amount) {
    await send("mockusdc:approve", {
      address: ENS.mockUsdc,
      abi: erc20Abi,
      functionName: "approve",
      args: [ENS.registrar, amount * 4n],
    });
  }
}

/** Registers `label.eth` through commit and reveal, unless already owned. */
async function registerEth(
  label: string,
  owner: Address,
  resolver: Address,
  subregistry: Address,
  duration: bigint,
): Promise<void> {
  const current = await call<Address>({
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "getOwner",
    args: [BigInt(labelhash(label))],
  });
  if (current !== zeroAddress) {
    if (!isAddressEqual(current, owner) && label !== IMPOSTOR) {
      throw new Error(`${label}.eth is owned by ${current}`);
    }
    return;
  }
  await ensureUsdc(10_000_000n);
  const secret = toHex(randomBytes(32));
  const commitment = await call<Hex>({
    address: ENS.registrar,
    abi: ethRegistrarAbi,
    functionName: "makeCommitment",
    args: [label, owner, secret, subregistry, resolver, duration, zeroHash],
  });
  await send(`commit:${label}`, {
    address: ENS.registrar,
    abi: ethRegistrarAbi,
    functionName: "commit",
    args: [commitment],
  });
  log("  waiting 70 s for the commitment to mature");
  await new Promise((r) => setTimeout(r, 70_000));
  await send(`register:${label}.eth`, {
    address: ENS.registrar,
    abi: ethRegistrarAbi,
    functionName: "register",
    args: [label, owner, secret, subregistry, resolver, duration, ENS.mockUsdc, zeroHash],
  });
}

// ---------------------------------------------------------------------------------------------
// 7. Demo names the client must refuse
// ---------------------------------------------------------------------------------------------

async function demoNames(): Promise<void> {
  log("Demo names");
  // The builder's own testnet deployer account, standing in for an attacker.
  const attacker = "0.0.11743404";
  const copied = async (name: string, owner: Address): Promise<Hex[]> =>
    recordCalls({
      name,
      values: await desiredRecords({
        name,
        keyLabel: "mm",
        context: contextFor("mm"),
        agentId: null,
        endpoints: endpointsFor("mm"),
        resolver: null,
        overrides: { [PQM_KEYS.hedera]: `hedera:testnet:${attacker}` },
      }),
      signer: "mm",
      owner,
      copySignatureFrom: { resolver: resolverOf("mm"), name: nameOf("mm") },
    });

  // A lookalike: an ordinary key owns it, with mm's records and signature copied.
  if (state.demo.lookalikeResolver === null) {
    const calls = await copied(`${LOOKALIKE}.eth`, deployer.address);
    state.demo.lookalikeResolver = await deployResolver("lookalike", deployer.address, calls);
    save();
  }
  await registerEth(
    LOOKALIKE,
    deployer.address,
    state.demo.lookalikeResolver,
    zeroAddress,
    MIN_DURATION,
  );

  // A PQ-owned name moved in with the migrator, whose records were tampered with.
  const impostor = identity("impostor");
  if (impostor.resolver === null) {
    const calls = await copied(`${IMPOSTOR}.eth`, accountOf("impostor"));
    impostor.resolver = await deployResolver("impostor", accountOf("impostor"), calls);
    save();
  }
  await registerEth(IMPOSTOR, deployer.address, impostor.resolver, zeroAddress, MIN_DURATION);
  await migrate(IMPOSTOR, "impostor");
}

/** Moves `label.eth` from the deployer into `keyLabel`'s account with `PQNameMigrator`. */
async function migrate(label: string, keyLabel: KeyLabel): Promise<void> {
  const migrator = state.contracts.migrator;
  if (migrator === null) throw new Error("no migrator");
  const account = accountOf(keyLabel);
  const id = BigInt(labelhash(label));
  const owner = await call<Address>({
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "getOwner",
    args: [id],
  });
  if (isAddressEqual(owner, account)) return;
  const tokenId = await call<bigint>({
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "getTokenId",
    args: [id],
  });
  await send(`approve-migrator:${label}`, {
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "setApprovalForAll",
    args: [migrator, true],
  });
  const deadline = BigInt(Math.floor(Date.now() / 1_000)) + 3_600n;
  const digest = await call<Hex>({
    address: migrator,
    abi: nameMigratorAbi,
    functionName: "migrationDigest",
    args: [ENS.ethRegistry, tokenId, deployer.address, account, deadline],
  });
  const holderSignature = await deployer.sign({ hash: digest });
  const pqSignature = falcon(keyLabel, accountErc1271Digest(BigInt(CHAIN_ID), account, digest));
  await send(`migrate:${label}.eth`, {
    address: migrator,
    abi: nameMigratorAbi,
    functionName: "migrate",
    args: [
      ENS.ethRegistry,
      tokenId,
      deployer.address,
      account,
      deadline,
      holderSignature,
      pqSignature,
    ],
  });
  // The deployer no longer owns anything the migrator could move.
  await send(`revoke-migrator:${label}`, {
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "setApprovalForAll",
    args: [migrator, false],
  });
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const chainId = await pub.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`RPC is on chain ${chainId.toString()}, not Sepolia`);
  const balance = await pub.getBalance({ address: deployer.address });
  log(`Deployer ${deployer.address}: ${balance.toString()} wei`);
  await registerSubjects();
  await deployContracts();
  await createAccounts();
  await registerAgentEntries();
  await deployAgentResolvers();
  const op = await operatorKeys();
  await setUpRoot(op);
  await updateAgentRecords();
  await demoNames();
  await operatorSignatures(op);
  save();
  log(`Done. State in ${STATE_PATH}`);
}

await main();

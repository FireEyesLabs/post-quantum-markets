/**
 * Generates the shared test vectors consumed by the Foundry tests in `contracts/test/` and by
 * `test/vectors.test.ts`. Run with `pnpm vectors`.
 *
 * All keys are derived from public, fixed labels. They are TEST KEYS ONLY and must never hold
 * value. Falcon and ML-DSA signing is randomized, so regenerating changes the signatures but not
 * the keys; both test suites accept any valid regeneration.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { shake256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes, keccak256, toBytes, toHex, type Address, type Hex } from "viem";

import {
  accountErc1271Digest,
  accountExecuteAction,
  authorizationDigest,
  cancelRecoveryAction,
  falconKeyCodeHash,
  falconKeyEncoding,
  falconKeyHash,
  falconKeygen,
  falconSign,
  falconZknoxSignature,
  mlDsaKeyCodeHash,
  mlDsaKeygen,
  mlDsaSign,
  mlDsaZknoxExpandedKey,
  recoverAction,
  registerAction,
  rotateKeyAction,
  subjectId as computeSubjectId,
  treasuryAssociateAction,
  treasuryReleaseAction,
  treasurySetOperatingAccountAction,
  treasurySetPayoutCapAction,
  type AccountCall,
  type FalconKeyPair,
  type MlDsaKeyPair,
} from "../src/index.js";

const OUTPUT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/test/vectors/pq-vectors.json",
);

/** Fixed environment the vectors are bound to (mirrors `contracts/test/utils/VectorFixture.sol`). */
const ENV = {
  chainId: 296n, // Hedera testnet
  authorizer: "0x1000000000000000000000000000000000000001",
  treasury: "0x1000000000000000000000000000000000000002",
  token: "0x1000000000000000000000000000000000000003",
  operatingAccount: "0x2000000000000000000000000000000000000001",
  newOperatingAccount: "0x2000000000000000000000000000000000000002",
  account: "0x3000000000000000000000000000000000000001",
} as const satisfies Record<string, Address | bigint>;

const NATIVE: Address = "0x0000000000000000000000000000000000000000";
const RELEASE_NATIVE_AMOUNT = 5n * 10n ** 8n; // 5 HBAR in tinybars
const RELEASE_TOKEN_AMOUNT = 25n * 10n ** 6n; // 25 USDC (6 decimals)
const RAISED_NATIVE_CAP = 100n * 10n ** 8n; // 100 HBAR per period
const LOWERED_NATIVE_CAP = 1n * 10n ** 8n; // 1 HBAR per period

const testSeed = (label: string, bytes: number): Uint8Array =>
  shake256(toBytes(`pqm test vector seed: ${label}`), { dkLen: bytes });

const falconKeys: FalconKeyPair[] = [0, 1, 2].map((i) => falconKeygen(testSeed(`falcon ${i}`, 48)));
const mlDsaKeys: MlDsaKeyPair[] = [0, 1].map((i) => mlDsaKeygen(testSeed(`mldsa ${i}`, 32)));

const key = <T>(list: T[], i: number): T => {
  const k = list[i];
  if (k === undefined) throw new Error(`missing test key ${i}`);
  return k;
};
const falcon = (i: number): FalconKeyPair => key(falconKeys, i);
const mlDsa = (i: number): MlDsaKeyPair => key(mlDsaKeys, i);

const backupCodeHash0 = mlDsaKeyCodeHash(mlDsa(0).publicKey);
const subjectId = computeSubjectId(falconKeyHash(falcon(0).publicKey), backupCodeHash0);

interface Step {
  readonly consumer: Address;
  readonly actionHash: Hex;
  readonly nonce: string;
  readonly digest: Hex;
  readonly signature: Hex;
}

function falconStep(signer: number, consumer: Address, actionHash: Hex, nonce: bigint): Step {
  const digest = authorizationDigest({
    chainId: ENV.chainId,
    authorizer: ENV.authorizer,
    consumer,
    subjectId,
    actionHash,
    nonce,
  });
  const signature = falconZknoxSignature(falconSign(hexToBytes(digest), falcon(signer).secretKey));
  return { consumer, actionHash, nonce: nonce.toString(), digest, signature };
}

function mlDsaStep(signer: number, actionHash: Hex, recoveryNonce: bigint): Step {
  const digest = authorizationDigest({
    chainId: ENV.chainId,
    authorizer: ENV.authorizer,
    consumer: ENV.authorizer,
    subjectId,
    actionHash,
    nonce: recoveryNonce,
  });
  const signature = bytesToHex(mlDsaSign(hexToBytes(digest), mlDsa(signer).secretKey));
  return {
    consumer: ENV.authorizer,
    actionHash,
    nonce: recoveryNonce.toString(),
    digest,
    signature,
  };
}

const newFalconKeyHash = falconKeyHash(falcon(2).publicKey);
const newBackupCodeHash = mlDsaKeyCodeHash(mlDsa(1).publicKey);
const recover = recoverAction(newFalconKeyHash, newBackupCodeHash);

// The lifecycle, in nonce order. Primary-key nonces: 0 register, 1-2 releases (key 0),
// 3 rotate to key 1, 4 release (key 1), 5 cancel recovery (key 1), 6+ after recovery (key 2):
// 6 release, 7 schedule operating-account change, 8 associate token, 9 raise cap, 10 lower cap.
// Alternative branches reuse a nonce: `releaseDuringRecovery` (5) and `releaseAfterCancel` (6)
// branch off before recovery, and the three operating-account steps at nonce 8 branch off after 7.
const steps = {
  register: falconStep(
    0,
    ENV.authorizer,
    registerAction(falconKeyHash(falcon(0).publicKey), backupCodeHash0),
    0n,
  ),
  releaseNative: falconStep(
    0,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    1n,
  ),
  releaseToken: falconStep(
    0,
    ENV.treasury,
    treasuryReleaseAction(ENV.token, RELEASE_TOKEN_AMOUNT, ENV.operatingAccount),
    2n,
  ),
  rotateKey: falconStep(0, ENV.authorizer, rotateKeyAction(falconKeyHash(falcon(1).publicKey)), 3n),
  releaseAfterRotate: falconStep(
    1,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    4n,
  ),
  initiateRecovery: mlDsaStep(0, recover, 0n),
  cancelRecovery: falconStep(1, ENV.authorizer, cancelRecoveryAction(0n), 5n),
  reinitiateRecovery: mlDsaStep(0, recover, 1n),
  releaseAfterRecovery: falconStep(
    2,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    6n,
  ),
  setOperatingAccount: falconStep(
    2,
    ENV.treasury,
    treasurySetOperatingAccountAction(ENV.newOperatingAccount),
    7n,
  ),
  associateToken: falconStep(2, ENV.treasury, treasuryAssociateAction(ENV.token), 8n),
  releaseDuringRecovery: falconStep(
    1,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    5n,
  ),
  releaseAfterCancel: falconStep(
    1,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    6n,
  ),
  releaseToOldAccountDuringDelay: falconStep(
    2,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.operatingAccount),
    8n,
  ),
  releaseToNewAccountAfterDelay: falconStep(
    2,
    ENV.treasury,
    treasuryReleaseAction(NATIVE, RELEASE_NATIVE_AMOUNT, ENV.newOperatingAccount),
    8n,
  ),
  cancelOperatingAccountChange: falconStep(
    2,
    ENV.treasury,
    treasurySetOperatingAccountAction(ENV.operatingAccount),
    8n,
  ),
  raisePayoutCap: falconStep(
    2,
    ENV.treasury,
    treasurySetPayoutCapAction(NATIVE, RAISED_NATIVE_CAP),
    9n,
  ),
  lowerPayoutCap: falconStep(
    2,
    ENV.treasury,
    treasurySetPayoutCapAction(NATIVE, LOWERED_NATIVE_CAP),
    10n,
  ),
};

/** A `PQAccount` batch and an ERC-1271 signature, signed by the subject's first key. */
const ACCOUNT_CALLS: AccountCall[] = [
  { target: ENV.operatingAccount, value: 0n, data: "0xdeadbeef" },
  { target: ENV.newOperatingAccount, value: 1n, data: "0x" },
];
const ERC1271_HASH = keccak256(toHex("pqm test vector: erc1271 message"));
const erc1271Digest = accountErc1271Digest(ENV.chainId, ENV.account, ERC1271_HASH);
const account = {
  calls: ACCOUNT_CALLS.map((c) => ({ ...c, value: c.value.toString() })),
  execute: falconStep(0, ENV.account, accountExecuteAction(ACCOUNT_CALLS), 1n),
  erc1271: {
    hash: ERC1271_HASH,
    digest: erc1271Digest,
    signature: falconZknoxSignature(falconSign(hexToBytes(erc1271Digest), falcon(0).secretKey)),
  },
};

const vectors = {
  description:
    "Shared Post-Quantum Markets test vectors. TEST KEYS ONLY: derived from public labels, never fund them.",
  environment: { ...ENV, chainId: ENV.chainId.toString() },
  amounts: {
    releaseNative: RELEASE_NATIVE_AMOUNT.toString(),
    releaseToken: RELEASE_TOKEN_AMOUNT.toString(),
    raisedNativeCap: RAISED_NATIVE_CAP.toString(),
    loweredNativeCap: LOWERED_NATIVE_CAP.toString(),
  },
  falcon: falconKeys.map((k) => ({
    publicKey: bytesToHex(k.publicKey),
    keyEncoding: falconKeyEncoding(k.publicKey),
    keyHash: falconKeyHash(k.publicKey),
    keyCodeHash: falconKeyCodeHash(k.publicKey),
  })),
  mldsa: mlDsaKeys.map((k) => ({
    publicKey: bytesToHex(k.publicKey),
    expandedKey: mlDsaZknoxExpandedKey(k.publicKey),
    codeHash: mlDsaKeyCodeHash(k.publicKey),
  })),
  subjectId,
  recovery: { newFalconKeyHash, newBackupCodeHash },
  steps,
  account,
};

writeFileSync(OUTPUT, `${JSON.stringify(vectors, null, 2)}\n`);
console.log(`wrote ${OUTPUT}`);

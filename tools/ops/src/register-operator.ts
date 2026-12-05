/**
 * Registers the operator's keys with `PQAuthorizer` on Hedera testnet from the registration file
 * saved by the offline signing tool. Every field is recomputed from the public keys, and the call
 * is simulated on the mirror node (which runs the Falcon verifier) before it is sent.
 *
 * Usage: pnpm --filter @pqm/ops exec tsx src/register-operator.ts <pqm-registration-testnet.json> [--dry-run]
 * With `--dry-run` it stops after the simulation and sends nothing.
 */
import { readFileSync } from "node:fs";

import { authorizerAbi, createRelayClients, MirrorClient } from "@pqm/hedera";
import {
  authorizationDigest,
  falconKeyEncoding,
  falconKeyHash,
  mlDsaKeyCodeHash,
  registerAction,
  subjectId as computeSubjectId,
} from "@pqm/pq";
import { encodeFunctionData, hexToBytes, type Hex } from "viem";

import { loadConfig, loadDeployer, log, updateConfig } from "./common.js";

interface Bundle {
  format: string;
  network: string;
  chainId: number;
  authorizer: Hex;
  subjectId: Hex;
  falconPublicKey: Hex;
  falconKeyEncoding: Hex;
  falconKeyHash: Hex;
  backupPublicKey: Hex;
  backupKeyCodeHash: Hex;
  signature: Hex;
  digest: Hex;
}

const [path, flag] = process.argv.slice(2);
const dryRun = flag === "--dry-run";
if (path === undefined) throw new Error("usage: register-operator.ts <registration file>");
const bundle = JSON.parse(readFileSync(path, "utf8")) as Bundle;
const config = loadConfig();
const authorizer = config.contracts.authorizer;
if (authorizer === null) throw new Error("no PQAuthorizer in the testnet configuration");

const check = (ok: boolean, what: string): void => {
  if (!ok) throw new Error(`registration file rejected: ${what}`);
};
check(bundle.format === "pqm.registration.v1", "unknown format");
check(
  bundle.network === config.network && bundle.chainId === config.hedera.chainId,
  "wrong network",
);
check(bundle.authorizer.toLowerCase() === authorizer.toLowerCase(), "wrong PQAuthorizer");
const falconPk = hexToBytes(bundle.falconPublicKey);
check(
  falconKeyEncoding(falconPk) === bundle.falconKeyEncoding,
  "Falcon key encoding does not match the public key",
);
check(
  falconKeyHash(falconPk) === bundle.falconKeyHash,
  "Falcon key hash does not match the public key",
);
check(
  mlDsaKeyCodeHash(hexToBytes(bundle.backupPublicKey)) === bundle.backupKeyCodeHash,
  "backup commitment mismatch",
);
const subjectId = computeSubjectId(bundle.falconKeyHash, bundle.backupKeyCodeHash);
check(subjectId === bundle.subjectId, "subject ID mismatch");
check(
  authorizationDigest({
    chainId: BigInt(config.hedera.chainId),
    authorizer,
    consumer: authorizer,
    subjectId,
    actionHash: registerAction(bundle.falconKeyHash, bundle.backupKeyCodeHash),
    nonce: 0n,
  }) === bundle.digest,
  "digest mismatch",
);
log(`operator subject ${subjectId}`);
log(`primary key fingerprint ${bundle.falconKeyHash} (compare with the signing tool)`);

const data = encodeFunctionData({
  abi: authorizerAbi,
  functionName: "register",
  args: [bundle.falconKeyEncoding, bundle.backupKeyCodeHash, bundle.signature],
});
const deployer = loadDeployer();
const mirror = new MirrorClient(config.hedera.mirrorNodeUrl);
await mirror.call(authorizer, data, deployer.account.address, 6_000_000);
log("simulation passed: the proof of possession verifies on Hedera's EVM");
if (dryRun) process.exit(0);

const { walletClient, publicClient } = createRelayClients(config, deployer.account);
const hash = await walletClient.sendTransaction({
  account: deployer.account,
  chain: walletClient.chain,
  to: authorizer,
  data,
  gas: 5_500_000n,
});
const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
if (receipt.status !== "success") throw new Error(`register reverted: ${hash}`);
log(`registered in ${hash} (gas used ${receipt.gasUsed.toString()})`);
updateConfig((raw) => {
  raw.operator = { subjectId };
});
log("configuration updated with the operator subject");

/**
 * Creates the agent's Hedera testnet account (ECDSA, with its EVM address as alias), its two HCS
 * topics and its HCS checkpoint key. Paid by the testnet deployer.
 *
 * Secrets go to `apps/agent/.dev.vars` (git-ignored, mode 600); public values go to the network
 * configuration. Safe to re-run: existing keys and accounts are reused.
 *
 * Usage: pnpm --filter @pqm/ops exec tsx src/create-agent.ts <initial HBAR>
 */
import { randomBytes } from "node:crypto";

import {
  AccountCreateTransaction,
  Client,
  Hbar,
  PrivateKey,
  TopicCreateTransaction,
} from "@hiero-ledger/sdk";
import { mlDsaKeygen } from "@pqm/pq";
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  accountIdOf,
  AGENT_DEV_VARS,
  loadConfig,
  loadDeployer,
  log,
  readEnvFile,
  updateConfig,
  writeEnvFile,
} from "./common.js";

const initialHbar = Number(process.argv[2] ?? "60");
const config = loadConfig();
if (config.network !== "testnet") throw new Error("this script only runs on testnet");

const secrets = readEnvFile(AGENT_DEV_VARS);
secrets.AGENT_PRIVATE_KEY ??= `0x${PrivateKey.generateECDSA().toStringRaw()}`;
secrets.CHECKPOINT_SEED ??= `0x${randomBytes(32).toString("hex")}`;
secrets.ADMIN_TOKEN ??= randomBytes(32).toString("hex");
writeEnvFile(AGENT_DEV_VARS, secrets);

const agentPrivateKey = secrets.AGENT_PRIVATE_KEY as Hex;
const agentKey = PrivateKey.fromStringECDSA(agentPrivateKey.slice(2));
const agentAddress = privateKeyToAccount(agentPrivateKey).address;
const checkpointPublicKey = bytesToHex(
  mlDsaKeygen(hexToBytes(secrets.CHECKPOINT_SEED as Hex)).publicKey,
);

const deployer = loadDeployer();
const deployerId = await accountIdOf(config, deployer.account.address);
const payer = Client.forTestnet().setOperator(
  deployerId,
  PrivateKey.fromStringECDSA(deployer.privateKey.slice(2)),
);
log(`deployer ${deployerId} (${deployer.account.address})`);

let agentId = config.agent.accountId;
if (agentId === null) {
  const receipt = await (
    await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(agentKey.publicKey)
      .setInitialBalance(new Hbar(initialHbar))
      .setAccountMemo("Post-Quantum Markets agent (testnet)")
      .execute(payer)
  ).getReceipt(payer);
  agentId = receipt.accountId?.toString() ?? null;
  if (agentId === null) throw new Error("account creation returned no account ID");
  log(`created agent account ${agentId} with ${initialHbar.toString()} HBAR`);
}

const agent = Client.forTestnet().setOperator(agentId, agentKey);
const topics: Record<string, string> = {};
for (const role of ["ledger", "decisions"] as const) {
  const existing = config.topics[role];
  if (existing !== null) {
    topics[role] = existing;
    continue;
  }
  const receipt = await (
    await new TopicCreateTransaction()
      .setSubmitKey(agentKey.publicKey)
      .setTopicMemo(`pqm ${role} (testnet)`)
      .execute(agent)
  ).getReceipt(agent);
  const topicId = receipt.topicId?.toString();
  if (topicId === undefined) throw new Error(`topic creation for ${role} returned no topic ID`);
  topics[role] = topicId;
  log(`created ${role} topic ${topicId}`);
}

updateConfig((raw) => {
  raw.agent = { accountId: agentId, evmAddress: agentAddress, checkpointPublicKey };
  raw.topics = topics;
});
log(`agent ${agentId} (${agentAddress}); topics ${JSON.stringify(topics)}; config updated`);
payer.close();
agent.close();

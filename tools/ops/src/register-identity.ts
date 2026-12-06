/**
 * Gives the agent its public identity (brief §5.5):
 * - an HCS-14 universal agent ID (UAID), derived from the agent's Hedera account;
 * - an HCS-11 AI-agent profile, stored as an HCS-1 file on a topic the agent creates; and
 * - the account memo `hcs-11:hcs://1/<topic>`, which links the account to the profile.
 *
 * The profile is written directly over HCS with the agent's key, without a third-party
 * inscription service (D-38). Paid by the agent account. The profile is then read back through
 * the standards SDK, which resolves it the way other HCS-11 readers do.
 *
 * Rerunning it publishes a new profile file and points the account memo at it (HCS-1 files are
 * immutable), for example after `agent.publicUrl` changes.
 *
 * Usage: pnpm --filter @pqm/ops exec tsx src/register-identity.ts
 */
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";

import {
  AIAgentCapability,
  AIAgentType,
  createUaid,
  HCS11Client,
  ProfileType,
  type AIAgentProfile,
} from "@hashgraphonline/standards-sdk";
import {
  AccountUpdateTransaction,
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk";

import { AGENT_DEV_VARS, loadConfig, log, readEnvFile } from "./common.js";

/** HCS messages are at most 1024 bytes; this leaves room for the `{"o":n,"c":"..."}` wrapper. */
const CHUNK_CHARS = 960;

const config = loadConfig();
if (config.network !== "testnet") throw new Error("this script only runs on testnet");
const accountId = config.agent.accountId;
if (accountId === null) throw new Error("create the agent account first");
const privateKey = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY;
if (privateKey === undefined) throw new Error("apps/agent/.dev.vars has no AGENT_PRIVATE_KEY");
const agentKey = PrivateKey.fromStringECDSA(privateKey.slice(2));

const capabilities = [AIAgentCapability.MARKET_INTELLIGENCE, AIAgentCapability.WORKFLOW_AUTOMATION];
const uaid = await createUaid({
  registry: "hol",
  name: "Post-Quantum Markets agent",
  version: "0.1.0",
  protocol: "hcs-10",
  nativeId: `hedera:${config.network}:${accountId}`,
  skills: capabilities,
});
log(`HCS-14 UAID ${uaid}`);

const profile: AIAgentProfile = {
  version: "1.0",
  type: ProfileType.AI_AGENT,
  display_name: "Post-Quantum Markets agent",
  alias: "pqm-agent",
  bio: "Self-funding market-making agent on Hedera. Treasury releases need the operator's post-quantum (Falcon-512) signature.",
  uaid,
  base_account: accountId,
  properties: {
    ledgerTopicId: config.topics.ledger,
    decisionsTopicId: config.topics.decisions,
    checkpointPublicKey: config.agent.checkpointPublicKey,
    checkpointScheme: "ML-DSA-44",
    treasury: config.contracts.treasury,
    authorizer: config.contracts.authorizer,
    // Endpoints derive from the one configured hostname (D-46).
    ...(config.agent.publicUrl === null
      ? {}
      : {
          website: `${config.agent.publicUrl}/ens?name=mm.pqmarkets.eth`,
          x402Signal: `${config.agent.publicUrl}/signal/HBAR-USDC`,
          x402SignalInfo: `${config.agent.publicUrl}/signal`,
        }),
    ensName: "mm.pqmarkets.eth",
  },
  aiAgent: { type: AIAgentType.AUTONOMOUS, capabilities, model: "rule-based" },
};

// HCS-1: memo `<sha256 of the uncompressed file, hex>:zstd:base64`; content is
// `data:<mime>;base64,` followed by the base64 of the zstd-compressed file, split into ordered chunks.
const file = Buffer.from(JSON.stringify(profile), "utf8");
const memo = `${createHash("sha256").update(file).digest("hex")}:zstd:base64`;
const content = `data:application/json;base64,${zstdCompressSync(file).toString("base64")}`;
const chunks: string[] = [];
for (let i = 0; i < content.length; i += CHUNK_CHARS)
  chunks.push(content.slice(i, i + CHUNK_CHARS));

const client = Client.forTestnet().setOperator(accountId, agentKey);
try {
  // HCS-1 requires a submit key and forbids an admin key, so the file can never be changed.
  const created = await (
    await new TopicCreateTransaction()
      .setTopicMemo(memo)
      .setSubmitKey(agentKey.publicKey)
      .execute(client)
  ).getReceipt(client);
  const topicId = created.topicId?.toString();
  if (topicId === undefined) throw new Error("topic creation returned no topic ID");
  log(`HCS-1 profile topic ${topicId} (memo ${memo})`);

  for (const [o, c] of chunks.entries()) {
    const message = JSON.stringify({ o, c });
    if (Buffer.byteLength(message) > 1024) throw new Error("chunk does not fit in one HCS message");
    const receipt = await (
      await new TopicMessageSubmitTransaction()
        .setTopicId(topicId)
        .setMessage(message)
        .execute(client)
    ).getReceipt(client);
    log(`chunk ${o.toString()} of ${chunks.length.toString()}: ${receipt.status.toString()}`);
  }

  const accountMemo = `hcs-11:hcs://1/${topicId}`;
  const updated = await (
    await (
      await new AccountUpdateTransaction()
        .setAccountId(accountId)
        .setAccountMemo(accountMemo)
        .freezeWith(client)
        .sign(agentKey)
    ).execute(client)
  ).getReceipt(client);
  log(`account memo set to ${accountMemo}: ${updated.status.toString()}`);
} finally {
  client.close();
}

// Read back through the standards SDK. The mirror node can take a few seconds to catch up.
const reader = new HCS11Client({
  network: "testnet",
  auth: { operatorId: accountId },
  silent: true,
});
for (let attempt = 1; attempt <= 10; attempt++) {
  await new Promise((r) => setTimeout(r, 6000));
  const fetched = await reader.fetchProfileByAccountId(accountId, "testnet");
  if (fetched.success && fetched.profile !== undefined) {
    const ok =
      fetched.profile.uaid === uaid && fetched.profile.display_name === profile.display_name;
    log(
      `read back through the standards SDK: ${ok ? "matches" : "DIFFERS"} (attempt ${attempt.toString()})`,
    );
    process.exit(ok ? 0 : 1);
  }
  log(`read back attempt ${attempt.toString()}: ${fetched.error ?? "not yet"}`);
}
process.exit(1);

/**
 * Gives the agent its public identity (brief §5.5):
 * - an HCS-14 universal agent ID (UAID), derived from the agent's Hedera account, and
 * - an HCS-11 AI-agent profile inscribed on HCS and linked from the account memo.
 * Paid by the agent account. Usage: pnpm --filter @pqm/ops exec tsx src/register-identity.ts
 */
import {
  AIAgentCapability,
  AIAgentType,
  createUaid,
  HCS11Client,
  ProfileType,
  type AIAgentProfile,
} from "@hashgraphonline/standards-sdk";

import { AGENT_DEV_VARS, loadConfig, log, readEnvFile } from "./common.js";

const config = loadConfig();
const accountId = config.agent.accountId;
if (accountId === null) throw new Error("create the agent account first");
const privateKey = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY;
if (privateKey === undefined) throw new Error("apps/agent/.dev.vars has no AGENT_PRIVATE_KEY");

const uaid = await createUaid({
  registry: "hol",
  name: "Post-Quantum Markets agent",
  version: "0.1.0",
  protocol: "hcs-10",
  nativeId: `hedera:${config.network}:${accountId}`,
  skills: [AIAgentCapability.MARKET_INTELLIGENCE, AIAgentCapability.WORKFLOW_AUTOMATION],
});
log(`HCS-14 UAID ${uaid}`);

const profile: AIAgentProfile = {
  version: "1.0",
  type: ProfileType.AI_AGENT,
  display_name: "Post-Quantum Markets agent",
  alias: "pqm-agent",
  bio: "Self-funding market-making agent on Hedera. Treasury releases need the operator's post-quantum (Falcon-512) signature.",
  uaid,
  properties: {
    ledgerTopicId: config.topics.ledger,
    decisionsTopicId: config.topics.decisions,
    checkpointPublicKey: config.agent.checkpointPublicKey,
    checkpointScheme: "ML-DSA-44",
    treasury: config.contracts.treasury,
    authorizer: config.contracts.authorizer,
  },
  aiAgent: {
    type: AIAgentType.AUTONOMOUS,
    capabilities: [AIAgentCapability.MARKET_INTELLIGENCE, AIAgentCapability.WORKFLOW_AUTOMATION],
    model: "rule-based",
  },
};

const client = new HCS11Client({
  network: config.network === "mainnet" ? "mainnet" : "testnet",
  auth: { operatorId: accountId, privateKey },
  keyType: "ecdsa",
  silent: true,
});
const result = await client.createAndInscribeProfile(profile, true);
if (!result.success)
  throw new Error(`profile inscription failed: ${result.error ?? "unknown error"}`);
log(`HCS-11 profile topic ${result.profileTopicId} (transaction ${result.transactionId})`);

/**
 * Rebuilds the agent's HCS topics from the mirror node and checks every link and checkpoint
 * signature. This is the independent check anyone can run (brief §5.6).
 * Usage: pnpm --filter @pqm/ops exec tsx src/verify-ledgers.ts
 */
import { MirrorClient } from "@pqm/hedera";
import { verifyChain } from "@pqm/shared";
import { hexToBytes, type Hex } from "viem";

import { loadConfig, log } from "./common.js";

const config = loadConfig();
const publicKey = config.agent.checkpointPublicKey;
if (publicKey === null) throw new Error("no checkpoint key in the configuration");
const mirror = new MirrorClient(config.hedera.mirrorNodeUrl);
let failed = false;
for (const role of ["ledger", "decisions"] as const) {
  const topicId = config.topics[role];
  if (topicId === null) continue;
  const messages = await mirror.getTopicMessages(topicId);
  const result = verifyChain(
    messages,
    { network: config.network, topicId },
    hexToBytes(publicKey as Hex),
  );
  const checkpoints = result.entries.filter((e) => e.kind === "checkpoint").length;
  log(
    `${role} ${topicId}: ${result.entries.length.toString()} entries, ${checkpoints.toString()} checkpoints, ` +
      `${result.entriesCoveredByCheckpoint.toString()} covered by a checkpoint, ${result.ok ? "VALID" : "INVALID"}`,
  );
  for (const entry of result.entries)
    log(`  #${entry.seq.toString()} ${entry.kind} ${JSON.stringify(entry.data).slice(0, 100)}`);
  for (const error of result.errors) log(`  error: ${error}`);
  failed ||= !result.ok;
}
process.exit(failed ? 1 : 0);

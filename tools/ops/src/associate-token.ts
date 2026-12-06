/**
 * Associates the agent account with a Hedera token so it can receive it (for example testnet USDC).
 * Usage: pnpm --filter @pqm/ops exec tsx src/associate-token.ts <token entity ID>
 */
import { Client, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";

import { AGENT_DEV_VARS, loadConfig, log, readEnvFile } from "./common.js";

const tokenId = process.argv[2];
if (tokenId === undefined) throw new Error("usage: associate-token.ts <token entity ID>");
const config = loadConfig();
if (config.network !== "testnet") throw new Error("this script only runs on testnet");
const accountId = config.agent.accountId;
const privateKey = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY;
if (accountId === null || privateKey === undefined) throw new Error("agent account not configured");
const key = PrivateKey.fromStringECDSA(privateKey.slice(2));
const client = Client.forTestnet().setOperator(accountId, key);
try {
  const tx = await new TokenAssociateTransaction()
    .setAccountId(accountId)
    .setTokenIds([tokenId])
    .freezeWith(client)
    .sign(key);
  const receipt = await (await tx.execute(client)).getReceipt(client);
  log(`associated ${accountId} with ${tokenId}: ${receipt.status.toString()}`);
} finally {
  client.close();
}

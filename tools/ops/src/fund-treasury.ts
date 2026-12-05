/**
 * Sends HBAR from the testnet deployer to `PQTreasury`.
 * Usage: pnpm --filter @pqm/ops exec tsx src/fund-treasury.ts <HBAR>
 */
import { createRelayClients } from "@pqm/hedera";
import { parseEther } from "viem";

import { loadConfig, loadDeployer, log } from "./common.js";

const hbar = process.argv[2] ?? "20";
const config = loadConfig();
const treasury = config.contracts.treasury;
if (treasury === null) throw new Error("no PQTreasury in the testnet configuration");
const deployer = loadDeployer();
const { walletClient, publicClient } = createRelayClients(config, deployer.account);
// The relay takes values in weibars (18 decimals) and converts them to tinybars.
const hash = await walletClient.sendTransaction({
  account: deployer.account,
  chain: walletClient.chain,
  to: treasury,
  value: parseEther(hbar),
});
const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
log(`sent ${hbar} HBAR to ${treasury}: ${receipt.status} (${hash})`);

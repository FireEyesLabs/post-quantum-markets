/**
 * Buys the agent's x402 signal from the testnet deployer account, end to end through the
 * facilitator, the way any client would. The deployer is a builder account, so the sale is
 * recorded as a test and excluded from counterparty revenue.
 *
 *   buy-signal.ts <worker-url> [hbar|usdc]
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { PaidClient } from "@pqm/data";

import { accountIdOf, loadConfig, loadDeployer, log } from "./common.js";

const [base, asset = "hbar"] = process.argv.slice(2);
if (base === undefined) throw new Error("usage: buy-signal.ts <worker-url> [hbar|usdc]");
const config = loadConfig();
if (config.network !== "testnet") throw new Error("this script only runs on testnet");
const deployer = loadDeployer();
const accountId = await accountIdOf(config, deployer.account.address);
const usdc = config.tokens.find((t) => t.symbol === "USDC")?.entityId;
if (usdc == null) throw new Error("USDC not configured");
const client = new PaidClient({
  accountId,
  privateKey: PrivateKey.fromStringECDSA(deployer.privateKey),
  network: config.brain.paid.network,
  caps: {
    usdc: { token: usdc, maxAtomic: BigInt(config.signal.priceUsdcAtomic) },
    maxTinybar: BigInt(config.signal.priceTinybar),
  },
});
const { response, payment } = await client.fetch(
  `${base.replace(/\/$/, "")}/signal/HBAR-USDC`,
  {},
  [asset === "usdc" ? "usdc" : "hbar"],
);
log(`HTTP ${String(response.status)} as ${accountId}`);
log(JSON.stringify(payment, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
log(JSON.stringify(await response.json(), null, 2));

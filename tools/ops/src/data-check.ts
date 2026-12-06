/**
 * Live check of the Brain's inputs on testnet.
 *
 *   data-check.ts            Free tier: Chainlink HBAR/USD and USDC/USD, the pool price, the RSS
 *                            headlines and the news score. Spends nothing.
 *   data-check.ts --buy      Also asks the configured x402 model for a mode opinion, paid from the
 *                            agent's account within the configured price caps.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { askModel, crossPrice, fetchHeadlines, PaidClient, readFeed } from "@pqm/data";
import { MirrorClient, readPool } from "@pqm/hedera";
import { newsShock, tickToPrice } from "@pqm/strategy";

import { AGENT_DEV_VARS, loadConfig, log, readEnvFile } from "./common.js";

const config = loadConfig();
if (config.network !== "testnet") throw new Error("this script only runs on testnet");
const mirror = new MirrorClient(config.hedera.mirrorNodeUrl);
const now = Math.floor(Date.now() / 1_000);

const [hbar, usdc] = await Promise.all([
  readFeed(mirror, config.brain.chainlink.hbarUsd),
  readFeed(mirror, config.brain.chainlink.usdcUsd),
]);
const reference = crossPrice(hbar, usdc);
log(`Chainlink HBAR/USD ${hbar.price.toFixed(6)} (${String(now - hbar.updatedAt)} s old)`);
log(`Chainlink USDC/USD ${usdc.price.toFixed(6)} (${String(now - usdc.updatedAt)} s old)`);

const venue = config.saucerswapV2;
if (venue === null) throw new Error("saucerswapV2 not configured");
const pool = await readPool(mirror, venue.pool);
const poolPrice = tickToPrice(pool.tick, 8, 6);
const deviation = Math.abs(poolPrice - reference.price) / reference.price;
log(
  `Pool tick ${String(pool.tick)}: ${poolPrice.toFixed(6)} USDC per HBAR, ${(deviation * 100).toFixed(2)}% from Chainlink`,
);

const news = await fetchHeadlines((i, n) => fetch(i, n), now, config.brain.feeds);
log(`Headlines: ${String(news.headlines.length)}; failures: ${JSON.stringify(news.failures)}`);
for (const h of news.headlines.slice(0, 5)) log(`  ${h.source}: ${h.title}`);
const shock = newsShock(news.headlines, now);
log(`News score ${shock.toFixed(3)}`);

if (process.argv.includes("--buy")) {
  const key = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY;
  const accountId = config.agent.accountId;
  if (key === undefined || accountId === null) throw new Error("agent not configured");
  const usdcToken = config.tokens.find((t) => t.symbol === "USDC")?.entityId;
  if (usdcToken === undefined || usdcToken === null) throw new Error("USDC not configured");
  const client = new PaidClient({
    accountId,
    privateKey: PrivateKey.fromStringECDSA(key),
    network: config.brain.paid.network,
    caps: {
      usdc: { token: usdcToken, maxAtomic: BigInt(config.brain.paid.usdcMaxAtomic) },
      maxTinybar: BigInt(config.brain.paid.hbarMaxTinybar),
    },
  });
  const summary = [
    `Pool price ${poolPrice.toFixed(6)} USDC/HBAR; Chainlink ${reference.price.toFixed(6)}.`,
    `News score ${shock.toFixed(2)}. Recent headlines:`,
    ...news.headlines.slice(0, 5).map((h) => `- ${h.title}`),
  ].join("\n");
  const result = await askModel(
    client,
    config.brain.paid.inference.endpoint,
    config.brain.paid.inference.smallModel,
    summary,
    ["hbar"],
  );
  log(JSON.stringify(result, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
}

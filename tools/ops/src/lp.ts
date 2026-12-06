/**
 * Range-manager operations on testnet, outside the Worker, using the same `RangeManager` code.
 *
 *   lp.ts status              Pool, position, balances and the decision the agent would take.
 *   lp.ts step [--simulate] [--stale-min-seconds N] [--max-distance-ticks N]
 *                             One real step as the agent. With --simulate, each transaction is
 *                             simulated by the mirror node and nothing is sent. The other flags
 *                             shorten the policy's wait and distance before a stale range is
 *                             replaced, for a testnet rebalance exercise on a pool too thin to
 *                             move far; every other rule is unchanged.
 *   lp.ts unwrap              Turns all of the agent's WHBAR back into HBAR (to wind down).
 *   lp.ts swap <hbar|usdc> <amount>
 *                             The testnet deployer swaps in the pool, standing in for outside
 *                             flow so a range can be crossed and rebalanced (D-39).
 */
import {
  buildApprove,
  buildSwap,
  createRelayClients,
  EMPTY_LP_MEMORY,
  MirrorClient,
  RangeManager,
  sendCall,
  simulate,
  type LpMemory,
  type Sender,
} from "@pqm/hedera";
import { entityIdToAddress, formatUnits } from "@pqm/shared";
import { tickToPrice } from "@pqm/strategy";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { AGENT_DEV_VARS, loadConfig, loadDeployer, log, readEnvFile, REPO } from "./common.js";

function flag(name: string): number | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : Number(process.argv[index + 1]);
}
const baseConfig = loadConfig();
const config = {
  ...baseConfig,
  lp: {
    ...baseConfig.lp,
    staleMinSeconds: flag("--stale-min-seconds") ?? baseConfig.lp.staleMinSeconds,
    maxDistanceTicks: flag("--max-distance-ticks") ?? baseConfig.lp.maxDistanceTicks,
  },
};
if (config.network !== "testnet") throw new Error("this script only runs on testnet");
const mirror = new MirrorClient(config.hedera.mirrorNodeUrl);
const venue = config.saucerswapV2;
if (venue === null) throw new Error("saucerswapV2 not configured");
// Memory between local steps, git-ignored; the Worker keeps its own in Durable Object storage.
const MEMORY_PATH = resolve(REPO, "tools/ops/.lp-memory.json");

function json(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2);
}

function agent(): { manager: (sender: Sender | null) => RangeManager; sender: Sender } {
  const key = readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY as Hex | undefined;
  const accountId = config.agent.accountId;
  if (key === undefined || accountId === null) throw new Error("agent not configured");
  const account = privateKeyToAccount(key);
  const clients = createRelayClients(config, account);
  return {
    manager: (sender) =>
      new RangeManager({
        config,
        mirror,
        sender,
        agentAddress: account.address,
        agentAccountId: accountId,
      }),
    sender: (call, gas) => sendCall(clients, mirror, call, gas),
  };
}

function simulatingSender(from: Hex): Sender {
  return async (call, { cap: gasCap, simulate: canSimulate }) => {
    if (!canSimulate) {
      log(
        `not simulable, would send ${call.to} value=${String(call.valueTinybars ?? 0n)} gas=${gasCap.toString()}`,
      );
      return {
        hash: "0x00",
        status: "success",
        gasUsed: 0n,
        gasLimit: gasCap,
        feeTinybars: null,
        logs: [],
      };
    }
    const result = await simulate(mirror, from, call, gasCap);
    const gas = await mirror.estimateGas(call.to, call.data, from, call.valueTinybars ?? 0n);
    log(
      `simulated ${call.to} value=${String(call.valueTinybars ?? 0n)} gas~${gas.toString()} ok (${result.slice(0, 18)}…)`,
    );
    return {
      hash: "0x00",
      status: "success",
      gasUsed: gas,
      gasLimit: gasCap,
      feeTinybars: null,
      logs: [],
    };
  };
}

function loadMemory(): LpMemory {
  return existsSync(MEMORY_PATH)
    ? (JSON.parse(readFileSync(MEMORY_PATH, "utf8")) as LpMemory)
    : EMPTY_LP_MEMORY;
}

const [command, ...args] = process.argv.slice(2);
const { manager, sender } = agent();

if (command === "status") {
  const snapshot = await manager(null).snapshot();
  const { pool } = snapshot;
  log(
    json({
      tick: pool.tick,
      priceUsdcPerHbar: tickToPrice(pool.tick, 8, 6).toFixed(5),
      poolLiquidity: pool.liquidity,
      tickSpacing: pool.tickSpacing,
      position: snapshot.position,
      agentHbar: formatUnits(snapshot.hbarTinybars, 8),
      agentUsdc: formatUnits(snapshot.otherToken, 6),
    }),
  );
  const dry = await manager(null).step(loadMemory(), new Date());
  log(`decision: ${json(dry.decision)}`);
} else if (command === "step") {
  const simulateOnly = args.includes("--simulate");
  const account = privateKeyToAccount(readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY as Hex);
  const result = await manager(simulateOnly ? simulatingSender(account.address) : sender).step(
    loadMemory(),
    new Date(),
  );
  log(`decision: ${json(result.decision)}`);
  log(`events: ${json(result.events)}`);
  if (!simulateOnly) writeFileSync(MEMORY_PATH, json(result.memory));
} else if (command === "unwrap") {
  const m = manager(sender);
  const { whbar } = await m.snapshot();
  if (whbar === 0n) throw new Error("no WHBAR to unwrap");
  log(`events: ${json(await m.unwrap(whbar))}`);
} else if (command === "swap") {
  const [side, amountText] = args;
  if ((side !== "hbar" && side !== "usdc") || amountText === undefined) {
    throw new Error("usage: lp.ts swap <hbar|usdc> <amount>");
  }
  const deployer = loadDeployer().account;
  const clients = createRelayClients(config, deployer);
  const whbar = entityIdToAddress(venue.whbarToken);
  const usdc = config.tokens.find((t) => t.symbol === "USDC");
  if (usdc === undefined) throw new Error("USDC not configured");
  const amountIn =
    side === "hbar"
      ? BigInt(Math.round(Number(amountText) * 1e8))
      : BigInt(Math.round(Number(amountText) * 1e6));
  if (side === "usdc") {
    const approve = buildApprove(usdc.address, entityIdToAddress(venue.swapRouter), amountIn);
    const sent = await sendCall(clients, mirror, approve, { cap: 100_000n });
    log(`approve: ${sent.status} ${sent.hash}`);
  }
  const call = buildSwap(
    {
      factory: entityIdToAddress(venue.factory),
      positionManager: entityIdToAddress(venue.positionManager),
      swapRouter: entityIdToAddress(venue.swapRouter),
      whbarToken: whbar,
      whbarHelper: entityIdToAddress(venue.whbarHelper),
      pool: venue.pool,
    },
    {
      tokenIn: side === "hbar" ? whbar : usdc.address,
      tokenOut: side === "hbar" ? usdc.address : whbar,
      fee: venue.fee,
      amountIn,
      // Testnet only, a deliberate price push: no minimum output.
      amountOutMinimum: 0n,
      recipient: deployer.address,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 300),
    },
  );
  const sent = await sendCall(clients, mirror, call, { cap: 1_000_000n });
  log(`swap: ${sent.status} ${sent.hash} fee=${formatUnits(sent.feeTinybars ?? 0n, 8)} HBAR`);
} else {
  throw new Error("usage: lp.ts status | step [--simulate] | unwrap | swap <hbar|usdc> <amount>");
}

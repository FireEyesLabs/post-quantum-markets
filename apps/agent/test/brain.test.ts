import type { InferenceResult } from "@pqm/data";
import type { LpSnapshot } from "@pqm/hedera";
import { entityIdToAddress, parseNetworkConfig, type NetworkConfig } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };
import { getSqrtRatioAtTick, type TickSample } from "@pqm/strategy";
import { describe, expect, it } from "vitest";

import {
  EMPTY_BRAIN_MEMORY,
  pnlOver,
  runBrain,
  valueSnapshot,
  type BrainDeps,
} from "../src/brain.js";

const config: NetworkConfig = parseNetworkConfig(testnet);
const NOW = 1_796_540_000;
const TICK = -76_272; // about 0.0487 USDC per HBAR
const whbar = entityIdToAddress(config.saucerswapV2?.whbarToken ?? "0.0.0");
const usdcToken = config.tokens.find((t) => t.symbol === "USDC");
if (usdcToken === undefined) throw new Error("USDC missing from config");
const usdc = usdcToken;

function snapshot(overrides: Partial<LpSnapshot> = {}): LpSnapshot {
  return {
    pool: {
      pool: "0x80A50F005517fF37550A9315FD8Cd790B2bD1860",
      token0: whbar,
      token1: usdc.address,
      fee: 1_500,
      tickSpacing: 30,
      sqrtPriceX96: getSqrtRatioAtTick(TICK),
      tick: TICK,
      liquidity: 1_000_000_000n,
    },
    position: null,
    hbarTinybars: 1_500_000_000n,
    otherToken: 0n,
    whbar: 500_000_000n,
    ...overrides,
  };
}

const feed = (price: number, updatedAt = NOW - 60) => ({ price, updatedAt, roundId: 1n });

function deps(overrides: Partial<BrainDeps> = {}): BrainDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    config,
    readReference: () => Promise.resolve({ hbarUsd: feed(0.0487), usdcUsd: feed(1) }),
    fetchHeadlines: () => Promise.resolve({ headlines: [], failures: [] }),
    askModel: (model: string): Promise<InferenceResult> => {
      asked.push(model);
      return Promise.resolve({
        opinion: { mode: "volatile", confidence: 0.9, rationale: "test", model },
        payment: {
          asset: "0.0.0",
          amount: 6_308_845n,
          payTo: "0.0.11716689",
          network: "hedera:testnet",
          transaction: "0.0.7162784@1.2",
          settled: true,
        },
        error: null,
      });
    },
    capitalCapUsd: 100,
    ...overrides,
    asked,
  };
}

/** A quiet market: ticks wobbling by one tick every five minutes for three hours. */
const quiet: TickSample[] = Array.from({ length: 37 }, (_, i) => ({
  t: NOW - 3 * 3_600 + i * 300,
  tick: TICK + (i % 2),
}));

describe("valueSnapshot", () => {
  it("values native HBAR, WHBAR and USDC at the pool price", () => {
    const v = valueSnapshot(snapshot({ otherToken: 487_000n }), true, 6, 0.0487);
    // 15 + 5 HBAR, plus 0.487 USDC ≈ 10 HBAR.
    expect(Number(v.totalTinybar) / 1e8).toBeCloseTo(30, 0);
    expect(v.hbarShare).toBeCloseTo(5 / 15, 1);
    expect(v.navUsd).toBeCloseTo(30 * 0.0487, 2);
    expect(v.inventoryUsd).toBeCloseTo(15 * 0.0487, 2);
  });
});

describe("pnlOver", () => {
  it("nets out deposits and needs a mark old enough", () => {
    const marks = [
      { t: 0, navUsd: 10, inflowsUsd: 0 },
      { t: 3_000, navUsd: 10.5, inflowsUsd: 0 },
    ];
    expect(pnlOver(marks, { t: 3_600, navUsd: 13, inflowsUsd: 2 }, 3_600)).toBeCloseTo(1, 10);
    expect(pnlOver(marks, { t: 3_000, navUsd: 13, inflowsUsd: 2 }, 3_600)).toBeNull();
  });
});

describe("runBrain", () => {
  it("in a quiet market keeps calm parameters, buys nothing and logs a decision and a mark", async () => {
    const d = deps();
    const r = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: quiet, memory: EMPTY_BRAIN_MEMORY },
      d,
    );
    expect(r.mode).toBe("calm");
    expect(d.asked).toEqual([]);
    expect(r.directive).toMatchObject({ halfWidthTicks: 600, allowNew: true, closeNow: false });
    expect(r.events.map((e) => e.kind)).toEqual(["brain.decision", "mark"]);
    expect(r.signal.suggestedRange).not.toBeNull();
    expect(r.memory.marks).toHaveLength(1);
  });

  it("does not log again until something changes or an hour passes", async () => {
    const d = deps();
    const first = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: quiet, memory: EMPTY_BRAIN_MEMORY },
      d,
    );
    const second = await runBrain(
      { now: NOW + 300, snapshot: snapshot(), samples: quiet, memory: first.memory },
      d,
    );
    expect(second.events).toEqual([]);
    const later = await runBrain(
      { now: NOW + 3_700, snapshot: snapshot(), samples: quiet, memory: second.memory },
      d,
    );
    expect(later.events.map((e) => e.kind)).toEqual(["brain.decision", "mark"]);
  });

  it("hard-pauses and closes when the pool is far from Chainlink, without buying", async () => {
    const d = deps({
      readReference: () => Promise.resolve({ hbarUsd: feed(0.06), usdcUsd: feed(1) }),
    });
    const r = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: quiet, memory: EMPTY_BRAIN_MEMORY },
      d,
    );
    expect(r.mode).toBe("pause");
    expect(r.directive).toMatchObject({ allowNew: false, closeNow: true });
    expect(d.asked).toEqual([]);
  });

  it("buys an opinion only when the gate approves, and records the cost", async () => {
    // A large inventory, unknown volatility and a news score near its threshold.
    const d = deps({
      fetchHeadlines: () =>
        Promise.resolve({
          headlines: [
            {
              title: "Hedera network outage halts transactions",
              published: NOW - 600,
              source: "t",
              link: "",
            },
          ],
          failures: [],
        }),
    });
    const big = snapshot({ whbar: 400_000_000_000n });
    const r = await runBrain(
      { now: NOW, snapshot: big, samples: [], memory: EMPTY_BRAIN_MEMORY },
      d,
    );
    expect(d.asked).toEqual(["nvidia/nemotron-3.5-bolt"]);
    const cost = r.events.find((e) => e.kind === "cost");
    expect(cost?.data).toMatchObject({ category: "x402_inference", asset: "0.0.0", forced: false });
    expect(r.memory.spentTodayUsd).toBeGreaterThan(0.003);
    const record = r.events.find((e) => e.kind === "brain.decision");
    expect(JSON.stringify(record?.data)).toContain("gate: buy rung 2");
  });

  it("skips the purchase when it is not worth it, unless the operator forces a test", async () => {
    const d = deps();
    const thin = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: [], memory: EMPTY_BRAIN_MEMORY },
      d,
    );
    expect(d.asked).toEqual([]);
    expect(JSON.stringify(thin.events)).toContain("gate: skip");
    const forced = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: [], memory: EMPTY_BRAIN_MEMORY, forcePaid: true },
      d,
    );
    expect(d.asked).toHaveLength(1);
    expect(forced.events.find((e) => e.kind === "cost")?.data.forced).toBe(true);
  });

  it("respects the daily budget", async () => {
    const d = deps();
    const day = new Date(NOW * 1_000).toISOString().slice(0, 10);
    const r = await runBrain(
      {
        now: NOW,
        snapshot: snapshot(),
        samples: [],
        memory: { ...EMPTY_BRAIN_MEMORY, spentDay: day, spentTodayUsd: 0.049 },
        forcePaid: true,
      },
      d,
    );
    expect(d.asked).toEqual([]);
    expect(JSON.stringify(r.events)).toContain("daily budget");
  });

  it("fails closed without a capital cap and shuts down below the survival floor", async () => {
    const noCap = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: quiet, memory: EMPTY_BRAIN_MEMORY },
      deps({ capitalCapUsd: null }),
    );
    expect(noCap.directive.allowNew).toBe(false);
    expect(noCap.risk.reasons).toContain("capital cap secret is not set");

    const poor = await runBrain(
      {
        now: NOW,
        snapshot: snapshot({ hbarTinybars: 200_000_000n, whbar: 0n }),
        samples: quiet,
        memory: EMPTY_BRAIN_MEMORY,
      },
      deps(),
    );
    expect(poor.survival.tier).toBe("terminal");
    expect(poor.directive).toMatchObject({ allowNew: false, closeNow: true });
    expect(poor.memory.shutDown).toBe(true);
  });

  it("closes on a loss over the hourly limit, net of deposits", async () => {
    const r = await runBrain(
      {
        now: NOW,
        snapshot: snapshot(),
        samples: quiet,
        memory: {
          ...EMPTY_BRAIN_MEMORY,
          marks: [{ t: NOW - 3_600, navUsd: 5, inflowsUsd: 0 }],
        },
      },
      deps(),
    );
    expect(r.directive.closeNow).toBe(true);
    expect(r.risk.reasons.join(" ")).toContain("hourly loss");
  });

  it("keeps working when free sources fail", async () => {
    const r = await runBrain(
      { now: NOW, snapshot: snapshot(), samples: quiet, memory: EMPTY_BRAIN_MEMORY },
      deps({
        readReference: () => Promise.reject(new Error("mirror down")),
        fetchHeadlines: () => Promise.reject(new Error("rss down")),
      }),
    );
    expect(r.mode).toBe("calm");
    expect(r.signal.referencePrice).toBeNull();
    expect(r.valuation.hbarUsd).toBeCloseTo(0.0487, 3);
  });
});

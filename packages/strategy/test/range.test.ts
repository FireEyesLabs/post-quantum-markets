import { describe, expect, it } from "vitest";

import {
  chooseRange,
  decide,
  reviewPosition,
  distanceToRange,
  isStale,
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  inRange,
  planMint,
  planWithdraw,
  type PolicyState,
  type RangePolicy,
} from "../src/index.js";

function must<T>(value: T | null): T {
  if (value === null) throw new Error("unexpected null");
  return value;
}

const SPACING = 30;
const TICK = -76357;
const SQRT = 1741445244520499937847597406n;

const policy: RangePolicy = {
  halfWidthTicks: 600,
  maxDistanceTicks: 150,
  staleMinSeconds: 600,
  cooldownSeconds: 3600,
  maxRebalancesPerDay: 6,
  slippageBps: 100,
};

const base: PolicyState = {
  tick: TICK,
  tickSpacing: SPACING,
  position: null,
  staleSince: null,
  lastRebalanceAt: null,
  rebalancesToday: 0,
  hasToken0: true,
  hasToken1: true,
  halted: false,
};

describe("chooseRange", () => {
  it("centres a two-sided range on the price, on the tick spacing", () => {
    const { range, shape } = must(chooseRange(TICK, SPACING, 600, true, true));
    expect(shape).toBe("centred");
    expect(range).toEqual({ tickLower: -76980, tickUpper: -75750 });
    expect(inRange(range, TICK)).toBe(true);
  });

  it("places an ask range above the price with only token0", () => {
    const { range, shape } = must(chooseRange(TICK, SPACING, 600, true, false));
    expect(shape).toBe("ask");
    expect(range.tickLower).toBeGreaterThan(TICK);
    expect(Math.abs(range.tickLower % SPACING)).toBe(0);
    expect(range.tickUpper - range.tickLower).toBe(600);
  });

  it("places a bid range at or below the price with only token1", () => {
    for (const tick of [TICK, -76350]) {
      const { range, shape } = must(chooseRange(tick, SPACING, 600, false, true));
      expect(shape).toBe("bid");
      expect(range.tickUpper).toBeLessThanOrEqual(tick);
      expect(inRange(range, tick)).toBe(false);
    }
  });

  it("returns null without inventory and never makes a zero-width range", () => {
    expect(chooseRange(TICK, SPACING, 600, false, false)).toBeNull();
    const { range } = must(chooseRange(TICK, SPACING, 5, true, false));
    expect(range.tickUpper - range.tickLower).toBe(SPACING);
  });
});

describe("decide", () => {
  const position = { tickLower: -76980, tickUpper: -75750, liquidity: 10n ** 9n };

  it("opens a range when there is no position", () => {
    expect(decide(base, policy, 0)).toMatchObject({ kind: "open", shape: "centred" });
    expect(decide({ ...base, hasToken0: false, hasToken1: false }, policy, 0)).toEqual({
      kind: "hold",
      reason: "no inventory to provide",
    });
  });

  it("treats a zero-liquidity position as no position", () => {
    const state = { ...base, position: { ...position, liquidity: 0n } };
    expect(decide(state, policy, 0).kind).toBe("open");
  });

  it("measures the distance from the price to a range", () => {
    const range = { tickLower: -76350, tickUpper: -75750 };
    expect(distanceToRange(range, -76357)).toBe(7);
    expect(distanceToRange(range, -76000)).toBe(0);
    expect(distanceToRange(range, -75750)).toBe(1);
    expect(isStale(range, -76357, policy)).toBe(false);
    expect(isStale(range, -76501, policy)).toBe(true);
  });

  it("keeps a one-sided range that waits just outside the price", () => {
    // The live testnet case: an ask range one tick spacing above the price.
    const ask = { tickLower: -76350, tickUpper: -75750, liquidity: 10n ** 9n };
    expect(decide({ ...base, position: ask, staleSince: 0 }, policy, 10_000)).toEqual({
      kind: "hold",
      reason: "near range",
    });
  });

  it("keeps a filled ask range as a bid while the price stays near it", () => {
    const ask = { tickLower: -76350, tickUpper: -75750, liquidity: 10n ** 9n };
    expect(decide({ ...base, tick: -75700, position: ask }, policy, 0)).toMatchObject({
      reason: "near range",
    });
  });

  it("holds while in range", () => {
    expect(decide({ ...base, position }, policy, 0)).toEqual({ kind: "hold", reason: "in range" });
  });

  it("waits, then respects the cooldown and the daily limit before rebalancing", () => {
    const out = { ...base, tick: -75000, position, staleSince: 1000 };
    expect(decide(out, policy, 1000 + 599).kind).toBe("hold");
    expect(decide({ ...out, staleSince: null }, policy, 9999).kind).toBe("hold");
    expect(decide({ ...out, lastRebalanceAt: 1000 }, policy, 2000)).toMatchObject({
      reason: "stale, in cooldown",
    });
    expect(decide({ ...out, rebalancesToday: 6 }, policy, 2000)).toMatchObject({
      reason: "stale, daily rebalance limit reached",
    });
    const decision = decide(out, policy, 1600);
    expect(decision.kind).toBe("rebalance");
    if (decision.kind === "rebalance") expect(inRange(decision.range, -75000)).toBe(true);
  });

  it("counts the position's own tokens as inventory when rebalancing", () => {
    // Price rose above the range: the position now holds only token1 and the agent holds nothing.
    const state = {
      ...base,
      tick: -75000,
      position,
      staleSince: 0,
      hasToken0: false,
      hasToken1: false,
    };
    expect(decide(state, policy, 1000)).toMatchObject({ kind: "rebalance", shape: "bid" });
  });

  it("closes the position when halted", () => {
    expect(decide({ ...base, position, halted: true }, policy, 0).kind).toBe("close");
    expect(decide({ ...base, halted: true }, policy, 0).kind).toBe("hold");
  });
});

describe("planMint and planWithdraw", () => {
  const range = { tickLower: -76980, tickUpper: -75750 };

  it("never commits more than the budgets and round-trips through the pool math", () => {
    const plan = must(planMint(SQRT, range, 500_000_000n, 200_000n, 100));
    expect(plan.amount0Desired).toBeLessThanOrEqual(500_000_000n);
    expect(plan.amount1Desired).toBeLessThanOrEqual(200_000n);
    expect(plan.amount0Min).toBe((plan.amount0Desired * 9900n) / 10000n);
    const recomputed = getLiquidityForAmounts(
      SQRT,
      getSqrtRatioAtTick(range.tickLower),
      getSqrtRatioAtTick(range.tickUpper),
      plan.amount0Desired,
      plan.amount1Desired,
    );
    // Rounding up the amounts can only buy the same liquidity or one unit more.
    expect(recomputed - plan.liquidity).toBeGreaterThanOrEqual(0n);
    expect(recomputed - plan.liquidity).toBeLessThanOrEqual(1n);
  });

  it("sizes a one-sided ask range from token0 alone", () => {
    const ask = { tickLower: -76350, tickUpper: -75750 };
    const plan = must(planMint(SQRT, ask, 300_000_000n, 0n, 50));
    expect(plan.amount1Desired).toBe(0n);
    expect(plan.amount0Desired).toBeGreaterThan(299_000_000n);
    expect(planMint(SQRT, ask, 0n, 1_000_000n, 50)).toBeNull();
  });

  it("returns slightly less on withdrawal than was put in", () => {
    const plan = must(planMint(SQRT, range, 500_000_000n, 200_000n, 0));
    const out = getAmountsForLiquidity(
      SQRT,
      getSqrtRatioAtTick(range.tickLower),
      getSqrtRatioAtTick(range.tickUpper),
      plan.liquidity,
    );
    expect(out.amount0).toBeLessThanOrEqual(plan.amount0Desired);
    expect(out.amount1).toBeLessThanOrEqual(plan.amount1Desired);
    const mins = planWithdraw(SQRT, { ...range, liquidity: plan.liquidity }, 100);
    expect(mins.amount0Min).toBe((out.amount0 * 9900n) / 10000n);
  });
});

describe("Brain review of an open position", () => {
  const now = 2_000_000_000;
  it("keeps a position close to the range the Brain would choose", () => {
    // Centred on TICK with the policy's width: nothing to change.
    const chosen = decide({ ...base, hasToken0: true, hasToken1: true }, policy, now);
    if (chosen.kind !== "open") throw new Error("expected open");
    const state = { ...base, position: { ...chosen.range, liquidity: 10n ** 9n }, review: true };
    const d = decide(state, policy, now);
    expect(d.kind).toBe("hold");
    expect(d.kind === "hold" && d.reason).toContain("keep");
  });

  it("replaces a position whose width differs beyond the threshold", () => {
    const narrow = { tickLower: TICK - 90, tickUpper: TICK + 90, liquidity: 10n ** 9n };
    const state = { ...base, position: narrow, review: true, hasToken0: true, hasToken1: true };
    const d = decide(state, policy, now);
    expect(d.kind).toBe("rebalance");
    expect(d.kind === "rebalance" && d.reason).toContain("replace");
    // Without a review request, an in-range position is simply held.
    expect(decide({ ...state, review: false }, policy, now).kind).toBe("hold");
  });

  it("measures width and centre differences", () => {
    const r = reviewPosition(
      { tickLower: -1000, tickUpper: 1000 },
      { tickLower: -500, tickUpper: 700 },
      600,
    );
    expect(r).toMatchObject({
      widthDiff: 400,
      centreDiff: 100,
      thresholdTicks: 150,
      differs: true,
    });
  });
});

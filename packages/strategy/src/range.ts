/**
 * Range policy for the V2 range manager (D-03). Pure functions: given the pool, the agent's
 * position and its inventory, decide whether to hold, open, rebalance or close, and size a mint.
 *
 * The range follows the agent's inventory. With both tokens it places a range centred on the
 * price. With only token0 it places an ask range just above the price, which sells token0 as the
 * price rises; with only token1 a bid range just below. It never swaps to rebalance inventory.
 */
import { getAmountsForLiquidity, getLiquidityForAmounts } from "./liquidity.js";
import { floorTick, getSqrtRatioAtTick } from "./tick-math.js";

export interface Range {
  readonly tickLower: number;
  readonly tickUpper: number;
}

export type RangeShape = "centred" | "ask" | "bid";

export interface RangePolicy {
  /** Half-width of a centred range, and the full width of a one-sided range, in ticks. */
  readonly halfWidthTicks: number;
  /**
   * A position is stale when the price is more than this many ticks from its nearest edge. A
   * one-sided range waits just outside the price by design, so being out of range is not enough.
   */
  readonly maxDistanceTicks: number;
  /** Wait this long while stale before rebalancing, so a brief spike does not cost a mint fee. */
  readonly staleMinSeconds: number;
  /** Minimum time between two rebalances. */
  readonly cooldownSeconds: number;
  /** Most rebalances in one UTC day. */
  readonly maxRebalancesPerDay: number;
  /** Slippage allowed on mint and withdrawal amounts, in basis points. */
  readonly slippageBps: number;
  /** Shift of a centred range's centre from the price, in ticks; set by the Strategist. */
  readonly centreOffsetTicks?: number;
}

export interface PositionView extends Range {
  readonly liquidity: bigint;
}

export interface PolicyState {
  readonly tick: number;
  readonly tickSpacing: number;
  readonly position: PositionView | null;
  /** When the position was first seen stale (unix seconds), or null. */
  readonly staleSince: number | null;
  /** Unix seconds of the last rebalance, or null. */
  readonly lastRebalanceAt: number | null;
  readonly rebalancesToday: number;
  /** Which sides the agent can fund, after keeping its float. */
  readonly hasToken0: boolean;
  readonly hasToken1: boolean;
  /** Set by the risk checks; while true the agent only withdraws. */
  readonly halted: boolean;
  /**
   * Set once after each Brain run: compare the open position with the range the Brain would
   * choose now, and replace it if they differ beyond `REVIEW_THRESHOLD` (`reviewPosition`).
   */
  readonly review?: boolean;
}

/** Share of the chosen half-width by which width or centre must differ to replace a position. */
export const REVIEW_THRESHOLD = 0.25;

export interface PositionReview {
  readonly differs: boolean;
  readonly current: { readonly halfWidth: number; readonly centre: number };
  readonly chosen: { readonly halfWidth: number; readonly centre: number; readonly range: Range };
  readonly widthDiff: number;
  readonly centreDiff: number;
  readonly thresholdTicks: number;
  readonly reason: string;
}

/**
 * Compares an open position with the range the Brain would choose now (`chosen`, from
 * `chooseRange` with the Brain's width and centre offset). It differs when the half-width or
 * the centre is off by more than `REVIEW_THRESHOLD` of the chosen half-width.
 */
export function reviewPosition(
  position: Range,
  chosen: Range,
  halfWidthTicks: number,
): PositionReview {
  const half = (r: Range): number => (r.tickUpper - r.tickLower) / 2;
  const centre = (r: Range): number => (r.tickUpper + r.tickLower) / 2;
  const widthDiff = Math.abs(half(position) - half(chosen));
  const centreDiff = Math.abs(centre(position) - centre(chosen));
  const thresholdTicks = Math.round(halfWidthTicks * REVIEW_THRESHOLD);
  const differs = widthDiff > thresholdTicks || centreDiff > thresholdTicks;
  return {
    differs,
    current: { halfWidth: half(position), centre: centre(position) },
    chosen: { halfWidth: half(chosen), centre: centre(chosen), range: chosen },
    widthDiff,
    centreDiff,
    thresholdTicks,
    reason: `Brain review: half-width ${String(half(position))} vs ${String(half(chosen))}, centre ${String(centre(position))} vs ${String(centre(chosen))} (threshold ${String(thresholdTicks)} ticks): ${differs ? "replace" : "keep"}`,
  };
}

export type Decision =
  | { readonly kind: "hold"; readonly reason: string }
  | { readonly kind: "open"; readonly range: Range; readonly shape: RangeShape }
  | {
      readonly kind: "rebalance";
      readonly range: Range;
      readonly shape: RangeShape;
      readonly reason: string;
    }
  | { readonly kind: "close"; readonly reason: string };

/** Whether `tick` earns fees in `range` (the pool's own rule: lower <= tick < upper). */
export function inRange(range: Range, tick: number): boolean {
  return tick >= range.tickLower && tick < range.tickUpper;
}

/** Ticks from `tick` to the nearest tick that earns fees in `range`; 0 when in range. */
export function distanceToRange(range: Range, tick: number): number {
  if (tick < range.tickLower) return range.tickLower - tick;
  if (tick >= range.tickUpper) return tick - range.tickUpper + 1;
  return 0;
}

/** Whether the price has moved far enough from `range` that it should be replaced. */
export function isStale(
  range: Range,
  tick: number,
  policy: Pick<RangePolicy, "maxDistanceTicks">,
): boolean {
  return distanceToRange(range, tick) > policy.maxDistanceTicks;
}

/** The range the inventory supports at `tick`, or null when neither side can be funded. */
export function chooseRange(
  tick: number,
  tickSpacing: number,
  halfWidthTicks: number,
  hasToken0: boolean,
  hasToken1: boolean,
  centreOffsetTicks = 0,
): { range: Range; shape: RangeShape } | null {
  const width = Math.max(tickSpacing, floorTick(halfWidthTicks, tickSpacing));
  const below = floorTick(tick, tickSpacing);
  if (hasToken0 && hasToken1) {
    // The offset may not move the range off the price: it must still contain the current tick.
    const offset = Math.max(-width + tickSpacing, Math.min(width - tickSpacing, centreOffsetTicks));
    const centre = floorTick(tick + offset, tickSpacing);
    const tickLower = Math.min(floorTick(centre - width, tickSpacing), below);
    const tickUpper = Math.max(centre + width + tickSpacing, below + tickSpacing);
    return { range: { tickLower, tickUpper }, shape: "centred" };
  }
  if (hasToken0) {
    // Entirely above the price: holds only token0 until the price rises into it.
    const tickLower = below + tickSpacing;
    return { range: { tickLower, tickUpper: tickLower + width }, shape: "ask" };
  }
  if (hasToken1) {
    // Entirely at or below the price: holds only token1 until the price falls into it.
    return { range: { tickLower: below - width, tickUpper: below }, shape: "bid" };
  }
  return null;
}

/** Decides the next action. `now` is unix seconds. */
export function decide(state: PolicyState, policy: RangePolicy, now: number): Decision {
  const position = state.position !== null && state.position.liquidity > 0n ? state.position : null;
  if (state.halted) {
    return position === null
      ? { kind: "hold", reason: "halted by risk checks" }
      : { kind: "close", reason: "halted by risk checks" };
  }
  const next = chooseRange(
    state.tick,
    state.tickSpacing,
    policy.halfWidthTicks,
    state.hasToken0,
    state.hasToken1,
    policy.centreOffsetTicks,
  );
  if (position === null) {
    return next === null
      ? { kind: "hold", reason: "no inventory to provide" }
      : { kind: "open", range: next.range, shape: next.shape };
  }
  if (inRange(position, state.tick)) {
    if (state.review !== true) return { kind: "hold", reason: "in range" };
    const sides = positionSides(position, state.tick);
    const chosen = chooseRange(
      state.tick,
      state.tickSpacing,
      policy.halfWidthTicks,
      state.hasToken0 || sides.token0,
      state.hasToken1 || sides.token1,
      policy.centreOffsetTicks,
    );
    if (chosen === null) return { kind: "hold", reason: "in range; Brain review: no inventory" };
    const review = reviewPosition(position, chosen.range, policy.halfWidthTicks);
    if (!review.differs) return { kind: "hold", reason: `in range; ${review.reason}` };
    if (state.lastRebalanceAt !== null && now - state.lastRebalanceAt < policy.cooldownSeconds) {
      return { kind: "hold", reason: `in range; ${review.reason}, but in cooldown` };
    }
    if (state.rebalancesToday >= policy.maxRebalancesPerDay) {
      return { kind: "hold", reason: `in range; ${review.reason}, but daily limit reached` };
    }
    return { kind: "rebalance", range: chosen.range, shape: chosen.shape, reason: review.reason };
  }
  if (!isStale(position, state.tick, policy)) return { kind: "hold", reason: "near range" };
  if (state.staleSince === null || now - state.staleSince < policy.staleMinSeconds) {
    return { kind: "hold", reason: "stale, waiting" };
  }
  if (state.lastRebalanceAt !== null && now - state.lastRebalanceAt < policy.cooldownSeconds) {
    return { kind: "hold", reason: "stale, in cooldown" };
  }
  if (state.rebalancesToday >= policy.maxRebalancesPerDay) {
    return { kind: "hold", reason: "stale, daily rebalance limit reached" };
  }
  // After withdrawing, the position's tokens return to inventory, so the side the position held
  // can fund the new range even if the agent holds none of it now.
  const amounts = positionSides(position, state.tick);
  const replacement = chooseRange(
    state.tick,
    state.tickSpacing,
    policy.halfWidthTicks,
    state.hasToken0 || amounts.token0,
    state.hasToken1 || amounts.token1,
    policy.centreOffsetTicks,
  );
  if (replacement === null) return { kind: "close", reason: "stale, no inventory" };
  return {
    kind: "rebalance",
    range: replacement.range,
    shape: replacement.shape,
    reason: `tick ${String(state.tick)} is ${String(distanceToRange(position, state.tick))} ticks from [${String(position.tickLower)}, ${String(position.tickUpper)})`,
  };
}

/** Which tokens a position holds at `tick`. */
export function positionSides(range: Range, tick: number): { token0: boolean; token1: boolean } {
  if (tick < range.tickLower) return { token0: true, token1: false };
  if (tick >= range.tickUpper) return { token0: false, token1: true };
  return { token0: true, token1: true };
}

export interface MintPlan {
  readonly liquidity: bigint;
  readonly amount0Desired: bigint;
  readonly amount1Desired: bigint;
  readonly amount0Min: bigint;
  readonly amount1Min: bigint;
}

/** Subtracts `bps` basis points, rounding down. */
export function lessSlippage(amount: bigint, bps: number): bigint {
  return (amount * BigInt(10_000 - bps)) / 10_000n;
}

/**
 * Sizes a mint from the agent's budgets. The desired amounts are what the liquidity actually
 * needs (rounded up as the pool takes them), so no budget is over-committed; the minimums allow
 * `slippageBps` of price movement before the transaction lands.
 */
export function planMint(
  sqrtPriceX96: bigint,
  range: Range,
  budget0: bigint,
  budget1: bigint,
  slippageBps: number,
): MintPlan | null {
  const sqrtA = getSqrtRatioAtTick(range.tickLower);
  const sqrtB = getSqrtRatioAtTick(range.tickUpper);
  const liquidity = getLiquidityForAmounts(sqrtPriceX96, sqrtA, sqrtB, budget0, budget1);
  if (liquidity === 0n) return null;
  const needed = getAmountsForLiquidity(sqrtPriceX96, sqrtA, sqrtB, liquidity, true);
  const amount0Desired = needed.amount0 < budget0 ? needed.amount0 : budget0;
  const amount1Desired = needed.amount1 < budget1 ? needed.amount1 : budget1;
  return {
    liquidity,
    amount0Desired,
    amount1Desired,
    amount0Min: lessSlippage(amount0Desired, slippageBps),
    amount1Min: lessSlippage(amount1Desired, slippageBps),
  };
}

/** Minimum amounts for withdrawing all of `position`'s liquidity at the current price. */
export function planWithdraw(
  sqrtPriceX96: bigint,
  position: PositionView,
  slippageBps: number,
): { amount0Min: bigint; amount1Min: bigint } {
  const expected = getAmountsForLiquidity(
    sqrtPriceX96,
    getSqrtRatioAtTick(position.tickLower),
    getSqrtRatioAtTick(position.tickUpper),
    position.liquidity,
  );
  return {
    amount0Min: lessSlippage(expected.amount0, slippageBps),
    amount1Min: lessSlippage(expected.amount1, slippageBps),
  };
}

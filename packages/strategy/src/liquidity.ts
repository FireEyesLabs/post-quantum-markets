/**
 * Liquidity and token amounts for a range, ported from Uniswap V3 `LiquidityAmounts` and
 * `SqrtPriceMath`. Amounts round the way the pool rounds them: the pool takes amounts rounded up
 * when liquidity is added and pays amounts rounded down when it is removed.
 */
import { Q96 } from "./tick-math.js";

const MAX_UINT128 = 2n ** 128n - 1n;

function ordered(a: bigint, b: bigint): [bigint, bigint] {
  return a <= b ? [a, b] : [b, a];
}

function mulDivRoundingUp(a: bigint, b: bigint, denominator: bigint): bigint {
  const product = a * b;
  return product / denominator + (product % denominator === 0n ? 0n : 1n);
}

function toUint128(value: bigint): bigint {
  if (value > MAX_UINT128) throw new RangeError("liquidity overflows uint128");
  return value;
}

/** Liquidity bought by `amount0` of token0 across `[sqrtA, sqrtB]`. */
export function getLiquidityForAmount0(sqrtA: bigint, sqrtB: bigint, amount0: bigint): bigint {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  const intermediate = (lower * upper) / Q96;
  return toUint128((amount0 * intermediate) / (upper - lower));
}

/** Liquidity bought by `amount1` of token1 across `[sqrtA, sqrtB]`. */
export function getLiquidityForAmount1(sqrtA: bigint, sqrtB: bigint, amount1: bigint): bigint {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return toUint128((amount1 * Q96) / (upper - lower));
}

/**
 * The most liquidity that `amount0` and `amount1` can buy for the range at the current price;
 * the limiting side decides it.
 */
export function getLiquidityForAmounts(
  sqrtPrice: bigint,
  sqrtA: bigint,
  sqrtB: bigint,
  amount0: bigint,
  amount1: bigint,
): bigint {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  if (sqrtPrice <= lower) return getLiquidityForAmount0(lower, upper, amount0);
  if (sqrtPrice < upper) {
    const l0 = getLiquidityForAmount0(sqrtPrice, upper, amount0);
    const l1 = getLiquidityForAmount1(lower, sqrtPrice, amount1);
    return l0 < l1 ? l0 : l1;
  }
  return getLiquidityForAmount1(lower, upper, amount1);
}

function amount0Delta(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  const numerator1 = liquidity << 96n;
  const numerator2 = upper - lower;
  return roundUp
    ? mulDivRoundingUp(mulDivRoundingUp(numerator1, numerator2, upper), 1n, lower)
    : (numerator1 * numerator2) / upper / lower;
}

function amount1Delta(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  return roundUp
    ? mulDivRoundingUp(liquidity, upper - lower, Q96)
    : (liquidity * (upper - lower)) / Q96;
}

/**
 * Token amounts held by `liquidity` across `[sqrtA, sqrtB]` at the current price. Pass
 * `roundUp: true` for what a mint pays, `false` for what a withdrawal returns.
 */
export function getAmountsForLiquidity(
  sqrtPrice: bigint,
  sqrtA: bigint,
  sqrtB: bigint,
  liquidity: bigint,
  roundUp = false,
): { amount0: bigint; amount1: bigint } {
  const [lower, upper] = ordered(sqrtA, sqrtB);
  if (sqrtPrice <= lower) {
    return { amount0: amount0Delta(lower, upper, liquidity, roundUp), amount1: 0n };
  }
  if (sqrtPrice < upper) {
    return {
      amount0: amount0Delta(sqrtPrice, upper, liquidity, roundUp),
      amount1: amount1Delta(lower, sqrtPrice, liquidity, roundUp),
    };
  }
  return { amount0: 0n, amount1: amount1Delta(lower, upper, liquidity, roundUp) };
}

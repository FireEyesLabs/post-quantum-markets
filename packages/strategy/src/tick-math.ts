/**
 * Concentrated-liquidity tick math, ported exactly from Uniswap V3 `TickMath` (SaucerSwap V2 is a
 * fork of it). Prices are raw: token1 smallest units per token0 smallest unit, as Q64.96 square
 * roots. All arithmetic is in `bigint` so results match the pool contract bit for bit.
 */

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;
export const Q96 = 2n ** 96n;
const MAX_UINT256 = 2n ** 256n - 1n;

const RATIO_STEPS: readonly (readonly [number, bigint])[] = [
  [0x2, 0xfff97272373d413259a46990580e213an],
  [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000, 0x48a170391f7dc42444e8fa2n],
];

/** `sqrt(1.0001^tick) * 2^96`, rounded as the contract rounds it. */
export function getSqrtRatioAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) {
    throw new RangeError(`tick ${String(tick)} out of range`);
  }
  const absTick = Math.abs(tick);
  let ratio = (absTick & 0x1) !== 0 ? 0xfffcb933bd6fad37aa2d162d1a594001n : 2n ** 128n;
  for (const [bit, factor] of RATIO_STEPS) {
    if ((absTick & bit) !== 0) ratio = (ratio * factor) >> 128n;
  }
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  // Q128.128 to Q64.96, rounding up.
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/** The greatest tick whose sqrt ratio is at most `sqrtPriceX96` (as `TickMath.getTickAtSqrtRatio`). */
export function getTickAtSqrtRatio(sqrtPriceX96: bigint): number {
  if (sqrtPriceX96 < MIN_SQRT_RATIO || sqrtPriceX96 >= MAX_SQRT_RATIO) {
    throw new RangeError("sqrt price out of range");
  }
  let low = MIN_TICK;
  let high = MAX_TICK;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (getSqrtRatioAtTick(mid) <= sqrtPriceX96) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Rounds a tick down to a multiple of `tickSpacing`, within the valid range. */
export function floorTick(tick: number, tickSpacing: number): number {
  const floored = Math.floor(tick / tickSpacing) * tickSpacing;
  const min = Math.ceil(MIN_TICK / tickSpacing) * tickSpacing;
  const max = Math.floor(MAX_TICK / tickSpacing) * tickSpacing;
  return Math.min(max, Math.max(min, floored));
}

/**
 * Human price of token0 in token1 at a tick, e.g. USDC per HBAR. A float, for display and
 * logging only; never use it for amounts.
 */
export function tickToPrice(tick: number, decimals0: number, decimals1: number): number {
  return 1.0001 ** tick * 10 ** (decimals0 - decimals1);
}

/** Nearest tick to a human price of token0 in token1 (inverse of `tickToPrice`). */
export function priceToTick(price: number, decimals0: number, decimals1: number): number {
  if (!(price > 0)) throw new RangeError("price must be positive");
  return Math.round(Math.log(price / 10 ** (decimals0 - decimals1)) / Math.log(1.0001));
}

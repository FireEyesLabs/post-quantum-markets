import { describe, expect, it } from "vitest";

import {
  floorTick,
  getSqrtRatioAtTick,
  getTickAtSqrtRatio,
  MAX_SQRT_RATIO,
  MAX_TICK,
  MIN_SQRT_RATIO,
  MIN_TICK,
  priceToTick,
  tickToPrice,
} from "../src/index.js";

describe("tick math", () => {
  it("matches the contract's bounds and tick 0", () => {
    expect(getSqrtRatioAtTick(MIN_TICK)).toBe(MIN_SQRT_RATIO);
    expect(getSqrtRatioAtTick(MAX_TICK)).toBe(MAX_SQRT_RATIO);
    expect(getSqrtRatioAtTick(0)).toBe(2n ** 96n);
  });

  it("matches Uniswap's published values", () => {
    // From the Uniswap V3 TickMath test snapshots.
    expect(getSqrtRatioAtTick(50)).toBe(79426470787362580746886972461n);
    expect(getSqrtRatioAtTick(-50)).toBe(79030349367926598376800521322n);
    expect(getSqrtRatioAtTick(150000)).toBe(143194173941309278083010301478497n);
  });

  it("recovers the tick of the live SaucerSwap testnet USDC/HBAR pool", () => {
    // slot0 of 0x80A50F005517fF37550A9315FD8Cd790B2bD1860 on 2026-12-06.
    expect(getTickAtSqrtRatio(1741445244520499937847597406n)).toBe(-76357);
  });

  it("inverts getSqrtRatioAtTick", () => {
    for (const tick of [MIN_TICK, -76357, -1, 0, 1, 30, 200_000, MAX_TICK - 1]) {
      expect(getTickAtSqrtRatio(getSqrtRatioAtTick(tick))).toBe(tick);
      expect(getTickAtSqrtRatio(getSqrtRatioAtTick(tick + 1) - 1n)).toBe(tick);
    }
  });

  it("rejects out-of-range input", () => {
    expect(() => getSqrtRatioAtTick(MAX_TICK + 1)).toThrow(RangeError);
    expect(() => getSqrtRatioAtTick(0.5)).toThrow(RangeError);
    expect(() => getTickAtSqrtRatio(MIN_SQRT_RATIO - 1n)).toThrow(RangeError);
    expect(() => getTickAtSqrtRatio(MAX_SQRT_RATIO)).toThrow(RangeError);
  });

  it("floors ticks to the spacing, including negatives", () => {
    expect(floorTick(-76357, 30)).toBe(-76380);
    expect(floorTick(-76350, 30)).toBe(-76350);
    expect(floorTick(61, 30)).toBe(60);
    expect(floorTick(MIN_TICK, 60)).toBe(-887220);
  });

  it("converts between ticks and human prices (HBAR 8 decimals, USDC 6)", () => {
    expect(tickToPrice(-76357, 8, 6)).toBeCloseTo(0.0483, 4);
    expect(priceToTick(tickToPrice(-76357, 8, 6), 8, 6)).toBe(-76357);
    expect(() => priceToTick(0, 8, 6)).toThrow(RangeError);
  });
});

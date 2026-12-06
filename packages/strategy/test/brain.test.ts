import { describe, expect, it } from "vitest";

import {
  assessRisk,
  buildSignal,
  chooseRange,
  combineOpinion,
  costBenefitGate,
  newsShock,
  paramsFor,
  realisedVolatility,
  ruleMode,
  survivalState,
  type MarketFeatures,
  type RiskLimits,
} from "../src/index.js";

const calmFeatures: MarketFeatures = {
  volatilityPerHour: 0.004,
  priceDeviation: 0.002,
  newsShock: 0,
  dataAgeSeconds: 30,
  hbarShare: 0.5,
};

describe("costBenefitGate", () => {
  const base = {
    priceUsd: 0.003,
    inventoryAtRiskUsd: 2,
    feeIncomeUsdPerHour: 0.001,
    volatilityPerHour: 0.01,
    staleness: 0,
    ambiguity: 0,
  };

  it("buys nothing when free data is fresh and the mode is clear", () => {
    const v = costBenefitGate({ ...base, inventoryAtRiskUsd: 1_000_000 });
    expect(v.buy).toBe(false);
    expect(v.uncertainty).toBe(0);
    expect(v.expectedValueUsd).toBe(0);
  });

  it("skips a paid input worth less than its price plus margin", () => {
    // EV = 1 × (2 × 0.01 × 0.5 + 0.001 × 0.25) = 0.01025; threshold 0.0045... buys.
    // With $0.10 inventory EV = 0.00075 < 0.0045: skip.
    const v = costBenefitGate({ ...base, inventoryAtRiskUsd: 0.1, ambiguity: 1 });
    expect(v.expectedValueUsd).toBeCloseTo(0.1 * 0.01 * 0.5 + 0.001 * 0.25, 10);
    expect(v.buy).toBe(false);
    expect(v.reason).toContain("does not exceed");
  });

  it("buys when uncertainty and exposure justify the price", () => {
    const v = costBenefitGate({ ...base, ambiguity: 1 });
    expect(v.expectedValueUsd).toBeCloseTo(0.01025, 10);
    expect(v.thresholdUsd).toBeCloseTo(0.0045, 10);
    expect(v.buy).toBe(true);
  });

  it("treats non-finite inputs safely", () => {
    const v = costBenefitGate({ ...base, staleness: Number.NaN, volatilityPerHour: Number.NaN });
    expect(v.uncertainty).toBe(1);
    expect(v.expectedMove).toBe(0);
    expect(Number.isFinite(v.expectedValueUsd)).toBe(true);
  });
});

describe("ruleMode", () => {
  it("is calm and sure in a quiet market", () => {
    const d = ruleMode(calmFeatures);
    expect(d.mode).toBe("calm");
    expect(d.hardPause).toBe(false);
    expect(d.ambiguity).toBe(0);
  });

  it("hard-pauses on stale data and on a pool far from the reference", () => {
    expect(ruleMode({ ...calmFeatures, dataAgeSeconds: 4_000 })).toMatchObject({
      mode: "pause",
      hardPause: true,
    });
    expect(ruleMode({ ...calmFeatures, priceDeviation: 0.08 })).toMatchObject({
      mode: "pause",
      hardPause: true,
    });
  });

  it("goes volatile and news_risk past the thresholds", () => {
    expect(ruleMode({ ...calmFeatures, volatilityPerHour: 0.03 }).mode).toBe("volatile");
    expect(ruleMode({ ...calmFeatures, newsShock: 0.9 }).mode).toBe("news_risk");
  });

  it("is unsure near a threshold and when volatility is unknown", () => {
    expect(ruleMode({ ...calmFeatures, volatilityPerHour: 0.0118 }).ambiguity).toBeGreaterThan(0.9);
    expect(ruleMode({ ...calmFeatures, volatilityPerHour: null }).ambiguity).toBe(0.5);
  });
});

describe("combineOpinion", () => {
  const opinion = (mode: "calm" | "volatile" | "news_risk" | "pause", confidence = 0.9) => ({
    mode,
    confidence,
    rationale: "test",
    model: "m",
  });

  it("cannot lift a hard pause", () => {
    const rules = ruleMode({ ...calmFeatures, dataAgeSeconds: 9_999 });
    expect(combineOpinion(rules, opinion("calm")).mode).toBe("pause");
  });

  it("moves at most one step towards caution", () => {
    const rules = ruleMode(calmFeatures);
    const out = combineOpinion(rules, opinion("pause"));
    expect(out.mode).toBe("volatile");
    expect(out.rationale).toContain("moved the mode from calm to volatile");
  });

  it("ignores low confidence and calming when the rules were sure", () => {
    const volatile = ruleMode({ ...calmFeatures, volatilityPerHour: 0.05 });
    expect(combineOpinion(volatile, opinion("calm", 0.99)).mode).toBe("volatile");
    expect(combineOpinion(volatile, opinion("news_risk", 0.4)).mode).toBe("volatile");
  });

  it("allows calming when the rules were unsure", () => {
    const edge = ruleMode({ ...calmFeatures, volatilityPerHour: 0.0125 });
    expect(edge.mode).toBe("volatile");
    expect(combineOpinion(edge, opinion("calm")).mode).toBe("calm");
  });
});

describe("paramsFor", () => {
  const normal = { widthMultiplier: 1, sizeMultiplier: 1 };

  it("widens and shrinks with the mode and survival tier", () => {
    expect(paramsFor("calm", 0.5, normal)).toMatchObject({
      halfWidthTicks: 600,
      sizeFraction: 1,
      centreOffsetTicks: 0,
    });
    const lean = paramsFor("volatile", 0.5, { widthMultiplier: 1.25, sizeMultiplier: 0.7 });
    expect(lean.halfWidthTicks).toBe(1_875);
    expect(lean.sizeFraction).toBeCloseTo(0.42, 10);
  });

  it("shifts the centre against an inventory imbalance", () => {
    expect(paramsFor("calm", 1, normal).centreOffsetTicks).toBe(120);
    expect(paramsFor("calm", 0, normal).centreOffsetTicks).toBe(-120);
    expect(paramsFor("calm", 0.75, normal).centreOffsetTicks).toBe(60);
  });
});

describe("chooseRange with a centre offset", () => {
  it("keeps the current tick inside the range", () => {
    for (const offset of [-10_000, -300, 0, 300, 10_000]) {
      const r = chooseRange(1_005, 30, 600, true, true, offset);
      expect(r?.shape).toBe("centred");
      expect(r?.range.tickLower).toBeLessThanOrEqual(1_005);
      expect(r?.range.tickUpper).toBeGreaterThan(1_005);
      expect(Math.abs((r?.range.tickLower ?? 1) % 30)).toBe(0);
      expect(Math.abs((r?.range.tickUpper ?? 1) % 30)).toBe(0);
    }
  });

  it("moves the range up for a positive offset", () => {
    const flat = chooseRange(0, 30, 600, true, true, 0);
    const up = chooseRange(0, 30, 600, true, true, 300);
    expect(up?.range.tickLower).toBe((flat?.range.tickLower ?? 0) + 300);
  });
});

describe("assessRisk", () => {
  const limits: RiskLimits = {
    maxPositionTinybar: 500_000_000n,
    maxOneSidedShare: 0.85,
    maxHourlyLossUsd: 0.5,
    maxDailyLossUsd: 1,
    maxDataAgeSeconds: 600,
    capitalCapUsd: 100,
  };
  const ok = {
    proposedPositionTinybar: 100_000_000n,
    hbarShare: 0.5,
    pnlHourUsd: 0,
    pnlDayUsd: 0,
    dataAgeSeconds: 10,
    agentValueUsd: 5,
  };

  it("passes within limits", () => {
    expect(assessRisk(ok, limits)).toEqual({
      allowNew: true,
      closeNow: false,
      sizeMultiplier: 1,
      reasons: ["within all limits"],
    });
  });

  it("closes on a loss and blocks on stale data or the cap", () => {
    expect(assessRisk({ ...ok, pnlHourUsd: -0.6 }, limits)).toMatchObject({
      allowNew: false,
      closeNow: true,
    });
    expect(assessRisk({ ...ok, pnlDayUsd: -2 }, limits)).toMatchObject({
      allowNew: false,
      closeNow: true,
    });
    expect(assessRisk({ ...ok, dataAgeSeconds: 900 }, limits)).toMatchObject({
      allowNew: false,
      closeNow: false,
    });
    expect(assessRisk({ ...ok, agentValueUsd: 150 }, limits).allowNew).toBe(false);
  });

  it("cuts size for one-sided inventory and oversize positions", () => {
    expect(assessRisk({ ...ok, hbarShare: 0.95 }, limits).sizeMultiplier).toBe(0.5);
    expect(
      assessRisk({ ...ok, proposedPositionTinybar: 1_000_000_000n }, limits).sizeMultiplier,
    ).toBe(0.5);
    expect(
      assessRisk({ ...ok, proposedPositionTinybar: 2_000_000_000n }, limits).sizeMultiplier,
    ).toBe(0.25);
  });
});

describe("survivalState", () => {
  const t = {
    leanBelowTinybar: 1_500_000_000n,
    criticalBelowTinybar: 800_000_000n,
    terminalBelowTinybar: 300_000_000n,
  };
  it("steps down the tiers as the balance falls", () => {
    expect(survivalState(2_000_000_000n, t).tier).toBe("normal");
    expect(survivalState(1_000_000_000n, t)).toMatchObject({ tier: "lean", maxRung: 2 });
    expect(survivalState(500_000_000n, t)).toMatchObject({ tier: "critical", maxRung: 1 });
    expect(survivalState(100_000_000n, t)).toMatchObject({
      tier: "terminal",
      shutDown: true,
      sizeMultiplier: 0,
    });
    expect(survivalState(1_500_000_000n, t).tier).toBe("normal");
  });
});

describe("realisedVolatility", () => {
  it("needs enough samples and span", () => {
    expect(realisedVolatility([{ t: 0, tick: 0 }])).toBeNull();
    const short = Array.from({ length: 10 }, (_, i) => ({ t: i * 10, tick: i }));
    expect(realisedVolatility(short)).toBeNull();
  });

  it("is zero for a flat price and matches the closed form for a steady walk", () => {
    const flat = Array.from({ length: 13 }, (_, i) => ({ t: i * 300, tick: 100 }));
    expect(realisedVolatility(flat)).toBe(0);
    // 12 steps of ±10 ticks over 3600 s: sqrt(12 × (10 ln 1.0001)²) per hour.
    const walk = Array.from({ length: 13 }, (_, i) => ({ t: i * 300, tick: i % 2 === 0 ? 0 : 10 }));
    expect(realisedVolatility(walk)).toBeCloseTo(Math.sqrt(12) * 10 * Math.log(1.0001), 10);
  });
});

describe("newsShock", () => {
  const now = 1_000_000;
  const h = (title: string, ageHours = 0) => ({
    title,
    published: now - ageHours * 3_600,
    source: "t",
    link: "",
  });

  it("is zero for no news or neutral headlines", () => {
    expect(newsShock([], now)).toBe(0);
    expect(newsShock([h("Hedera council adds new member")], now)).toBe(0);
  });

  it("weights relevance and decays with age", () => {
    const direct = newsShock([h("Hedera bridge hacked, funds drained")], now);
    const wide = newsShock([h("Bitcoin crash wipes out longs")], now);
    const old = newsShock([h("Hedera bridge hacked, funds drained", 12)], now);
    expect(direct).toBeCloseTo(0.6, 10);
    expect(wide).toBeCloseTo(0.25, 10);
    expect(old).toBeCloseTo(0.15, 10);
  });

  it("combines headlines as independent chances and stays below 1", () => {
    const s = newsShock([h("HBAR plunges"), h("USDC depeg fears"), h("SaucerSwap exploit")], now);
    expect(s).toBeGreaterThan(0.8);
    expect(s).toBeLessThan(1);
  });
});

describe("buildSignal", () => {
  it("reports the pool price, range and confidence", () => {
    const decision = ruleMode(calmFeatures);
    // WHBAR (8 decimals) / USDC (6 decimals): price = 1.0001^tick × 100.
    const tick = Math.round(Math.log(0.0025) / Math.log(1.0001)); // ≈ 0.25 USDC per HBAR after scaling
    const s = buildSignal({
      pair: "HBAR-USDC",
      decision,
      volatilityPerHour: 0.004,
      newsShock: 0,
      poolTick: tick,
      decimals0: 8,
      decimals1: 6,
      referencePrice: 0.25,
      suggestedRange: { tickLower: tick - 600, tickUpper: tick + 600 },
      generatedAt: 1_700_000_000,
      dataAgeSeconds: 12.4,
      agent: "uaid:test",
    });
    expect(s.poolPrice).toBeCloseTo(0.25, 4);
    expect(s.deviation).toBeLessThan(0.001);
    expect(s.confidence).toBe(1);
    expect(s.suggestedRange?.halfSpread).toBeCloseTo(0.06, 2);
    expect(s.generatedAt).toBe("2023-11-14T22:13:20.000Z");
    expect(s.dataAgeSeconds).toBe(12);
  });

  it("drops the range when paused", () => {
    const s = buildSignal({
      pair: "HBAR-USDC",
      decision: ruleMode({ ...calmFeatures, dataAgeSeconds: 99_999 }),
      volatilityPerHour: null,
      newsShock: 0,
      poolTick: 0,
      decimals0: 8,
      decimals1: 6,
      referencePrice: null,
      suggestedRange: { tickLower: -60, tickUpper: 60 },
      generatedAt: 0,
      dataAgeSeconds: 99_999,
      agent: "a",
    });
    expect(s.mode).toBe("pause");
    expect(s.suggestedRange).toBeNull();
    expect(s.deviation).toBeNull();
  });
});

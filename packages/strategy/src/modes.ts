/**
 * The Strategist (brief §5.4): picks a market mode from the Scout's view with deterministic rules
 * (rung 1 of the inference ladder), says how sure it is, and turns the mode into range
 * parameters. A model (rungs 2 and 3) is consulted only when the rules are unsure and the
 * cost-benefit gate approves; its answer can change the mode only within limits set here.
 */

export type Mode = "calm" | "volatile" | "news_risk" | "pause";

export interface MarketFeatures {
  /** Realised volatility of the pool price, a fraction per hour; null when not enough samples. */
  readonly volatilityPerHour: number | null;
  /** |pool price − reference price| / reference price; null without a reference. */
  readonly priceDeviation: number | null;
  /** Strength of market-moving news, 0 (none) to 1 (severe). */
  readonly newsShock: number;
  /** Age in seconds of the oldest input the decision needs (pool and reference price). */
  readonly dataAgeSeconds: number;
  /** Share of the agent's inventory value held in HBAR, 0 to 1; null when it holds nothing. */
  readonly hbarShare: number | null;
}

export interface ModeThresholds {
  /** Volatility per hour at or above which the market is `volatile`. */
  readonly volatileAbove: number;
  /** News strength at or above which the mode is `news_risk`. */
  readonly newsAbove: number;
  /** Pool-versus-reference deviation above which the agent pauses: its price may be stale or pushed. */
  readonly pauseDeviationAbove: number;
  /** Data older than this pauses the agent. */
  readonly maxDataAgeSeconds: number;
}

export const DEFAULT_THRESHOLDS: ModeThresholds = {
  volatileAbove: 0.012,
  newsAbove: 0.6,
  pauseDeviationAbove: 0.05,
  maxDataAgeSeconds: 3_600,
};

export interface ModeParams {
  readonly halfWidthTicks: number;
  readonly maxDistanceTicks: number;
  /** Share of the configured maximum position size to use. */
  readonly sizeFraction: number;
  /** Most the range centre may be shifted to work off inventory, in ticks. */
  readonly maxSkewTicks: number;
}

export const MODE_PARAMS: Readonly<Record<Exclude<Mode, "pause">, ModeParams>> = {
  calm: { halfWidthTicks: 600, maxDistanceTicks: 150, sizeFraction: 1, maxSkewTicks: 120 },
  volatile: { halfWidthTicks: 1_500, maxDistanceTicks: 400, sizeFraction: 0.6, maxSkewTicks: 300 },
  news_risk: { halfWidthTicks: 2_500, maxDistanceTicks: 800, sizeFraction: 0.3, maxSkewTicks: 500 },
};

export interface ModeDecision {
  readonly mode: Mode;
  /** 0 when the rules are sure, 1 when the deciding feature sits on a threshold. */
  readonly ambiguity: number;
  /** True when the pause comes from stale or suspect data; a model cannot overrule it. */
  readonly hardPause: boolean;
  readonly rationale: string;
}

/** How close `x` is to `threshold`, as 1 at the threshold falling to 0 at ±`band` × threshold. */
function nearness(x: number, threshold: number, band = 0.25): number {
  if (threshold <= 0) return 0;
  return Math.max(0, 1 - Math.abs(x - threshold) / (threshold * band));
}

/** Rung 1: deterministic mode rules. */
export function ruleMode(f: MarketFeatures, t: ModeThresholds = DEFAULT_THRESHOLDS): ModeDecision {
  if (f.dataAgeSeconds > t.maxDataAgeSeconds) {
    return {
      mode: "pause",
      ambiguity: 0,
      hardPause: true,
      rationale: `pool or reference data is ${String(Math.round(f.dataAgeSeconds))} s old, over the ${String(t.maxDataAgeSeconds)} s limit`,
    };
  }
  if (f.priceDeviation !== null && f.priceDeviation > t.pauseDeviationAbove) {
    return {
      mode: "pause",
      ambiguity: 0,
      hardPause: true,
      rationale: `pool price is ${(f.priceDeviation * 100).toFixed(2)}% from the reference price, over the ${(t.pauseDeviationAbove * 100).toFixed(1)}% limit`,
    };
  }
  const vol = f.volatilityPerHour;
  const newsNear = nearness(f.newsShock, t.newsAbove);
  const volNear = vol === null ? 0.5 : nearness(vol, t.volatileAbove);
  const volText =
    vol === null
      ? "volatility unknown (too few samples)"
      : `volatility ${(vol * 100).toFixed(2)}%/h`;
  if (f.newsShock >= t.newsAbove) {
    return {
      mode: "news_risk",
      ambiguity: newsNear,
      hardPause: false,
      rationale: `news strength ${f.newsShock.toFixed(2)} at or above ${t.newsAbove.toFixed(2)}; ${volText}`,
    };
  }
  if (vol !== null && vol >= t.volatileAbove) {
    return {
      mode: "volatile",
      ambiguity: Math.max(volNear, newsNear),
      hardPause: false,
      rationale: `${volText}, at or above ${(t.volatileAbove * 100).toFixed(2)}%/h; news strength ${f.newsShock.toFixed(2)}`,
    };
  }
  return {
    mode: "calm",
    ambiguity: Math.max(volNear, newsNear),
    hardPause: false,
    rationale: `${volText}, below ${(t.volatileAbove * 100).toFixed(2)}%/h; news strength ${f.newsShock.toFixed(2)}`,
  };
}

/** A model's opinion on the mode (rungs 2 and 3). */
export interface ModelOpinion {
  readonly mode: Mode;
  readonly confidence: number;
  readonly rationale: string;
  readonly model: string;
}

/**
 * Combines the rules with a model's opinion. The model may move the mode by one step towards
 * caution or calm when it is confident, but it cannot lift a hard pause, and a calmer mode is
 * accepted only when the rules themselves were unsure.
 */
export function combineOpinion(
  rules: ModeDecision,
  opinion: ModelOpinion | null,
  minConfidence = 0.6,
): ModeDecision {
  if (opinion === null || rules.hardPause) return rules;
  if (!(opinion.confidence >= minConfidence) || opinion.mode === rules.mode) return rules;
  const order: Mode[] = ["calm", "volatile", "news_risk", "pause"];
  const from = order.indexOf(rules.mode);
  const to = order.indexOf(opinion.mode);
  const step = Math.sign(to - from);
  const calmer = step < 0;
  if (calmer && rules.ambiguity < 0.5) return rules;
  const mode = order[from + step] ?? rules.mode;
  return {
    mode,
    ambiguity: 0,
    hardPause: false,
    rationale: `${rules.rationale}; ${opinion.model} (confidence ${opinion.confidence.toFixed(2)}) moved the mode from ${rules.mode} to ${mode}: ${opinion.rationale}`,
  };
}

/**
 * Range parameters for a mode, scaled by adaptive survival, with the centre shifted against an
 * inventory imbalance: holding mostly HBAR moves the range up so more of it is offered for sale.
 */
export function paramsFor(
  mode: Exclude<Mode, "pause">,
  hbarShare: number | null,
  survival: { readonly widthMultiplier: number; readonly sizeMultiplier: number },
): ModeParams & { readonly centreOffsetTicks: number } {
  const base = MODE_PARAMS[mode];
  const imbalance = hbarShare === null ? 0 : Math.max(-1, Math.min(1, (hbarShare - 0.5) * 2));
  return {
    halfWidthTicks: Math.round(base.halfWidthTicks * survival.widthMultiplier),
    maxDistanceTicks: Math.round(base.maxDistanceTicks * survival.widthMultiplier),
    sizeFraction: base.sizeFraction * survival.sizeMultiplier,
    maxSkewTicks: base.maxSkewTicks,
    centreOffsetTicks: Math.round(imbalance * base.maxSkewTicks),
  };
}

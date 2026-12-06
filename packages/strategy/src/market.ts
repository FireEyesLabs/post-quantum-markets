/**
 * Self-derived market features (brief §5.3, tier 1 and 2): realised volatility from the agent's
 * own samples of the pool price, and a news-strength score from headlines. Pure functions.
 */

/** One observation of the pool's tick, at unix seconds `t`. */
export interface TickSample {
  readonly t: number;
  readonly tick: number;
}

const LN_TICK = Math.log(1.0001);

/**
 * Realised volatility of the price per hour, from consecutive tick samples: the square root of
 * the summed squared log returns over the time they span, scaled to one hour. Null with fewer
 * than `minSamples` samples or less than `minSpanSeconds` of history.
 */
export function realisedVolatility(
  samples: readonly TickSample[],
  minSamples = 6,
  minSpanSeconds = 900,
): number | null {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (sorted.length < minSamples || first === undefined || last === undefined) return null;
  const span = last.t - first.t;
  if (span < minSpanSeconds) return null;
  let sumSquares = 0;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev === undefined || curr === undefined) continue;
    const r = (curr.tick - prev.tick) * LN_TICK;
    sumSquares += r * r;
  }
  return Math.sqrt((sumSquares / span) * 3_600);
}

export interface Headline {
  readonly title: string;
  /** Unix seconds. */
  readonly published: number;
  readonly source: string;
  readonly link: string;
}

/** Words that signal market-moving news, with their weight. Matched as whole words, case-insensitive. */
const SHOCK_TERMS: readonly (readonly [RegExp, number])[] = [
  [/\b(hack(ed)?|exploit(ed)?|drain(ed)?|breach)\b/i, 0.6],
  [/\b(crash(es|ed)?|plunge[sd]?|collapse[sd]?|liquidat(ion|ed|ions))\b/i, 0.5],
  [/\b(sec|lawsuit|charges?|ban(s|ned)?|delist(s|ed|ing)?)\b/i, 0.4],
  [/\b(outage|halt(s|ed)?|paused?|depeg(ged|s)?)\b/i, 0.5],
  [/\b(surge[sd]?|soar(s|ed)?|rall(y|ies|ied)|etf)\b/i, 0.3],
];
const RELEVANT = /\b(hedera|hbar|hashgraph|saucerswap|usdc|circle|stablecoins?)\b/i;
const MARKET_WIDE = /\b(bitcoin|btc|crypto( market)?|fed|rates?)\b/i;

/**
 * News strength from 0 to 1. Each headline scores its strongest shock term, weighted by
 * relevance (Hedera and USDC count fully, market-wide news half, anything else a fifth) and by
 * age (half-life of `halfLifeHours`). Scores combine as independent chances: 1 − Π(1 − s).
 */
export function newsShock(headlines: readonly Headline[], now: number, halfLifeHours = 6): number {
  let calm = 1;
  for (const h of headlines) {
    const term = Math.max(0, ...SHOCK_TERMS.filter(([re]) => re.test(h.title)).map(([, w]) => w));
    if (term === 0) continue;
    const relevance = RELEVANT.test(h.title) ? 1 : MARKET_WIDE.test(h.title) ? 0.5 : 0.2;
    const ageHours = Math.max(0, (now - h.published) / 3_600);
    const decay = 0.5 ** (ageHours / halfLifeHours);
    calm *= 1 - Math.min(1, term * relevance * decay);
  }
  return 1 - calm;
}

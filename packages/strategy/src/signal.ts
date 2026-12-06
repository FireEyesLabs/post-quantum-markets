/**
 * The signal sold over x402 (`GET /signal/:pair`): the agent's current view of a market, built
 * from the same numbers it trades on. A pure function so the payload is identical in tests, in
 * the Worker and in the HCS decision record.
 */

import type { Mode, ModeDecision } from "./modes.js";
import { tickToPrice } from "./tick-math.js";

export interface SignalInput {
  readonly pair: string;
  readonly decision: ModeDecision;
  readonly volatilityPerHour: number | null;
  readonly newsShock: number;
  /** Pool tick and spacing; price is token1 per token0, adjusted for decimals. */
  readonly poolTick: number;
  readonly decimals0: number;
  readonly decimals1: number;
  /** Reference price from an oracle in the same units, or null. */
  readonly referencePrice: number | null;
  /** The range the agent would quote now, or null when paused. */
  readonly suggestedRange: { readonly tickLower: number; readonly tickUpper: number } | null;
  /** Unix seconds. */
  readonly generatedAt: number;
  readonly dataAgeSeconds: number;
  /** The agent's HCS-14 identifier. */
  readonly agent: string;
}

export interface Signal {
  readonly version: 1;
  readonly pair: string;
  readonly mode: Mode;
  readonly rationale: string;
  readonly confidence: number;
  readonly volatilityPerHour: number | null;
  readonly newsShock: number;
  readonly poolPrice: number;
  readonly referencePrice: number | null;
  readonly deviation: number | null;
  readonly suggestedRange: {
    readonly tickLower: number;
    readonly tickUpper: number;
    readonly priceLower: number;
    readonly priceUpper: number;
    /** Half the range's width as a share of the pool price: the quote's spread. */
    readonly halfSpread: number;
  } | null;
  readonly generatedAt: string;
  readonly dataAgeSeconds: number;
  readonly agent: string;
  readonly disclaimer: string;
}

const round = (x: number, digits: number): number => Number(x.toPrecision(digits));

export function buildSignal(input: SignalInput): Signal {
  const price = (tick: number): number => tickToPrice(tick, input.decimals0, input.decimals1);
  const poolPrice = price(input.poolTick);
  const deviation =
    input.referencePrice === null || input.referencePrice <= 0
      ? null
      : Math.abs(poolPrice - input.referencePrice) / input.referencePrice;
  const r = input.suggestedRange;
  const range =
    r === null || input.decision.mode === "pause"
      ? null
      : {
          tickLower: r.tickLower,
          tickUpper: r.tickUpper,
          priceLower: round(price(r.tickLower), 6),
          priceUpper: round(price(r.tickUpper), 6),
          halfSpread: round((price(r.tickUpper) - price(r.tickLower)) / 2 / poolPrice, 4),
        };
  return {
    version: 1,
    pair: input.pair,
    mode: input.decision.mode,
    rationale: input.decision.rationale,
    confidence: round(1 - input.decision.ambiguity, 3),
    volatilityPerHour: input.volatilityPerHour === null ? null : round(input.volatilityPerHour, 4),
    newsShock: round(input.newsShock, 3),
    poolPrice: round(poolPrice, 6),
    referencePrice: input.referencePrice === null ? null : round(input.referencePrice, 6),
    deviation: deviation === null ? null : round(deviation, 4),
    suggestedRange: range,
    generatedAt: new Date(input.generatedAt * 1_000).toISOString(),
    dataAgeSeconds: Math.round(input.dataAgeSeconds),
    agent: input.agent,
    disclaimer: "Testnet market view from an autonomous agent. Not financial advice.",
  };
}

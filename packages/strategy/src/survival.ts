/**
 * Adaptive survival (brief §5.4). As the agent's own balance falls it spends less: wider
 * ranges, smaller positions, cheaper inference and a slower Brain. Below a floor it withdraws
 * its liquidity, posts a final signed statement to HCS and stops.
 */

export type SurvivalTier = "normal" | "lean" | "critical" | "terminal";

export interface SurvivalThresholds {
  /** Below these total values (tinybars of HBAR-equivalent) the agent enters each tier. */
  readonly leanBelowTinybar: bigint;
  readonly criticalBelowTinybar: bigint;
  readonly terminalBelowTinybar: bigint;
}

export interface SurvivalState {
  readonly tier: SurvivalTier;
  readonly widthMultiplier: number;
  readonly sizeMultiplier: number;
  /** Highest inference rung allowed: 1 rules only, 2 small model, 3 strong model. */
  readonly maxRung: 1 | 2 | 3;
  /** Multiplier on the Brain's interval. */
  readonly brainIntervalMultiplier: number;
  /** Withdraw everything, post the final statement and stop. */
  readonly shutDown: boolean;
}

const TIERS: Readonly<Record<SurvivalTier, Omit<SurvivalState, "tier">>> = {
  normal: {
    widthMultiplier: 1,
    sizeMultiplier: 1,
    maxRung: 3,
    brainIntervalMultiplier: 1,
    shutDown: false,
  },
  lean: {
    widthMultiplier: 1.25,
    sizeMultiplier: 0.7,
    maxRung: 2,
    brainIntervalMultiplier: 2,
    shutDown: false,
  },
  critical: {
    widthMultiplier: 1.5,
    sizeMultiplier: 0.4,
    maxRung: 1,
    brainIntervalMultiplier: 6,
    shutDown: false,
  },
  terminal: {
    widthMultiplier: 1.5,
    sizeMultiplier: 0,
    maxRung: 1,
    brainIntervalMultiplier: 6,
    shutDown: true,
  },
};

/**
 * The tier for the agent's total value: native HBAR, WHBAR, its position and other tokens, all
 * in tinybars of HBAR. Treasury funds are not counted: the agent must survive on what it holds.
 */
export function survivalState(totalTinybar: bigint, t: SurvivalThresholds): SurvivalState {
  const tier: SurvivalTier =
    totalTinybar < t.terminalBelowTinybar
      ? "terminal"
      : totalTinybar < t.criticalBelowTinybar
        ? "critical"
        : totalTinybar < t.leanBelowTinybar
          ? "lean"
          : "normal";
  return { tier, ...TIERS[tier] };
}

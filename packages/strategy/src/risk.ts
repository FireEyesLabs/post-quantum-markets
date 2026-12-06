/**
 * Risk (brief §5.4): deterministic limits with a veto over everything the Strategist and the
 * range manager propose. Its verdict is applied in code before any transaction; a model never
 * sees a tool it could use to get around it (D-43).
 */

export interface RiskLimits {
  /** Largest HBAR-side position, in tinybars. */
  readonly maxPositionTinybar: bigint;
  /** Most of the inventory value allowed on one side before sizes are cut, 0.5 to 1. */
  readonly maxOneSidedShare: number;
  readonly maxHourlyLossUsd: number;
  readonly maxDailyLossUsd: number;
  /** Data older than this stops new positions. */
  readonly maxDataAgeSeconds: number;
  /** The capital cap: most value the agent may hold outside the treasury, in USD. */
  readonly capitalCapUsd: number;
}

export interface RiskInput {
  /** Proposed HBAR-side size of the next position, tinybars. */
  readonly proposedPositionTinybar: bigint;
  /** Share of inventory value in HBAR; null when nothing is held. */
  readonly hbarShare: number | null;
  /** Profit and loss, net of deposits, over the last hour and day, USD (negative is a loss). */
  readonly pnlHourUsd: number | null;
  readonly pnlDayUsd: number | null;
  readonly dataAgeSeconds: number;
  /** Total value held by the agent's account, USD. */
  readonly agentValueUsd: number;
}

export interface RiskVerdict {
  /** New positions may be opened. */
  readonly allowNew: boolean;
  /** Withdraw the open position now. */
  readonly closeNow: boolean;
  /** Multiplier for the next position's size, 0 to 1. */
  readonly sizeMultiplier: number;
  readonly reasons: readonly string[];
}

export function assessRisk(input: RiskInput, limits: RiskLimits): RiskVerdict {
  const reasons: string[] = [];
  let allowNew = true;
  let closeNow = false;
  let sizeMultiplier = 1;

  if (input.pnlHourUsd !== null && input.pnlHourUsd < -limits.maxHourlyLossUsd) {
    reasons.push(
      `hourly loss $${(-input.pnlHourUsd).toFixed(4)} exceeds $${limits.maxHourlyLossUsd.toFixed(4)}`,
    );
    allowNew = false;
    closeNow = true;
  }
  if (input.pnlDayUsd !== null && input.pnlDayUsd < -limits.maxDailyLossUsd) {
    reasons.push(
      `daily loss $${(-input.pnlDayUsd).toFixed(4)} exceeds $${limits.maxDailyLossUsd.toFixed(4)}`,
    );
    allowNew = false;
    closeNow = true;
  }
  if (input.dataAgeSeconds > limits.maxDataAgeSeconds) {
    reasons.push(`data is ${String(Math.round(input.dataAgeSeconds))} s old`);
    allowNew = false;
  }
  if (input.agentValueUsd > limits.capitalCapUsd) {
    reasons.push(
      `agent holds $${input.agentValueUsd.toFixed(2)}, over the capital cap of $${limits.capitalCapUsd.toFixed(2)}`,
    );
    allowNew = false;
  }
  if (input.hbarShare !== null) {
    const oneSided = Math.max(input.hbarShare, 1 - input.hbarShare);
    if (oneSided > limits.maxOneSidedShare) {
      reasons.push(
        `${(oneSided * 100).toFixed(0)}% of inventory on one side, over ${(limits.maxOneSidedShare * 100).toFixed(0)}%`,
      );
      sizeMultiplier = Math.min(sizeMultiplier, 0.5);
    }
  }
  if (input.proposedPositionTinybar > limits.maxPositionTinybar) {
    const cut =
      Number((limits.maxPositionTinybar * 10_000n) / input.proposedPositionTinybar) / 10_000;
    reasons.push(`proposed size over the position limit; cut to ${(cut * 100).toFixed(0)}%`);
    sizeMultiplier = Math.min(sizeMultiplier, cut);
  }
  if (reasons.length === 0) reasons.push("within all limits");
  return { allowNew, closeNow, sizeMultiplier, reasons };
}

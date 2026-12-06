/**
 * The cost-benefit gate (brief §5.3). A paid input (data or inference) is bought only when its
 * expected value exceeds its price plus a safety margin. Every verdict carries the numbers it was
 * based on, so the decision written to HCS can be checked by anyone.
 *
 * Expected value is the loss the input could help avoid plus the fee income it could help keep,
 * over the decision horizon, scaled by how much the agent does not already know:
 *
 *   uncertainty = max(staleness, ambiguity)                      (0 to 1)
 *   move        = volatility per hour × sqrt(horizon hours)      (expected price move, a fraction)
 *   EV          = uncertainty × (inventory at risk × move × avoidable share
 *                                + fee income per hour × horizon × fee share)
 *
 * With fresh, unambiguous free data the uncertainty is zero and nothing is bought.
 */

export interface GateInput {
  /** What the input costs, in US dollars. */
  readonly priceUsd: number;
  /** Value of the inventory exposed to price moves (the position plus idle tokens), in USD. */
  readonly inventoryAtRiskUsd: number;
  /** Fee income the position is earning, in USD per hour. */
  readonly feeIncomeUsdPerHour: number;
  /** Realised volatility of the price, as a fraction per hour (0.01 = 1%). */
  readonly volatilityPerHour: number;
  /** How stale or incomplete the free data is: 0 fresh and complete, 1 missing. */
  readonly staleness: number;
  /** How unsure the deterministic rules are about the market mode: 0 sure, 1 a coin toss. */
  readonly ambiguity: number;
}

export interface GatePolicy {
  /** Hours the decision informed by the input stays in force. */
  readonly horizonHours: number;
  /** Share of an adverse move a better-informed decision could avoid. */
  readonly avoidableShare: number;
  /** Share of fee income a better-informed decision could keep. */
  readonly feeShare: number;
  /** Required margin over the price: 0.5 means EV must exceed 1.5 × price. */
  readonly safetyMargin: number;
}

export const DEFAULT_GATE_POLICY: GatePolicy = {
  horizonHours: 1,
  avoidableShare: 0.5,
  feeShare: 0.25,
  safetyMargin: 0.5,
};

export interface GateVerdict {
  readonly buy: boolean;
  readonly expectedValueUsd: number;
  readonly thresholdUsd: number;
  readonly uncertainty: number;
  readonly expectedMove: number;
  readonly reason: string;
}

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 1);
const nonNegative = (x: number): number => (Number.isFinite(x) && x > 0 ? x : 0);

/** Decides whether a paid input is worth its price. */
export function costBenefitGate(
  input: GateInput,
  policy: GatePolicy = DEFAULT_GATE_POLICY,
): GateVerdict {
  const uncertainty = Math.max(clamp01(input.staleness), clamp01(input.ambiguity));
  const expectedMove = nonNegative(input.volatilityPerHour) * Math.sqrt(policy.horizonHours);
  const lossAvoided = nonNegative(input.inventoryAtRiskUsd) * expectedMove * policy.avoidableShare;
  const feesKept = nonNegative(input.feeIncomeUsdPerHour) * policy.horizonHours * policy.feeShare;
  const expectedValueUsd = uncertainty * (lossAvoided + feesKept);
  const thresholdUsd = nonNegative(input.priceUsd) * (1 + policy.safetyMargin);
  const buy = expectedValueUsd > thresholdUsd;
  const reason =
    uncertainty === 0
      ? "free data is fresh and the mode is clear"
      : buy
        ? `expected value $${expectedValueUsd.toFixed(6)} exceeds $${thresholdUsd.toFixed(6)} (price plus margin)`
        : `expected value $${expectedValueUsd.toFixed(6)} does not exceed $${thresholdUsd.toFixed(6)} (price plus margin)`;
  return { buy, expectedValueUsd, thresholdUsd, uncertainty, expectedMove, reason };
}

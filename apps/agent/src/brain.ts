/**
 * The Brain (brief §5.3–5.4): Scout, Strategist, Risk and adaptive survival, run on a slower
 * cadence than the market loop. It reads free data first, buys a paid input only when the
 * cost-benefit gate approves, and turns its view into an `LpDirective` the range manager applies
 * on every step until the next run. It also prepares the inputs of the paid signal and a
 * mark-to-market valuation for the ledger.
 *
 * All I/O is injected, so the whole run can be tested without a network.
 */
import type { InferenceResult, FeedReading, HeadlineResult, Payment } from "@pqm/data";
import type { LpDirective, LpEvent, LpSnapshot } from "@pqm/hedera";
import { entityIdToAddress, type NetworkConfig } from "@pqm/shared";
import {
  assessRisk,
  chooseRange,
  combineOpinion,
  costBenefitGate,
  DEFAULT_THRESHOLDS,
  getAmountsForLiquidity,
  getSqrtRatioAtTick,
  newsShock,
  paramsFor,
  realisedVolatility,
  ruleMode,
  survivalState,
  tickToPrice,
  type GateVerdict,
  type Headline,
  type Mode,
  type ModeDecision,
  type RiskVerdict,
  type SurvivalState,
  type TickSample,
} from "@pqm/strategy";

/** What the Brain keeps between runs (Durable Object storage). */
export interface BrainMemory {
  readonly lastRunAt: number | null;
  /** Survival tier of the last run, which sets the interval to the next. */
  readonly lastBrainIntervalMultiplier: number;
  /** Valuations, one per run, for P&L over the last hour and day. */
  readonly marks: readonly NavMark[];
  /** Deposits into the agent (treasury releases), cumulative, in USD at the time received. */
  readonly inflowsUsd: number;
  readonly spentDay: string | null;
  readonly spentTodayUsd: number;
  readonly headlines: { readonly fetchedAt: number; readonly items: readonly Headline[] } | null;
  readonly lastLogged: { readonly at: number; readonly key: string } | null;
  readonly lastMarkLoggedAt: number | null;
  /** Set once the survival floor is reached; the loop winds down and stops. */
  readonly shutDown: boolean;
}

export const EMPTY_BRAIN_MEMORY: BrainMemory = {
  lastRunAt: null,
  lastBrainIntervalMultiplier: 1,
  marks: [],
  inflowsUsd: 0,
  spentDay: null,
  spentTodayUsd: 0,
  headlines: null,
  lastLogged: null,
  lastMarkLoggedAt: null,
  shutDown: false,
};

export interface NavMark {
  readonly t: number;
  readonly navUsd: number;
  readonly inflowsUsd: number;
}

export interface Valuation {
  /** Everything the agent holds, in tinybars of HBAR. */
  readonly totalTinybar: bigint;
  /** HBAR held as native coin (gas money), WHBAR, and in the position. */
  readonly nativeTinybar: bigint;
  readonly inventoryHbarTinybar: bigint;
  /** The pool's other token held idle and in the position, atomic units. */
  readonly inventoryOtherAtomic: bigint;
  /** Share of the LP inventory (excluding native gas money) held as HBAR; null if none. */
  readonly hbarShare: number | null;
  readonly usdcPerHbar: number;
  readonly hbarUsd: number;
  readonly navUsd: number;
  readonly inventoryUsd: number;
}

/** Prices a snapshot. The other token is assumed USD-pegged (USDC). */
export function valueSnapshot(
  snapshot: LpSnapshot,
  hbarIs0: boolean,
  otherDecimals: number,
  hbarUsd: number | null,
): Valuation {
  const { pool, position } = snapshot;
  const price0in1 = tickToPrice(
    pool.tick,
    hbarIs0 ? 8 : otherDecimals,
    hbarIs0 ? otherDecimals : 8,
  );
  const usdcPerHbar = hbarIs0 ? price0in1 : 1 / price0in1;
  let posHbar = 0n;
  let posOther = 0n;
  if (position !== null) {
    const amounts = getAmountsForLiquidity(
      pool.sqrtPriceX96,
      getSqrtRatioAtTick(position.tickLower),
      getSqrtRatioAtTick(position.tickUpper),
      position.liquidity,
    );
    const a0 = amounts.amount0 + position.tokensOwed0;
    const a1 = amounts.amount1 + position.tokensOwed1;
    posHbar = hbarIs0 ? a0 : a1;
    posOther = hbarIs0 ? a1 : a0;
  }
  const inventoryHbarTinybar = snapshot.whbar + posHbar;
  const inventoryOtherAtomic = snapshot.otherToken + posOther;
  const otherAsTinybar = BigInt(
    Math.floor((Number(inventoryOtherAtomic) / 10 ** otherDecimals / usdcPerHbar) * 1e8),
  );
  const inventoryTinybar = inventoryHbarTinybar + otherAsTinybar;
  const totalTinybar = snapshot.hbarTinybars + inventoryTinybar;
  const usd = hbarUsd ?? usdcPerHbar;
  return {
    totalTinybar,
    nativeTinybar: snapshot.hbarTinybars,
    inventoryHbarTinybar,
    inventoryOtherAtomic,
    hbarShare:
      inventoryTinybar === 0n ? null : Number(inventoryHbarTinybar) / Number(inventoryTinybar),
    usdcPerHbar,
    hbarUsd: usd,
    navUsd: (Number(totalTinybar) / 1e8) * usd,
    inventoryUsd: (Number(inventoryTinybar) / 1e8) * usd,
  };
}

/** P&L over the last `seconds`, net of deposits; null without a mark old enough. */
export function pnlOver(marks: readonly NavMark[], now: NavMark, seconds: number): number | null {
  // The newest mark at least `seconds` old, allowing 10% slack for the Brain's cadence.
  const cutoff = now.t - seconds * 0.9;
  const then = [...marks].reverse().find((m) => m.t <= cutoff);
  if (then === undefined) return null;
  return now.navUsd - then.navUsd - (now.inflowsUsd - then.inflowsUsd);
}

export interface BrainDeps {
  readonly config: NetworkConfig;
  /** Chainlink HBAR/USD and USDC/USD; null when the read failed. */
  readonly readReference: () => Promise<{ hbarUsd: FeedReading; usdcUsd: FeedReading } | null>;
  readonly fetchHeadlines: (now: number) => Promise<HeadlineResult>;
  /** Paid inference; null when paid inputs are disabled or the agent has no key. */
  readonly askModel:
    | ((
        model: string,
        summary: string,
        pay: readonly ("usdc" | "hbar")[],
      ) => Promise<InferenceResult>)
    | null;
  /** The capital cap in USD, from a secret; null when it is not set (fails closed). */
  readonly capitalCapUsd: number | null;
}

export interface BrainInput {
  readonly now: number;
  readonly snapshot: LpSnapshot;
  readonly samples: readonly TickSample[];
  readonly memory: BrainMemory;
  /** Operator-requested purchase that skips the gate (labelled as such on the ledger). */
  readonly forcePaid?: boolean;
}

export interface SignalState {
  readonly decision: ModeDecision;
  readonly volatilityPerHour: number | null;
  readonly newsShock: number;
  readonly poolTick: number;
  readonly decimals0: number;
  readonly decimals1: number;
  readonly referencePrice: number | null;
  readonly suggestedRange: { readonly tickLower: number; readonly tickUpper: number } | null;
  readonly generatedAt: number;
}

export interface BrainResult {
  readonly directive: LpDirective;
  readonly memory: BrainMemory;
  readonly events: readonly LpEvent[];
  readonly signal: SignalState;
  readonly survival: SurvivalState;
  readonly risk: RiskVerdict;
  readonly valuation: Valuation;
  readonly mode: Mode;
}

const HEADLINE_REFRESH_SECONDS = 900;
const VOL_WINDOW_SECONDS = 3 * 3_600;
const MARK_RETENTION_SECONDS = 25 * 3_600;
const MARK_LOG_SECONDS = 3_600;
const HEARTBEAT_SECONDS = 3_600;

/** Paying asset order: HBAR while the agent has HBAR to spare above its gas floor, else USDC. */
function payOrder(snapshot: LpSnapshot, config: NetworkConfig): ("usdc" | "hbar")[] {
  const spare = snapshot.hbarTinybars - BigInt(config.lp.gasFloorTinybar);
  const order: ("usdc" | "hbar")[] = [];
  if (spare > BigInt(config.brain.paid.hbarMaxTinybar)) order.push("hbar");
  if (snapshot.otherToken >= BigInt(config.brain.paid.usdcMaxAtomic)) order.push("usdc");
  return order;
}

function paymentUsd(payment: Payment, usdcToken: string, hbarUsd: number): number {
  if (payment.asset === usdcToken) return Number(payment.amount) / 1e6;
  return (Number(payment.amount) / 1e8) * hbarUsd;
}

export async function runBrain(input: BrainInput, deps: BrainDeps): Promise<BrainResult> {
  const { now, snapshot, memory } = input;
  const { config } = deps;
  const brain = config.brain;
  const venue = config.saucerswapV2;
  if (venue === null) throw new Error("saucerswapV2 not configured");
  const hbarIs0 =
    snapshot.pool.token0.toLowerCase() === entityIdToAddress(venue.whbarToken).toLowerCase();
  const otherAddress = hbarIs0 ? snapshot.pool.token1 : snapshot.pool.token0;
  const other = config.tokens.find((t) => t.address.toLowerCase() === otherAddress.toLowerCase());
  if (other?.entityId == null) throw new Error("pool token is not configured");
  const events: LpEvent[] = [];
  const day = new Date(now * 1_000).toISOString().slice(0, 10);
  let spentTodayUsd = memory.spentDay === day ? memory.spentTodayUsd : 0;

  // Scout: free sources first.
  const reference = await deps.readReference().catch(() => null);
  const refAge =
    reference === null
      ? null
      : now - Math.min(reference.hbarUsd.updatedAt, reference.usdcUsd.updatedAt);
  const refFresh = refAge !== null && refAge <= brain.chainlink.maxAgeSeconds;
  const referenceUsdcPerHbar =
    reference !== null && refFresh ? reference.hbarUsd.price / reference.usdcUsd.price : null;

  let headlines = memory.headlines;
  let headlineFailures = 0;
  if (headlines === null || now - headlines.fetchedAt >= HEADLINE_REFRESH_SECONDS) {
    const fetched = await deps.fetchHeadlines(now).catch(() => null);
    headlineFailures = fetched === null ? brain.feeds.length : fetched.failures.length;
    if (fetched !== null && fetched.headlines.length + fetched.failures.length > 0) {
      headlines = { fetchedAt: now, items: fetched.headlines.slice(0, 40) };
    }
  }
  const shock = newsShock(headlines?.items ?? [], now);

  const recent = input.samples.filter((s) => now - s.t <= VOL_WINDOW_SECONDS);
  const vol = realisedVolatility(recent);
  const valuation = valueSnapshot(
    snapshot,
    hbarIs0,
    other.decimals,
    reference !== null && refFresh ? reference.hbarUsd.price : null,
  );
  const deviation =
    referenceUsdcPerHbar === null
      ? null
      : Math.abs(valuation.usdcPerHbar - referenceUsdcPerHbar) / referenceUsdcPerHbar;
  const survival = survivalState(valuation.totalTinybar, {
    leanBelowTinybar: BigInt(brain.survival.leanBelowTinybar),
    criticalBelowTinybar: BigInt(brain.survival.criticalBelowTinybar),
    terminalBelowTinybar: BigInt(brain.survival.terminalBelowTinybar),
  });

  // Strategist, rung 1.
  const rules = ruleMode({
    volatilityPerHour: vol,
    priceDeviation: deviation,
    newsShock: shock,
    dataAgeSeconds: 0,
    hbarShare: valuation.hbarShare,
  });

  // Rungs 2 and 3, behind the cost-benefit gate.
  const usdcToken = other.entityId;
  const capsUsd = Math.max(
    Number(brain.paid.usdcMaxAtomic) / 1e6,
    (Number(brain.paid.hbarMaxTinybar) / 1e8) * valuation.hbarUsd,
  );
  const staleness = Math.min(1, (refFresh ? 0 : 0.5) + (headlineFailures > 0 ? 0.25 : 0));
  const oneSided =
    valuation.hbarShare === null ? 0 : Math.max(valuation.hbarShare, 1 - valuation.hbarShare);
  const wantStrong = shock >= DEFAULT_THRESHOLDS.newsAbove / 2 || oneSided > 0.8;
  const strongModel = brain.paid.inference.strongModel;
  const rung: 2 | 3 = wantStrong && strongModel !== null && survival.maxRung >= 3 ? 3 : 2;
  const model = rung === 3 && strongModel !== null ? strongModel : brain.paid.inference.smallModel;
  let gate: GateVerdict | null = null;
  let paidNote: string;
  let inference: InferenceResult | null = null;
  let decision = rules;
  if (rules.hardPause) {
    paidNote = "hard pause from free data; no paid input can lift it";
  } else if (!brain.paid.enabled || deps.askModel === null) {
    paidNote = "paid inputs disabled";
  } else if (survival.maxRung < 2) {
    paidNote = `survival tier ${survival.tier} allows rules only`;
  } else {
    gate = costBenefitGate({
      priceUsd: capsUsd,
      inventoryAtRiskUsd: valuation.inventoryUsd,
      // Fee income is not yet estimated per hour; leaving it out understates the value of a
      // paid input, so the gate errs towards not buying (D-43).
      feeIncomeUsdPerHour: 0,
      volatilityPerHour: vol ?? DEFAULT_THRESHOLDS.volatileAbove,
      staleness,
      ambiguity: rules.ambiguity,
    });
    const order = payOrder(snapshot, config);
    const budget = Number(brain.paid.dailyBudgetUsd);
    if (!gate.buy && input.forcePaid !== true) {
      paidNote = `gate: skip (${gate.reason})`;
    } else if (spentTodayUsd + capsUsd > budget) {
      paidNote = `daily budget of $${budget.toFixed(4)} would be exceeded`;
    } else if (order.length === 0) {
      paidNote = "no balance to pay with above the gas floor";
    } else {
      paidNote =
        input.forcePaid === true && !gate.buy
          ? "operator-forced test purchase (gate said skip)"
          : `gate: buy rung ${String(rung)} (${gate.reason})`;
      const summary = [
        `Pool price ${valuation.usdcPerHbar.toFixed(6)} USDC per HBAR` +
          (referenceUsdcPerHbar === null
            ? "; no fresh oracle price."
            : `; Chainlink ${referenceUsdcPerHbar.toFixed(6)}.`),
        `Realised volatility ${vol === null ? "unknown" : `${(vol * 100).toFixed(2)}% per hour`}.`,
        `News score ${shock.toFixed(2)} (0 calm to 1 severe). Inventory ${((valuation.hbarShare ?? 0.5) * 100).toFixed(0)}% HBAR.`,
        `Rules say ${rules.mode}: ${rules.rationale}.`,
        "Recent headlines:",
        ...(headlines?.items ?? []).slice(0, 8).map((h) => `- ${h.title.slice(0, 160)}`),
      ].join("\n");
      inference = await deps.askModel(model, summary, order);
      if (inference.payment !== null) {
        const usd = paymentUsd(inference.payment, usdcToken, valuation.hbarUsd);
        spentTodayUsd += usd;
        events.push({
          role: "ledger",
          kind: "cost",
          data: {
            category: "x402_inference",
            seller: new URL(brain.paid.inference.endpoint).host,
            model,
            asset: inference.payment.asset,
            amount: inference.payment.amount.toString(),
            usd: usd.toFixed(6),
            payTo: inference.payment.payTo,
            tx: inference.payment.transaction,
            settled: inference.payment.settled,
            forced: input.forcePaid === true && !gate.buy,
          },
        });
      }
      decision = combineOpinion(rules, inference.opinion);
    }
  }

  // Risk.
  const mark: NavMark = { t: now, navUsd: valuation.navUsd, inflowsUsd: memory.inflowsUsd };
  const marks = [...memory.marks.filter((m) => now - m.t <= MARK_RETENTION_SECONDS), mark];
  const params =
    decision.mode === "pause" ? null : paramsFor(decision.mode, valuation.hbarShare, survival);
  const maxHbar = BigInt(config.lp.maxHbarTinybar);
  const proposed = BigInt(Math.round(Number(maxHbar) * (params?.sizeFraction ?? 0)));
  const risk = assessRisk(
    {
      proposedPositionTinybar: proposed,
      hbarShare: valuation.hbarShare,
      pnlHourUsd: pnlOver(memory.marks, mark, 3_600),
      pnlDayUsd: pnlOver(memory.marks, mark, 86_400),
      dataAgeSeconds: 0,
      agentValueUsd: valuation.navUsd,
    },
    {
      maxPositionTinybar: maxHbar,
      maxOneSidedShare: brain.risk.maxOneSidedShare,
      maxHourlyLossUsd: brain.risk.maxHourlyLossUsd,
      maxDailyLossUsd: brain.risk.maxDailyLossUsd,
      maxDataAgeSeconds: brain.risk.maxDataAgeSeconds,
      // No cap set: nothing new is opened (fail closed).
      capitalCapUsd: deps.capitalCapUsd ?? 0,
    },
  );
  const riskReasons =
    deps.capitalCapUsd === null ? [...risk.reasons, "capital cap secret is not set"] : risk.reasons;

  const shutDown = memory.shutDown || survival.shutDown;
  const pause = decision.mode === "pause";
  const directive: LpDirective = {
    ...(params === null
      ? {}
      : {
          halfWidthTicks: params.halfWidthTicks,
          maxDistanceTicks: params.maxDistanceTicks,
          centreOffsetTicks: params.centreOffsetTicks,
          sizeFraction: params.sizeFraction * risk.sizeMultiplier,
        }),
    allowNew: risk.allowNew && !shutDown && !pause && deps.capitalCapUsd !== null,
    closeNow: risk.closeNow || shutDown || (pause && decision.hardPause),
    reason: shutDown
      ? "survival floor reached"
      : pause
        ? decision.rationale
        : riskReasons.join("; "),
  };

  const suggested =
    params === null
      ? null
      : (chooseRange(
          snapshot.pool.tick,
          snapshot.pool.tickSpacing,
          params.halfWidthTicks,
          true,
          true,
          params.centreOffsetTicks,
        )?.range ?? null);

  // The decision record: on a change, on any paid-input consideration, or hourly.
  const key = JSON.stringify([
    decision.mode,
    survival.tier,
    directive.allowNew,
    directive.closeNow,
    params?.halfWidthTicks ?? null,
  ]);
  const considered = gate !== null && gate.uncertainty > 0;
  const due =
    memory.lastLogged === null ||
    memory.lastLogged.key !== key ||
    considered ||
    inference !== null ||
    now - memory.lastLogged.at >= HEARTBEAT_SECONDS;
  if (due) {
    events.push({
      role: "decisions",
      kind: "brain.decision",
      data: {
        mode: decision.mode,
        rationale: decision.rationale,
        rulesMode: rules.mode,
        ambiguity: Number(rules.ambiguity.toFixed(3)),
        features: {
          volatilityPerHour: vol === null ? null : Number(vol.toFixed(5)),
          deviation: deviation === null ? null : Number(deviation.toFixed(5)),
          newsShock: Number(shock.toFixed(3)),
          referenceAgeSeconds: refAge,
          hbarShare: valuation.hbarShare === null ? null : Number(valuation.hbarShare.toFixed(3)),
        },
        paid: {
          note: paidNote,
          gate:
            gate === null
              ? null
              : {
                  buy: gate.buy,
                  expectedValueUsd: gate.expectedValueUsd.toFixed(6),
                  thresholdUsd: gate.thresholdUsd.toFixed(6),
                  uncertainty: Number(gate.uncertainty.toFixed(3)),
                },
          opinion: inference?.opinion ?? null,
          error: inference?.error ?? null,
        },
        risk: riskReasons,
        survival: survival.tier,
        directive,
      },
    });
  }
  let lastMarkLoggedAt = memory.lastMarkLoggedAt;
  if (lastMarkLoggedAt === null || now - lastMarkLoggedAt >= MARK_LOG_SECONDS) {
    lastMarkLoggedAt = now;
    events.push({
      role: "ledger",
      kind: "mark",
      data: {
        navUsd: valuation.navUsd.toFixed(6),
        hbarUsd: valuation.hbarUsd.toFixed(6),
        priceSource: reference !== null && refFresh ? "chainlink" : "pool",
        totalTinybar: valuation.totalTinybar.toString(),
        nativeTinybar: valuation.nativeTinybar.toString(),
        inventoryHbarTinybar: valuation.inventoryHbarTinybar.toString(),
        inventoryOtherAtomic: valuation.inventoryOtherAtomic.toString(),
        inflowsUsd: memory.inflowsUsd.toFixed(6),
        pnlHourUsd: pnlOver(memory.marks, mark, 3_600)?.toFixed(6) ?? null,
        pnlDayUsd: pnlOver(memory.marks, mark, 86_400)?.toFixed(6) ?? null,
      },
    });
  }

  return {
    directive,
    events,
    survival,
    risk: { ...risk, reasons: riskReasons },
    valuation,
    mode: decision.mode,
    signal: {
      decision,
      volatilityPerHour: vol,
      newsShock: shock,
      poolTick: snapshot.pool.tick,
      decimals0: hbarIs0 ? 8 : other.decimals,
      decimals1: hbarIs0 ? other.decimals : 8,
      referencePrice: referenceUsdcPerHbar,
      suggestedRange: suggested,
      generatedAt: now,
    },
    memory: {
      ...memory,
      lastRunAt: now,
      lastBrainIntervalMultiplier: survival.brainIntervalMultiplier,
      marks,
      spentDay: day,
      spentTodayUsd,
      headlines,
      lastLogged: due ? { at: now, key } : memory.lastLogged,
      lastMarkLoggedAt,
      shutDown,
    },
  };
}

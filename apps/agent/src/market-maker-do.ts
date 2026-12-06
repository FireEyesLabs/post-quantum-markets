/**
 * The agent's market loop (brief §5.1). Each tick it runs the SaucerSwap V2 range manager, watches
 * the operating account's HBAR float, asks the operator for a `PQTreasury` top-up when the float
 * runs low, and records the amortised compute cost. It also accepts the operator's signatures,
 * checks them by simulation and submits the releases. Problems are raised as alerts on the
 * operator page (D-40).
 */
import { DurableObject } from "cloudflare:workers";
import { PrivateKey } from "@hiero-ledger/sdk";
import { askModel, fetchHeadlines, PaidClient, readFeed } from "@pqm/data";
import {
  buildReleaseRequest,
  createRelayClients,
  EMPTY_LP_MEMORY,
  MirrorClient,
  RangeManager,
  readTreasuryState,
  sendCall,
  simulateRelease,
  submitRelease,
  type LpDirective,
  type LpMemory,
  type LpSnapshot,
} from "@pqm/hedera";
import { buildSignal, type Signal, type TickSample } from "@pqm/strategy";
import {
  formatUnits,
  requestDigest,
  serializeRequest,
  signatureResponseSchema,
  signingRequestSchema,
  type NetworkConfig,
  type SigningRequest,
  type TopicRole,
} from "@pqm/shared";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { AlertStore, type Alert } from "./alerts.js";
import {
  EMPTY_BRAIN_MEMORY,
  runBrain,
  type BrainMemory,
  type BrainResult,
  type SignalState,
} from "./brain.js";
import { loadConfig, requireSecret, type Env } from "./env.js";

/**
 * `expired`: the operator's nonce moved past the request's, so its signature can never be used.
 * `signed`: a request for another chain (the ENS fleet on Sepolia, D-49) whose signature is
 * stored until the builder's tooling relays it; the Worker holds no gas on that chain.
 */
export type RequestStatus = "pending" | "signed" | "submitted" | "failed" | "expired";

export interface StoredRequest {
  /** The request as JSON text, exactly as the operator downloads it. */
  readonly json: string;
  readonly status: RequestStatus;
  readonly createdAt: string;
  readonly txHash?: string;
  readonly error?: string;
  /** The operator's signature file, for requests relayed outside the Worker. */
  readonly signature?: string;
}

export interface LpStatus {
  readonly enabled: boolean;
  readonly lastDecision: string | null;
  readonly tick: number | null;
  readonly position: {
    readonly tokenId: string;
    readonly tickLower: number;
    readonly tickUpper: number;
    readonly liquidity: string;
  } | null;
  readonly memory: LpMemory;
}

export interface BrainStatus {
  readonly enabled: boolean;
  readonly lastRunAt: string | null;
  readonly mode: string | null;
  readonly survival: string | null;
  readonly navUsd: string | null;
  readonly directive: LpDirective | null;
  readonly risk: readonly string[];
  readonly spentTodayUsd: string;
  readonly shutDown: boolean;
}

export interface LoopStatus {
  readonly enabled: boolean;
  readonly lastTickAt: string | null;
  readonly lastError: string | null;
  readonly floatTinybars: string | null;
  readonly lp: LpStatus;
  readonly brain: BrainStatus;
}

/** The latest directive and when the Brain made it. */
interface StoredDirective {
  readonly directive: LpDirective;
  readonly at: number;
  /** True once the range manager has reviewed the open position against this directive. */
  readonly reviewed?: boolean;
}

/** What `/status` shows of the last Brain run. */
interface BrainLast {
  readonly mode: string;
  readonly survival: string;
  readonly navUsd: string;
  readonly hbarUsd: number;
  readonly risk: readonly string[];
}

const SAMPLE_SPACING_SECONDS = 60;
const SAMPLE_RETENTION_SECONDS = 4 * 3_600;

/** Error with a message safe to show to whoever submitted a signature. */
export class SignatureRejectedError extends Error {
  override readonly name = "SignatureRejectedError";
}

const REQUEST_PREFIX = "request:";

export class MarketMakerDO extends DurableObject<Env> {
  private readonly config: NetworkConfig;
  private readonly mirror: MirrorClient;
  private readonly alerts: AlertStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = loadConfig(env);
    this.mirror = new MirrorClient(this.config.hedera.mirrorNodeUrl);
    this.alerts = new AlertStore(ctx.storage);
  }

  private account() {
    return privateKeyToAccount(
      requireSecret(this.env.AGENT_PRIVATE_KEY, "AGENT_PRIVATE_KEY") as Hex,
    );
  }

  private async log(role: TopicRole, kind: string, data: Record<string, unknown>): Promise<void> {
    await this.env.LEDGER.get(this.env.LEDGER.idFromName(role)).append(role, kind, data);
  }

  /** Starts (or keeps) the alarm loop. */
  async start(): Promise<void> {
    await this.ctx.storage.put("enabled", true);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  async stop(): Promise<void> {
    await this.ctx.storage.put("enabled", false);
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    const enabled = (await this.ctx.storage.get<boolean>("enabled")) ?? false;
    if (!enabled || !this.config.loop.enabled) return;
    try {
      await this.tick();
      await this.ctx.storage.put("lastError", null);
      await this.alerts.clear("loop-error");
    } catch (error) {
      // Recorded for /status, the operator page and the logs; the loop keeps running.
      console.error("market loop tick failed", error);
      await this.ctx.storage.put("lastError", `${new Date().toISOString()} ${String(error)}`);
      await this.alerts.raise("loop-error", "warning", `Market loop error: ${String(error)}`);
    } finally {
      await this.ctx.storage.put("lastTickAt", new Date().toISOString());
      await this.ctx.storage.setAlarm(Date.now() + this.config.loop.alarmIntervalSeconds * 1000);
    }
  }

  private async tick(): Promise<void> {
    const accountId = this.config.agent.accountId;
    if (accountId === null) return;
    await this.recordComputeCost();
    // The Brain and the range manager each run on their own error path, so a data or venue
    // problem never stops the float from being watched.
    await this.brainStep(false);
    await this.lpStep();
    await this.windDownIfShutDown();

    const account = await this.mirror.getAccount(accountId);
    await this.ctx.storage.put("floatTinybars", account.tinybars.toString());
    const configured =
      this.config.contracts.treasury !== null && this.config.operator.subjectId !== null;
    if (!configured) return;
    await this.expireStaleRequests();
    const minimum = BigInt(this.config.treasury.floatMinimumTinybar);
    if (account.tinybars >= minimum) {
      await this.alerts.clear("float-low");
      return;
    }
    const pending = await this.pendingRequests();
    await this.alerts.raise(
      "float-low",
      pending.length > 0 ? "warning" : "info",
      `Working float is ${formatUnits(account.tinybars, 8)} HBAR, below ${formatUnits(minimum, 8)} HBAR.` +
        (pending.length > 0 ? " A top-up request is waiting for your signature." : ""),
    );
    if (pending.length > 0) return;
    await this.createTopUpRequest(BigInt(this.config.treasury.topUpTinybar), account.tinybars);
  }

  /** One step of the SaucerSwap V2 range manager, if enabled (D-39). */
  private async lpStep(): Promise<void> {
    if (!this.config.lp.enabled || this.config.saucerswapV2 === null) return;
    const accountId = this.config.agent.accountId;
    if (accountId === null) return;
    const account = this.account();
    const clients = createRelayClients(this.config, account);
    const manager = new RangeManager({
      config: this.config,
      mirror: this.mirror,
      sender: (call, gas) => sendCall(clients, this.mirror, call, gas),
      agentAddress: account.address,
      agentAccountId: accountId,
    });
    const memory = {
      ...EMPTY_LP_MEMORY,
      ...((await this.ctx.storage.get<LpMemory>("lpMemory")) ?? {}),
    };
    const halted = (await this.ctx.storage.get<boolean>("lpHalted")) ?? false;
    const directive = await this.currentDirective();
    try {
      const result = await manager.step(memory, new Date(), halted, directive);
      // Memory first: if a ledger write fails below, the transaction is not repeated.
      await this.ctx.storage.put("lpMemory", result.memory);
      await this.recordSample(result.snapshot.pool.tick);
      await this.ctx.storage.put("lpLast", summarise(result.decision, result.snapshot));
      for (const event of result.events) {
        const topic = this.config.topics[event.role];
        if (topic !== null) await this.log(event.role, event.kind, event.data);
      }
      if (directive.review === true && result.decision.kind !== "settling") {
        await this.recordReview(directive, result);
      }
      // A settling step proves nothing: after an error the manager waits before trying again.
      if (result.decision.kind !== "settling") await this.alerts.clear("lp-error");
    } catch (error) {
      console.error("range manager step failed", error);
      // A failed transaction may still have landed; wait for the mirror node before retrying.
      await this.ctx.storage.put("lpMemory", {
        ...memory,
        lastActionAt: Math.floor(Date.now() / 1000),
      });
      await this.alerts.raise("lp-error", "warning", `Range manager error: ${String(error)}`);
    }
  }

  /**
   * The Brain's directive for this step. Without the Brain, the configured policy applies. If
   * the Brain has not run for longer than Risk allows, nothing new is opened.
   */
  private async currentDirective(): Promise<LpDirective> {
    if (!this.config.brain.enabled) return {};
    const stored = await this.ctx.storage.get<StoredDirective>("lpDirective");
    const now = Math.floor(Date.now() / 1000);
    if (stored === undefined) return { allowNew: false, reason: "the Brain has not run yet" };
    const age = now - stored.at;
    if (age > this.config.brain.risk.maxDataAgeSeconds) {
      return {
        ...stored.directive,
        allowNew: false,
        reason: `the Brain's view is ${String(age)} s old`,
      };
    }
    return { ...stored.directive, review: stored.reviewed !== true };
  }

  /**
   * Logs the Brain's review of the open position (once per Brain run) on the decisions topic:
   * the inputs, the comparison, Risk's verdict and the transactions it led to.
   */
  private async recordReview(
    directive: LpDirective,
    result: Awaited<ReturnType<RangeManager["step"]>>,
  ): Promise<void> {
    const stored = await this.ctx.storage.get<StoredDirective>("lpDirective");
    if (stored !== undefined) {
      await this.ctx.storage.put<StoredDirective>("lpDirective", { ...stored, reviewed: true });
    }
    const { decision, snapshot, events } = result;
    const position = snapshot.position;
    await this.log("decisions", "brain.review", {
      inputs: {
        tick: snapshot.pool.tick,
        position:
          position === null
            ? null
            : {
                tokenId: position.tokenId.toString(),
                tickLower: position.tickLower,
                tickUpper: position.tickUpper,
                liquidity: position.liquidity.toString(),
              },
        directive: {
          halfWidthTicks: directive.halfWidthTicks ?? null,
          centreOffsetTicks: directive.centreOffsetTicks ?? null,
          sizeFraction: directive.sizeFraction ?? null,
        },
      },
      risk: { allowNew: directive.allowNew !== false, verdict: directive.reason ?? null },
      decision: decision.kind,
      rationale: "reason" in decision ? decision.reason : null,
      range: "range" in decision ? decision.range : null,
      txs: [...new Set(events.flatMap((e) => (typeof e.data.tx === "string" ? [e.data.tx] : [])))],
    });
  }

  /** Keeps one pool tick a minute for four hours, for realised volatility. */
  private async recordSample(tick: number): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const samples = (await this.ctx.storage.get<TickSample[]>("tickSamples")) ?? [];
    const last = samples[samples.length - 1];
    if (last !== undefined && now - last.t < SAMPLE_SPACING_SECONDS) return;
    const kept = samples.filter((s) => now - s.t <= SAMPLE_RETENTION_SECONDS);
    kept.push({ t: now, tick });
    await this.ctx.storage.put("tickSamples", kept);
  }

  private paidClient(): PaidClient | null {
    const key = this.env.AGENT_PRIVATE_KEY;
    const accountId = this.config.agent.accountId;
    const usdc = this.config.tokens.find((t) => t.symbol === "USDC")?.entityId;
    if (key === undefined || accountId === null || usdc == null) return null;
    return new PaidClient({
      accountId,
      privateKey: PrivateKey.fromStringECDSA(key),
      network: this.config.brain.paid.network,
      caps: {
        usdc: { token: usdc, maxAtomic: BigInt(this.config.brain.paid.usdcMaxAtomic) },
        maxTinybar: BigInt(this.config.brain.paid.hbarMaxTinybar),
      },
    });
  }

  private capitalCapUsd(): number | null {
    const raw = this.env.CAPITAL_CAP_USD;
    if (raw === undefined || !/^\d+(\.\d+)?$/.test(raw)) return null;
    return Number(raw);
  }

  /**
   * Runs the Brain when it is due: every `brain.intervalSeconds`, stretched by the survival
   * tier. `force` runs it now; `forcePaid` also lets the operator buy one paid input past the
   * gate, as a labelled test. Returns the result, or null when it did not run.
   */
  private async brainStep(force: boolean, forcePaid = false): Promise<BrainResult | null> {
    const brain = this.config.brain;
    if (!brain.enabled || this.config.saucerswapV2 === null) return null;
    const accountId = this.config.agent.accountId;
    if (accountId === null) return null;
    const now = Math.floor(Date.now() / 1000);
    const memory = {
      ...EMPTY_BRAIN_MEMORY,
      ...((await this.ctx.storage.get<BrainMemory>("brainMemory")) ?? {}),
    };
    const interval = brain.intervalSeconds * memory.lastBrainIntervalMultiplier;
    if (!force && memory.lastRunAt !== null && now - memory.lastRunAt < interval) return null;
    try {
      const account = this.account();
      const manager = new RangeManager({
        config: this.config,
        mirror: this.mirror,
        sender: null,
        agentAddress: account.address,
        agentAccountId: accountId,
      });
      const [snapshot, samples] = await Promise.all([
        manager.snapshot(),
        this.ctx.storage.get<TickSample[]>("tickSamples"),
      ]);
      const paid = brain.paid.enabled ? this.paidClient() : null;
      const result = await runBrain(
        { now, snapshot, samples: samples ?? [], memory, forcePaid },
        {
          config: this.config,
          readReference: async () => {
            const [hbarUsd, usdcUsd] = await Promise.all([
              readFeed(this.mirror, brain.chainlink.hbarUsd),
              readFeed(this.mirror, brain.chainlink.usdcUsd),
            ]);
            return { hbarUsd, usdcUsd };
          },
          fetchHeadlines: (t) => fetchHeadlines((i, n) => fetch(i, n), t, brain.feeds),
          askModel:
            paid === null
              ? null
              : (model, summary, pay) =>
                  askModel(paid, brain.paid.inference.endpoint, model, summary, pay),
          capitalCapUsd: this.capitalCapUsd(),
        },
      );
      // State first, so a failed ledger write cannot cause a second purchase.
      await this.ctx.storage.put("brainMemory", result.memory);
      await this.ctx.storage.put<StoredDirective>("lpDirective", {
        directive: result.directive,
        at: now,
      });
      await this.ctx.storage.put<SignalState>("signalState", result.signal);
      await this.ctx.storage.put<BrainLast>("brainLast", {
        mode: result.mode,
        survival: result.survival.tier,
        navUsd: result.valuation.navUsd.toFixed(4),
        hbarUsd: result.valuation.hbarUsd,
        risk: result.risk.reasons,
      });
      for (const event of result.events) {
        if (this.config.topics[event.role] !== null)
          await this.log(event.role, event.kind, event.data);
      }
      await this.alerts.clear("brain-error");
      if (this.capitalCapUsd() === null) {
        await this.alerts.raise(
          "capital-cap",
          "warning",
          "The CAPITAL_CAP_USD secret is not set, so no new positions are opened.",
        );
      } else await this.alerts.clear("capital-cap");
      if (result.survival.tier !== "normal") {
        await this.alerts.raise(
          "survival",
          result.survival.shutDown ? "critical" : "warning",
          `Adaptive survival: ${result.survival.tier} (agent value ${result.valuation.navUsd.toFixed(4)} USD).`,
        );
      } else await this.alerts.clear("survival");
      return result;
    } catch (error) {
      console.error("brain run failed", error);
      // Counted as a run, so a persistent failure does not retry every tick; the directive
      // ages out and stops new positions.
      await this.ctx.storage.put("brainMemory", { ...memory, lastRunAt: now });
      await this.alerts.raise("brain-error", "warning", `Brain error: ${String(error)}`);
      return null;
    }
  }

  /** Runs the Brain now (admin), returning a plain summary. */
  async runBrainNow(forcePaid: boolean): Promise<{
    ran: boolean;
    mode?: string;
    survival?: string;
    directive?: LpDirective;
    events?: string[];
  }> {
    const result = await this.brainStep(true, forcePaid);
    if (result === null) return { ran: false };
    return {
      ran: true,
      mode: result.mode,
      survival: result.survival.tier,
      directive: result.directive,
      events: result.events.map((e) => e.kind),
    };
  }

  /**
   * After the survival floor is reached and the position is withdrawn: posts a final statement
   * to the decisions topic, seals both ledgers with a signed checkpoint, and stops the loop.
   */
  private async windDownIfShutDown(): Promise<void> {
    const memory = await this.ctx.storage.get<BrainMemory>("brainMemory");
    if (memory?.shutDown !== true) return;
    const lpLast = await this.ctx.storage.get<Omit<LpStatus, "enabled" | "memory">>("lpLast");
    if (lpLast?.position != null) return;
    if ((await this.ctx.storage.get<boolean>("finalStatementPosted")) === true) return;
    await this.ctx.storage.put("finalStatementPosted", true);
    const last = await this.ctx.storage.get<BrainLast>("brainLast");
    await this.log("decisions", "agent.final", {
      statement:
        "The agent reached its survival floor, withdrew its liquidity and stopped. Its remaining funds stay in its operating account; the treasury is unchanged.",
      navUsd: last?.navUsd ?? null,
      at: new Date().toISOString(),
    });
    for (const role of ["ledger", "decisions"] as const) {
      if (this.config.topics[role] !== null) {
        await this.env.LEDGER.get(this.env.LEDGER.idFromName(role)).checkpoint(role);
      }
    }
    await this.alerts.raise(
      "shutdown",
      "critical",
      "The agent reached its survival floor and stopped. Fund it and restart the loop to resume.",
    );
    await this.stop();
  }

  /** The current paid signal, or null before the Brain's first run. */
  async signal(pair: string): Promise<Signal | null> {
    const state = await this.ctx.storage.get<SignalState>("signalState");
    const uaid = this.config.agent.uaid ?? this.config.agent.accountId ?? "unknown";
    if (state === undefined) return null;
    return buildSignal({
      ...state,
      pair,
      decision: state.decision,
      dataAgeSeconds: Math.floor(Date.now() / 1000) - state.generatedAt,
      agent: uaid,
    });
  }

  /**
   * Records an x402 signal sale. Sales from the builder's own accounts are labelled as tests
   * and excluded from counterparty revenue (brief §2).
   */
  /**
   * Records a builder's direct deposit into the agent's account: netted out of P&L like a
   * treasury release, and logged on the ledger so it is never read as revenue.
   */
  async recordDeposit(tinybars: bigint, tx: string, note: string): Promise<{ usd: number }> {
    const last = await this.ctx.storage.get<BrainLast>("brainLast");
    const memory = (await this.ctx.storage.get<BrainMemory>("brainMemory")) ?? EMPTY_BRAIN_MEMORY;
    const usd = (Number(tinybars) / 1e8) * (last?.hbarUsd ?? 0);
    await this.ctx.storage.put("brainMemory", { ...memory, inflowsUsd: memory.inflowsUsd + usd });
    if (this.config.topics.ledger !== null) {
      await this.log("ledger", "deposit", {
        category: "builder_deposit",
        amountTinybars: tinybars.toString(),
        usd: usd.toFixed(6),
        note,
        tx,
      });
    }
    return { usd };
  }

  async recordSale(sale: {
    payer: string | null;
    asset: string;
    amount: string;
    tx: string;
    network: string;
    pair: string;
  }): Promise<void> {
    if (this.config.topics.ledger === null) return;
    const own = new Set(
      [this.config.agent.accountId, ...(this.env.BUILDER_ACCOUNTS ?? "").split(",")]
        .map((a) => a?.trim())
        .filter((a): a is string => a !== undefined && a !== ""),
    );
    const test = sale.payer === null || own.has(sale.payer);
    await this.log("ledger", "revenue", {
      category: "x402_sales",
      test,
      ...sale,
    });
  }

  /** Pauses or resumes new positions; while halted the manager only withdraws. */
  async setLpHalted(halted: boolean): Promise<void> {
    await this.ctx.storage.put("lpHalted", halted);
    if (halted)
      await this.alerts.raise("lp-halted", "info", "Range manager halted by the operator.");
    else await this.alerts.clear("lp-halted");
  }

  /**
   * Marks pending requests whose nonce the operator has already used as expired: their
   * signatures can never be accepted.
   */
  private async expireStaleRequests(): Promise<void> {
    const pending = await this.pendingRequests();
    if (pending.length === 0) return;
    const state = await readTreasuryState(this.mirror, this.config);
    for (const { id, request } of pending) {
      const parsed = signingRequestSchema.parse(JSON.parse(request.json));
      if (parsed.network !== this.config.network) continue;
      if (parsed.nonce < state.nonce) {
        await this.ctx.storage.put<StoredRequest>(`${REQUEST_PREFIX}${id}`, {
          ...request,
          status: "expired",
          error: `nonce ${parsed.nonce.toString()} already used`,
        });
      }
    }
  }

  /** Records the amortised Workers plan cost once per UTC day (D-02). */
  private async recordComputeCost(): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    if ((await this.ctx.storage.get<string>("computeDay")) === day) return;
    if (this.config.topics.ledger === null) return;
    // At most once per day: a write can reach consensus and still report an error, and a
    // duplicate cost would overstate expenses. A missed day shows up in `lastError`.
    await this.ctx.storage.put("computeDay", day);
    await this.log("ledger", "cost", {
      category: "compute",
      usd: this.config.costs.computeUsdPerDay,
      day,
      basis: "Workers Paid plan, USD 5 per month, amortised per day",
    });
  }

  /** Creates a release request for the operator and records it on the decisions topic. */
  async createTopUpRequest(amount: bigint, floatTinybars?: bigint): Promise<SigningRequest> {
    const state = await readTreasuryState(this.mirror, this.config);
    if (state.paused) throw new Error("treasury payouts are paused for a pending recovery");
    const id = `topup-${Date.now().toString(36)}`;
    // Requests queue: each takes the next unused nonce, so the operator can sign several in one
    // session. They must then be submitted in nonce order (D-41).
    const queued = (await this.pendingRequests())
      .map((r) => signingRequestSchema.parse(JSON.parse(r.request.json)))
      .filter((r) => r.network === this.config.network)
      .map((r) => r.nonce);
    const nonce = queued.reduce((n, q) => (q >= n ? q + 1n : n), state.nonce);
    const request = buildReleaseRequest(this.config, { ...state, nonce }, amount, id, new Date());
    const stored: StoredRequest = {
      json: serializeRequest(request),
      status: "pending",
      createdAt: request.createdAt,
    };
    await this.ctx.storage.put(`${REQUEST_PREFIX}${id}`, stored);
    if (this.config.topics.decisions !== null) {
      await this.log("decisions", "treasury.topUpRequested", {
        id,
        amountTinybars: amount.toString(),
        nonce: request.nonce.toString(),
        floatTinybars: floatTinybars?.toString() ?? null,
        digest: requestDigest(request),
      });
    }
    await this.alerts.raise(
      `request-${id}`,
      "info",
      `Treasury top-up of ${formatUnits(amount, 8)} HBAR requested (${id}, nonce ${nonce.toString()}). Download it below and sign it.`,
    );
    return request;
  }

  async listRequests(): Promise<{ id: string; request: StoredRequest }[]> {
    const map = await this.ctx.storage.list<StoredRequest>({ prefix: REQUEST_PREFIX });
    return [...map.entries()]
      .map(([key, request]) => ({ id: key.slice(REQUEST_PREFIX.length), request }))
      .sort((a, b) => b.request.createdAt.localeCompare(a.request.createdAt));
  }

  async listAlerts(): Promise<Alert[]> {
    return this.alerts.list();
  }

  private async pendingRequests(): Promise<{ id: string; request: StoredRequest }[]> {
    return (await this.listRequests()).filter((r) => r.request.status === "pending");
  }

  async getRequest(id: string): Promise<StoredRequest | undefined> {
    return this.ctx.storage.get<StoredRequest>(`${REQUEST_PREFIX}${id}`);
  }

  /**
   * Accepts the operator's signature for request `id`. The signature is checked against the
   * rebuilt digest and then by simulating the release on Hedera's EVM; only then is the release
   * sent. Returns the transaction hash.
   */
  async submitSignature(
    id: string,
    responseJson: string,
  ): Promise<{ txHash: Hex | null; gasUsed: string | null; network: string }> {
    const stored = await this.getRequest(id);
    if (stored === undefined) throw new SignatureRejectedError(`unknown request ${id}`);
    if (stored.status !== "pending")
      throw new SignatureRejectedError(`request ${id} is ${stored.status}`);
    const request = signingRequestSchema.parse(JSON.parse(stored.json));
    let response;
    try {
      response = signatureResponseSchema.parse(JSON.parse(responseJson));
    } catch {
      throw new SignatureRejectedError("the file is not a Post-Quantum Markets signature");
    }
    if (response.requestId !== id)
      throw new SignatureRejectedError("signature is for another request");
    if (response.digest !== requestDigest(request)) {
      throw new SignatureRejectedError("signature covers a different digest than this request");
    }
    if (request.network !== this.config.network) {
      // Relayed by the builder's tooling, which simulates it on that chain first.
      await this.ctx.storage.put<StoredRequest>(`${REQUEST_PREFIX}${id}`, {
        ...stored,
        status: "signed",
        signature: responseJson,
      });
      await this.alerts.clear(`request-${id}`);
      return { txHash: null, gasUsed: null, network: request.network };
    }

    const account = this.account();
    try {
      await simulateRelease(this.mirror, account.address, request, response);
    } catch (error) {
      throw new SignatureRejectedError(`the treasury would reject this release: ${String(error)}`);
    }

    const result = await submitRelease(createRelayClients(this.config, account), request, response);
    const next: StoredRequest = {
      ...stored,
      status: result.status === "success" ? "submitted" : "failed",
      txHash: result.hash,
      ...(result.status === "success" ? {} : { error: "transaction reverted" }),
    };
    await this.ctx.storage.put(`${REQUEST_PREFIX}${id}`, next);
    await this.alerts.clear(`request-${id}`);
    if (result.status !== "success") throw new Error(`release ${result.hash} reverted`);

    if (request.action.type === "treasury.release") {
      // A deposit, not profit: Risk nets it out of P&L.
      const last = await this.ctx.storage.get<BrainLast>("brainLast");
      const memory = (await this.ctx.storage.get<BrainMemory>("brainMemory")) ?? EMPTY_BRAIN_MEMORY;
      const usd = (Number(request.action.amount) / 1e8) * (last?.hbarUsd ?? 0);
      await this.ctx.storage.put("brainMemory", { ...memory, inflowsUsd: memory.inflowsUsd + usd });
    }
    if (request.action.type === "treasury.release" && this.config.topics.ledger !== null) {
      await this.log("ledger", "treasury.release", {
        category: "treasury_transfer",
        amountTinybars: request.action.amount.toString(),
        nonce: request.nonce.toString(),
        tx: result.hash,
      });
      await this.log("ledger", "cost", {
        category: "treasury_gas",
        feeTinybars: (await this.feeOf(result.hash))?.toString() ?? null,
        gasUsed: result.gasUsed.toString(),
        tx: result.hash,
      });
    }
    return { txHash: result.hash, gasUsed: result.gasUsed.toString(), network: request.network };
  }

  /**
   * Queues a request built outside the Worker (the ENS fleet on Sepolia, D-49). It must parse
   * and pass the same review the operator's tool applies.
   */
  async queueExternalRequest(
    json: string,
    problems: readonly string[],
    summary: string,
  ): Promise<string> {
    const request = signingRequestSchema.parse(JSON.parse(json));
    if (request.network === this.config.network) {
      throw new SignatureRejectedError("requests for this network are created by the agent itself");
    }
    if (problems.length > 0)
      throw new SignatureRejectedError(`request rejected: ${problems.join(" ")}`);
    const existing = await this.getRequest(request.id);
    if (existing !== undefined) return request.id;
    await this.ctx.storage.put<StoredRequest>(`${REQUEST_PREFIX}${request.id}`, {
      json: serializeRequest(request),
      status: "pending",
      createdAt: request.createdAt,
    });
    await this.alerts.raise(
      `request-${request.id}`,
      "info",
      `${summary} (${request.id}). Download it below and sign it.`,
    );
    return request.id;
  }

  /** Records the outcome of a request relayed outside the Worker. */
  async markRelayed(id: string, txHash: string, ok: boolean): Promise<void> {
    const stored = await this.getRequest(id);
    if (stored?.status !== "signed")
      throw new SignatureRejectedError(`request ${id} is not signed`);
    await this.ctx.storage.put<StoredRequest>(`${REQUEST_PREFIX}${id}`, {
      ...stored,
      status: ok ? "submitted" : "failed",
      txHash,
      ...(ok ? {} : { error: "transaction reverted" }),
    });
  }

  /** HBAR charged for an EVM transaction, from the mirror node; null if not found in time. */
  private async feeOf(hash: Hex): Promise<bigint | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return (await this.mirror.getEvmTransactionFee(hash)).chargedFeeTinybars;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
    return null;
  }

  async status(): Promise<LoopStatus> {
    const [enabled, lastTickAt, lastError, floatTinybars, lpLast, lpMemory, lpHalted] =
      await Promise.all([
        this.ctx.storage.get<boolean>("enabled"),
        this.ctx.storage.get<string>("lastTickAt"),
        this.ctx.storage.get<string | null>("lastError"),
        this.ctx.storage.get<string>("floatTinybars"),
        this.ctx.storage.get<Omit<LpStatus, "enabled" | "memory">>("lpLast"),
        this.ctx.storage.get<LpMemory>("lpMemory"),
        this.ctx.storage.get<boolean>("lpHalted"),
      ]);
    const [brainMemory, brainLast, directive] = await Promise.all([
      this.ctx.storage.get<BrainMemory>("brainMemory"),
      this.ctx.storage.get<BrainLast>("brainLast"),
      this.ctx.storage.get<StoredDirective>("lpDirective"),
    ]);
    return {
      brain: {
        enabled: this.config.brain.enabled,
        lastRunAt:
          brainMemory?.lastRunAt == null
            ? null
            : new Date(brainMemory.lastRunAt * 1000).toISOString(),
        mode: brainLast?.mode ?? null,
        survival: brainLast?.survival ?? null,
        navUsd: brainLast?.navUsd ?? null,
        directive: directive?.directive ?? null,
        risk: brainLast?.risk ?? [],
        spentTodayUsd: (brainMemory?.spentTodayUsd ?? 0).toFixed(6),
        shutDown: brainMemory?.shutDown ?? false,
      },
      enabled: enabled ?? false,
      lastTickAt: lastTickAt ?? null,
      lastError: lastError ?? null,
      floatTinybars: floatTinybars ?? null,
      lp: {
        enabled: this.config.lp.enabled && !(lpHalted ?? false),
        lastDecision: lpLast?.lastDecision ?? null,
        tick: lpLast?.tick ?? null,
        position: lpLast?.position ?? null,
        memory: { ...EMPTY_LP_MEMORY, ...(lpMemory ?? {}) },
      },
    };
  }
}

/** The part of a step worth showing on /status and the operator page. */
function summarise(
  decision: { kind: string; reason?: string },
  snapshot: LpSnapshot,
): Omit<LpStatus, "enabled" | "memory"> {
  const p = snapshot.position;
  return {
    lastDecision:
      decision.reason === undefined ? decision.kind : `${decision.kind}: ${decision.reason}`,
    tick: snapshot.pool.tick,
    position:
      p === null
        ? null
        : {
            tokenId: p.tokenId.toString(),
            tickLower: p.tickLower,
            tickUpper: p.tickUpper,
            liquidity: p.liquidity.toString(),
          },
  };
}

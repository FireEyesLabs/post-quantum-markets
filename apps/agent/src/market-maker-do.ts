/**
 * The agent's market loop (brief §5.1). Each tick it runs the SaucerSwap V2 range manager, watches
 * the operating account's HBAR float, asks the operator for a `PQTreasury` top-up when the float
 * runs low, and records the amortised compute cost. It also accepts the operator's signatures,
 * checks them by simulation and submits the releases. Problems are raised as alerts on the
 * operator page (D-40).
 */
import { DurableObject } from "cloudflare:workers";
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
  type LpMemory,
  type LpSnapshot,
} from "@pqm/hedera";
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
import { loadConfig, requireSecret, type Env } from "./env.js";

/** `expired`: the operator's nonce moved past the request's, so its signature can never be used. */
export type RequestStatus = "pending" | "submitted" | "failed" | "expired";

export interface StoredRequest {
  /** The request as JSON text, exactly as the operator downloads it. */
  readonly json: string;
  readonly status: RequestStatus;
  readonly createdAt: string;
  readonly txHash?: string;
  readonly error?: string;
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

export interface LoopStatus {
  readonly enabled: boolean;
  readonly lastTickAt: string | null;
  readonly lastError: string | null;
  readonly floatTinybars: string | null;
  readonly lp: LpStatus;
}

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
    // The range manager runs first and on its own error path, so a venue problem never stops
    // the float from being watched.
    await this.lpStep();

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
    try {
      const result = await manager.step(memory, new Date(), halted);
      // Memory first: if a ledger write fails below, the transaction is not repeated.
      await this.ctx.storage.put("lpMemory", result.memory);
      await this.ctx.storage.put("lpLast", summarise(result.decision, result.snapshot));
      for (const event of result.events) {
        const topic = this.config.topics[event.role];
        if (topic !== null) await this.log(event.role, event.kind, event.data);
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
    const queued = (await this.pendingRequests()).map(
      (r) => signingRequestSchema.parse(JSON.parse(r.request.json)).nonce,
    );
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
  ): Promise<{ txHash: Hex; gasUsed: string }> {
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
    return { txHash: result.hash, gasUsed: result.gasUsed.toString() };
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
    return {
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

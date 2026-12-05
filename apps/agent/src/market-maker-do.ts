/**
 * The agent's market loop (brief §5.1). At M2 it watches the operating account's HBAR float, asks
 * the operator for a `PQTreasury` top-up when the float runs low, accepts the operator's signature,
 * checks it by simulation and submits the release. It also records the amortised compute cost.
 * Trading logic arrives at M3.
 */
import { DurableObject } from "cloudflare:workers";
import {
  buildReleaseRequest,
  createRelayClients,
  MirrorClient,
  readTreasuryState,
  simulateRelease,
  submitRelease,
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

import { loadConfig, requireSecret, type Env } from "./env.js";
import { notifyOperator } from "./notify.js";

export type RequestStatus = "pending" | "submitted" | "failed";

export interface StoredRequest {
  /** The request as JSON text, exactly as the operator downloads it. */
  readonly json: string;
  readonly status: RequestStatus;
  readonly createdAt: string;
  readonly txHash?: string;
  readonly error?: string;
}

export interface LoopStatus {
  readonly enabled: boolean;
  readonly lastTickAt: string | null;
  readonly lastError: string | null;
  readonly floatTinybars: string | null;
}

/** Error with a message safe to show to whoever submitted a signature. */
export class SignatureRejectedError extends Error {
  override readonly name = "SignatureRejectedError";
}

const REQUEST_PREFIX = "request:";

export class MarketMakerDO extends DurableObject<Env> {
  private readonly config: NetworkConfig;
  private readonly mirror: MirrorClient;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = loadConfig(env);
    this.mirror = new MirrorClient(this.config.hedera.mirrorNodeUrl);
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
    } catch (error) {
      // Recorded for /status and the logs; the loop keeps running.
      console.error("market loop tick failed", error);
      await this.ctx.storage.put("lastError", `${new Date().toISOString()} ${String(error)}`);
    } finally {
      await this.ctx.storage.put("lastTickAt", new Date().toISOString());
      await this.ctx.storage.setAlarm(Date.now() + this.config.loop.alarmIntervalSeconds * 1000);
    }
  }

  private async tick(): Promise<void> {
    const accountId = this.config.agent.accountId;
    if (accountId === null) return;
    const account = await this.mirror.getAccount(accountId);
    await this.ctx.storage.put("floatTinybars", account.tinybars.toString());
    await this.recordComputeCost();

    const configured =
      this.config.contracts.treasury !== null && this.config.operator.subjectId !== null;
    if (!configured || account.tinybars >= BigInt(this.config.treasury.floatMinimumTinybar)) return;
    if ((await this.pendingRequests()).length > 0) return;
    await this.createTopUpRequest(BigInt(this.config.treasury.topUpTinybar), account.tinybars);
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
    const request = buildReleaseRequest(this.config, state, amount, id, new Date());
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
    await notifyOperator(
      this.env,
      `Post-Quantum Markets: treasury top-up of ${formatUnits(amount, 8)} HBAR requested (${id}). Open the operator page to download and sign it.`,
    );
    return request;
  }

  async listRequests(): Promise<{ id: string; request: StoredRequest }[]> {
    const map = await this.ctx.storage.list<StoredRequest>({ prefix: REQUEST_PREFIX });
    return [...map.entries()]
      .map(([key, request]) => ({ id: key.slice(REQUEST_PREFIX.length), request }))
      .sort((a, b) => b.request.createdAt.localeCompare(a.request.createdAt));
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

    const account = privateKeyToAccount(
      requireSecret(this.env.AGENT_PRIVATE_KEY, "AGENT_PRIVATE_KEY") as Hex,
    );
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
        gasUsed: result.gasUsed.toString(),
        tx: result.hash,
      });
    }
    return { txHash: result.hash, gasUsed: result.gasUsed.toString() };
  }

  async status(): Promise<LoopStatus> {
    const [enabled, lastTickAt, lastError, floatTinybars] = await Promise.all([
      this.ctx.storage.get<boolean>("enabled"),
      this.ctx.storage.get<string>("lastTickAt"),
      this.ctx.storage.get<string | null>("lastError"),
      this.ctx.storage.get<string>("floatTinybars"),
    ]);
    return {
      enabled: enabled ?? false,
      lastTickAt: lastTickAt ?? null,
      lastError: lastError ?? null,
      floatTinybars: floatTinybars ?? null,
    };
  }
}

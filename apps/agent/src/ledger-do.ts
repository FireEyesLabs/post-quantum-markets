/**
 * One `LedgerDO` per HCS topic role (`ledger`, `decisions`). It is the only writer of its topic,
 * so entries are appended one at a time and every entry links to the previous one (D-06).
 *
 * The chain state is kept in Durable Object storage. If it is missing, or a submission failed
 * part-way, it is rebuilt from the mirror node and verified before anything else is written.
 */
import { DurableObject } from "cloudflare:workers";
import { createHederaClient, MirrorClient, submitTopicMessage } from "@pqm/hedera";
import { mlDsaKeygen } from "@pqm/pq";
import {
  buildCheckpoint,
  buildEntry,
  genesisHash,
  hashHex,
  verifyChain,
  type ChainContext,
  type ChainHead,
  type NetworkConfig,
  type TopicRole,
} from "@pqm/shared";
import type { Client } from "@hiero-ledger/sdk";
import { bytesToHex, hexToBytes, type Hex } from "viem";

import { loadConfig, NotConfiguredError, requireSecret, type Env } from "./env.js";

interface LedgerState extends ChainHead {
  readonly topicId: string;
  readonly entriesSinceCheckpoint: number;
  readonly lastCheckpointAt: number;
}

export interface AppendResult {
  readonly seq: number;
  readonly hcsSequenceNumber: number;
  readonly transactionIds: readonly string[];
}

export interface LedgerStatus {
  readonly role: string;
  readonly topicId: string | null;
  readonly nextSeq: number | null;
  readonly head: string | null;
  readonly entriesSinceCheckpoint: number | null;
}

const STATE_KEY = "state";

export class LedgerDO extends DurableObject<Env> {
  private readonly config: NetworkConfig;
  private client: Client | undefined;
  /** Serialises appends: each one waits for the previous to reach consensus. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.config = loadConfig(env);
  }

  /** The topic role this instance serves, fixed by the first call (instances are named by role). */
  private currentRole: TopicRole | undefined;

  private async bindRole(role: TopicRole): Promise<void> {
    const stored = await this.ctx.storage.get<TopicRole>("role");
    if (stored !== undefined && stored !== role)
      throw new Error(`this ledger serves ${stored}, not ${role}`);
    if (stored === undefined) await this.ctx.storage.put("role", role);
    this.currentRole = role;
  }

  private role(): TopicRole {
    if (this.currentRole === undefined) throw new Error("ledger role is not bound");
    return this.currentRole;
  }

  private topicId(): string {
    const topicId = this.config.topics[this.role()];
    if (topicId === null)
      throw new NotConfiguredError(`topic for ${this.role()} is not configured`);
    return topicId;
  }

  private chainContext(): ChainContext {
    return { network: this.config.network, topicId: this.topicId() };
  }

  private hedera(): Client {
    if (this.client === undefined) {
      const accountId = this.config.agent.accountId;
      if (accountId === null) throw new NotConfiguredError("agent account is not configured");
      this.client = createHederaClient(
        this.config.network,
        accountId,
        requireSecret(this.env.AGENT_PRIVATE_KEY, "AGENT_PRIVATE_KEY"),
      );
    }
    return this.client;
  }

  private checkpointKey(): { publicKey: Uint8Array; secretKey: Uint8Array } {
    const key = mlDsaKeygen(
      hexToBytes(requireSecret(this.env.CHECKPOINT_SEED, "CHECKPOINT_SEED") as Hex),
    );
    const configured = this.config.agent.checkpointPublicKey;
    if (configured !== null && configured.toLowerCase() !== bytesToHex(key.publicKey)) {
      throw new NotConfiguredError("CHECKPOINT_SEED does not match agent.checkpointPublicKey");
    }
    return key;
  }

  /** Rebuilds the chain state from the mirror node, verifying every link and checkpoint. */
  private async resync(): Promise<LedgerState> {
    const topicId = this.topicId();
    const ctx = this.chainContext();
    const messages = await new MirrorClient(this.config.hedera.mirrorNodeUrl).getTopicMessages(
      topicId,
    );
    let head: ChainHead = { nextSeq: 0, head: genesisHash(ctx) };
    let entriesSinceCheckpoint = 0;
    if (messages.length > 0) {
      const result = verifyChain(messages, ctx, this.checkpointKey().publicKey);
      if (!result.ok) {
        throw new Error(`topic ${topicId} failed verification: ${result.errors.join("; ")}`);
      }
      head = { nextSeq: result.entries.length, head: result.head };
      const lastCheckpoint = result.entries.findLastIndex((e) => e.kind === "checkpoint");
      entriesSinceCheckpoint = result.entries.length - (lastCheckpoint + 1);
    }
    const state: LedgerState = {
      ...head,
      topicId,
      entriesSinceCheckpoint,
      lastCheckpointAt: Date.now(),
    };
    await this.ctx.storage.put(STATE_KEY, state);
    return state;
  }

  private async state(): Promise<LedgerState> {
    const stored = await this.ctx.storage.get<LedgerState>(STATE_KEY);
    return stored?.topicId === this.topicId() ? stored : this.resync();
  }

  private async write(kind: string, data: Record<string, unknown>): Promise<AppendResult> {
    const state = await this.state();
    const now = new Date();
    const { entry, bytes } =
      kind === "checkpoint"
        ? buildCheckpoint(state, this.chainContext(), this.checkpointKey(), now)
        : buildEntry(state, kind, data, now);
    // If the submission fails the message may still reach consensus: drop the cached state so the
    // next write resynchronises from the mirror node instead of forking the chain.
    await this.ctx.storage.delete(STATE_KEY);
    const result = await submitTopicMessage(this.hedera(), state.topicId, bytes);
    const isCheckpoint = kind === "checkpoint";
    await this.ctx.storage.put(STATE_KEY, {
      topicId: state.topicId,
      nextSeq: entry.seq + 1,
      head: hashHex(bytes),
      entriesSinceCheckpoint: isCheckpoint ? 0 : state.entriesSinceCheckpoint + 1,
      lastCheckpointAt: isCheckpoint ? now.getTime() : state.lastCheckpointAt,
    } satisfies LedgerState);
    if (!isCheckpoint) await this.scheduleCheckpoint();
    return {
      seq: entry.seq,
      hcsSequenceNumber: result.sequenceNumber,
      transactionIds: result.transactionIds,
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task).catch((error: unknown) => {
      // The stack does not survive the RPC boundary, so log it here.
      console.error("ledger write failed", error instanceof Error ? error.stack : error);
      throw error;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Appends one entry (at most 1024 bytes) and waits for consensus. */
  async append(
    role: TopicRole,
    kind: string,
    data: Record<string, unknown>,
  ): Promise<AppendResult> {
    if (kind === "checkpoint") throw new Error("use checkpoint() for checkpoints");
    await this.bindRole(role);
    return this.enqueue(async () => {
      const result = await this.write(kind, data);
      const state = await this.ctx.storage.get<LedgerState>(STATE_KEY);
      if (
        state !== undefined &&
        state.entriesSinceCheckpoint >= this.config.ledger.checkpointEveryEntries
      ) {
        await this.write("checkpoint", {});
      }
      return result;
    });
  }

  /** Posts a checkpoint now if any entry is not yet covered by one. */
  async checkpoint(role: TopicRole): Promise<AppendResult | null> {
    await this.bindRole(role);
    return this.enqueue(async () => {
      const state = await this.state();
      return state.entriesSinceCheckpoint > 0 ? this.write("checkpoint", {}) : null;
    });
  }

  async status(role: TopicRole): Promise<LedgerStatus> {
    await this.bindRole(role);
    const topicId = this.config.topics[this.role()];
    const state = await this.ctx.storage.get<LedgerState>(STATE_KEY);
    return {
      role: this.role(),
      topicId,
      nextSeq: state?.nextSeq ?? null,
      head: state?.head ?? null,
      entriesSinceCheckpoint: state?.entriesSinceCheckpoint ?? null,
    };
  }

  private async scheduleCheckpoint(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(
        Date.now() + this.config.ledger.checkpointEveryMinutes * 60_000,
      );
    }
  }

  /** Time-based checkpoint: covers whatever was written since the last one. */
  override async alarm(): Promise<void> {
    const role = await this.ctx.storage.get<TopicRole>("role");
    if (role !== undefined) await this.checkpoint(role);
  }
}

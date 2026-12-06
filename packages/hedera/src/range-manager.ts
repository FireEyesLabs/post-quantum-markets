/**
 * The V2 range manager (D-03, D-39). Each step reads the pool, the agent's position NFTs and its
 * balances from the chain, asks the pure policy in `@pqm/strategy` what to do, and does at most
 * one transaction. State that matters is read back from the chain every step, so a lost Durable
 * Object or a transaction whose result was not seen cannot cause a second mint.
 */
import { entityIdToAddress, type NetworkConfig } from "@pqm/shared";
import {
  decide,
  isStale,
  planMint,
  planWithdraw,
  type Decision,
  type Range,
  type RangeShape,
} from "@pqm/strategy";
import { decodeEventLog, parseAbi, type Address, type Log } from "viem";

import type { MirrorClient } from "./mirror.js";
import {
  buildApprove,
  buildMint,
  buildWithdraw,
  mintFeeTinybars,
  readPool,
  readPosition,
  type PoolState,
  type PositionState,
  type SaucerSwapAddresses,
} from "./saucerswap.js";
import type { EvmCall, SentCall } from "./send.js";

/** What the manager remembers between steps. Everything else is read from the chain. */
export interface LpMemory {
  readonly staleSince: number | null;
  readonly lastRebalanceAt: number | null;
  readonly rebalanceDay: string | null;
  readonly rebalancesToday: number;
  /** Unix seconds of the last transaction; no new one is sent until the mirror node catches up. */
  readonly lastActionAt: number | null;
}

export const EMPTY_LP_MEMORY: LpMemory = {
  staleSince: null,
  lastRebalanceAt: null,
  rebalanceDay: null,
  rebalancesToday: 0,
  lastActionAt: null,
};

/** Seconds to wait after a transaction before acting again, for the mirror node to show it. */
export const SETTLE_SECONDS = 60;

/** A ledger entry for the caller to record: `role` picks the HCS topic. */
export interface LpEvent {
  readonly role: "ledger" | "decisions";
  readonly kind: string;
  readonly data: Record<string, unknown>;
}

export interface LpSnapshot {
  readonly pool: PoolState;
  readonly position: PositionState | null;
  readonly hbarTinybars: bigint;
  readonly otherToken: bigint;
}

export interface LpStepResult {
  readonly decision: Decision | { readonly kind: "settling" };
  readonly memory: LpMemory;
  readonly events: readonly LpEvent[];
  readonly snapshot: LpSnapshot;
}

/** Sends a call; `null` in dry-run mode, where the manager only decides. */
export type Sender = (
  call: EvmCall,
  gas: { readonly cap: bigint; readonly simulate: boolean },
) => Promise<SentCall>;

export interface RangeManagerOptions {
  readonly config: NetworkConfig;
  readonly mirror: MirrorClient;
  readonly sender: Sender | null;
  readonly agentAddress: Address;
  readonly agentAccountId: string;
}

const positionEvents = parseAbi([
  "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)",
]);

type PositionEvent = ReturnType<typeof decodePositionLogs>[number];

function decodePositionLogs(logs: readonly Log[], positionManager: Address) {
  return logs
    .filter((log) => log.address.toLowerCase() === positionManager.toLowerCase())
    .flatMap((log) => {
      try {
        return [decodeEventLog({ abi: positionEvents, data: log.data, topics: log.topics })];
      } catch {
        return [];
      }
    });
}

function findEvent<N extends PositionEvent["eventName"]>(
  events: readonly PositionEvent[],
  name: N,
): Extract<PositionEvent, { eventName: N }> | undefined {
  return events.find((e): e is Extract<PositionEvent, { eventName: N }> => e.eventName === name);
}

/** Error when the venue or the range manager is not configured for this network. */
export class LpNotConfiguredError extends Error {
  override readonly name = "LpNotConfiguredError";
}

export class RangeManager {
  readonly addresses: SaucerSwapAddresses;
  private readonly venue: NonNullable<NetworkConfig["saucerswapV2"]>;

  constructor(private readonly options: RangeManagerOptions) {
    const venue = options.config.saucerswapV2;
    if (venue === null) throw new LpNotConfiguredError("saucerswapV2 is not configured");
    this.venue = venue;
    this.addresses = {
      factory: entityIdToAddress(venue.factory),
      positionManager: entityIdToAddress(venue.positionManager),
      swapRouter: entityIdToAddress(venue.swapRouter),
      whbarToken: entityIdToAddress(venue.whbarToken),
      pool: venue.pool,
    };
  }

  private isHbar(token: Address): boolean {
    return token.toLowerCase() === this.addresses.whbarToken.toLowerCase();
  }

  /** The pool's non-HBAR token, as configured (address and entity ID). */
  private otherToken(pool: PoolState): { address: Address; entityId: string } {
    const address = this.isHbar(pool.token0) ? pool.token1 : pool.token0;
    const token = this.options.config.tokens.find(
      (t) => t.address.toLowerCase() === address.toLowerCase(),
    );
    if (token?.entityId == null) {
      throw new LpNotConfiguredError(`pool token ${address} is not a configured HTS token`);
    }
    return { address, entityId: token.entityId };
  }

  /** Reads the pool, the agent's open position in it (if any) and the agent's balances. */
  async snapshot(): Promise<LpSnapshot> {
    const { mirror, agentAccountId } = this.options;
    const [pool, serials, account] = await Promise.all([
      readPool(mirror, this.addresses.pool),
      mirror.getAccountNftSerials(agentAccountId, this.venue.lpNftToken),
      mirror.getAccount(agentAccountId),
    ]);
    if (!this.isHbar(pool.token0) && !this.isHbar(pool.token1)) {
      throw new LpNotConfiguredError("the configured pool has no HBAR side");
    }
    const positions = await Promise.all(
      serials.map((serial) => readPosition(mirror, this.addresses.positionManager, serial)),
    );
    // Oldest open position in this pool; an empty NFT (after a withdrawal) is ignored.
    const position =
      positions
        .filter(
          (p) =>
            p.liquidity > 0n &&
            p.fee === pool.fee &&
            p.token0.toLowerCase() === pool.token0.toLowerCase() &&
            p.token1.toLowerCase() === pool.token1.toLowerCase(),
        )
        .sort((a, b) => (a.tokenId < b.tokenId ? -1 : 1))[0] ?? null;
    const other = this.otherToken(pool);
    return {
      pool,
      position,
      hbarTinybars: account.tinybars,
      otherToken: account.tokens.get(other.entityId) ?? 0n,
    };
  }

  /** HBAR and other-token amounts the agent can put into a new position. */
  private budgets(snapshot: LpSnapshot, mintFee: bigint): { hbar: bigint; other: bigint } {
    const lp = this.options.config.lp;
    const spare = snapshot.hbarTinybars - BigInt(lp.reserveTinybar) - mintFee;
    const hbar = spare > 0n ? min(spare, BigInt(lp.maxHbarTinybar)) : 0n;
    const other = min(snapshot.otherToken, BigInt(lp.maxOtherToken));
    return {
      hbar: hbar >= BigInt(lp.minHbarTinybar) ? hbar : 0n,
      other: other >= BigInt(lp.minOtherToken) ? other : 0n,
    };
  }

  /**
   * One step of the loop. `halted` comes from the risk checks: while set, the manager only
   * withdraws. Returns the decision, the updated memory and the ledger entries to record.
   */
  async step(memory: LpMemory, now: Date, halted = false): Promise<LpStepResult> {
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const today = now.toISOString().slice(0, 10);
    let next: LpMemory =
      memory.rebalanceDay === today
        ? memory
        : { ...memory, rebalanceDay: today, rebalancesToday: 0 };
    const snapshot = await this.snapshot();
    const { pool, position } = snapshot;

    // Track how long the position has been stale (the price far from its range).
    const stale = position !== null && isStale(position, pool.tick, this.options.config.lp);
    next = { ...next, staleSince: stale ? (next.staleSince ?? nowSeconds) : null };

    if (next.lastActionAt !== null && nowSeconds - next.lastActionAt < SETTLE_SECONDS) {
      return { decision: { kind: "settling" }, memory: next, events: [], snapshot };
    }

    const fee = await mintFeeTinybars(this.options.mirror, this.addresses.factory);
    const budgets = this.budgets(snapshot, fee.tinybars);
    const hbarIs0 = this.isHbar(pool.token0);
    const decision = decide(
      {
        tick: pool.tick,
        tickSpacing: pool.tickSpacing,
        position,
        staleSince: next.staleSince,
        lastRebalanceAt: next.lastRebalanceAt,
        rebalancesToday: next.rebalancesToday,
        hasToken0: (hbarIs0 ? budgets.hbar : budgets.other) > 0n,
        hasToken1: (hbarIs0 ? budgets.other : budgets.hbar) > 0n,
        halted,
      },
      this.options.config.lp,
      nowSeconds,
    );

    if (this.options.sender === null || decision.kind === "hold") {
      return { decision, memory: next, events: [], snapshot };
    }

    if (decision.kind === "open") {
      const budget0 = hbarIs0 ? budgets.hbar : budgets.other;
      const budget1 = hbarIs0 ? budgets.other : budgets.hbar;
      const events = await this.open(pool, decision.range, decision.shape, budget0, budget1, fee);
      return {
        decision,
        memory: { ...next, lastActionAt: nowSeconds },
        events,
        snapshot,
      };
    }

    // Rebalance and close both start by withdrawing; a rebalance opens the new range on a later
    // step, once the mirror node shows the returned tokens.
    if (position === null) throw new Error("unreachable: withdrawal without a position");
    const events = await this.withdraw(pool, position, decision);
    const rebalanced = decision.kind === "rebalance";
    return {
      decision,
      memory: {
        ...next,
        lastActionAt: nowSeconds,
        staleSince: null,
        lastRebalanceAt: rebalanced ? nowSeconds : next.lastRebalanceAt,
        rebalancesToday: next.rebalancesToday + (rebalanced ? 1 : 0),
      },
      events,
      snapshot,
    };
  }

  private async send(call: EvmCall, gasCap: number, simulate = true): Promise<SentCall> {
    const sender = this.options.sender;
    if (sender === null) throw new Error("dry run: no sender");
    const sent = await sender(call, { cap: BigInt(gasCap), simulate });
    if (sent.status !== "success") throw new Error(`transaction ${sent.hash} reverted`);
    return sent;
  }

  private gasCost(sent: SentCall, action: string): LpEvent {
    return {
      role: "ledger",
      kind: "cost",
      data: {
        category: "lp_gas",
        action,
        feeTinybars: sent.feeTinybars?.toString() ?? null,
        gasUsed: sent.gasUsed.toString(),
        gasLimit: sent.gasLimit.toString(),
        tx: sent.hash,
      },
    };
  }

  /** Lets the position manager pull the non-HBAR token, if the current allowance is too low. */
  private async ensureAllowance(pool: PoolState, amount: bigint): Promise<LpEvent[]> {
    if (amount === 0n) return [];
    const other = this.otherToken(pool);
    const allowance = await this.options.mirror.getTokenAllowance(
      this.options.agentAccountId,
      other.entityId,
      this.venue.positionManager,
    );
    if (allowance >= amount) return [];
    // A bounded allowance: ten positions' worth, so most mints need no approval.
    const approved = BigInt(this.options.config.lp.maxOtherToken) * 10n;
    const sent = await this.send(
      buildApprove(
        other.address,
        this.addresses.positionManager,
        approved > amount ? approved : amount,
      ),
      100_000,
    );
    return [
      {
        role: "decisions",
        kind: "lp.approve",
        data: {
          token: other.entityId,
          spender: this.venue.positionManager,
          amount: approved.toString(),
          tx: sent.hash,
        },
      },
      this.gasCost(sent, "approve"),
    ];
  }

  private async open(
    pool: PoolState,
    range: Range,
    shape: RangeShape,
    budget0: bigint,
    budget1: bigint,
    fee: { tinycents: bigint; tinybars: bigint },
  ): Promise<LpEvent[]> {
    const lp = this.options.config.lp;
    const plan = planMint(pool.sqrtPriceX96, range, budget0, budget1, lp.slippageBps);
    if (plan === null) return [];
    const hbarIs0 = this.isHbar(pool.token0);
    const events = await this.ensureAllowance(
      pool,
      hbarIs0 ? plan.amount1Desired : plan.amount0Desired,
    );
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
    const call = buildMint(
      this.addresses,
      pool,
      { ...range, ...plan, recipient: this.options.agentAddress, deadline },
      fee.tinybars,
    );
    // The mirror node cannot simulate the HTS NFT mint, so the mint is sent unsimulated.
    const sent = await this.send(call, lp.mintGasCap, false);
    const logs = decodePositionLogs(sent.logs, this.addresses.positionManager);
    const increase = findEvent(logs, "IncreaseLiquidity");
    events.push(
      {
        role: "decisions",
        kind: "lp.open",
        data: {
          tokenId: increase?.args.tokenId.toString() ?? null,
          shape,
          tickLower: range.tickLower,
          tickUpper: range.tickUpper,
          tick: pool.tick,
          liquidity: increase?.args.liquidity.toString() ?? plan.liquidity.toString(),
          amount0: increase?.args.amount0.toString() ?? null,
          amount1: increase?.args.amount1.toString() ?? null,
          tx: sent.hash,
        },
      },
      this.gasCost(sent, "mint"),
      {
        role: "ledger",
        kind: "cost",
        data: {
          category: "venue_fee",
          action: "mint",
          usdTinycents: fee.tinycents.toString(),
          tx: sent.hash,
        },
      },
    );
    return events;
  }

  private async withdraw(
    pool: PoolState,
    position: PositionState,
    decision: Decision,
  ): Promise<LpEvent[]> {
    const lp = this.options.config.lp;
    const mins = planWithdraw(pool.sqrtPriceX96, position, lp.slippageBps);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
    const sent = await this.send(
      buildWithdraw(this.addresses, position, mins, this.options.agentAddress, deadline),
      lp.withdrawGasCap,
    );
    const logs = decodePositionLogs(sent.logs, this.addresses.positionManager);
    const decrease = findEvent(logs, "DecreaseLiquidity");
    const collect = findEvent(logs, "Collect");
    // Collected = principal + fees; the principal is what DecreaseLiquidity released.
    const principal0 = decrease?.args.amount0 ?? 0n;
    const principal1 = decrease?.args.amount1 ?? 0n;
    const fees0 = collect === undefined ? null : collect.args.amount0 - principal0;
    const fees1 = collect === undefined ? null : collect.args.amount1 - principal1;
    const events: LpEvent[] = [
      {
        role: "decisions",
        kind: "lp.withdraw",
        data: {
          tokenId: position.tokenId.toString(),
          reason:
            decision.kind === "hold"
              ? null
              : ((decision as { reason?: string }).reason ?? decision.kind),
          tickLower: position.tickLower,
          tickUpper: position.tickUpper,
          tick: pool.tick,
          amount0: principal0.toString(),
          amount1: principal1.toString(),
          tx: sent.hash,
        },
      },
      this.gasCost(sent, "withdraw"),
    ];
    if (fees0 !== null && fees1 !== null && (fees0 > 0n || fees1 > 0n)) {
      events.push({
        role: "ledger",
        kind: "revenue",
        data: {
          category: "lp_fees",
          token0: pool.token0,
          token1: pool.token1,
          amount0: fees0.toString(),
          amount1: fees1.toString(),
          tokenId: position.tokenId.toString(),
          tx: sent.hash,
        },
      });
    }
    return events;
  }
}

function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

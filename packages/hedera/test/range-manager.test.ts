import { parseNetworkConfig } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  parseAbi,
  parseAbiParameters,
  type Address,
  type Hex,
  type Log,
} from "viem";
import { describe, expect, it } from "vitest";

import {
  EMPTY_LP_MEMORY,
  factoryAbi,
  MirrorClient,
  poolAbi,
  positionManagerAbi,
  RangeManager,
  type AccountInfo,
  type EvmCall,
  type LpMemory,
  type SentCall,
} from "../src/index.js";

const config = parseNetworkConfig({ ...testnet, lp: { ...testnet.lp, enabled: true } });
const AGENT = "0x4aE06D0935482d213531E271Cce9584821891f21" as Address;
const WHBAR = "0x0000000000000000000000000000000000003aD2" as Address;
const USDC = "0x0000000000000000000000000000000000068cDa" as Address;
const NPM = "0x000000000000000000000000000000000013F618" as Address;
const SQRT = 1741445244520499937847597406n; // tick -76357
const NOW = new Date("2026-12-06T12:00:00Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);

interface Position {
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
}

class FakeMirror extends MirrorClient {
  allowance = 0n;
  constructor(
    private readonly state: {
      sqrtPriceX96?: bigint;
      tick?: number;
      hbar: bigint;
      usdc?: bigint;
      whbar?: bigint;
      positions?: Record<string, Position>;
    },
  ) {
    super("https://mirror.test");
  }

  override call(to: Address, data: Hex): Promise<Hex> {
    const abi = [...poolAbi, ...factoryAbi, ...positionManagerAbi];
    const { functionName, args } = decodeFunctionData({ abi, data });
    const result = (value: unknown): Promise<Hex> =>
      Promise.resolve(encodeFunctionResult({ abi, functionName, result: value as never }));
    switch (functionName) {
      case "slot0":
        return result([
          this.state.sqrtPriceX96 ?? SQRT,
          this.state.tick ?? -76357,
          0,
          1,
          1,
          0,
          true,
        ]);
      case "liquidity":
        return result(273947348n);
      case "tickSpacing":
        return result(30);
      case "token0":
        return result(WHBAR);
      case "token1":
        return result(USDC);
      case "fee":
        return result(1500);
      case "mintFee":
        return result(500_000_000n);
      case "positions": {
        const p = this.state.positions?.[String(args[0])];
        if (p === undefined) throw new Error("no such position");
        return result([WHBAR, USDC, 1500, p.tickLower, p.tickUpper, p.liquidity, 0n, 0n, 0n, 0n]);
      }
      default:
        throw new Error(`unexpected call ${functionName} to ${to}`);
    }
  }

  override getAccount(): Promise<AccountInfo> {
    return Promise.resolve({
      accountId: "0.0.11743476",
      evmAddress: AGENT,
      tinybars: this.state.hbar,
      tokens: new Map([
        ["0.0.429274", this.state.usdc ?? 0n],
        ["0.0.15058", this.state.whbar ?? 0n],
      ]),
    });
  }

  override getAccountNftSerials(): Promise<bigint[]> {
    return Promise.resolve(Object.keys(this.state.positions ?? {}).map(BigInt));
  }

  override getExchangeRate() {
    return Promise.resolve({ centEquivalent: 150_000n, hbarEquivalent: 30_000n });
  }

  override getTokenAllowance(): Promise<bigint> {
    return Promise.resolve(this.allowance);
  }
}

const events = parseAbi([
  "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)",
]);

function log(
  eventName: "IncreaseLiquidity" | "DecreaseLiquidity" | "Collect",
  tokenId: bigint,
  data: Hex,
): Log {
  return {
    address: NPM,
    topics: encodeEventTopics({ abi: events, eventName, args: { tokenId } }) as [Hex, ...Hex[]],
    data,
  } as Log;
}

function recordingSender(logs: (call: EvmCall) => Log[] = () => []) {
  const calls: { call: EvmCall; simulate: boolean }[] = [];
  const sender = (call: EvmCall, gas: { cap: bigint; simulate: boolean }): Promise<SentCall> => {
    calls.push({ call, simulate: gas.simulate });
    return Promise.resolve({
      hash: `0x${String(calls.length).padStart(64, "0")}`,
      status: "success",
      gasUsed: 700_000n,
      gasLimit: gas.cap,
      feeTinybars: 117_000_000n,
      logs: logs(call),
    });
  };
  return { calls, sender };
}

function manager(
  mirror: MirrorClient,
  sender: ReturnType<typeof recordingSender>["sender"] | null,
) {
  return new RangeManager({
    config,
    mirror,
    sender,
    agentAddress: AGENT,
    agentAccountId: "0.0.11743476",
  });
}

describe("RangeManager", () => {
  it("opens an HBAR-only ask range, sending HBAR plus the mint fee, unsimulated", async () => {
    const mirror = new FakeMirror({ hbar: 2_500_000_000n });
    const { calls, sender } = recordingSender(() => [
      log(
        "IncreaseLiquidity",
        551n,
        encodeAbiParameters(parseAbiParameters("uint128, uint256, uint256"), [
          371990609n,
          500000000n,
          0n,
        ]),
      ),
    ]);
    const result = await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(result.decision).toMatchObject({ kind: "open", shape: "ask" });
    expect(calls).toHaveLength(1);
    const [{ call, simulate }] = calls as [(typeof calls)[number]];
    expect(simulate).toBe(false);
    // 5 HBAR (maxHbarTinybar) plus the fee: 5e8 tinycents at 5 cents/HBAR = 1 HBAR, plus 5%.
    expect(call.valueTinybars).toBe(500_000_000n + 105_000_000n);
    const multicall = decodeFunctionData({ abi: positionManagerAbi, data: call.data });
    const inner = (multicall.args[0] as Hex[]).map(
      (d) => decodeFunctionData({ abi: positionManagerAbi, data: d }).functionName,
    );
    expect(inner).toEqual(["mint", "refundETH"]);
    expect(
      result.events.map(
        (e) => `${e.kind}:${typeof e.data.category === "string" ? e.data.category : ""}`,
      ),
    ).toEqual(["lp.open:", "cost:lp_gas", "cost:venue_fee"]);
    expect(result.events[0]?.data).toMatchObject({
      tokenId: "551",
      amount0: "500000000",
      amount1: "0",
    });
    expect(result.memory.lastActionAt).toBe(NOW_S);
  });

  it("keeps the HBAR reserve: no position when only the reserve is left", async () => {
    const mirror = new FakeMirror({ hbar: 1_100_000_000n });
    const { calls, sender } = recordingSender();
    const result = await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(result.decision).toEqual({ kind: "hold", reason: "no inventory to provide" });
    expect(calls).toHaveLength(0);
  });

  it("approves USDC before a two-sided mint when the allowance is too low", async () => {
    const mirror = new FakeMirror({ hbar: 2_500_000_000n, usdc: 300_000n });
    const { calls, sender } = recordingSender();
    const result = await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(result.decision).toMatchObject({ kind: "open", shape: "centred" });
    expect(calls.map((c) => c.call.to)).toEqual([USDC, NPM]);
    expect(calls[0]?.simulate).toBe(true);
    expect(result.events.map((e) => e.kind)).toContain("lp.approve");
  });

  it("sends nothing while settling or in a dry run", async () => {
    const mirror = new FakeMirror({ hbar: 2_500_000_000n });
    const { calls, sender } = recordingSender();
    const settling = await manager(mirror, sender).step(
      { ...EMPTY_LP_MEMORY, lastActionAt: NOW_S - 10 },
      NOW,
    );
    expect(settling.decision).toEqual({ kind: "settling" });
    const dry = await manager(mirror, null).step(EMPTY_LP_MEMORY, NOW);
    expect(dry.decision.kind).toBe("open");
    expect(calls).toHaveLength(0);
  });

  it("withdraws a stale position, records fees as revenue and counts the rebalance", async () => {
    // Price far below an ask range: stale for longer than staleMinSeconds.
    const mirror = new FakeMirror({
      hbar: 1_700_000_000n,
      positions: { "551": { tickLower: -76350, tickUpper: -75750, liquidity: 371990609n } },
      tick: -76832,
      sqrtPriceX96: 1702115488014298372935475200n,
    });
    const amounts = parseAbiParameters("uint128, uint256, uint256");
    const { calls, sender } = recordingSender(() => [
      log("DecreaseLiquidity", 551n, encodeAbiParameters(amounts, [371990609n, 499999999n, 0n])),
      log(
        "Collect",
        551n,
        encodeAbiParameters(parseAbiParameters("address, uint256, uint256"), [
          "0x0000000000000000000000000000000000000000",
          500_400_000n,
          1_234n,
        ]),
      ),
    ]);
    const memory: LpMemory = {
      ...EMPTY_LP_MEMORY,
      staleSince: NOW_S - 700,
      rebalanceDay: "2026-12-06",
    };
    const result = await manager(mirror, sender).step(memory, NOW);
    expect(result.decision.kind).toBe("rebalance");
    const multicall = decodeFunctionData({
      abi: positionManagerAbi,
      data: calls[0]?.call.data ?? "0x",
    });
    const inner = (multicall.args[0] as Hex[]).map(
      (d) => decodeFunctionData({ abi: positionManagerAbi, data: d }).functionName,
    );
    expect(inner).toEqual(["decreaseLiquidity", "collect"]);
    const revenue = result.events.find((e) => e.kind === "revenue");
    expect(revenue?.data).toMatchObject({
      category: "lp_fees",
      amount0: "400001",
      amount1: "1234",
    });
    expect(result.memory).toMatchObject({
      rebalancesToday: 1,
      lastRebalanceAt: NOW_S,
      staleSince: null,
      lastActionAt: NOW_S,
    });
  });

  it("closes the position when halted, and resets the daily count on a new day", async () => {
    const mirror = new FakeMirror({
      hbar: 1_700_000_000n,
      positions: { "551": { tickLower: -76350, tickUpper: -75750, liquidity: 371990609n } },
    });
    const { calls, sender } = recordingSender();
    const memory: LpMemory = { ...EMPTY_LP_MEMORY, rebalanceDay: "2026-12-05", rebalancesToday: 6 };
    const result = await manager(mirror, sender).step(memory, NOW, true);
    expect(result.decision).toEqual({ kind: "close", reason: "halted by risk checks" });
    expect(calls).toHaveLength(1);
    expect(result.memory).toMatchObject({ rebalanceDay: "2026-12-06", rebalancesToday: 0 });
  });

  it("follows the Brain's directive: size, width, no new positions and close", async () => {
    const half = recordingSender();
    const sized = await manager(new FakeMirror({ hbar: 2_500_000_000n }), half.sender).step(
      EMPTY_LP_MEMORY,
      NOW,
      false,
      { sizeFraction: 0.5, halfWidthTicks: 1_500 },
    );
    expect(sized.decision).toMatchObject({ kind: "open", shape: "ask" });
    // Half of the 5 HBAR maximum (less liquidity rounding), plus the fee.
    const value = half.calls[0]?.call.valueTinybars ?? 0n;
    expect(value <= 250_000_000n + 105_000_000n && value > 249_999_000n + 105_000_000n).toBe(true);
    if (sized.decision.kind !== "open") throw new Error("expected open");
    expect(sized.decision.range.tickUpper - sized.decision.range.tickLower).toBe(1_500);

    const blocked = recordingSender();
    const held = await manager(new FakeMirror({ hbar: 2_500_000_000n }), blocked.sender).step(
      EMPTY_LP_MEMORY,
      NOW,
      false,
      { allowNew: false, reason: "data is 900 s old" },
    );
    expect(held.decision).toEqual({ kind: "hold", reason: "no new positions: data is 900 s old" });
    expect(blocked.calls).toHaveLength(0);

    const tiny = recordingSender();
    const dust = await manager(new FakeMirror({ hbar: 2_500_000_000n }), tiny.sender).step(
      EMPTY_LP_MEMORY,
      NOW,
      false,
      { sizeFraction: 0.01 },
    );
    expect(dust.decision).toEqual({ kind: "hold", reason: "no inventory to provide" });

    const closing = recordingSender();
    const closed = await manager(
      new FakeMirror({
        hbar: 1_700_000_000n,
        positions: { "551": { tickLower: -76350, tickUpper: -75750, liquidity: 371990609n } },
      }),
      closing.sender,
    ).step(EMPTY_LP_MEMORY, NOW, false, { closeNow: true });
    expect(closed.decision.kind).toBe("close");
    expect(closing.calls).toHaveLength(1);
  });

  it("mints from WHBAR inventory, sending only the fee as HBAR", async () => {
    const mirror = new FakeMirror({ hbar: 1_500_000_000n, whbar: 363_312_635n });
    const { calls, sender } = recordingSender();
    const result = await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(result.decision).toMatchObject({ kind: "open", shape: "ask" });
    // Approve WHBAR for the position manager, then mint.
    expect(calls.map((c) => c.call.to)).toEqual([WHBAR, NPM]);
    expect(calls[1]?.call.valueTinybars).toBe(105_000_000n);
    const approve = result.events.find((e) => e.kind === "lp.approve");
    expect(approve?.data).toMatchObject({ token: "0.0.15058", spender: "0.0.1308184" });
  });

  it("does not mint from WHBAR that would not exceed the mint fee", async () => {
    // 0.9 HBAR of WHBAR is below the 1.05 HBAR fee value; native HBAR above the reserve is used.
    const mirror = new FakeMirror({ hbar: 1_500_000_000n, whbar: 90_000_000n });
    mirror.allowance = 10n ** 12n;
    const { calls, sender } = recordingSender();
    await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(calls[0]?.call.valueTinybars).toBe(105_000_000n + 395_000_000n);
  });

  it("opens nothing when native HBAR is below the gas floor, even with WHBAR inventory", async () => {
    const mirror = new FakeMirror({ hbar: 250_000_000n, whbar: 400_000_000n });
    const { calls, sender } = recordingSender();
    const result = await manager(mirror, sender).step(EMPTY_LP_MEMORY, NOW);
    expect(result.decision).toEqual({ kind: "hold", reason: "native HBAR below the gas floor" });
    expect(calls).toHaveLength(0);
  });

  it("ignores empty position NFTs left by earlier withdrawals", async () => {
    const mirror = new FakeMirror({
      hbar: 2_500_000_000n,
      positions: { "540": { tickLower: -76350, tickUpper: -75750, liquidity: 0n } },
    });
    const snapshot = await manager(mirror, null).snapshot();
    expect(snapshot.position).toBeNull();
  });
});

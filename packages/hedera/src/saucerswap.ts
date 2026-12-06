/**
 * SaucerSwap V2 (a Uniswap V3 fork) for the range manager (D-03): pool and position reads through
 * the mirror node, and calldata for minting, withdrawing and swapping. HBAR enters and leaves the
 * pool as native HBAR: the position manager wraps `msg.value` into WHBAR on mint and unwraps it on
 * withdrawal, so the agent never holds WHBAR.
 */
import {
  decodeFunctionResult,
  encodeFunctionData,
  encodePacked,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from "viem";

import type { MirrorClient } from "./mirror.js";

export const poolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function tickSpacing() view returns (int24)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
]);

export const factoryAbi = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
  "function mintFee() view returns (uint256)",
]);

export const positionManagerAbi = parseAbi([
  "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
  "struct DecreaseLiquidityParams { uint256 tokenSN; uint128 liquidity; uint256 amount0Min; uint256 amount1Min; uint256 deadline; }",
  "struct CollectParams { uint256 tokenSN; address recipient; uint128 amount0Max; uint128 amount1Max; }",
  "function mint(MintParams params) payable returns (uint256 tokenSN, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "function decreaseLiquidity(DecreaseLiquidityParams params) payable returns (uint256 amount0, uint256 amount1)",
  "function collect(CollectParams params) payable returns (uint256 amount0, uint256 amount1)",
  "function positions(uint256 tokenSN) view returns (address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
  "function sweepToken(address token, uint256 amountMinimum, address recipient) payable",
]);

export const swapRouterAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
]);

const MAX_UINT128 = 2n ** 128n - 1n;

/** The venue's addresses, from the network configuration. */
export interface SaucerSwapAddresses {
  readonly factory: Address;
  readonly positionManager: Address;
  readonly swapRouter: Address;
  /** The WHBAR HTS token, which stands for HBAR in pool and position parameters. */
  readonly whbarToken: Address;
  /** SaucerSwap's WhbarHelper, which unwraps WHBAR to HBAR for an account. */
  readonly whbarHelper: Address;
  readonly pool: Address;
}

export interface PoolState {
  readonly pool: Address;
  readonly token0: Address;
  readonly token1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly sqrtPriceX96: bigint;
  readonly tick: number;
  readonly liquidity: bigint;
}

export interface PositionState {
  readonly tokenId: bigint;
  readonly token0: Address;
  readonly token1: Address;
  readonly fee: number;
  readonly tickLower: number;
  readonly tickUpper: number;
  readonly liquidity: bigint;
  readonly tokensOwed0: bigint;
  readonly tokensOwed1: bigint;
}

async function view(
  mirror: MirrorClient,
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[] = [],
): Promise<unknown> {
  // viem's generic inference cannot follow a runtime function name, so the helpers below narrow
  // the decoded value themselves.
  const data = encodeFunctionData({ abi, functionName, args });
  const result = await mirror.call(to, data);
  return decodeFunctionResult({ abi, functionName, data: result });
}

/** Price, tick and liquidity of a pool, read in parallel through the mirror node. */
export async function readPool(mirror: MirrorClient, pool: Address): Promise<PoolState> {
  const [slot0, liquidity, tickSpacing, token0, token1, fee] = await Promise.all([
    view(mirror, pool, poolAbi, "slot0") as Promise<readonly [bigint, number, ...unknown[]]>,
    view(mirror, pool, poolAbi, "liquidity") as Promise<bigint>,
    view(mirror, pool, poolAbi, "tickSpacing") as Promise<number>,
    view(mirror, pool, poolAbi, "token0") as Promise<Address>,
    view(mirror, pool, poolAbi, "token1") as Promise<Address>,
    view(mirror, pool, poolAbi, "fee") as Promise<number>,
  ]);
  return {
    pool,
    token0,
    token1,
    fee,
    tickSpacing,
    sqrtPriceX96: slot0[0],
    tick: slot0[1],
    liquidity,
  };
}

/** A position NFT's range, liquidity and uncollected tokens. */
export async function readPosition(
  mirror: MirrorClient,
  positionManager: Address,
  tokenId: bigint,
): Promise<PositionState> {
  const p = (await view(mirror, positionManager, positionManagerAbi, "positions", [
    tokenId,
  ])) as readonly [
    Address,
    Address,
    number,
    number,
    number,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ];
  return {
    tokenId,
    token0: p[0],
    token1: p[1],
    fee: p[2],
    tickLower: p[3],
    tickUpper: p[4],
    liquidity: p[5],
    tokensOwed0: p[8],
    tokensOwed1: p[9],
  };
}

/**
 * The factory's fee for a mint or liquidity increase, in tinybars. The factory quotes it in US
 * tinycents; the conversion uses the network exchange rate and rounds up, and `marginBps` covers a
 * rate change before the transaction lands. Any excess is refunded in the same transaction.
 */
export async function mintFeeTinybars(
  mirror: MirrorClient,
  factory: Address,
  marginBps = 500,
): Promise<{ tinycents: bigint; tinybars: bigint }> {
  const [tinycents, rate] = await Promise.all([
    view(mirror, factory, factoryAbi, "mintFee") as Promise<bigint>,
    mirror.getExchangeRate(),
  ]);
  return { tinycents, tinybars: tinycentsToTinybars(tinycents, rate, marginBps) };
}

/** Converts US tinycents to tinybars at `rate`, rounding up, plus `marginBps`. */
export function tinycentsToTinybars(
  tinycents: bigint,
  rate: { centEquivalent: bigint; hbarEquivalent: bigint },
  marginBps = 0,
): bigint {
  const numerator = tinycents * rate.hbarEquivalent * BigInt(10_000 + marginBps);
  const denominator = rate.centEquivalent * 10_000n;
  return (numerator + denominator - 1n) / denominator;
}

/** Whether `token` is WHBAR, i.e. the pool side paid and returned as native HBAR. */
function isHbar(addresses: SaucerSwapAddresses, token: Address): boolean {
  return token.toLowerCase() === addresses.whbarToken.toLowerCase();
}

export interface MintCall {
  readonly to: Address;
  readonly data: Hex;
  /** HBAR to attach, in tinybars: the mint fee plus the HBAR side of the position. */
  readonly valueTinybars: bigint;
}

/**
 * A mint followed by `refundETH`, which returns any HBAR the pool did not take (including excess
 * mint-fee margin) in the same transaction.
 */
export function buildMint(
  addresses: SaucerSwapAddresses,
  pool: Pick<PoolState, "token0" | "token1" | "fee">,
  params: {
    readonly tickLower: number;
    readonly tickUpper: number;
    readonly amount0Desired: bigint;
    readonly amount1Desired: bigint;
    readonly amount0Min: bigint;
    readonly amount1Min: bigint;
    readonly recipient: Address;
    readonly deadline: bigint;
  },
  mintFeeTinybars: bigint,
  /** True to pay the HBAR side as native HBAR; false when the caller pays WHBAR by allowance. */
  hbarAsValue = true,
): MintCall {
  const mint = encodeFunctionData({
    abi: positionManagerAbi,
    functionName: "mint",
    args: [{ token0: pool.token0, token1: pool.token1, fee: pool.fee, ...params }],
  });
  const refund = encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" });
  const hbarSide = !hbarAsValue
    ? 0n
    : isHbar(addresses, pool.token0)
      ? params.amount0Desired
      : isHbar(addresses, pool.token1)
        ? params.amount1Desired
        : 0n;
  return {
    to: addresses.positionManager,
    data: encodeFunctionData({
      abi: positionManagerAbi,
      functionName: "multicall",
      args: [[mint, refund]],
    }),
    valueTinybars: mintFeeTinybars + hbarSide,
  };
}

/**
 * Withdraws a position: removes `liquidity` (skipped when zero) and collects every owed token,
 * fees included, straight to `recipient`. The HBAR side arrives as WHBAR; unwrap it with
 * `buildUnwrapWhbar`. Collecting into the position manager and paying out from there, as
 * SaucerSwap's guide does, fails on testnet: the manager is not associated with the pool's
 * testnet USDC (D-39). The NFT is kept, empty, so its history stays readable.
 */
export function buildWithdraw(
  addresses: SaucerSwapAddresses,
  position: Pick<PositionState, "tokenId" | "liquidity">,
  mins: { readonly amount0Min: bigint; readonly amount1Min: bigint },
  recipient: Address,
  deadline: bigint,
): { to: Address; data: Hex } {
  const calls: Hex[] = [];
  if (position.liquidity > 0n) {
    calls.push(
      encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "decreaseLiquidity",
        args: [{ tokenSN: position.tokenId, liquidity: position.liquidity, ...mins, deadline }],
      }),
    );
  }
  calls.push(
    encodeFunctionData({
      abi: positionManagerAbi,
      functionName: "collect",
      args: [
        {
          tokenSN: position.tokenId,
          recipient,
          amount0Max: MAX_UINT128,
          amount1Max: MAX_UINT128,
        },
      ],
    }),
  );
  return {
    to: addresses.positionManager,
    data: encodeFunctionData({ abi: positionManagerAbi, functionName: "multicall", args: [calls] }),
  };
}

export const whbarHelperAbi = parseAbi(["function unwrapWhbar(uint256 amount)"]);

/**
 * Turns `amount` WHBAR held by the caller back into HBAR through SaucerSwap's WhbarHelper. The
 * helper pulls the WHBAR, so it needs a WHBAR allowance first.
 */
export function buildUnwrapWhbar(
  addresses: SaucerSwapAddresses,
  amount: bigint,
): {
  to: Address;
  data: Hex;
} {
  return {
    to: addresses.whbarHelper,
    data: encodeFunctionData({ abi: whbarHelperAbi, functionName: "unwrapWhbar", args: [amount] }),
  };
}

/**
 * A single-pool exact-input swap. HBAR input is attached as value and the unused part refunded;
 * HBAR output is unwrapped to `recipient`.
 */
export function buildSwap(
  addresses: SaucerSwapAddresses,
  params: {
    readonly tokenIn: Address;
    readonly tokenOut: Address;
    readonly fee: number;
    readonly amountIn: bigint;
    readonly amountOutMinimum: bigint;
    readonly recipient: Address;
    readonly deadline: bigint;
  },
): { to: Address; data: Hex; valueTinybars: bigint } {
  const path = encodePacked(
    ["address", "uint24", "address"],
    [params.tokenIn, params.fee, params.tokenOut],
  );
  const hbarOut = isHbar(addresses, params.tokenOut);
  const swap = encodeFunctionData({
    abi: swapRouterAbi,
    functionName: "exactInput",
    args: [
      {
        path,
        recipient: hbarOut ? addresses.swapRouter : params.recipient,
        deadline: params.deadline,
        amountIn: params.amountIn,
        amountOutMinimum: params.amountOutMinimum,
      },
    ],
  });
  const tail = hbarOut
    ? encodeFunctionData({
        abi: swapRouterAbi,
        functionName: "unwrapWHBAR",
        args: [0n, params.recipient],
      })
    : encodeFunctionData({ abi: swapRouterAbi, functionName: "refundETH" });
  return {
    to: addresses.swapRouter,
    data: encodeFunctionData({
      abi: swapRouterAbi,
      functionName: "multicall",
      args: [[swap, tail]],
    }),
    valueTinybars: isHbar(addresses, params.tokenIn) ? params.amountIn : 0n,
  };
}

/** An ERC-20 `approve` on an HTS token's EVM facade (HIP-218). */
export function buildApprove(
  token: Address,
  spender: Address,
  amount: bigint,
): {
  to: Address;
  data: Hex;
} {
  return {
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
  };
}

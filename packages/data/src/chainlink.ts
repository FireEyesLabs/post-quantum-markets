/**
 * Chainlink Data Feeds on Hedera, read through the mirror node's `eth_call` simulation: free,
 * keyless and independent of the pool the agent trades in.
 */

import { decodeFunctionResult, encodeFunctionData, type Address } from "viem";

import type { MirrorClient } from "@pqm/hedera";

export const aggregatorAbi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const;

export interface FeedReading {
  /** The price as a number, in the feed's quote unit (USD). */
  readonly price: number;
  /** Unix seconds of the feed's last update. */
  readonly updatedAt: number;
  readonly roundId: bigint;
}

/** Reads a feed. Rejects a non-positive answer. `decimals` is fixed per feed (8 for USD pairs). */
export async function readFeed(
  mirror: Pick<MirrorClient, "call">,
  proxy: Address,
  decimals = 8,
): Promise<FeedReading> {
  const data = encodeFunctionData({ abi: aggregatorAbi, functionName: "latestRoundData" });
  const raw = await mirror.call(proxy, data);
  const [roundId, answer, , updatedAt] = decodeFunctionResult({
    abi: aggregatorAbi,
    functionName: "latestRoundData",
    data: raw,
  });
  if (answer <= 0n) throw new Error(`feed ${proxy} returned a non-positive answer`);
  return { price: Number(answer) / 10 ** decimals, updatedAt: Number(updatedAt), roundId };
}

/** HBAR priced in USDC from the two USD feeds; the reading is as old as the older feed. */
export function crossPrice(base: FeedReading, quote: FeedReading): FeedReading {
  return {
    price: base.price / quote.price,
    updatedAt: Math.min(base.updatedAt, quote.updatedAt),
    roundId: base.roundId,
  };
}

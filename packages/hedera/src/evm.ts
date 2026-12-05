/**
 * EVM access for Hedera through the JSON-RPC relays, Hashio first with automatic failover (D-19).
 * Only transactions use this path; reads go to the mirror node.
 */
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  http,
  type Account,
  type Chain,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";

import type { NetworkConfig } from "@pqm/shared";

/** viem chain definition built from the network configuration. */
export function hederaChain(config: NetworkConfig): Chain {
  const [primary, ...rest] = config.hedera.rpcUrls;
  if (primary === undefined) throw new Error("no JSON-RPC URL configured");
  return defineChain({
    id: config.hedera.chainId,
    name: `Hedera ${config.network}`,
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [primary, ...rest] } },
    blockExplorers: { default: { name: "HashScan", url: config.hedera.explorerUrl } },
  });
}

/** A transport that tries each relay in order, moving on after errors or timeouts. */
export function relayTransport(config: NetworkConfig): Transport {
  return fallback(
    config.hedera.rpcUrls.map((url) => http(url, { timeout: 15_000, retryCount: 1 })),
    { rank: false, retryCount: 2 },
  );
}

export function createRelayClients(
  config: NetworkConfig,
  account: Account,
): { publicClient: PublicClient; walletClient: WalletClient } {
  const chain = hederaChain(config);
  const transport = relayTransport(config);
  return {
    publicClient: createPublicClient({ chain, transport }),
    walletClient: createWalletClient({ account, chain, transport }),
  };
}

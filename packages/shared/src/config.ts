/**
 * The typed network configuration. Every network address, limit and price the agent uses lives
 * here and is validated at startup (brief §8). One JSON file per network is kept in `config/`.
 */
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

import { isEntityId } from "./hedera-ids.js";

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "expected a 20-byte hex address")
  .transform((value): Address => getAddress(value));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "expected 32 bytes of hex")
  .transform((value): Hex => value.toLowerCase() as Hex);
const entityId = z.string().refine(isEntityId, "expected a Hedera entity ID (0.0.N)");
const decimalString = z.string().regex(/^\d+$/, "expected a non-negative integer as a string");

/** A token the agent and the signing tool recognise. The native coin uses the zero address. */
export const tokenSchema = z.object({
  symbol: z.string().min(1).max(12),
  decimals: z.number().int().min(0).max(18),
  address,
  entityId: entityId.nullable(),
});

export const networkConfigSchema = z.object({
  network: z.enum(["testnet", "mainnet"]),
  hedera: z.object({
    chainId: z.number().int().positive(),
    mirrorNodeUrl: z.url(),
    /** JSON-RPC relays in priority order; the first is primary (D-19). */
    rpcUrls: z.array(z.url()).min(1),
    explorerUrl: z.url(),
  }),
  contracts: z.object({
    authorizer: address.nullable(),
    treasury: address.nullable(),
  }),
  tokens: z.array(tokenSchema).min(1),
  topics: z.object({
    ledger: entityId.nullable(),
    decisions: entityId.nullable(),
  }),
  agent: z.object({
    accountId: entityId.nullable(),
    evmAddress: address.nullable(),
    /** Public ML-DSA-44 key (hex) that signs HCS checkpoints. */
    checkpointPublicKey: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/)
      .nullable(),
    /** HCS-14 universal agent ID (D-38); set after registration. */
    uaid: z.string().startsWith("uaid:").nullable(),
    /**
     * The agent's public base URL (D-46), with no trailing slash. The one place the hostname is
     * set: ENS endpoint records, the x402 resource, the registry profile and the demo links all
     * derive from it.
     */
    publicUrl: z
      .string()
      .regex(/^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9._~-]+)*$/)
      .nullable(),
  }),
  operator: z.object({
    /** The operator's `PQAuthorizer` subject, which `PQTreasury` trusts. */
    subjectId: bytes32.nullable(),
  }),
  ledger: z.object({
    checkpointEveryEntries: z.number().int().min(1).max(1000),
    checkpointEveryMinutes: z.number().int().min(1).max(1440),
  }),
  loop: z.object({
    enabled: z.boolean(),
    alarmIntervalSeconds: z.number().int().min(5).max(3600),
  }),
  treasury: z.object({
    /** Request a top-up when the operating account's HBAR falls below this (tinybars). */
    floatMinimumTinybar: decimalString,
    /** Size of a top-up request (tinybars). */
    topUpTinybar: decimalString,
  }),
  /** SaucerSwap V2 entities (D-03). Entity IDs, converted to long-zero addresses when used. */
  saucerswapV2: z
    .object({
      factory: entityId,
      positionManager: entityId,
      swapRouter: entityId,
      /** The WHBAR HTS token, which stands for HBAR in pool parameters. */
      whbarToken: entityId,
      /** SaucerSwap's WhbarHelper contract, which unwraps WHBAR to HBAR. */
      whbarHelper: entityId,
      /** The HTS NFT collection of position NFTs; the agent must be associated with it. */
      lpNftToken: entityId,
      /** The pool the range manager provides to, and its fee tier (hundredths of a basis point). */
      pool: address,
      fee: z.number().int().positive(),
    })
    .nullable(),
  /** The range manager's policy and limits (D-39). */
  lp: z.object({
    enabled: z.boolean(),
    halfWidthTicks: z.number().int().positive(),
    maxDistanceTicks: z.number().int().min(0),
    staleMinSeconds: z.number().int().min(0),
    cooldownSeconds: z.number().int().min(0),
    maxRebalancesPerDay: z.number().int().min(0),
    slippageBps: z.number().int().min(0).max(5_000),
    /** HBAR that never goes into a position, kept for gas and HCS fees (tinybars). */
    reserveTinybar: decimalString,
    /**
     * Below this much native HBAR no position is opened, so the agent can always afford to
     * withdraw (tinybars). Withdrawals are never blocked.
     */
    gasFloorTinybar: decimalString,
    /** Most HBAR committed to a position (tinybars). */
    maxHbarTinybar: decimalString,
    /** Most of the pool's other token committed to a position (smallest units). */
    maxOtherToken: decimalString,
    /** Below these amounts a side is treated as empty, so dust does not shape the range. */
    minHbarTinybar: decimalString,
    minOtherToken: decimalString,
    /** Gas limit caps; the actual limit is sized from a simulation. */
    mintGasCap: z.number().int().positive(),
    withdrawGasCap: z.number().int().positive(),
  }),
  brain: z.object({
    enabled: z.boolean(),
    /** Seconds between Brain runs at the normal survival tier. */
    intervalSeconds: z.number().int().positive(),
    /** Chainlink Data Feeds on Hedera (USD, 8 decimals), read with eth_call. */
    chainlink: z.object({
      hbarUsd: address,
      usdcUsd: address,
      maxAgeSeconds: z.number().int().positive(),
    }),
    feeds: z.array(z.object({ name: z.string().min(1), url: z.url() })),
    /** Paid inputs over x402 (tier 3); bought only when the cost-benefit gate approves. */
    paid: z.object({
      enabled: z.boolean(),
      network: z.enum(["hedera:testnet", "hedera:mainnet"]),
      /** Per-call price caps, atomic units. */
      usdcMaxAtomic: decimalString,
      hbarMaxTinybar: decimalString,
      /** Most spent on paid inputs per UTC day, in USD. */
      dailyBudgetUsd: z.string().regex(/^\d+(\.\d+)?$/),
      inference: z.object({
        endpoint: z.url(),
        smallModel: z.string().min(1),
        /** Rung 3; null where the seller offers no strong model on this network. */
        strongModel: z.string().min(1).nullable(),
      }),
    }),
    /** Adaptive survival thresholds on the agent's own total value, tinybars of HBAR. */
    survival: z.object({
      leanBelowTinybar: decimalString,
      criticalBelowTinybar: decimalString,
      terminalBelowTinybar: decimalString,
    }),
    risk: z.object({
      maxOneSidedShare: z.number().min(0.5).max(1),
      maxHourlyLossUsd: z.number().positive(),
      maxDailyLossUsd: z.number().positive(),
      maxDataAgeSeconds: z.number().int().positive(),
    }),
  }),
  /** The paid x402 signal endpoint (`/signal/:pair`). */
  signal: z.object({
    enabled: z.boolean(),
    facilitatorUrl: z.url(),
    /** Prices per call, atomic units: USDC and an HBAR alternative. */
    priceUsdcAtomic: decimalString,
    priceTinybar: decimalString,
    /** Signals are cached for this long; buyers within the window get the same view. */
    cacheSeconds: z.number().int().min(0),
    /**
     * Declare x402 Bazaar discovery metadata, so facilitators catalogue the endpoint publicly.
     * Off until the Worker has a neutral public hostname (OPERATOR_TODO §3).
     */
    discoverable: z.boolean(),
  }),
  costs: z.object({
    /** Workers Paid plan, amortised per day, in USD (D-02). */
    computeUsdPerDay: z.string().regex(/^\d+(\.\d+)?$/),
  }),
});

export type NetworkConfig = z.infer<typeof networkConfigSchema>;
export type TokenConfig = z.infer<typeof tokenSchema>;

/** Validates raw configuration. Throws a `ZodError` listing every problem. */
export function parseNetworkConfig(raw: unknown): NetworkConfig {
  return networkConfigSchema.parse(raw);
}

/** Looks up a configured token by EVM address (zero address for the native coin). */
export function findToken(config: NetworkConfig, token: Address): TokenConfig | undefined {
  return config.tokens.find((t) => t.address.toLowerCase() === token.toLowerCase());
}

/** Formats an integer amount in the token's smallest unit, e.g. `500000000` HBAR -> `5`. */
export function formatUnits(amount: bigint, decimals: number): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const text = fraction.length > 0 ? `${whole.toString()}.${fraction}` : whole.toString();
  return negative ? `-${text}` : text;
}

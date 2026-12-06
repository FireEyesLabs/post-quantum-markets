/** Worker bindings, secrets and the validated network configuration. */
import { parseNetworkConfig, type NetworkConfig } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };

import type { LedgerDO } from "./ledger-do.js";
import type { MarketMakerDO } from "./market-maker-do.js";

export interface Env {
  readonly NETWORK: string;
  readonly MARKET: DurableObjectNamespace<MarketMakerDO>;
  readonly LEDGER: DurableObjectNamespace<LedgerDO>;
  /** ECDSA private key of the agent's operating account (hex). Pays for HCS and releases. */
  readonly AGENT_PRIVATE_KEY?: string;
  /** 32-byte seed (hex) of the ML-DSA-44 key that signs HCS checkpoints. */
  readonly CHECKPOINT_SEED?: string;
  /** Bearer token for the admin endpoints. */
  readonly ADMIN_TOKEN?: string;
  /**
   * The capital cap in USD: the most value the agent may hold before it stops opening positions.
   * A secret so the mainnet value stays out of the repository; unset means no new positions.
   */
  readonly CAPITAL_CAP_USD?: string;
  /**
   * Comma-separated Hedera accounts of the builder. Signal purchases from them are labelled as
   * tests and excluded from counterparty revenue.
   */
  readonly BUILDER_ACCOUNTS?: string;
  /**
   * 32-byte seed (hex) of the agents' own Falcon-512 and ML-DSA-44 keys (`deriveAgentKeys`),
   * which control only their own ENS records (D-49, SECURITY.md). Never the operator's key.
   */
  readonly AGENT_PQ_SEED?: string;
}

const CONFIGS: Readonly<Record<string, unknown>> = { testnet };

/** Error raised when a required secret or configuration value is missing. */
export class NotConfiguredError extends Error {
  override readonly name = "NotConfiguredError";
}

/** Parses and validates the configuration for `env.NETWORK`. Throws listing every problem. */
export function loadConfig(env: Pick<Env, "NETWORK">): NetworkConfig {
  const raw = CONFIGS[env.NETWORK];
  if (raw === undefined)
    throw new NotConfiguredError(`no configuration for network "${env.NETWORK}"`);
  return parseNetworkConfig(raw);
}

/** Returns a secret or throws `NotConfiguredError` naming it. */
export function requireSecret(value: string | undefined, name: string): string {
  if (value === undefined || value.length === 0)
    throw new NotConfiguredError(`secret ${name} is not set`);
  return value;
}

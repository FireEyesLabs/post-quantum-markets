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
  readonly TELEGRAM_BOT_TOKEN?: string;
  readonly TELEGRAM_CHAT_ID?: string;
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

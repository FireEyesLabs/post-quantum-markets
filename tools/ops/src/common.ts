/** Shared helpers for the one-off operations scripts. Secrets are read from git-ignored files only. */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MirrorClient } from "@pqm/hedera";
import { parseNetworkConfig, type NetworkConfig } from "@pqm/shared";
import type { Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const CONFIG_PATH = resolve(REPO, "packages/shared/config/testnet.json");
export const AGENT_DEV_VARS = resolve(REPO, "apps/agent/.dev.vars");
const DEPLOYER_ENV = resolve(REPO, "contracts/.env");

/** Parses a `KEY=value` file (no quotes, no interpolation). */
export function readEnvFile(path: string): Partial<Record<string, string>> {
  if (!existsSync(path)) return {};
  const out: Partial<Record<string, string>> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) out[match[1]] = match[2];
  }
  return out;
}

/** Writes a `KEY=value` file readable only by the owner. */
export function writeEnvFile(path: string, values: Partial<Record<string, string>>): void {
  const lines = Object.entries(values).flatMap(([k, v]) => (v === undefined ? [] : [`${k}=${v}`]));
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function loadConfig(): NetworkConfig {
  return parseNetworkConfig(JSON.parse(readFileSync(CONFIG_PATH, "utf8")));
}

/** Applies `change` to the raw testnet configuration, validates it and saves it formatted. */
export function updateConfig(
  change: (raw: Record<string, Record<string, unknown>>) => void,
): NetworkConfig {
  const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as Record<
    string,
    Record<string, unknown>
  >;
  change(raw);
  const config = parseNetworkConfig(raw);
  writeFileSync(CONFIG_PATH, `${JSON.stringify(raw, null, 2)}\n`);
  execFileSync("pnpm", ["exec", "prettier", "--write", CONFIG_PATH], {
    cwd: REPO,
    stdio: "ignore",
  });
  return config;
}

/** The testnet-only deployer (D-28). Its key never leaves `contracts/.env`. */
export function loadDeployer(): { account: PrivateKeyAccount; privateKey: Hex } {
  const env = readEnvFile(DEPLOYER_ENV);
  const privateKey = env.DEPLOYER_PRIVATE_KEY as Hex | undefined;
  if (privateKey === undefined) throw new Error("contracts/.env has no DEPLOYER_PRIVATE_KEY");
  return { account: privateKeyToAccount(privateKey), privateKey };
}

/** Hedera account ID of an EVM address, from the mirror node. */
export async function accountIdOf(config: NetworkConfig, address: string): Promise<string> {
  const account = await new MirrorClient(config.hedera.mirrorNodeUrl).getAccount(address);
  return account.accountId;
}

export function log(message: string): void {
  console.log(message);
}

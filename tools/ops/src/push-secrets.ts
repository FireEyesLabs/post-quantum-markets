/**
 * Uploads the agent's secrets from `apps/agent/.dev.vars` to the deployed Worker with
 * `wrangler secret bulk`, through stdin. Values are never printed or passed as arguments.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { AGENT_DEV_VARS, log, readEnvFile, REPO } from "./common.js";

const NAMES = [
  "AGENT_PRIVATE_KEY",
  "CHECKPOINT_SEED",
  "ADMIN_TOKEN",
  "CAPITAL_CAP_USD",
  "BUILDER_ACCOUNTS",
  "AGENT_PQ_SEED",
];
const all = readEnvFile(AGENT_DEV_VARS);
const secrets = Object.fromEntries(
  NAMES.filter((n) => all[n] !== undefined).map((n) => [n, all[n]]),
);
execFileSync("pnpm", ["exec", "wrangler", "secret", "bulk"], {
  cwd: resolve(REPO, "apps/agent"),
  input: JSON.stringify(secrets),
  stdio: ["pipe", "ignore", "inherit"],
});
log(`uploaded ${Object.keys(secrets).join(", ")}`);

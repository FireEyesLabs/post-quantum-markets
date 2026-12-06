/** The public landing page at `/`: what the agent is, where to look, and its current state. */
import type { NetworkConfig } from "@pqm/shared";

import type { LoopStatus } from "./market-maker-do.js";

const REPO = "https://github.com/FireEyesLabs/post-quantum-markets";

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${String(ch.charCodeAt(0))};`);

export function landingPage(config: NetworkConfig, loop: LoopStatus | null): string {
  const topic = (id: string | null, label: string): string =>
    id === null
      ? ""
      : `<li><a href="https://hashscan.io/${esc(config.network)}/topic/${esc(id)}">${label}</a> <span class="muted">${esc(id)}</span></li>`;
  const brain = loop?.brain;
  const state =
    loop === null
      ? `<p class="muted">Live state unavailable right now.</p>`
      : `<table>
  <tr><th>Market mode</th><td>${esc(brain?.mode ?? "not yet decided")}</td></tr>
  <tr><th>Last Brain decision</th><td>${esc(brain?.lastRunAt ?? "none yet")}${brain?.directive?.reason === undefined ? "" : ` <span class="muted">(${esc(brain.directive.reason)})</span>`}</td></tr>
  <tr><th>Liquidity</th><td>${esc(loop.lp.lastDecision ?? "no decision yet")}${loop.lp.position === null ? "" : ` <span class="muted">(position #${esc(loop.lp.position.tokenId)})</span>`}</td></tr>
</table>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post-Quantum Markets</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #1b1b1f; }
  h1 { font-size: 1.4rem; margin-bottom: 0.2rem; }
  h2 { font-size: 1.1rem; margin-top: 2rem; }
  .muted { color: #5b5b66; }
  table { border-collapse: collapse; }
  th, td { text-align: left; padding: 0.25rem 1rem 0.25rem 0; vertical-align: top; }
  th { font-weight: 600; white-space: nowrap; }
</style>
</head>
<body>
<h1>Post-Quantum Markets</h1>
<p class="muted">A self-funding market-making agent on Hedera whose treasury and names can only be controlled with post-quantum signatures. Testnet.</p>

<h2>Now</h2>
${state}
<p><a href="/status">Full status (JSON)</a></p>

<h2>Demo</h2>
<ul>
  <li><a href="/ens">ENS names</a>: find, verify and pay an agent by name</li>
  <li><a href="/operator">Operator page</a>: alerts and requests waiting for the offline Falcon key</li>
  <li><a href="/signal">Market signal</a>: sold to other agents over x402</li>
</ul>

<h2>Public record</h2>
<ul>
  ${topic(config.topics.ledger, "Ledger topic")}
  ${topic(config.topics.decisions, "Decisions topic")}
  <li><a href="${REPO}">Source code on GitHub</a></li>
</ul>
</body>
</html>`;
}

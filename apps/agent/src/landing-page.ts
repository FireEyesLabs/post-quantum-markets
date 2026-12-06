/**
 * The public landing page at `/`: a dashboard of the agent's live state, recent decisions, books
 * and named fleet. Each section loads independently and shows "unavailable" if its source fails.
 */
import { inspectAgent } from "@pqm/ens";
import type { NetworkConfig } from "@pqm/shared";

import { client, clientDeployment } from "./ens-page.js";
import type { LoopStatus } from "./market-maker-do.js";
import { PAGE_CSS } from "./style.js";

const REPO = "https://github.com/FireEyesLabs/post-quantum-markets";
const AGENTS = ["scout", "strategist", "risk", "mm"];
const TIMEOUT_MS = 6_000;

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${String(ch.charCodeAt(0))};`);

const str = (v: unknown): string | null =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : null;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => {
        reject(new Error("timeout"));
      }, TIMEOUT_MS),
    ),
  ]);
}

interface Entry {
  readonly seq: number;
  readonly consensus: string;
  readonly ts: string;
  readonly kind: string;
  readonly data: Record<string, unknown>;
}

/** JSON entries of an HCS topic, newest first (checkpoint signature parts are skipped). */
async function topicEntries(config: NetworkConfig, topic: string, limit: number): Promise<Entry[]> {
  const res = await fetch(
    `${config.hedera.mirrorNodeUrl}/api/v1/topics/${topic}/messages?order=desc&limit=${String(limit)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`mirror node ${String(res.status)}`);
  const body: {
    messages: { sequence_number: number; consensus_timestamp: string; message: string }[];
  } = await res.json();
  const entries: Entry[] = [];
  for (const m of body.messages) {
    try {
      const parsed: unknown = JSON.parse(atob(m.message));
      if (typeof parsed !== "object" || parsed === null) continue;
      const o = parsed as { ts?: unknown; kind?: unknown; data?: unknown };
      if (typeof o.kind !== "string") continue;
      entries.push({
        seq: m.sequence_number,
        consensus: m.consensus_timestamp,
        ts: str(o.ts) ?? "",
        kind: o.kind,
        data:
          typeof o.data === "object" && o.data !== null ? (o.data as Record<string, unknown>) : {},
      });
    } catch {
      // A chunk of a checkpoint signature, not an entry.
    }
  }
  return entries;
}

const txLink = (network: string, consensus: string, label: string): string =>
  `<a href="https://hashscan.io/${esc(network)}/transaction/${esc(consensus)}">${esc(label)}</a>`;

/** HashScan link for a transaction ID like `0.0.1@123.456` or an EVM hash. */
function txIdLink(network: string, tx: string, label: string): string {
  if (tx.startsWith("0x")) return txLink(network, tx, label);
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(tx);
  if (m === null) return esc(label);
  return `<a href="https://hashscan.io/${esc(network)}/transactionsById/${esc(`${m[1] ?? ""}-${m[2] ?? ""}-${m[3] ?? ""}`)}">${esc(label)}</a>`;
}

const pill = (ok: boolean, text: string): string =>
  `<span class="${ok ? "ok" : "bad"}">${esc(text)}</span>`;

const unavailable = `<p class="muted">Unavailable right now.</p>`;

const shortTime = (iso: string): string =>
  iso === "" ? "" : `${iso.slice(5, 10)} ${iso.slice(11, 16)} UTC`;

function nowSection(loop: LoopStatus | null): string {
  if (loop === null) return unavailable;
  const b = loop.brain;
  const mode = b.mode ?? "undecided";
  return `<table>
  <tr><th>Market mode</th><td>${pill(mode !== "pause", mode)}</td></tr>
  <tr><th>Survival tier</th><td>${esc(b.survival ?? "unknown")}</td></tr>
  <tr><th>NAV</th><td>${b.navUsd === null ? "unknown" : `$${esc(b.navUsd)}`}</td></tr>
  <tr><th>Spent today</th><td>$${esc(b.spentTodayUsd)} <span class="muted">on paid inputs</span></td></tr>
  <tr><th>Last Brain run</th><td>${esc(shortTime(b.lastRunAt ?? ""))}${b.directive?.reason === undefined ? "" : ` <span class="muted">(${esc(b.directive.reason)})</span>`}</td></tr>
</table>`;
}

function positionSection(loop: LoopStatus | null): string {
  if (loop === null) return unavailable;
  const p = loop.lp.position;
  const tick = loop.lp.tick;
  if (p === null || tick === null) {
    return `<p class="muted">No open position. ${esc(loop.lp.lastDecision ?? "")}</p>`;
  }
  const width = p.tickUpper - p.tickLower;
  const lo = Math.min(p.tickLower, tick) - width * 0.5;
  const hi = Math.max(p.tickUpper, tick) + width * 0.5;
  const pct = (t: number): number => ((t - lo) / (hi - lo)) * 100;
  const inRange = tick >= p.tickLower && tick < p.tickUpper;
  return `<p>Position #${esc(p.tokenId)} on SaucerSwap V2 (HBAR/USDC) ${pill(inRange, inRange ? "in range" : "out of range")}</p>
<div style="position:relative;height:2.2rem;margin:1rem 0 0.4rem;border:1px solid var(--border);border-radius:5px;background:var(--subtle)">
  <div style="position:absolute;top:0;bottom:0;left:${pct(p.tickLower).toFixed(2)}%;width:${(pct(p.tickUpper) - pct(p.tickLower)).toFixed(2)}%;background:var(--ok-bg);border-left:2px solid var(--ok-fg);border-right:2px solid var(--ok-fg)"></div>
  <div title="current tick" style="position:absolute;top:-0.35rem;bottom:-0.35rem;left:${pct(tick).toFixed(2)}%;width:2px;background:var(--accent)"></div>
</div>
<table>
  <tr><th>Range</th><td><code>${String(p.tickLower)}</code> to <code>${String(p.tickUpper)}</code> <span class="muted">(${String(width)} ticks)</span></td></tr>
  <tr><th>Current tick</th><td><code>${String(tick)}</code> <span class="muted">(blue marker)</span></td></tr>
  <tr><th>Last step</th><td>${esc(loop.lp.lastDecision ?? "none")}</td></tr>
</table>`;
}

function describe(e: Entry): { decision: string; rationale: string } {
  const d = e.data;
  switch (e.kind) {
    case "brain.decision":
      return { decision: `mode ${str(d.mode) ?? "?"}`, rationale: str(d.rationale) ?? "" };
    case "brain.review":
      return { decision: str(d.decision) ?? "?", rationale: str(d.rationale) ?? "" };
    case "lp.open":
      return {
        decision: `open #${str(d.tokenId) ?? "?"}`,
        rationale: `range ${str(d.tickLower) ?? "?"} to ${str(d.tickUpper) ?? "?"}`,
      };
    case "lp.withdraw":
      return { decision: `withdraw #${str(d.tokenId) ?? "?"}`, rationale: str(d.reason) ?? "" };
    case "treasury.topUpRequested":
      return {
        decision: "top-up requested",
        rationale: "waiting for the operator's Falcon signature",
      };
    default:
      return { decision: e.kind, rationale: "" };
  }
}

function feedSection(network: string, entries: Entry[] | null): string {
  if (entries === null) return unavailable;
  const recent = entries.filter((e) => e.kind !== "checkpoint").slice(0, 8);
  const rebalance = entries.find(
    (e) => e.kind === "brain.review" && e.data.decision === "rebalance",
  );
  const shown =
    rebalance === undefined || recent.includes(rebalance) ? recent : [rebalance, ...recent];
  const rows = shown.map((e) => {
    const { decision, rationale } = describe(e);
    const highlight = e.kind === "brain.review" && e.data.decision === "rebalance";
    const short = rationale.length > 110 ? `${rationale.slice(0, 107)}...` : rationale;
    return `<tr${highlight ? ' style="background:var(--ok-bg)"' : ""}>
  <td style="white-space:nowrap">${esc(shortTime(e.ts))}</td>
  <td><code>${esc(e.kind)}</code></td>
  <td>${highlight ? pill(true, decision) : esc(decision)}</td>
  <td class="muted">${esc(short)}</td>
  <td>${txLink(network, e.consensus, `#${String(e.seq)}`)}</td>
</tr>`;
  });
  return rows.length === 0
    ? `<p class="muted">No decisions yet.</p>`
    : `<table>${rows.join("\n")}</table>`;
}

/** Amount of an entry in HBAR or USDC, or null. */
function amountOf(d: Record<string, unknown>): { hbar: number; usdc: number } {
  const fee = str(d.feeTinybars);
  if (fee !== null) return { hbar: Number(fee) / 1e8, usdc: 0 };
  const tinybars = str(d.amountTinybars);
  if (tinybars !== null) return { hbar: Number(tinybars) / 1e8, usdc: 0 };
  const amount = str(d.amount);
  const asset = str(d.asset);
  if (amount === null) return { hbar: 0, usdc: 0 };
  if (asset === "0.0.0") return { hbar: Number(amount) / 1e8, usdc: 0 };
  if (asset === "0.0.429274") return { hbar: 0, usdc: Number(amount) / 1e6 };
  return { hbar: 0, usdc: 0 };
}

function booksSection(network: string, entries: Entry[] | null): string {
  if (entries === null) return unavailable;
  const sums = {
    deposits: { n: 0, hbar: 0, usdc: 0 },
    costs: { n: 0, hbar: 0, usdc: 0 },
    revenue: { n: 0, hbar: 0, usdc: 0 },
    tests: { n: 0, hbar: 0, usdc: 0 },
  };
  const outside = new Map<string, { count: number; tx: string | null }>();
  for (const e of entries) {
    const a = amountOf(e.data);
    const bucket =
      e.kind === "deposit" || e.kind === "treasury.release"
        ? sums.deposits
        : e.kind === "cost"
          ? sums.costs
          : e.kind === "revenue"
            ? e.data.test === true
              ? sums.tests
              : sums.revenue
            : null;
    if (bucket === null) continue;
    bucket.n += 1;
    bucket.hbar += a.hbar;
    bucket.usdc += a.usdc;
    if (e.kind === "revenue" && e.data.test !== true && e.data.category === "x402_sales") {
      const payer = str(e.data.payer) ?? "unknown";
      const seen = outside.get(payer);
      outside.set(payer, { count: (seen?.count ?? 0) + 1, tx: seen?.tx ?? str(e.data.tx) });
    }
  }
  const fmt = (s: { n: number; hbar: number; usdc: number }): string =>
    `${s.hbar.toFixed(4)} HBAR${s.usdc > 0 ? ` + ${s.usdc.toFixed(2)} USDC` : ""} <span class="muted">(${String(s.n)} entries)</span>`;
  return `<table>
  <tr><th>Deposits</th><td>${fmt(sums.deposits)} <span class="muted">treasury releases and builder deposits; netted out of P&amp;L</span></td></tr>
  <tr><th>Costs</th><td>${fmt(sums.costs)} <span class="muted">gas, paid inputs, compute</span></td></tr>
  <tr><th>Revenue</th><td>${fmt(sums.revenue)} <span class="muted">swap fees and x402 sales to others</span></td></tr>
  <tr><th>Test traffic</th><td>${fmt(sums.tests)} <span class="muted">builder purchases, excluded from revenue</span></td></tr>
</table>
${
  outside.size === 0
    ? ""
    : `<p>x402 sales to other accounts:</p><ul>${[...outside]
        .map(
          ([payer, o]) =>
            `<li><code>${esc(payer)}</code>: ${String(o.count)} sale${o.count === 1 ? "" : "s"}${o.tx === null ? "" : `, latest ${txIdLink(network, o.tx, "on HashScan")}`}</li>`,
        )
        .join("")}</ul>`
}`;
}

async function fleetSection(): Promise<string> {
  const d = clientDeployment();
  if (d === null) return unavailable;
  const c = client();
  const rows = await Promise.all(
    AGENTS.map(async (label) => {
      const name = `${label}.pqmarkets.eth`;
      const verdict = await withTimeout(inspectAgent(c, d, name, null))
        .then((r) => pill(r.payable, r.payable ? "passes every check" : "refused"))
        .catch(() => `<span class="muted">unavailable</span>`);
      return `<tr><td><a href="/ens?name=${encodeURIComponent(name)}"><code>${esc(name)}</code></a></td><td>${verdict}</td></tr>`;
    }),
  );
  return `<table>${rows.join("\n")}</table>`;
}

export interface LandingData {
  readonly loop: LoopStatus | null;
  readonly decisions: Entry[] | null;
  readonly ledger: Entry[] | null;
  readonly fleet: string;
}

/** Loads every section in parallel; a failed source leaves only its own section unavailable. */
export async function loadLanding(
  config: NetworkConfig,
  status: () => Promise<LoopStatus>,
): Promise<LandingData> {
  const topics = config.topics;
  const [loop, decisions, ledger, fleet] = await Promise.all([
    withTimeout(status()).catch(() => null),
    topics.decisions === null
      ? Promise.resolve(null)
      : topicEntries(config, topics.decisions, 40).catch(() => null),
    topics.ledger === null
      ? Promise.resolve(null)
      : topicEntries(config, topics.ledger, 100).catch(() => null),
    fleetSection().catch(() => unavailable),
  ]);
  return { loop, decisions, ledger, fleet };
}

export function landingPage(config: NetworkConfig, data: LandingData): string {
  const net = config.network;
  const topic = (id: string | null, label: string): string =>
    id === null
      ? ""
      : `<li><a href="https://hashscan.io/${esc(net)}/topic/${esc(id)}">${label}</a> <code>${esc(id)}</code></li>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post-Quantum Markets</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<h1>Post-Quantum Markets <span class="ok" style="vertical-align:middle">Hedera ${esc(net)}</span></h1>
<p class="muted">A self-funding market-making agent on Hedera whose treasury and names can only be controlled with post-quantum signatures.</p>

<h2>Now</h2>
${nowSection(data.loop)}

<h2>Position</h2>
${positionSection(data.loop)}

<h2>Decision feed</h2>
<p class="muted">The latest entries on the public decisions topic. The highlighted row is the Brain review that replaced the position (pinned to the top).</p>
${feedSection(net, data.decisions)}

<h2>Books</h2>
${booksSection(net, data.ledger)}

<h2>Named fleet (ENSv2, Sepolia)</h2>
${data.fleet}

<h2>Links</h2>
<ul>
  <li><a href="/ens">ENS names</a>: find, verify and pay an agent by name</li>
  <li><a href="/operator">Operator page</a>: requests waiting for the offline Falcon key</li>
  ${topic(config.topics.ledger, "Ledger topic")}
  ${topic(config.topics.decisions, "Decisions topic")}
  <li><a href="${REPO}">Source code on GitHub</a></li>
  <li><a href="/status">Full status (JSON)</a></li>
</ul>
</body>
</html>`;
}

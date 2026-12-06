/**
 * The operator's inbox: pending signing requests to download, and a form to upload the signature
 * file produced by the offline signing tool. Plain HTML forms, no scripts.
 */
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

import type { Alert } from "./alerts.js";
import type { LoopStatus, StoredRequest } from "./market-maker-do.js";

const STYLE = raw(`<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #1b1b1f; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  .card { border: 1px solid #d0d0d7; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  .muted { color: #5b5b66; } .ok { color: #116329; } .bad { color: #a40e26; }
  .alert { border-left: 4px solid #5b5b66; padding: 0.5rem 0.8rem; margin: 0.5rem 0; background: #f6f6f8; }
  .alert.warning { border-color: #9a6700; } .alert.critical { border-color: #a40e26; }
  .alert.resolved { opacity: 0.6; }
  table { border-collapse: collapse; } td { padding: 0.15rem 1rem 0.15rem 0; vertical-align: top; }
  code { font-size: 0.9em; word-break: break-all; } button { font: inherit; padding: 0.3rem 0.8rem; }
</style>`);

type Page = HtmlEscapedString | Promise<HtmlEscapedString>;

function layout(title: string, body: Page): Page {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        ${STYLE}
      </head>
      <body>
        ${body}
      </body>
    </html>`;
}

function alertList(alerts: readonly Alert[]): Page {
  const active = alerts.filter((a) => a.resolvedAt === null);
  const resolved = alerts.filter((a) => a.resolvedAt !== null).slice(0, 5);
  return html`${active.length === 0 ? html`<p class="ok">No active alerts.</p>` : ""}
  ${active.map(
    (a) =>
      html`<div class="alert ${a.level}">
        <strong>${a.level}</strong> ${a.message} <br /><span class="muted"
          >since ${a.firstSeenAt}${a.count > 1 ? html`, seen ${String(a.count)} times` : ""}</span
        >
      </div>`,
  )}
  ${resolved.map(
    (a) =>
      html`<div class="alert resolved">
        ${a.message} <span class="muted">resolved ${a.resolvedAt ?? ""}</span>
      </div>`,
  )}`;
}

function loopSummary(status: LoopStatus): Page {
  const lp = status.lp;
  const brain = status.brain;
  const position =
    lp.position === null
      ? "none"
      : `#${lp.position.tokenId}, ticks [${String(lp.position.tickLower)}, ${String(lp.position.tickUpper)})`;
  return html`<table>
    <tr>
      <td>Loop</td>
      <td>${status.enabled ? "running" : "stopped"}, last tick ${status.lastTickAt ?? "never"}</td>
    </tr>
    <tr>
      <td>Working float</td>
      <td>
        ${status.floatTinybars === null ? "unknown" : `${(Number(status.floatTinybars) / 1e8).toFixed(2)} HBAR`}
      </td>
    </tr>
    <tr>
      <td>Range manager</td>
      <td>${lp.enabled ? "enabled" : "disabled"}; ${lp.lastDecision ?? "no decision yet"}</td>
    </tr>
    <tr>
      <td>Pool tick</td>
      <td>${lp.tick === null ? "unknown" : String(lp.tick)}</td>
    </tr>
    <tr>
      <td>Position</td>
      <td>${position}</td>
    </tr>
    <tr>
      <td>Brain</td>
      <td>
        ${
          brain.enabled
            ? `${brain.mode ?? "not run yet"}; survival ${brain.survival ?? "unknown"}; agent value ${brain.navUsd ?? "unknown"} USD; last run ${brain.lastRunAt ?? "never"}`
            : "disabled"
        }
      </td>
    </tr>
    <tr>
      <td>Risk</td>
      <td>${brain.risk.length === 0 ? "no view yet" : brain.risk.join("; ")}</td>
    </tr>
    <tr>
      <td>Paid inputs today</td>
      <td>${brain.spentTodayUsd} USD</td>
    </tr>
  </table>`;
}

export function operatorPage(
  network: string,
  requests: readonly { id: string; request: StoredRequest }[],
  alerts: readonly Alert[] = [],
  status?: LoopStatus,
): Page {
  // Oldest first: queued requests must be submitted in nonce order.
  const pending = requests
    .filter((r) => r.request.status === "pending")
    .sort((a, b) => a.request.createdAt.localeCompare(b.request.createdAt));
  const done = requests.filter((r) => r.request.status !== "pending").slice(0, 10);
  return layout(
    "Operator inbox",
    html`<h1>Operator inbox (Hedera ${network})</h1>
      <h2>Alerts</h2>
      ${alertList(alerts)}
      ${
        status === undefined
          ? ""
          : html`<h2>Agent</h2>
              ${loopSummary(status)}`
      }
      <h2>Waiting for your signature</h2>
      <p class="muted">
        Download a request, open it in the offline signing tool, then upload the signature file the
        tool saves. The agent checks the signature by simulation before it sends anything. Queued
        requests use consecutive nonces: upload them in the order shown.
      </p>
      ${pending.length === 0 ? html`<p class="muted">Nothing to sign.</p>` : ""}
      ${pending.map(
        ({ id, request }) =>
          html`<div class="card">
            <strong>${id}</strong>
            <span class="muted">${requestNetwork(request)}, created ${request.createdAt}</span>
            <p>
              <a href="/operator/requests/${id}.json" download="${id}.json">Download request</a>
            </p>
            <form
              method="post"
              action="/operator/requests/${id}/signature"
              enctype="multipart/form-data"
            >
              <label
                >Signature file: <input type="file" name="signature" accept=".json" required
              /></label>
              <button type="submit">Upload</button>
            </form>
          </div>`,
      )}
      <h2>Recent</h2>
      ${done.length === 0 ? html`<p class="muted">None yet.</p>` : ""}
      ${done.map(
        ({ id, request }) =>
          html`<div class="card">
            <strong>${id}</strong>
            <span
              class="${request.status === "submitted" || request.status === "signed" ? "ok" : "bad"}"
              >${request.status === "signed" ? "signed, waiting to be relayed" : request.status}</span
            >
            ${request.txHash === undefined ? "" : html`<br /><code>${request.txHash}</code>`}
            ${request.error === undefined ? "" : html`<br /><span class="bad">${request.error}</span>`}
          </div>`,
      )}`,
  );
}

function requestNetwork(request: StoredRequest): string {
  try {
    const network = (JSON.parse(request.json) as { network?: string }).network;
    return network === "sepolia" ? "Ethereum Sepolia" : `Hedera ${network ?? "?"}`;
  } catch {
    return "unknown network";
  }
}

export function resultPage(ok: boolean, message: string, detail?: string): Page {
  return layout(
    ok ? "Signature accepted" : "Signature rejected",
    html`<h1 class="${ok ? "ok" : "bad"}">${ok ? "Signature accepted" : "Signature rejected"}</h1>
      <p>${message}</p>
      ${detail === undefined ? "" : html`<p><code>${detail}</code></p>`}
      <p><a href="/operator">Back to the inbox</a></p>`,
  );
}

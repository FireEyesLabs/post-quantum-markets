/**
 * The operator's inbox: pending signing requests to download, and a form to upload the signature
 * file produced by the offline signing tool. Plain HTML forms, no scripts.
 */
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

import type { StoredRequest } from "./market-maker-do.js";

const STYLE = raw(`<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 760px; margin: 2rem auto; padding: 0 1rem; color: #1b1b1f; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  .card { border: 1px solid #d0d0d7; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  .muted { color: #5b5b66; } .ok { color: #116329; } .bad { color: #a40e26; }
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

export function operatorPage(
  network: string,
  requests: readonly { id: string; request: StoredRequest }[],
): Page {
  const pending = requests.filter((r) => r.request.status === "pending");
  const done = requests.filter((r) => r.request.status !== "pending").slice(0, 10);
  return layout(
    "Operator inbox",
    html`<h1>Operator inbox (Hedera ${network})</h1>
      <p class="muted">
        Download a request, open it in the offline signing tool, then upload the signature file the
        tool saves. The agent checks the signature by simulation before it sends anything.
      </p>
      <h2>Waiting for your signature</h2>
      ${pending.length === 0 ? html`<p class="muted">Nothing to sign.</p>` : ""}
      ${pending.map(
        ({ id, request }) =>
          html`<div class="card">
            <strong>${id}</strong> <span class="muted">created ${request.createdAt}</span>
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
            <span class="${request.status === "submitted" ? "ok" : "bad"}">${request.status}</span>
            ${request.txHash === undefined ? "" : html`<br /><code>${request.txHash}</code>`}
            ${request.error === undefined ? "" : html`<br /><span class="bad">${request.error}</span>`}
          </div>`,
      )}`,
  );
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

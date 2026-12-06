/**
 * Worker entry point: public status and operator endpoints, plus admin endpoints protected by
 * a bearer token. All state lives in the Durable Objects.
 */
import { Hono, type Context } from "hono";
import type { TopicRole } from "@pqm/shared";

import { loadConfig, type Env } from "./env.js";
import { SignatureRejectedError } from "./market-maker-do.js";
import { operatorPage, resultPage } from "./operator-page.js";

export { LedgerDO } from "./ledger-do.js";
export { MarketMakerDO } from "./market-maker-do.js";

const ROLES: readonly TopicRole[] = ["ledger", "decisions"];
const MAX_UPLOAD_BYTES = 16 * 1024;

const market = (env: Env) => env.MARKET.get(env.MARKET.idFromName("main"));
const ledger = (env: Env, role: TopicRole) => env.LEDGER.get(env.LEDGER.idFromName(role));
const isRole = (value: string): value is TopicRole => (ROLES as readonly string[]).includes(value);

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true }));

app.get("/status", async (c) => {
  const config = loadConfig(c.env);
  const [loop, ...ledgers] = await Promise.all([
    market(c.env).status(),
    ...ROLES.filter((role) => config.topics[role] !== null).map((role) =>
      ledger(c.env, role).status(role),
    ),
  ]);
  return c.json({
    network: config.network,
    agent: config.agent,
    contracts: config.contracts,
    topics: config.topics,
    loop,
    ledgers,
  });
});

app.get("/operator", async (c) => {
  const config = loadConfig(c.env);
  const m = market(c.env);
  const [requests, alerts, status] = await Promise.all([
    m.listRequests(),
    m.listAlerts(),
    m.status(),
  ]);
  return c.html(operatorPage(config.network, requests, alerts, status));
});

app.get("/operator/requests/:file{[A-Za-z0-9_-]+\\.json}", async (c) => {
  const id = c.req.param("file").replace(/\.json$/, "");
  const stored = await market(c.env).getRequest(id);
  if (stored === undefined) return c.notFound();
  return c.body(stored.json, 200, {
    "content-type": "application/json",
    "content-disposition": `attachment; filename="${id}.json"`,
  });
});

app.post("/operator/requests/:id/signature", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.parseBody();
  const file = body.signature;
  if (!(file instanceof File) || file.size > MAX_UPLOAD_BYTES) {
    return c.html(resultPage(false, "Upload the signature file saved by the signing tool."), 400);
  }
  try {
    const { txHash } = await market(c.env).submitSignature(id, await file.text());
    return await c.html(resultPage(true, "The release was sent and confirmed.", txHash));
  } catch (error) {
    const rejected = error instanceof Error && error.name === SignatureRejectedError.name;
    return c.html(
      resultPage(false, rejected ? error.message : "The release could not be sent."),
      rejected ? 400 : 502,
    );
  }
});

const admin = new Hono<{ Bindings: Env }>();
admin.use("*", async (c, next) => {
  const token = c.env.ADMIN_TOKEN;
  if (token === undefined || token.length < 32) return c.json({ error: "admin disabled" }, 403);
  const given = new TextEncoder().encode(c.req.header("authorization") ?? "");
  const expected = new TextEncoder().encode(`Bearer ${token}`);
  if (given.length !== expected.length || !crypto.subtle.timingSafeEqual(given, expected)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
  return undefined;
});
admin.post("/loop/start", async (c) => {
  await market(c.env).start();
  return c.json({ ok: true });
});
admin.post("/loop/stop", async (c) => {
  await market(c.env).stop();
  return c.json({ ok: true });
});
admin.post("/lp/halt", async (c) => {
  await market(c.env).setLpHalted(true);
  return c.json({ ok: true });
});
admin.post("/lp/resume", async (c) => {
  await market(c.env).setLpHalted(false);
  return c.json({ ok: true });
});
admin.post("/requests", async (c) => {
  const { amountTinybars } = await c.req.json<{ amountTinybars: string }>();
  if (!/^\d+$/.test(amountTinybars))
    return c.json({ error: "amountTinybars must be an integer" }, 400);
  const request = await market(c.env).createTopUpRequest(BigInt(amountTinybars));
  return c.json({ id: request.id });
});
const roleParam = (c: Context<{ Bindings: Env }>): TopicRole | undefined => {
  const role = c.req.param("role");
  return role !== undefined && isRole(role) ? role : undefined;
};
admin.post("/ledger/:role/entries", async (c) => {
  const role = roleParam(c);
  if (role === undefined) return c.notFound();
  const { kind, data } = await c.req.json<{ kind: string; data: Record<string, unknown> }>();
  return c.json(await ledger(c.env, role).append(role, kind, data));
});
admin.post("/ledger/:role/checkpoint", async (c) => {
  const role = roleParam(c);
  if (role === undefined) return c.notFound();
  return c.json(await ledger(c.env, role).checkpoint(role));
});
app.route("/admin", admin);

app.onError((error, c) => {
  console.error(error);
  // Admin callers are authenticated, so they get the detail; public callers only the error name.
  if (c.req.path.startsWith("/admin/")) {
    return c.json({ error: error.name, message: error.message }, 500);
  }
  return c.json({ error: error.name }, 500);
});

export default app;

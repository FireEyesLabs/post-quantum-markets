/**
 * Worker entry point: public status and operator endpoints, plus admin endpoints protected by
 * a bearer token. All state lives in the Durable Objects.
 */
import { Hono, type Context } from "hono";
import { reviewRequest, signingRequestSchema, type TopicRole } from "@pqm/shared";

import { ensDeployment, ensRoutes } from "./ens-page.js";
import { loadConfig, type Env } from "./env.js";
import { landingPage, loadLanding } from "./landing-page.js";
import { SignatureRejectedError } from "./market-maker-do.js";
import { operatorPage, resultPage } from "./operator-page.js";
import { SIGNAL_PAIRS, signalPayment } from "./signal-route.js";

export { LedgerDO } from "./ledger-do.js";
export { MarketMakerDO } from "./market-maker-do.js";

const ROLES: readonly TopicRole[] = ["ledger", "decisions"];
const MAX_UPLOAD_BYTES = 16 * 1024;

const market = (env: Env) => env.MARKET.get(env.MARKET.idFromName("main"));
const ledger = (env: Env, role: TopicRole) => env.LEDGER.get(env.LEDGER.idFromName(role));
const isRole = (value: string): value is TopicRole => (ROLES as readonly string[]).includes(value);

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true }));

app.get("/", async (c) => {
  const config = loadConfig(c.env);
  const data = await loadLanding(config, () => market(c.env).status());
  return c.html(landingPage(config, data));
});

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

// The paid signal. Unknown pairs, a disabled endpoint and a signal not yet computed are
// answered before the payment step, so nobody pays for an error.
app.use("/signal/:pair", async (c, next) => {
  const config = loadConfig(c.env);
  if (!config.signal.enabled) return c.json({ error: "signal disabled" }, 404);
  const pair = c.req.param("pair").toUpperCase();
  if (!SIGNAL_PAIRS.includes(pair)) {
    return c.json({ error: "unknown pair", pairs: SIGNAL_PAIRS }, 404);
  }
  if ((await market(c.env).signal(pair)) === null) {
    return c.json({ error: "no signal yet; try again in a few minutes" }, 503);
  }
  const pay = signalPayment(config, (sale) => market(c.env).recordSale(sale));
  // The route's typed context is the middleware's generic one; Hono types its input as `any`.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  return pay(c, next);
});
app.get("/signal/:pair", async (c) => {
  const pair = c.req.param("pair").toUpperCase();
  const signal = await market(c.env).signal(pair);
  if (signal === null) return c.json({ error: "no signal yet" }, 503);
  const config = loadConfig(c.env);
  c.header("cache-control", `private, max-age=${String(config.signal.cacheSeconds)}`);
  return c.json(signal);
});

/** Free description of the paid signal, for people and agents deciding whether to buy. */
app.get("/signal", (c) => {
  const config = loadConfig(c.env);
  return c.json({
    endpoint: "/signal/:pair",
    pairs: SIGNAL_PAIRS,
    network: config.brain.paid.network,
    payTo: config.agent.accountId,
    prices: [
      { asset: "USDC", atomic: config.signal.priceUsdcAtomic, decimals: 6 },
      { asset: "HBAR", atomic: config.signal.priceTinybar, decimals: 8 },
    ],
    facilitator: config.signal.facilitatorUrl,
    docs: "https://github.com/FireEyesLabs/post-quantum-markets/blob/main/docs/SIGNAL.md",
  });
});

app.route("/ens", ensRoutes);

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
    const { txHash, network } = await market(c.env).submitSignature(id, await file.text());
    if (txHash === null) {
      return await c.html(
        resultPage(
          true,
          `The signature matches the request. It is stored and will be relayed to ${network}.`,
        ),
      );
    }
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
admin.post("/brain/run", async (c) => {
  const forcePaid = c.req.query("forcePaid") === "1";
  return c.json(await market(c.env).runBrainNow(forcePaid));
});
admin.post("/requests", async (c) => {
  const { amountTinybars } = await c.req.json<{ amountTinybars: string }>();
  if (!/^\d+$/.test(amountTinybars))
    return c.json({ error: "amountTinybars must be an integer" }, 400);
  const request = await market(c.env).createTopUpRequest(BigInt(amountTinybars));
  return c.json({ id: request.id });
});
/** Queues a request for the ENS fleet on Sepolia, built by the builder's tooling (D-49). */
admin.post("/requests/external", async (c) => {
  const json = await c.req.text();
  const request = signingRequestSchema.parse(JSON.parse(json));
  const review = reviewRequest(request, [loadConfig(c.env)], [ensDeployment()]);
  try {
    const id = await market(c.env).queueExternalRequest(json, review.problems, review.summary);
    return c.json({ id, summary: review.summary, digest: review.digest });
  } catch (error) {
    return c.json({ error: String(error) }, 400);
  }
});
admin.get("/requests/:id", async (c) => {
  const stored = await market(c.env).getRequest(c.req.param("id"));
  return stored === undefined ? c.notFound() : c.json(stored);
});
admin.post("/requests/:id/relayed", async (c) => {
  const { txHash, ok } = await c.req.json<{ txHash: string; ok: boolean }>();
  await market(c.env).markRelayed(c.req.param("id"), txHash, ok);
  return c.json({ ok: true });
});
const roleParam = (c: Context<{ Bindings: Env }>): TopicRole | undefined => {
  const role = c.req.param("role");
  return role !== undefined && isRole(role) ? role : undefined;
};
// A builder's direct HBAR deposit: netted out of P&L and logged as a deposit, never revenue.
admin.post("/deposit", async (c) => {
  const body = await c.req.json<{ tinybars?: unknown; tx?: unknown; note?: unknown }>();
  if (typeof body.tinybars !== "string" || !/^\d+$/.test(body.tinybars)) {
    return c.json({ error: "tinybars must be a decimal string" }, 400);
  }
  if (typeof body.tx !== "string" || body.tx.length === 0) {
    return c.json({ error: "tx is required" }, 400);
  }
  const note = typeof body.note === "string" ? body.note : "builder deposit";
  return c.json(await market(c.env).recordDeposit(BigInt(body.tinybars), body.tx, note));
});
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

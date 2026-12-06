/**
 * The paid signal (brief §2): `GET /signal/:pair` returns the agent's current market view for
 * a payment over x402, settled on Hedera by the configured facilitator to the agent's own
 * account. It accepts USDC or HBAR. Each settled sale is recorded on the ledger topic.
 *
 * The x402 server is built on first use, not at module scope: Workers allow no I/O outside a
 * request, and the middleware fetches the facilitator's supported kinds when it starts.
 */
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import type { NetworkConfig } from "@pqm/shared";
import type { MiddlewareHandler } from "hono";

/** Pairs the agent trades and sells a view of. */
export const SIGNAL_PAIRS: readonly string[] = ["HBAR-USDC"];

const HBAR_ASSET = "0.0.0";

/** An example payload for discovery listings; values are illustrative. */
const EXAMPLE = {
  version: 1,
  pair: "HBAR-USDC",
  mode: "calm",
  rationale: "volatility 0.35%/h, below 1.20%/h; news strength 0.02",
  confidence: 0.9,
  volatilityPerHour: 0.0035,
  newsShock: 0.02,
  poolPrice: 0.0487,
  referencePrice: 0.04875,
  deviation: 0.0007,
  suggestedRange: {
    tickLower: -76890,
    tickUpper: -75660,
    priceLower: 0.04584,
    priceUpper: 0.05192,
    halfSpread: 0.0624,
  },
  generatedAt: "2026-12-06T12:00:00.000Z",
  dataAgeSeconds: 42,
  agent: "uaid:aid:…",
  disclaimer: "Testnet market view from an autonomous agent. Not financial advice.",
};

/** The route's payment options and discovery metadata. Exported for tests. */
export function signalRoutes(config: NetworkConfig) {
  const payTo = config.agent.accountId;
  const usdc = config.tokens.find((t) => t.symbol === "USDC")?.entityId;
  if (payTo === null || usdc == null) throw new Error("agent account or USDC not configured");
  const network = config.brain.paid.network;
  return {
    "GET /signal/:pair": {
      accepts: [
        {
          scheme: "exact",
          network,
          payTo,
          price: { asset: usdc, amount: config.signal.priceUsdcAtomic },
          maxTimeoutSeconds: 120,
        },
        {
          scheme: "exact",
          network,
          payTo,
          price: { asset: HBAR_ASSET, amount: config.signal.priceTinybar },
          maxTimeoutSeconds: 120,
        },
      ],
      description:
        "Market view for a Hedera pool from an autonomous market-making agent: mode (calm, volatile, news_risk, pause), realised volatility, news score, pool and Chainlink prices, and the range it would quote.",
      mimeType: "application/json",
      serviceName: "Post-Quantum Markets signal",
      tags: ["hedera", "market-data", "defi", "liquidity"],
      extensions: config.signal.discoverable ? discovery() : {},
    },
  };
}

function discovery() {
  return declareDiscoveryExtension({
    pathParams: { pair: "HBAR-USDC" },
    pathParamsSchema: {
      type: "object",
      properties: { pair: { type: "string", enum: [...SIGNAL_PAIRS] } },
      required: ["pair"],
    },
    output: { example: EXAMPLE },
  });
}

export interface Sale {
  readonly payer: string | null;
  readonly asset: string;
  readonly amount: string;
  readonly tx: string;
  readonly network: string;
  readonly pair: string;
}

let cached: { key: string; middleware: MiddlewareHandler } | null = null;

/**
 * The payment middleware for this isolate, built once. `record` is called after each
 * successful settlement.
 */
export function signalPayment(
  config: NetworkConfig,
  record: (sale: Sale) => Promise<void>,
): MiddlewareHandler {
  const key = `${config.network}|${config.signal.facilitatorUrl}`;
  if (cached?.key === key) return cached.middleware;
  const server = new x402ResourceServer(
    new HTTPFacilitatorClient({ url: config.signal.facilitatorUrl }),
  ).register(config.brain.paid.network, new ExactHederaScheme());
  if (config.signal.discoverable) server.registerExtension(bazaarResourceServerExtension);
  server.onAfterSettle(async (context) => {
    const url = context.paymentPayload.resource?.url ?? "";
    const pair = /\/signal\/([^/?#]+)/.exec(url)?.[1] ?? "unknown";
    try {
      await record({
        payer: context.result.payer ?? null,
        asset: context.requirements.asset,
        amount: context.requirements.amount,
        tx: context.result.transaction,
        network: context.requirements.network,
        pair: decodeURIComponent(pair),
      });
    } catch (error) {
      // The buyer has paid and gets the signal; a missed ledger entry is logged for repair.
      console.error("recording a signal sale failed", error);
    }
  });
  const middleware = paymentMiddleware(signalRoutes(config), server);
  cached = { key, middleware };
  return middleware;
}

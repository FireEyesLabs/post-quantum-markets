import { parseNetworkConfig } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import { signalRoutes } from "../src/signal-route.js";

describe("signalRoutes", () => {
  it("charges USDC or HBAR, paid to the agent on the configured network", () => {
    const config = parseNetworkConfig(testnet);
    const route = signalRoutes(config)["GET /signal/:pair"];
    expect(route.accepts).toEqual([
      {
        scheme: "exact",
        network: "hedera:testnet",
        payTo: "0.0.11743476",
        price: { asset: "0.0.429274", amount: config.signal.priceUsdcAtomic },
        maxTimeoutSeconds: 120,
      },
      {
        scheme: "exact",
        network: "hedera:testnet",
        payTo: "0.0.11743476",
        price: { asset: "0.0.0", amount: config.signal.priceTinybar },
        maxTimeoutSeconds: 120,
      },
    ]);
    expect(route.extensions).toEqual({});
  });

  it("declares Bazaar discovery only when the endpoint is discoverable", () => {
    const config = parseNetworkConfig({
      ...testnet,
      signal: { ...testnet.signal, discoverable: true },
    });
    const route = signalRoutes(config)["GET /signal/:pair"];
    expect(Object.keys(route.extensions)).toEqual(["bazaar"]);
  });
});

import { describe, expect, it } from "vitest";

import { operatorPage, resultPage } from "../src/operator-page.js";

describe("operator page", () => {
  it("lists pending requests with download and upload links", async () => {
    const page = String(
      await operatorPage("testnet", [
        {
          id: "topup-1",
          request: { json: "{}", status: "pending", createdAt: "2026-12-05T00:00:00.000Z" },
        },
      ]),
    );
    expect(page).toContain('href="/operator/requests/topup-1.json"');
    expect(page).toContain('action="/operator/requests/topup-1/signature"');
  });

  it("shows alerts, escaped, and the agent summary", async () => {
    const page = String(
      await operatorPage(
        "testnet",
        [],
        [
          {
            key: "lp-error",
            level: "warning",
            message: "Range manager error: <b>revert</b>",
            firstSeenAt: "2026-12-06T12:00:00.000Z",
            lastSeenAt: "2026-12-06T12:01:00.000Z",
            count: 2,
            resolvedAt: null,
          },
        ],
        {
          brain: {
            enabled: true,
            lastRunAt: "2026-12-06T12:00:00.000Z",
            mode: "calm",
            survival: "normal",
            navUsd: "1.2345",
            directive: { halfWidthTicks: 600, allowNew: true },
            risk: ["within all limits"],
            spentTodayUsd: "0.000000",
            shutDown: false,
          },
          enabled: true,
          lastTickAt: "2026-12-06T12:01:00.000Z",
          lastError: null,
          floatTinybars: "1732862366",
          lp: {
            enabled: true,
            lastDecision: "hold: in range",
            tick: -76315,
            position: { tokenId: "551", tickLower: -76350, tickUpper: -75750, liquidity: "1" },
            memory: {
              staleSince: null,
              lastRebalanceAt: null,
              rebalanceDay: null,
              rebalancesToday: 0,
              lastActionAt: null,
            },
          },
        },
      ),
    );
    expect(page).toContain("&lt;b&gt;revert&lt;/b&gt;");
    expect(page).toContain("seen 2 times");
    expect(page).toContain("17.33 HBAR");
    expect(page).toContain("#551, ticks [-76350, -75750)");
  });

  it("lists queued requests oldest first, for nonce order", async () => {
    const pending = (id: string, createdAt: string) => ({
      id,
      request: { json: "{}", status: "pending" as const, createdAt },
    });
    const page = String(
      await operatorPage("testnet", [
        pending("second", "2026-12-06T12:00:00.000Z"),
        pending("first", "2026-12-06T11:00:00.000Z"),
      ]),
    );
    expect(page.indexOf("first.json")).toBeLessThan(page.indexOf("second.json"));
  });

  it("escapes untrusted text", async () => {
    const page = String(await resultPage(false, "<script>alert(1)</script>"));
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).toContain("&lt;script&gt;");
  });
});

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

  it("escapes untrusted text", async () => {
    const page = String(await resultPage(false, "<script>alert(1)</script>"));
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).toContain("&lt;script&gt;");
  });
});

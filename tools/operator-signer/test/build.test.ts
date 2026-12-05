import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildPage, OUTPUT } from "../scripts/build.js";

const sha256 = (text: string): string =>
  `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;

describe("operator-signer.html", async () => {
  const page = await buildPage();

  it("blocks every network connection with its Content Security Policy", () => {
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)?.[1] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
  });

  it("inlines everything: no external scripts, styles or images", () => {
    expect(page).not.toMatch(/<script[^>]+src=/);
    expect(page).not.toMatch(/<link/);
    expect(page).not.toMatch(/<img/);
    expect(page.match(/<script>/g)).toHaveLength(1);
  });

  it("pins the inline script and style by hash", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? "";
    const style = /<style>([\s\S]*?)<\/style>/.exec(page)?.[1] ?? "";
    expect(page).toContain(`script-src '${sha256(script)}'`);
    expect(page).toContain(`style-src '${sha256(style)}'`);
  });

  it("matches the committed build", () => {
    expect(readFileSync(OUTPUT, "utf8")).toBe(page);
  });
});

/**
 * Guards the `pnpm patch` of `@hiero-ledger/sdk` (D-35). The SDK's browser build is what Workers
 * load; unpatched, its SHA-384 helper reads `window.crypto`, which Workers do not have.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const sdkRoot = dirname(require.resolve("@hiero-ledger/sdk/package.json"));

describe("@hiero-ledger/sdk patch", () => {
  it("hashes with the browser build where `window` is not defined", async () => {
    expect("window" in globalThis).toBe(false);
    const url = pathToFileURL(join(sdkRoot, "lib/cryptography/sha384.browser.js")).href;
    const { digest } = (await import(url)) as { digest: (data: Uint8Array) => Promise<Uint8Array> };
    const data = new TextEncoder().encode("pqm");
    const expected = createHash("sha384").update(data).digest();
    expect(Buffer.from(await digest(data))).toEqual(expected);
  });
});

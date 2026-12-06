import { describe, expect, it } from "vitest";

import { deriveAgentKeys, falconSign, falconVerify, mlDsaSign, mlDsaVerify } from "../src/index.js";

const seed = new Uint8Array(32).fill(7);

describe("deriveAgentKeys", () => {
  it("is deterministic and gives working key pairs", () => {
    const a = deriveAgentKeys(seed, "scout");
    const b = deriveAgentKeys(seed, "scout");
    expect(a.falcon.publicKey).toEqual(b.falcon.publicKey);
    expect(a.mlDsa.publicKey).toEqual(b.mlDsa.publicKey);
    const msg = new Uint8Array([1, 2, 3]);
    expect(falconVerify(falconSign(msg, a.falcon.secretKey), msg, a.falcon.publicKey)).toBe(true);
    expect(mlDsaVerify(mlDsaSign(msg, a.mlDsa.secretKey), msg, a.mlDsa.publicKey)).toBe(true);
  });

  it("gives independent keys per label and per seed", () => {
    const scout = deriveAgentKeys(seed, "scout");
    const risk = deriveAgentKeys(seed, "risk");
    const other = deriveAgentKeys(new Uint8Array(32).fill(8), "scout");
    expect(scout.falcon.publicKey).not.toEqual(risk.falcon.publicKey);
    expect(scout.mlDsa.publicKey).not.toEqual(risk.mlDsa.publicKey);
    expect(scout.falcon.publicKey).not.toEqual(other.falcon.publicKey);
  });

  it("refuses short seeds and odd labels", () => {
    expect(() => deriveAgentKeys(new Uint8Array(16), "scout")).toThrow(/at least 32 bytes/);
    expect(() => deriveAgentKeys(seed, "Scout!")).toThrow(/invalid key label/);
  });
});

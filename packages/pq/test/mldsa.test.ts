import { describe, expect, it } from "vitest";

import {
  PqError,
  mlDsaKeyCodeHash,
  mlDsaKeygen,
  mlDsaSign,
  mlDsaVerify,
  mlDsaZknoxExpandedKey,
  slhDsaKeyFingerprint,
  slhDsaKeygen,
  slhDsaSign,
  slhDsaVerify,
} from "../src/index.js";

describe("ml-dsa-44", () => {
  const seed = new Uint8Array(32).fill(3);

  it("signs and verifies with an empty context", () => {
    const { publicKey, secretKey } = mlDsaKeygen(seed);
    const message = new Uint8Array(32).fill(1);
    const signature = mlDsaSign(message, secretKey);
    expect(signature).toHaveLength(2420);
    expect(mlDsaVerify(signature, message, publicKey)).toBe(true);
  });

  it("derives a deterministic expanded key and code hash", () => {
    const { publicKey } = mlDsaKeygen(seed);
    expect(mlDsaZknoxExpandedKey(publicKey)).toBe(mlDsaZknoxExpandedKey(publicKey));
    expect(mlDsaKeyCodeHash(publicKey)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("rejects a wrong-size seed or key", () => {
    expect(() => mlDsaKeygen(new Uint8Array(31))).toThrow(PqError);
    expect(() => mlDsaZknoxExpandedKey(new Uint8Array(100))).toThrow(PqError);
  });
});

describe("slh-dsa-shake-128s", () => {
  it("signs, verifies and fingerprints the offline key", { timeout: 30_000 }, () => {
    const { publicKey, secretKey } = slhDsaKeygen(new Uint8Array(48).fill(9));
    const message = new TextEncoder().encode("offline recovery key");
    expect(slhDsaVerify(slhDsaSign(message, secretKey), message, publicKey)).toBe(true);
    expect(slhDsaKeyFingerprint(publicKey)).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

import { hexToBytes, size } from "viem";
import { describe, expect, it } from "vitest";

import {
  FALCON_ZKNOX_SIGNATURE_BYTES,
  PqError,
  falconKeyCodeHash,
  falconKeyEncoding,
  falconKeygen,
  falconSign,
  falconSignatureParts,
  falconVerify,
  falconZknoxPublicKey,
  falconZknoxSignature,
} from "../src/index.js";

const seed = new Uint8Array(48).fill(7);

describe("falcon", () => {
  it("derives the same key from the same seed", () => {
    expect(falconKeygen(seed).publicKey).toEqual(falconKeygen(seed).publicKey);
  });

  it("rejects a seed that is not 48 bytes", () => {
    expect(() => falconKeygen(new Uint8Array(32))).toThrow(PqError);
  });

  it("signs and verifies", () => {
    const { publicKey, secretKey } = falconKeygen(seed);
    const message = new TextEncoder().encode("pqm");
    const signature = falconSign(message, secretKey);
    expect(falconVerify(signature, message, publicKey)).toBe(true);
    expect(falconVerify(signature, new TextEncoder().encode("pqn"), publicKey)).toBe(false);
  });

  it("produces the ZKNOX key and signature encodings", () => {
    const { publicKey, secretKey } = falconKeygen(seed);
    expect(falconZknoxPublicKey(publicKey)).toHaveLength(32);
    // abi.encode(uint256[]) of 32 words: offset + length + 32 words.
    expect(size(falconKeyEncoding(publicKey))).toBe(32 + 32 + 32 * 32);
    expect(falconKeyCodeHash(publicKey)).toMatch(/^0x[0-9a-f]{64}$/);

    const signature = falconSign(new Uint8Array(32), secretKey);
    const zknox = falconZknoxSignature(signature);
    expect(size(zknox)).toBe(FALCON_ZKNOX_SIGNATURE_BYTES);
    // The salt is carried through unchanged.
    expect(hexToBytes(zknox).subarray(0, 40)).toEqual(falconSignatureParts(signature).salt);
  });

  it("rejects malformed signatures", () => {
    const { secretKey } = falconKeygen(seed);
    const signature = falconSign(new Uint8Array(32), secretKey);
    const badHeader = signature.slice();
    badHeader[0] = 0x00;
    expect(() => falconSignatureParts(badHeader)).toThrow(PqError);
    expect(() => falconSignatureParts(signature.subarray(0, 60))).toThrow(PqError);
  });

  it("rejects a malformed public key", () => {
    const { publicKey } = falconKeygen(seed);
    const badHeader = publicKey.slice();
    badHeader[0] = 0x0a;
    expect(() => falconZknoxPublicKey(badHeader)).toThrow(PqError);
    expect(() => falconZknoxPublicKey(publicKey.subarray(1))).toThrow(PqError);
  });
});

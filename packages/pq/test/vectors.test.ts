import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getAddress, hexToBytes, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  authorizationDigest,
  falconKeyCodeHash,
  falconKeyEncoding,
  falconKeyHash,
  mlDsaKeyCodeHash,
  mlDsaVerify,
  mlDsaZknoxExpandedKey,
  subjectId,
} from "../src/index.js";

interface VectorStep {
  consumer: Hex;
  actionHash: Hex;
  nonce: string;
  digest: Hex;
  signature: Hex;
}
interface Vectors {
  environment: { chainId: string; authorizer: Hex };
  falcon: { publicKey: Hex; keyEncoding: Hex; keyHash: Hex; keyCodeHash: Hex }[];
  mldsa: { publicKey: Hex; expandedKey: Hex; codeHash: Hex }[];
  subjectId: Hex;
  steps: Record<string, VectorStep>;
}

const vectors = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../contracts/test/vectors/pq-vectors.json"),
    "utf8",
  ),
) as Vectors;

describe("shared vectors", () => {
  it("re-derive every Falcon key encoding", () => {
    for (const k of vectors.falcon) {
      const pk = hexToBytes(k.publicKey);
      expect(falconKeyEncoding(pk)).toBe(k.keyEncoding);
      expect(falconKeyHash(pk)).toBe(k.keyHash);
      expect(falconKeyCodeHash(pk)).toBe(k.keyCodeHash);
    }
  });

  it("re-derive every ML-DSA expanded key", () => {
    for (const k of vectors.mldsa) {
      const pk = hexToBytes(k.publicKey);
      expect(mlDsaZknoxExpandedKey(pk)).toBe(k.expandedKey);
      expect(mlDsaKeyCodeHash(pk)).toBe(k.codeHash);
    }
  });

  it("re-derive the subject ID", () => {
    const [falcon0] = vectors.falcon;
    const [mldsa0] = vectors.mldsa;
    expect(subjectId(falcon0?.keyHash ?? "0x", mldsa0?.codeHash ?? "0x")).toBe(vectors.subjectId);
  });

  it("re-derive every digest", () => {
    for (const [name, s] of Object.entries(vectors.steps)) {
      const digest = authorizationDigest({
        chainId: BigInt(vectors.environment.chainId),
        authorizer: getAddress(vectors.environment.authorizer),
        consumer: getAddress(s.consumer),
        subjectId: vectors.subjectId,
        actionHash: s.actionHash,
        nonce: BigInt(s.nonce),
      });
      expect(digest, name).toBe(s.digest);
    }
  });

  it("verify the ML-DSA recovery signatures off-chain", () => {
    const backup = hexToBytes(vectors.mldsa[0]?.publicKey ?? "0x");
    for (const name of ["initiateRecovery", "reinitiateRecovery"]) {
      const s = vectors.steps[name];
      expect(s, name).toBeDefined();
      if (s === undefined) continue;
      expect(mlDsaVerify(hexToBytes(s.signature), hexToBytes(s.digest), backup), name).toBe(true);
    }
  });
});

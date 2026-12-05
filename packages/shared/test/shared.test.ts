import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { mlDsaKeygen } from "@pqm/pq";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";

import testnet from "../config/testnet.json" with { type: "json" };
import {
  addressToEntityId,
  buildCheckpoint,
  buildEntry,
  EntryTooLargeError,
  entityIdToAddress,
  formatUnits,
  genesisHash,
  hashHex,
  parseNetworkConfig,
  requestDigest,
  reviewRequest,
  signingRequestSchema,
  verifyChain,
  type ChainHead,
  type NetworkConfig,
  type TopicMessage,
} from "../src/index.js";

interface VectorStep {
  consumer: Address;
  nonce: string;
  digest: Hex;
}
interface Vectors {
  environment: Record<string, string>;
  subjectId: Hex;
  amounts: Record<string, string>;
  steps: Record<string, VectorStep>;
}
const vectors = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../contracts/test/vectors/pq-vectors.json"),
    "utf8",
  ),
) as Vectors;

describe("config", () => {
  it("parses the testnet configuration", () => {
    const config = parseNetworkConfig(testnet);
    expect(config.hedera.chainId).toBe(296);
    expect(config.tokens.map((t) => t.symbol)).toEqual(["HBAR", "USDC"]);
  });

  it("rejects an invalid configuration with a clear error", () => {
    expect(() =>
      parseNetworkConfig({ ...testnet, hedera: { ...testnet.hedera, chainId: -1 } }),
    ).toThrow();
  });

  it("formats token amounts", () => {
    expect(formatUnits(500000000n, 8)).toBe("5");
    expect(formatUnits(123456n, 6)).toBe("0.123456");
    expect(formatUnits(0n, 6)).toBe("0");
  });
});

describe("Hedera IDs", () => {
  it("converts between entity IDs and long-zero addresses", () => {
    const address = entityIdToAddress("0.0.429274");
    expect(address.toLowerCase()).toBe("0x0000000000000000000000000000000000068cda");
    expect(addressToEntityId(address)).toBe("0.0.429274");
    expect(addressToEntityId("0x922fFAB0F7F6E74Ea5d47f1a0DD5F6405Fcfa6DB")).toBeUndefined();
  });
});

describe("HCS chain", () => {
  const ctx = { network: "testnet", topicId: "0.0.1234" };
  const key = mlDsaKeygen(new Uint8Array(32).fill(3));

  function buildChain(count: number, checkpointAt: number[]): TopicMessage[] {
    const out: TopicMessage[] = [];
    let chain: ChainHead = { nextSeq: 0, head: genesisHash(ctx) };
    const ts = new Date("2026-12-05T00:00:00.000Z");
    for (let seq = 0; seq < count; seq++) {
      const { bytes } = checkpointAt.includes(seq)
        ? buildCheckpoint(chain, ctx, key, ts)
        : buildEntry(chain, "fee", { n: seq }, ts);
      out.push({ bytes, consensusTimestamp: `${seq.toString()}.0` });
      chain = { nextSeq: seq + 1, head: hashHex(bytes) };
    }
    return out;
  }

  it("refuses an ordinary entry larger than one chunk", () => {
    expect(() =>
      buildEntry(
        { nextSeq: 0, head: genesisHash(ctx) },
        "fee",
        { pad: "x".repeat(1100) },
        new Date(),
      ),
    ).toThrow(EntryTooLargeError);
  });

  it("verifies a valid chain and its checkpoints", () => {
    const result = verifyChain(buildChain(6, [3]), ctx, key.publicKey);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.entriesCoveredByCheckpoint).toBe(3);
    expect(result.entries).toHaveLength(6);
  });

  it("keeps ordinary entries within one HCS chunk", () => {
    const [first] = buildChain(1, []);
    expect(first?.bytes.length).toBeLessThanOrEqual(1024);
  });

  it("detects a tampered entry", () => {
    const chain = buildChain(5, [4]);
    const tampered = chain.map((m, i) =>
      i === 1
        ? { ...m, bytes: utf8ToBytes(new TextDecoder().decode(m.bytes).replace('"n":1', '"n":9')) }
        : m,
    );
    const result = verifyChain(tampered, ctx, key.publicKey);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("prev does not match");
  });

  it("rejects a checkpoint signed by another key", () => {
    const other = mlDsaKeygen(new Uint8Array(32).fill(4));
    const result = verifyChain(buildChain(3, [2]), ctx, other.publicKey);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("checkpoint signature is invalid");
  });

  it("binds the chain to its topic", () => {
    const result = verifyChain(buildChain(3, [2]), { ...ctx, topicId: "0.0.999" }, key.publicKey);
    expect(result.ok).toBe(false);
  });
});

describe("signing requests", () => {
  const env = vectors.environment;
  const config: NetworkConfig = parseNetworkConfig({
    ...testnet,
    contracts: { authorizer: env.authorizer, treasury: env.treasury },
    operator: { subjectId: vectors.subjectId },
  });
  const release = {
    format: "pqm.signing-request.v1",
    id: "req-1",
    network: "testnet",
    chainId: 296,
    authorizer: env.authorizer,
    consumer: env.treasury,
    subjectId: vectors.subjectId,
    nonce: "1",
    action: {
      type: "treasury.release",
      token: "0x0000000000000000000000000000000000000000",
      amount: vectors.amounts.releaseNative,
      recipient: env.operatingAccount,
    },
    createdAt: "2026-12-05T00:00:00.000Z",
  };

  it("rebuilds the same digest as the on-chain test vectors", () => {
    const request = signingRequestSchema.parse(release);
    expect(requestDigest(request)).toBe(vectors.steps.releaseNative?.digest);
  });

  it("describes a release in plain language with no problems", () => {
    const review = reviewRequest(signingRequestSchema.parse(release), [config]);
    expect(review.problems).toEqual([]);
    expect(review.summary).toBe("Release 5 HBAR from the treasury to the operating account");
    expect(review.signer).toBe("falcon-512");
  });

  it("refuses an unknown treasury, token or chain", () => {
    const bad = signingRequestSchema.parse({
      ...release,
      chainId: 295,
      consumer: "0x9999999999999999999999999999999999999999",
      action: { ...release.action, token: "0x0000000000000000000000000000000000001234" },
    });
    const review = reviewRequest(bad, [config]);
    expect(review.problems.join("\n")).toMatch(/Chain ID 295/);
    expect(review.problems.join("\n")).toMatch(/not the known PQTreasury/);
    expect(review.problems.join("\n")).toMatch(/not a known token/);
  });

  it("refuses a digest field smuggled into the request", () => {
    expect(() => signingRequestSchema.parse({ ...release, digest: "0x00" })).toThrow();
  });
});

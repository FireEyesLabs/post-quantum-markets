import { encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import ensSepolia from "../config/ens-sepolia.json" with { type: "json" };
import testnet from "../config/testnet.json" with { type: "json" };
import {
  operatorCallsAbi,
  parseEvmDeployment,
  parseNetworkConfig,
  reviewRequest,
  SIGNING_REQUEST_FORMAT,
  type EvmDeployment,
  type SigningRequest,
} from "../src/index.js";

const a = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const deployment: EvmDeployment = {
  network: "sepolia",
  chainId: 11_155_111,
  authorizer: a(0xa0),
  ens: { ethRegistry: a(0xe0) },
  operator: { subjectId: `0x${"11".repeat(32)}`, account: a(0x0c) },
  fleet: { name: "pqmarkets.eth", registry: a(0xf0), expiry: "2000000000" },
  identities: { mm: { account: a(0x31), resolver: a(0x32) } },
};
const hedera = [parseNetworkConfig(testnet)];

const setParent = (label = "pqmarkets"): Hex =>
  encodeFunctionData({ abi: operatorCallsAbi, functionName: "setParent", args: [a(0xe0), label] });
const register = (owner = a(0x31), resolver = a(0x32), roles = 0n, expiry = 1_999_999_999n): Hex =>
  encodeFunctionData({
    abi: operatorCallsAbi,
    functionName: "register",
    args: ["mm", owner, zeroAddress, resolver, roles, expiry],
  });

function batch(
  calls: { target: Address; value: bigint; data: Hex }[],
  over: Partial<SigningRequest> = {},
): SigningRequest {
  return {
    format: SIGNING_REQUEST_FORMAT,
    id: "ens-fleet-subnames",
    network: "sepolia",
    chainId: 11_155_111,
    authorizer: a(0xa0),
    consumer: a(0x0c),
    subjectId: `0x${"11".repeat(32)}`,
    nonce: 1n,
    action: { type: "account.execute", calls },
    createdAt: "2026-12-06T00:00:00.000Z",
    ...over,
  };
}

const unknownFunction: Hex = "0xdeadbeef";

const ok = [
  { target: a(0xf0), value: 0n, data: setParent() },
  { target: a(0xf0), value: 0n, data: register() },
];

describe("operator requests on Sepolia", () => {
  it("accepts the fleet's subname batch and describes every call", () => {
    const review = reviewRequest(batch(ok), hedera, [deployment]);
    expect(review.problems).toEqual([]);
    const text = review.lines.map((l) => l.value).join("\n");
    expect(text).toContain("Link the fleet registry to pqmarkets.eth");
    expect(text).toContain("Register mm.pqmarkets.eth to the mm agent's account");
    expect(text).toContain("roles: none (the agent can only edit its own records)");
  });

  it.each([
    [
      "an unknown target",
      [{ target: a(0x99), value: 0n, data: setParent() }],
      "not the fleet registry",
    ],
    ["ETH", [{ target: a(0xf0), value: 1n, data: setParent() }], "sends ETH"],
    [
      "another parent label",
      [{ target: a(0xf0), value: 0n, data: setParent("evil") }],
      "other than the fleet name",
    ],
    [
      "a name for a stranger",
      [{ target: a(0xf0), value: 0n, data: register(a(0x66)) }],
      "not the mm agent's account",
    ],
    [
      "another resolver",
      [{ target: a(0xf0), value: 0n, data: register(a(0x31), a(0x66)) }],
      "not the mm agent's own",
    ],
    [
      "an expiry past the fleet's",
      [{ target: a(0xf0), value: 0n, data: register(a(0x31), a(0x32), 0n, 3_000_000_000n) }],
      "outlive",
    ],
    [
      "an unknown function",
      [{ target: a(0xf0), value: 0n, data: unknownFunction }],
      "not one the tool knows",
    ],
  ])("refuses %s", (_what, calls, problem) => {
    const review = reviewRequest(batch(calls), hedera, [deployment]);
    expect(review.problems.join(" ")).toContain(problem);
  });

  it("describes role grants to agents, so the operator sees any power handed out", () => {
    const review = reviewRequest(
      batch([{ target: a(0xf0), value: 0n, data: register(a(0x31), a(0x32), 1n << 24n) }]),
      hedera,
      [deployment],
    );
    expect(review.lines.map((l) => l.value).join(" ")).toContain("SET_RESOLVER");
  });

  it("refuses the wrong account, subject or chain", () => {
    expect(
      reviewRequest(batch(ok, { consumer: a(0x77) }), hedera, [deployment]).problems.join(" "),
    ).toContain("not the operator's account");
    expect(
      reviewRequest(batch(ok, { subjectId: `0x${"22".repeat(32)}` }), hedera, [
        deployment,
      ]).problems.join(" "),
    ).toContain("not the configured operator subject");
    expect(
      reviewRequest(batch(ok, { chainId: 1 }), hedera, [deployment]).problems.join(" "),
    ).toContain("does not match");
    expect(reviewRequest(batch(ok), hedera, []).problems.join(" ")).toContain("no deployment");
  });

  it("refuses account batches and treasury actions on the wrong network", () => {
    expect(
      reviewRequest(batch(ok, { network: "testnet", chainId: 296 }), hedera, [
        deployment,
      ]).problems.join(" "),
    ).toContain("only for the ENS fleet");
    const release = batch([], {
      action: { type: "treasury.release", token: zeroAddress, amount: 1n, recipient: a(1) },
    });
    expect(reviewRequest(release, hedera, [deployment]).problems.join(" ")).toContain(
      "Only registrations and account batches",
    );
  });

  it("parses the committed deployment file", () => {
    expect(parseEvmDeployment(ensSepolia).fleet.name).toBe("pqmarkets.eth");
  });
});

describe("the public hostname", () => {
  it("is named in documents only as agent.publicUrl (D-46)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const root = resolve(import.meta.dirname, "../../..");
    const publicUrl = parseNetworkConfig(testnet).agent.publicUrl;
    expect(publicUrl).not.toBeNull();
    const files = [
      "README.md",
      ...readdirSync(resolve(root, "docs")).map((f) => `docs/${f}`),
    ].filter((f) => f.endsWith(".md"));
    for (const file of files) {
      const hosts =
        readFileSync(resolve(root, file), "utf8").match(/https:\/\/[a-z0-9.-]+\.workers\.dev/g) ??
        [];
      for (const host of hosts) expect(`${file}: ${host}`).toBe(`${file}: ${publicUrl ?? ""}`);
    }
  });
});

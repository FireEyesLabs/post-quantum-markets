import { parseNetworkConfig, reviewRequest } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };
import { encodeFunctionResult, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  authorizerAbi,
  buildReleaseRequest,
  MirrorClient,
  readTreasuryState,
  treasuryAbi,
} from "../src/index.js";

const b64 = (text: string): string => btoa(text);

function fakeFetch(routes: Record<string, unknown>): typeof fetch {
  return (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace("https://mirror.test", "");
    const body = routes[path];
    if (body === undefined) return Promise.resolve(new Response("not found", { status: 404 }));
    return Promise.resolve(Response.json(body));
  };
}

describe("MirrorClient.getTopicMessages", () => {
  it("reassembles chunked messages across pages", async () => {
    const chunk = (n: number, total: number) => ({
      initial_transaction_id: { account_id: "0.0.7", nonce: 0, transaction_valid_start: "1.1" },
      number: n,
      total,
    });
    const first = "/api/v1/topics/0.0.5/messages?order=asc&limit=100&sequencenumber=gte:1";
    const mirror = new MirrorClient(
      "https://mirror.test",
      fakeFetch({
        [first]: {
          messages: [
            {
              consensus_timestamp: "1.0",
              message: b64("single"),
              sequence_number: 1,
              chunk_info: null,
            },
            {
              consensus_timestamp: "2.0",
              message: b64("hel"),
              sequence_number: 2,
              chunk_info: chunk(1, 2),
            },
          ],
          links: { next: "/next" },
        },
        "/next": {
          messages: [
            {
              consensus_timestamp: "3.0",
              message: b64("lo"),
              sequence_number: 3,
              chunk_info: chunk(2, 2),
            },
          ],
          links: { next: null },
        },
      }),
    );
    const messages = await mirror.getTopicMessages("0.0.5");
    expect(messages.map((m) => new TextDecoder().decode(m.bytes))).toEqual(["single", "hello"]);
    expect(messages[1]?.lastSequenceNumber).toBe(3);
    expect(messages[1]?.consensusTimestamp).toBe("2.0");
  });
});

describe("treasury helpers", () => {
  const authorizer = "0x1000000000000000000000000000000000000001";
  const treasury = "0x1000000000000000000000000000000000000002";
  const operating = "0x2000000000000000000000000000000000000001";
  const subjectId: Hex = `0x${"ab".repeat(32)}`;
  const config = parseNetworkConfig({
    ...testnet,
    contracts: { authorizer, treasury },
    operator: { subjectId },
  });

  it("reads state through the mirror node and builds a reviewable release request", async () => {
    const results: Hex[] = [
      encodeFunctionResult({
        abi: treasuryAbi,
        functionName: "operatingAccount",
        result: operating,
      }),
      encodeFunctionResult({ abi: treasuryAbi, functionName: "payoutsPaused", result: false }),
      encodeFunctionResult({
        abi: treasuryAbi,
        functionName: "availableToRelease",
        result: 10n ** 10n,
      }),
      encodeFunctionResult({
        abi: authorizerAbi,
        functionName: "getSubject",
        result: {
          falconKey: zeroAddress,
          nonce: 7n,
          recoveryNonce: 0n,
          backupKeyCodeHash: subjectId,
        },
      }),
    ];
    let call = 0;
    const mirror = new MirrorClient("https://mirror.test", () =>
      Promise.resolve(Response.json({ result: results[call++] })),
    );
    const state = await readTreasuryState(mirror, config);
    expect(state).toMatchObject({ nonce: 7n, paused: false, operatingAccount: operating });

    const request = buildReleaseRequest(config, state, 5n * 10n ** 8n, "topup-1", new Date(0));
    const review = reviewRequest(request, [config]);
    expect(review.problems).toEqual([]);
    expect(review.summary).toBe("Release 5 HBAR from the treasury to the operating account");
  });
});

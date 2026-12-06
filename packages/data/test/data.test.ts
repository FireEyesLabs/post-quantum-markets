import { encodeAbiParameters, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  allowedOffer,
  askModel,
  crossPrice,
  fetchHeadlines,
  parseOpinion,
  parseRss,
  readFeed,
  type PaidResponse,
  type PriceCaps,
} from "../src/index.js";

describe("readFeed", () => {
  const round = (answer: bigint, updatedAt: bigint): Hex =>
    encodeAbiParameters(
      [
        { type: "uint80" },
        { type: "int256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint80" },
      ],
      [7n, answer, updatedAt - 1n, updatedAt, 7n],
    );

  it("decodes latestRoundData with 8 decimals", async () => {
    const mirror = { call: () => Promise.resolve(round(12_345_678n, 1_700_000_000n)) };
    const r = await readFeed(mirror, "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a");
    expect(r.price).toBeCloseTo(0.12345678, 10);
    expect(r.updatedAt).toBe(1_700_000_000);
    expect(r.roundId).toBe(7n);
  });

  it("rejects a non-positive answer", async () => {
    const mirror = { call: () => Promise.resolve(round(0n, 1n)) };
    await expect(readFeed(mirror, "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a")).rejects.toThrow(
      /non-positive/,
    );
  });

  it("crosses two USD feeds and keeps the older timestamp", () => {
    const x = crossPrice(
      { price: 0.25, updatedAt: 100, roundId: 1n },
      { price: 1.0, updatedAt: 50, roundId: 2n },
    );
    expect(x).toEqual({ price: 0.25, updatedAt: 50, roundId: 1n });
  });
});

const xml = `<?xml version="1.0"?><rss><channel><title>Feed</title>
<item><title>Ripple CEO Says 2028 &#39;No Longer Soon Enough&#39;</title>
<link>https://example.com/a</link><pubDate>Sat, 05 Dec 2026 17:01:02 +0000</pubDate></item>
<item><title><![CDATA[Here’s what happened &amp; why]]></title>
<link><![CDATA[https://example.com/b?x=1&y=2]]></link><pubDate>Sat, 05 Dec 2026 14:31:00 +0000</pubDate></item>
<item><title>What&amp;#039;s new</title><pubDate>Sat, 05 Dec 2026 10:00:00 +0000</pubDate></item>
<item><title>No date</title></item>
<item><title></title><pubDate>Sat, 05 Dec 2026 10:00:00 +0000</pubDate></item>
</channel></rss>`;

describe("parseRss", () => {
  it("reads titles, links and dates, decoding entities and CDATA", () => {
    const h = parseRss(xml, "Test");
    expect(h.map((x) => x.title)).toEqual([
      "Ripple CEO Says 2028 'No Longer Soon Enough'",
      "Here’s what happened & why",
      "What's new",
    ]);
    expect(h[1]?.link).toBe("https://example.com/b?x=1&y=2");
    expect(h[0]?.published).toBe(Date.parse("2026-12-05T17:01:02Z") / 1_000);
    expect(h[2]?.link).toBe("");
  });

  it("fetches feeds, drops old items and reports failures without throwing", async () => {
    const now = Date.parse("2026-12-06T12:00:00Z") / 1_000;
    const fetcher = ((url: string) =>
      Promise.resolve(
        url.includes("good") ? new Response(xml) : new Response("nope", { status: 503 }),
      )) as typeof fetch;
    const r = await fetchHeadlines(
      fetcher,
      now,
      [
        { name: "Good", url: "https://good" },
        { name: "Bad", url: "https://bad" },
      ],
      20,
    );
    expect(r.headlines.map((x) => x.title)).toEqual([
      "Ripple CEO Says 2028 'No Longer Soon Enough'",
    ]);
    expect(r.failures).toEqual([{ source: "Bad", error: "Error: HTTP 503" }]);
  });
});

describe("allowedOffer", () => {
  const caps: PriceCaps = {
    usdc: { token: "0.0.429274", maxAtomic: 5_000n },
    maxTinybar: 10_000_000n,
  };
  const offer = { scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount: "3000" };

  it("accepts offers within the caps on the right network", () => {
    expect(allowedOffer(offer, "hedera:testnet", caps)).toBe(true);
    expect(
      allowedOffer({ ...offer, asset: "0.0.0", amount: "6308845" }, "hedera:testnet", caps),
    ).toBe(true);
  });

  it("refuses everything else", () => {
    expect(allowedOffer({ ...offer, amount: "5001" }, "hedera:testnet", caps)).toBe(false);
    expect(allowedOffer({ ...offer, amount: "-1" }, "hedera:testnet", caps)).toBe(false);
    expect(allowedOffer({ ...offer, amount: "1.5" }, "hedera:testnet", caps)).toBe(false);
    expect(allowedOffer({ ...offer, network: "hedera:mainnet" }, "hedera:testnet", caps)).toBe(
      false,
    );
    expect(allowedOffer({ ...offer, scheme: "upto" }, "hedera:testnet", caps)).toBe(false);
    expect(allowedOffer({ ...offer, asset: "0.0.999" }, "hedera:testnet", caps)).toBe(false);
    expect(
      allowedOffer({ ...offer, asset: "0.0.0", amount: "10000001" }, "hedera:testnet", caps),
    ).toBe(false);
  });
});

describe("parseOpinion", () => {
  it("reads a fenced JSON reply", () => {
    const text =
      'Sure:\n```json\n{"mode":"volatile","confidence":0.7,"rationale":"wide swings"}\n```';
    expect(parseOpinion(text, "m")).toEqual({
      mode: "volatile",
      confidence: 0.7,
      rationale: "wide swings",
      model: "m",
    });
  });

  it("rejects invalid modes, confidences and non-JSON", () => {
    expect(parseOpinion('{"mode":"yolo","confidence":0.7,"rationale":"x"}', "m")).toBeNull();
    expect(parseOpinion('{"mode":"calm","confidence":7,"rationale":"x"}', "m")).toBeNull();
    expect(parseOpinion("calm, probably", "m")).toBeNull();
    expect(parseOpinion("{not json}", "m")).toBeNull();
  });
});

describe("askModel", () => {
  const payment = {
    asset: "0.0.429274",
    amount: 3_000n,
    payTo: "0.0.1",
    network: "hedera:testnet",
    transaction: "0.0.2@1.2",
    settled: true,
  };
  const reply = (body: unknown, status = 200): PaidResponse => ({
    response: new Response(JSON.stringify(body), { status }),
    payment,
  });

  it("returns the opinion and the payment", async () => {
    const client = {
      fetch: () =>
        Promise.resolve(
          reply({
            choices: [
              { message: { content: '{"mode":"calm","confidence":0.8,"rationale":"quiet"}' } },
            ],
          }),
        ),
    };
    const r = await askModel(client, "https://x", "small", "summary");
    expect(r.opinion?.mode).toBe("calm");
    expect(r.payment).toEqual(payment);
    expect(r.error).toBeNull();
  });

  it("keeps the payment record when the reply is unusable", async () => {
    const bad = await askModel(
      { fetch: () => Promise.resolve(reply({ choices: [{ message: { content: "hmm" } }] })) },
      "u",
      "m",
      "s",
    );
    expect(bad.opinion).toBeNull();
    expect(bad.payment).toEqual(payment);
    expect(bad.error).toBe("reply was not a valid opinion");
    const http = await askModel({ fetch: () => Promise.resolve(reply({}, 500)) }, "u", "m", "s");
    expect(http.error).toBe("HTTP 500: {}");
  });

  it("never throws", async () => {
    const r = await askModel(
      { fetch: () => Promise.reject(new Error("no offer within the price caps")) },
      "u",
      "m",
      "s",
    );
    expect(r).toEqual({ opinion: null, payment: null, error: "no offer within the price caps" });
  });
});

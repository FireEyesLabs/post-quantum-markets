import { keccak256, recoverTypedDataAddress, toHex, zeroAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  bookSchema,
  buildCancelOrder,
  checkBuiltOrder,
  LiveOrdersDisabledError,
  makerIntent,
  ORDER_TYPES,
  OrderbookClient,
  orderDigest,
  OrderMismatchError,
  parseDecimal,
  signOrder,
  type OrderDomain,
  type OrderIntent,
  type PartialFillLimitOrder,
} from "../src/index.js";

// Live values from the mainnet API on 2026-12-06 (GET /signature/domain and GET /books).
const DOMAIN: OrderDomain = {
  name: "PartialFillLimitOrderReactor",
  version: "1",
  chainId: 295,
  verifyingContract: "0xa2c2713E82B47DCB3B0bae75199C81fcd185b86C",
};
const HBAR_USDC = bookSchema.parse({
  id: "1",
  baseTokenEvmAddress: "0x0000000000000000000000000000000000000000",
  quoteTokenEvmAddress: "0x000000000000000000000000000000000006f89a",
  baseTokenDecimals: 8,
  quoteTokenDecimals: 6,
  baseTokenSymbol: "HBAR",
  quoteTokenSymbol: "USDC",
  status: "OPEN",
  isMarketHalted: 0,
  tickStep: "0.0000001",
  sizeStep: "0.1",
  minNotional: "15000000",
  makerFeePips: 0,
  takerFeePips: 1200,
});

// A throwaway test key: it never holds anything.
const account = privateKeyToAccount(keccak256(toHex("pqm orderbook test key")));
const USDC = HBAR_USDC.quoteTokenEvmAddress;
const DEADLINE = 1_800_000_000n;

function orderFor(intent: OrderIntent, overrides: Partial<PartialFillLimitOrder> = {}) {
  const order: PartialFillLimitOrder = {
    info: {
      reactor: DOMAIN.verifyingContract,
      swapper: account.address,
      nonce: 123456789012345678901234567890n,
      deadline: intent.deadline,
      additionalValidationContract: zeroAddress,
      additionalValidationData: "0x",
    },
    input: { token: intent.inputToken, amount: intent.inputAmount },
    output: { token: intent.outputToken, amount: intent.outputAmount, recipient: intent.recipient },
    makerOnly: true,
    takerOnce: false,
    maxTakerFeePips: 1200,
    maxMakerFeePips: 0,
  };
  return { ...order, ...overrides };
}

describe("order types", () => {
  it("encode to the reactor's ORDER_TYPE string, referenced types sorted", () => {
    // PartialFillLimitOrderLib.ORDER_TYPE in the verified reactor source.
    const expected =
      "PartialFillLimitOrder(OrderInfo info,PartialFillInputToken input,OutputToken output,bool makerOnly,bool takerOnce,uint32 maxTakerFeePips,uint32 maxMakerFeePips)" +
      "OrderInfo(address reactor,address swapper,uint256 nonce,uint256 deadline,address additionalValidationContract,bytes additionalValidationData)" +
      "OutputToken(address token,uint256 amount,address recipient)" +
      "PartialFillInputToken(address token,uint256 amount)";
    const encodeType = (name: keyof typeof ORDER_TYPES) =>
      `${name}(${ORDER_TYPES[name].map((f) => `${f.type} ${f.name}`).join(",")})`;
    expect(
      encodeType("PartialFillLimitOrder") +
        (["OrderInfo", "OutputToken", "PartialFillInputToken"] as const).map(encodeType).join(""),
    ).toBe(expected);
  });
});

describe("makerIntent", () => {
  const common = { deadline: DEADLINE, recipient: account.address };

  it("sells HBAR on an ask, rounding size down to the step and price up", () => {
    // 400.05 HBAR at 0.0450005 USDC: size snaps to 400.0, price to 0.045001 (whole micro-USDC).
    const intent = makerIntent(HBAR_USDC, "ask", 40_005_000_000n, 45_000n, common);
    expect(intent).toMatchObject({
      inputToken: zeroAddress,
      inputAmount: 40_000_000_000n,
      outputToken: USDC,
      outputAmount: 18_000_000n,
    });
  });

  it("sells USDC on a bid and refuses orders under the minimum notional", () => {
    const bid = makerIntent(HBAR_USDC, "bid", 40_000_000_000n, 44_000n, common);
    expect(bid).toMatchObject({
      inputToken: USDC,
      inputAmount: 17_600_000n,
      outputAmount: 40_000_000_000n,
    });
    expect(makerIntent(HBAR_USDC, "bid", 10_000_000_000n, 44_000n, common)).toBeNull();
    expect(makerIntent(HBAR_USDC, "ask", 1_000_000n, 44_000n, common)).toBeNull();
  });

  it("parses the market's decimal steps exactly", () => {
    expect(parseDecimal("0.1", 8)).toBe(10_000_000n);
    expect(parseDecimal("15", 6)).toBe(15_000_000n);
    expect(() => parseDecimal("0.0000001", 6)).toThrow();
    expect(() => parseDecimal("1e-7", 6)).toThrow();
  });
});

describe("signing", () => {
  const intent = makerIntent(HBAR_USDC, "ask", 40_000_000_000n, 45_000n, {
    deadline: DEADLINE,
    recipient: account.address,
  });
  if (intent === null) throw new Error("fixture");

  it("prefixes the EIP-712 mode byte and recovers to the swapper", async () => {
    const order = orderFor(intent);
    const signature = await signOrder(account, DOMAIN, order);
    expect(signature.slice(0, 4)).toBe("0x00");
    expect(signature.length).toBe(2 + 2 * 66);
    const recovered = await recoverTypedDataAddress({
      domain: DOMAIN,
      types: ORDER_TYPES,
      primaryType: "PartialFillLimitOrder",
      message: order,
      signature: `0x${signature.slice(4)}`,
    });
    expect(recovered).toBe(account.address);
    expect(orderDigest(DOMAIN, order)).not.toBe(orderDigest({ ...DOMAIN, chainId: 296 }, order));
  });

  it("encodes an on-chain cancel", async () => {
    const order = orderFor(intent);
    const data = buildCancelOrder(order, await signOrder(account, DOMAIN, order));
    expect(data.startsWith("0x")).toBe(true);
  });
});

describe("checkBuiltOrder", () => {
  const intent = makerIntent(HBAR_USDC, "ask", 40_000_000_000n, 45_000n, {
    deadline: DEADLINE,
    recipient: account.address,
  });
  if (intent === null) throw new Error("fixture");
  const expected = { domain: DOMAIN, swapper: account.address, maxFeePips: 1200 };
  const other = "0x1111111111111111111111111111111111111111" as Address;

  it("accepts a faithful order, including one snapped to a smaller size at the same price", () => {
    expect(() => {
      checkBuiltOrder(orderFor(intent), intent, expected);
    }).not.toThrow();
    const smaller = orderFor(intent, {
      input: { token: zeroAddress, amount: 20_000_000_000n },
      output: { token: USDC, amount: 9_000_000n, recipient: account.address },
    });
    expect(() => {
      checkBuiltOrder(smaller, intent, expected);
    }).not.toThrow();
  });

  const tampered: [string, Partial<PartialFillLimitOrder>][] = [
    ["reactor", { info: { ...orderFor(intent).info, reactor: other } }],
    ["swapper", { info: { ...orderFor(intent).info, swapper: other } }],
    ["deadline", { info: { ...orderFor(intent).info, deadline: DEADLINE + 1n } }],
    [
      "validation contract",
      { info: { ...orderFor(intent).info, additionalValidationContract: other } },
    ],
    ["validation data", { info: { ...orderFor(intent).info, additionalValidationData: "0x01" } }],
    ["input amount", { input: { token: zeroAddress, amount: 40_000_000_001n } }],
    ["input token", { input: { token: other, amount: 40_000_000_000n } }],
    ["price", { output: { token: USDC, amount: 17_999_999n, recipient: account.address } }],
    ["recipient", { output: { token: USDC, amount: 18_000_000n, recipient: other } }],
    ["maker-only flag", { makerOnly: false }],
    ["maker fee cap", { maxMakerFeePips: 1201 }],
  ];
  for (const [what, override] of tampered) {
    it(`refuses a changed ${what}`, () => {
      expect(() => {
        checkBuiltOrder(orderFor(intent, override), intent, expected);
      }).toThrow(OrderMismatchError);
    });
  }
});

describe("OrderbookClient", () => {
  it("reads public market data and refuses order calls unless live orders are enabled", async () => {
    const calls: string[] = [];
    const client = new OrderbookClient({
      baseUrl: "https://orderbook.test",
      liveOrders: false,
      fetcher: (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        return Promise.resolve(
          Response.json(url.endsWith("/books") ? { orderbooks: [HBAR_USDC] } : DOMAIN),
        );
      },
    });
    expect((await client.books())[0]?.id).toBe("1");
    expect((await client.domain()).chainId).toBe(295);
    await expect(client.placeMakerOrders([], account, 0)).rejects.toThrow(LiveOrdersDisabledError);
    await expect(client.cancel(["1"])).rejects.toThrow(LiveOrdersDisabledError);
    expect(calls).toEqual([
      "https://orderbook.test/books",
      "https://orderbook.test/signature/domain",
    ]);
  });
});

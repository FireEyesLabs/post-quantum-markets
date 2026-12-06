/**
 * SaucerSwap V3 order-book client (D-03, D-42): public market data, authentication, and maker
 * orders signed with EIP-712. Built against the mainnet API; the testnet API returns HTTP 503.
 *
 * The order types come from the verified source of `PartialFillLimitOrderReactor` (mainnet
 * `0xa2c2713E82B47DCB3B0bae75199C81fcd185b86C`, `PartialFillLimitOrderLib.sol`), because the API
 * documentation does not give them. The server builds each order; this client checks every
 * field of the built order against what was asked for before signing it, the same rule as the
 * operator's signing tool: never sign a structure supplied from outside without checking it.
 *
 * Placing orders is off unless `liveOrders` is set. Nothing in this repository sets it (D-42).
 */
import {
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  parseAbi,
  parseAbiParameters,
  zeroAddress,
  type Address,
  type Hex,
  type LocalAccount,
} from "viem";
import { z } from "zod";

/** EIP-712 types of a `PartialFillLimitOrder`, exactly as the reactor hashes it. */
export const ORDER_TYPES = {
  PartialFillLimitOrder: [
    { name: "info", type: "OrderInfo" },
    { name: "input", type: "PartialFillInputToken" },
    { name: "output", type: "OutputToken" },
    { name: "makerOnly", type: "bool" },
    { name: "takerOnce", type: "bool" },
    { name: "maxTakerFeePips", type: "uint32" },
    { name: "maxMakerFeePips", type: "uint32" },
  ],
  OrderInfo: [
    { name: "reactor", type: "address" },
    { name: "swapper", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "additionalValidationContract", type: "address" },
    { name: "additionalValidationData", type: "bytes" },
  ],
  PartialFillInputToken: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  OutputToken: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "recipient", type: "address" },
  ],
} as const;

/** Signature mode byte the reactor reads first: 0x00 is EIP-712 (0x01 is Hedera personal sign). */
export const SIG_MODE_EIP712 = "0x00";

export interface OrderDomain {
  readonly name: string;
  readonly version: string;
  readonly chainId: number;
  readonly verifyingContract: Address;
}

export interface PartialFillLimitOrder {
  readonly info: {
    readonly reactor: Address;
    readonly swapper: Address;
    readonly nonce: bigint;
    readonly deadline: bigint;
    readonly additionalValidationContract: Address;
    readonly additionalValidationData: Hex;
  };
  readonly input: { readonly token: Address; readonly amount: bigint };
  readonly output: {
    readonly token: Address;
    readonly amount: bigint;
    readonly recipient: Address;
  };
  readonly makerOnly: boolean;
  readonly takerOnce: boolean;
  readonly maxTakerFeePips: number;
  readonly maxMakerFeePips: number;
}

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((a) => getAddress(a));
const uint = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform(BigInt);

/** The order struct as the API returns it from `/orders/build` (amounts as strings). */
export const builtOrderSchema = z.object({
  info: z.object({
    reactor: address,
    swapper: address,
    nonce: uint,
    deadline: uint,
    additionalValidationContract: address,
    additionalValidationData: z
      .string()
      .regex(/^0x([0-9a-fA-F]{2})*$/)
      .transform((h) => h as Hex),
  }),
  input: z.object({ token: address, amount: uint }),
  output: z.object({ token: address, amount: uint, recipient: address }),
  makerOnly: z.boolean(),
  takerOnce: z.boolean(),
  maxTakerFeePips: z.number().int().nonnegative(),
  maxMakerFeePips: z.number().int().nonnegative(),
});

/** A market from `GET /books`. Steps are decimal strings in human units, amounts raw. */
export const bookSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  baseTokenEvmAddress: address,
  quoteTokenEvmAddress: address,
  baseTokenDecimals: z.number().int(),
  quoteTokenDecimals: z.number().int(),
  baseTokenSymbol: z.string().nullable(),
  quoteTokenSymbol: z.string().nullable(),
  status: z.string(),
  isMarketHalted: z.number(),
  tickStep: z.string(),
  sizeStep: z.string(),
  minNotional: z.string(),
  makerFeePips: z.number().optional(),
  takerFeePips: z.number().optional(),
});
export type Book = z.infer<typeof bookSchema>;

/** A maker order the agent wants: what it sells and the least it accepts in return. */
export interface OrderIntent {
  readonly orderbookId: string;
  readonly inputToken: Address;
  readonly inputAmount: bigint;
  readonly outputToken: Address;
  readonly outputAmount: bigint;
  readonly deadline: bigint;
  readonly recipient: Address;
}

/** Error when a built order differs from the intent; the order is not signed. */
export class OrderMismatchError extends Error {
  override readonly name = "OrderMismatchError";
}

/** Error when an order would be sent while live orders are disabled. */
export class LiveOrdersDisabledError extends Error {
  override readonly name = "LiveOrdersDisabledError";
}

/** The EIP-712 digest the reactor verifies (`_hashTypedDataV4(order.hash())`). */
export function orderDigest(domain: OrderDomain, order: PartialFillLimitOrder): Hex {
  return hashTypedData({
    domain,
    types: ORDER_TYPES,
    primaryType: "PartialFillLimitOrder",
    message: order,
  });
}

/** Signs `order` with an ECDSA account; returns the mode byte followed by the 65-byte signature. */
export async function signOrder(
  account: LocalAccount,
  domain: OrderDomain,
  order: PartialFillLimitOrder,
): Promise<Hex> {
  const signature = await account.signTypedData({
    domain,
    types: ORDER_TYPES,
    primaryType: "PartialFillLimitOrder",
    message: order,
  });
  return `${SIG_MODE_EIP712}${signature.slice(2)}`;
}

const eq = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Checks a server-built order against the intent before signing. Every field that decides what
 * the agent gives up, receives, or for how long is compared; anything unexpected is refused.
 */
export function checkBuiltOrder(
  order: PartialFillLimitOrder,
  intent: OrderIntent,
  expected: {
    readonly domain: OrderDomain;
    readonly swapper: Address;
    readonly maxFeePips: number;
  },
): void {
  const fail = (what: string): never => {
    throw new OrderMismatchError(`built order differs from the request: ${what}`);
  };
  if (!eq(order.info.reactor, expected.domain.verifyingContract)) fail("reactor");
  if (!eq(order.info.swapper, expected.swapper)) fail("swapper");
  if (!eq(order.input.token, intent.inputToken)) fail("input token");
  // The server may snap amounts to the market's steps, but never sell more or accept less.
  if (order.input.amount > intent.inputAmount || order.input.amount === 0n) fail("input amount");
  if (!eq(order.output.token, intent.outputToken)) fail("output token");
  // Output per unit of input must be at least what was asked: out/in >= wanted/offered.
  if (order.output.amount * intent.inputAmount < intent.outputAmount * order.input.amount) {
    fail("price");
  }
  if (!eq(order.output.recipient, intent.recipient)) fail("recipient");
  if (order.info.deadline > intent.deadline) fail("deadline");
  if (!eq(order.info.additionalValidationContract, zeroAddress)) fail("validation contract");
  if (order.info.additionalValidationData !== "0x") fail("validation data");
  if (!order.makerOnly) fail("maker-only flag");
  if (order.maxMakerFeePips > expected.maxFeePips) fail("maker fee cap");
  if (order.maxTakerFeePips > expected.maxFeePips) fail("taker fee cap");
}

/** Parses a decimal string such as "0.0000001" into an integer scaled by 10^decimals. */
export function parseDecimal(text: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (match?.[1] === undefined) throw new Error(`not a decimal: ${text}`);
  const fraction = (match[2] ?? "").padEnd(decimals, "0");
  if (fraction.length > decimals)
    throw new Error(`${text} has more than ${String(decimals)} decimals`);
  return BigInt(match[1] + fraction);
}

/**
 * A maker-only quote on one side of a base/quote market, snapped to the market's size step and
 * tick step in the direction that never worsens the agent's price. `price` is quote per base in
 * the quote token's smallest unit per whole base token (e.g. USDC micro-units per HBAR). An ask
 * sells base; a bid sells quote. Returns null when the order would be below `minNotional`.
 */
export function makerIntent(
  book: Book,
  side: "ask" | "bid",
  baseAmount: bigint,
  priceQuotePerBase: bigint,
  common: Pick<OrderIntent, "deadline" | "recipient">,
): OrderIntent | null {
  const baseUnit = 10n ** BigInt(book.baseTokenDecimals);
  const sizeStep = parseDecimal(book.sizeStep, book.baseTokenDecimals);
  const tickStep = parseDecimal(book.tickStep, book.quoteTokenDecimals + 8) / 10n ** 8n;
  const size = (baseAmount / sizeStep) * sizeStep;
  if (size === 0n) return null;
  // Asks round the price up, bids round it down. A tick step finer than one quote unit is
  // treated as one unit, since amounts are whole units anyway.
  const step = tickStep > 0n ? tickStep : 1n;
  const price =
    side === "ask"
      ? ((priceQuotePerBase + step - 1n) / step) * step
      : (priceQuotePerBase / step) * step;
  const quote = (size * price) / baseUnit;
  if (quote < BigInt(book.minNotional)) return null;
  const base = book.baseTokenEvmAddress;
  const quoteToken = book.quoteTokenEvmAddress;
  return side === "ask"
    ? {
        orderbookId: book.id,
        inputToken: base,
        inputAmount: size,
        outputToken: quoteToken,
        outputAmount: quote,
        ...common,
      }
    : {
        orderbookId: book.id,
        inputToken: quoteToken,
        inputAmount: quote,
        outputToken: base,
        outputAmount: size,
        ...common,
      };
}

export const reactorAbi = parseAbi([
  "struct SignedOrder { bytes order; bytes sig; }",
  "function cancelOrder(SignedOrder signedOrder)",
  "function cancelOrderWithSignature(SignedOrder signedOrder, uint256 deadline, bytes cancellationSignature)",
  "function cancelAllBelowNonce(uint256 newFloor)",
  "function userNonceFloor(address user) view returns (uint256)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);

const ORDER_ABI = parseAbiParameters(
  "((address reactor, address swapper, uint256 nonce, uint256 deadline, address additionalValidationContract, bytes additionalValidationData) info, (address token, uint256 amount) input, (address token, uint256 amount, address recipient) output, bool makerOnly, bool takerOnce, uint32 maxTakerFeePips, uint32 maxMakerFeePips)",
);

/** ABI encoding of an order, as `SignedOrder.order` carries it. */
export function encodeOrder(order: PartialFillLimitOrder): Hex {
  return encodeAbiParameters(ORDER_ABI, [order]);
}

/**
 * On-chain cancel of one order, sent by the swapper; the reactor checks the order's signature
 * first. The emergency stop is `cancelAllBelowNonce`.
 */
export function buildCancelOrder(order: PartialFillLimitOrder, signature: Hex): Hex {
  return encodeFunctionData({
    abi: reactorAbi,
    functionName: "cancelOrder",
    args: [{ order: encodeOrder(order), sig: signature }],
  });
}

/** EIP-712 type of a cancellation the swapper signs, so anyone can relay it on-chain. */
export const CANCEL_ORDER_TYPES = {
  CancelOrder: [
    { name: "orderHash", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/**
 * Signs a cancellation of the order whose digest is `orderHash` (from `orderDigest`). With it,
 * any account can cancel the order on-chain through `cancelOrderWithSignature`, so the agent
 * can withdraw its quotes even if its own operating account cannot pay gas.
 */
export async function signCancelOrder(
  account: LocalAccount,
  domain: OrderDomain,
  orderHash: Hex,
  deadline: bigint,
): Promise<Hex> {
  const signature = await account.signTypedData({
    domain,
    types: CANCEL_ORDER_TYPES,
    primaryType: "CancelOrder",
    message: { orderHash, deadline },
  });
  return `${SIG_MODE_EIP712}${signature.slice(2)}`;
}

/** Calldata for a relayed on-chain cancel; the reactor checks both signatures. */
export function buildCancelOrderWithSignature(
  order: PartialFillLimitOrder,
  orderSignature: Hex,
  deadline: bigint,
  cancelSignature: Hex,
): Hex {
  return encodeFunctionData({
    abi: reactorAbi,
    functionName: "cancelOrderWithSignature",
    args: [{ order: encodeOrder(order), sig: orderSignature }, deadline, cancelSignature],
  });
}

export interface OrderbookClientOptions {
  readonly baseUrl: string;
  /** Must be true for build, save and cancel calls. Off everywhere in this repository. */
  readonly liveOrders: boolean;
  readonly fetcher?: typeof fetch;
}

/** HTTP client for the order-book REST API. */
export class OrderbookClient {
  private token: string | null = null;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: OrderbookClientOptions) {
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.token !== null) headers.authorization = `Bearer ${this.token}`;
    const response = await this.fetcher(`${this.options.baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body, bigintReplacer) }),
    });
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: HTTP ${String(response.status)} ${await response.text()}`,
      );
    }
    return (await response.json()) as T;
  }

  private requireLive(): void {
    if (!this.options.liveOrders) {
      throw new LiveOrdersDisabledError("live orders are disabled for this client");
    }
  }

  async books(): Promise<Book[]> {
    const raw = await this.request<{ orderbooks: unknown[] }>("GET", "/books");
    return raw.orderbooks.map((b) => bookSchema.parse(b));
  }

  async domain(): Promise<OrderDomain> {
    const raw = await this.request<OrderDomain>("GET", "/signature/domain");
    return { ...raw, verifyingContract: getAddress(raw.verifyingContract) };
  }

  async depth(
    orderbookId: string,
  ): Promise<{ bids: [string, string][]; asks: [string, string][] }> {
    return this.request("GET", `/depth/${encodeURIComponent(orderbookId)}`);
  }

  /**
   * Logs in with the challenge-response flow. The docs do not state how the challenge is
   * signed; this signs it as an EIP-191 personal message, to be confirmed against the live API
   * before mainnet (see docs/MAINNET.md).
   */
  async login(accountId: string, account: LocalAccount): Promise<void> {
    const { message } = await this.request<{ message: string }>("POST", "/auth/challenge", {
      accountId,
    });
    const signature = await account.signMessage({ message });
    const { token } = await this.request<{ token: string }>("POST", "/auth/verify", {
      accountId,
      signature,
    });
    this.token = token;
  }

  /** Builds, checks and signs maker-only limit orders, then saves them. */
  async placeMakerOrders(
    intents: readonly OrderIntent[],
    account: LocalAccount,
    maxFeePips: number,
  ): Promise<unknown> {
    this.requireLive();
    const domain = await this.domain();
    const built = await this.request<{ orders: { order: unknown }[] }>(
      "POST",
      "/orders/build",
      intents.map((i) => ({
        orderbookId: i.orderbookId,
        type: "LIMIT",
        deadline: i.deadline.toString(),
        inputToken: i.inputToken,
        inputAmount: i.inputAmount.toString(),
        outputToken: i.outputToken,
        outputAmount: i.outputAmount.toString(),
        recipient: i.recipient,
        makerOnly: true,
        isAMMEnabled: false,
      })),
    );
    if (built.orders.length !== intents.length) throw new OrderMismatchError("order count");
    const items = await Promise.all(
      built.orders.map(async ({ order: raw }, index) => {
        const intent = intents[index];
        if (intent === undefined) throw new OrderMismatchError("order count");
        const order = builtOrderSchema.parse(raw);
        checkBuiltOrder(order, intent, { domain, swapper: account.address, maxFeePips });
        return {
          order: raw,
          signature: await signOrder(account, domain, order),
          orderbookId: intent.orderbookId,
          type: "LIMIT",
        };
      }),
    );
    return this.request("POST", "/orders/save", { items });
  }

  /** Off-chain cancel; HTTP 202 means accepted, not yet cancelled. */
  async cancel(orderIds: readonly string[]): Promise<unknown> {
    this.requireLive();
    return this.request("POST", "/cancel", { orderIds });
  }
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

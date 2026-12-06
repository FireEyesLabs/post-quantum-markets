/**
 * Checks the V3 order-book client against the deployed reactors without placing anything (D-42).
 *
 * 1. Mainnet, read-only: the public API's books and EIP-712 domain, and the domain matches the
 *    mainnet reactor's own `eip712Domain()`.
 * 2. Testnet: the agent signs a test order and a cancellation of it, and the mirror node
 *    *simulates* a relayed `cancelOrderWithSignature` on SaucerSwap's testnet reactor. The
 *    reactor checks both signatures through Hedera's account service before changing anything,
 *    so a simulation that succeeds proves the encoding and signatures match the contract. The
 *    signer must be a real Hedera account, which is why this runs on testnet with the agent's
 *    own account. A corrupted signature must be refused. Nothing is sent.
 */
import {
  buildCancelOrderWithSignature,
  makerIntent,
  MirrorClient,
  OrderbookClient,
  orderDigest,
  reactorAbi,
  signCancelOrder,
  signOrder,
  type OrderDomain,
  type PartialFillLimitOrder,
} from "@pqm/hedera";
import {
  decodeFunctionResult,
  encodeFunctionData,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { AGENT_DEV_VARS, loadConfig, loadDeployer, log, readEnvFile } from "./common.js";

const MAINNET_API = "https://orderbook-api.saucerswap.finance";
const MAINNET_MIRROR = "https://mainnet.mirrornode.hedera.com";
/** SaucerSwap's testnet reactor, from their documentation's `/signature/domain` example. */
const TESTNET_REACTOR: Address = "0xA09dB478fF54e5CB6925E19847d5c2d11Ef97cF0";

async function reactorDomain(mirror: MirrorClient, reactor: Address): Promise<OrderDomain> {
  const d = decodeFunctionResult({
    abi: reactorAbi,
    functionName: "eip712Domain",
    data: await mirror.call(
      reactor,
      encodeFunctionData({ abi: reactorAbi, functionName: "eip712Domain" }),
    ),
  });
  return { name: d[1], version: d[2], chainId: Number(d[3]), verifyingContract: d[4] };
}

let ok = true;

// 1. Mainnet, read-only.
const api = new OrderbookClient({ baseUrl: MAINNET_API, liveOrders: false });
const [books, apiDomain] = await Promise.all([api.books(), api.domain()]);
const book = books.find((b) => b.baseTokenSymbol === "HBAR" && b.quoteTokenSymbol === "USDC");
if (book === undefined) throw new Error("no HBAR/USDC book");
log(
  `mainnet book ${book.id}: tick ${book.tickStep}, size ${book.sizeStep}, min notional ${book.minNotional}, maker ${String(book.makerFeePips)} pips, taker ${String(book.takerFeePips)} pips`,
);
const mainnetDomain = await reactorDomain(
  new MirrorClient(MAINNET_MIRROR),
  apiDomain.verifyingContract,
);
const domainsMatch = JSON.stringify(mainnetDomain) === JSON.stringify(apiDomain);
log(`mainnet API domain matches the reactor's eip712Domain(): ${String(domainsMatch)}`);
ok &&= domainsMatch;

// 2. Testnet signature check.
const config = loadConfig();
const mirror = new MirrorClient(config.hedera.mirrorNodeUrl);
const domain = await reactorDomain(mirror, TESTNET_REACTOR);
const agent = privateKeyToAccount(readEnvFile(AGENT_DEV_VARS).AGENT_PRIVATE_KEY as Hex);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
// The mainnet market's steps, on testnet tokens; never placed. 400 HBAR at 1 USDC.
const usdc = config.tokens.find((t) => t.symbol === "USDC");
if (usdc === undefined) throw new Error("USDC not configured");
const intent = makerIntent(
  { ...book, quoteTokenEvmAddress: usdc.address },
  "ask",
  40_000_000_000n,
  1_000_000n,
  { deadline, recipient: agent.address },
);
if (intent === null) throw new Error("intent below minimum");
const order: PartialFillLimitOrder = {
  info: {
    reactor: domain.verifyingContract,
    swapper: agent.address,
    nonce: BigInt(Date.now()),
    deadline,
    additionalValidationContract: zeroAddress,
    additionalValidationData: "0x",
  },
  input: { token: intent.inputToken, amount: intent.inputAmount },
  output: { token: intent.outputToken, amount: intent.outputAmount, recipient: intent.recipient },
  makerOnly: true,
  takerOnce: false,
  maxTakerFeePips: 0,
  maxMakerFeePips: 0,
};
const orderSignature = await signOrder(agent, domain, order);
const cancelSignature = await signCancelOrder(agent, domain, orderDigest(domain, order), deadline);
// Anyone may relay a signed cancel; the testnet deployer is the simulated sender.
const relayer = loadDeployer().account.address;

async function simulate(sig: Hex): Promise<string> {
  try {
    await mirror.call(
      TESTNET_REACTOR,
      buildCancelOrderWithSignature(order, sig, deadline, cancelSignature),
      relayer,
      3_000_000,
    );
    return "accepted";
  } catch (error) {
    return `refused (${String(error).match(/"message":"([A-Z_]+)"\}\]/)?.[1] ?? String(error).slice(0, 120)})`;
  }
}

const flip = (h: Hex): Hex => `${h.slice(0, 40)}${h[40] === "0" ? "1" : "0"}${h.slice(41)}` as Hex;
const good = await simulate(orderSignature);
const bad = await simulate(flip(orderSignature));
log(`testnet reactor, relayed cancel of a signed test order: ${good}`);
log(`testnet reactor, same with a corrupted order signature: ${bad}`);
ok &&= good === "accepted" && bad !== "accepted";
log(ok ? "order-book check passed" : "order-book check FAILED");
if (!ok) process.exitCode = 1;

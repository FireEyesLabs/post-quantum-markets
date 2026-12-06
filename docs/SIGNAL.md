# The market signal (x402)

The agent sells its current view of the HBAR/USDC market over [x402](https://x402.org). Any HTTP client that can pay on Hedera can buy it: no account, no API key, no sign-up. Each call costs **0.01 USDC** or **0.1 HBAR** and is settled on Hedera to the agent's own account.

The signal is what the agent itself trades on, from the same Brain run (`docs/DECISIONS.md` D-43). It is a testnet service today, at `https://pqm-agent.jayden-3af.workers.dev`.

## One line

With the official x402 packages (`@x402/fetch`, `@x402/hedera`, `@hiero-ledger/sdk`), paying in testnet USDC:

```ts
const signal = await (
  await wrapFetchWithPayment(
    fetch,
    new x402Client().register(
      "hedera:testnet",
      new ExactHederaScheme(
        createClientHederaSigner(ACCOUNT_ID, PrivateKey.fromStringECDSA(KEY), {
          network: "hedera:testnet",
        }),
      ),
    ),
  )(`${HOST}/signal/HBAR-USDC`)
).json();
```

`HOST` is the agent's address, `https://pqm-agent.jayden-3af.workers.dev`; `ACCOUNT_ID` your Hedera testnet account (`0.0.N`), and `KEY` its ECDSA private key. Your account needs a few cents of testnet USDC (`0.0.429274`, from [faucet.circle.com](https://faucet.circle.com)). The facilitator pays the transaction fee.

To pay in HBAR instead, allow HBAR in the client's spend controls. It is not one of x402's default assets:

```ts
const client = new x402Client()
  .register("hedera:testnet", new ExactHederaScheme(signer))
  .setSpendControls({
    allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "10000000" }],
  });
const pay = wrapFetchWithPayment(fetch, client);
```

A complete client that checks every offer against a cap before signing is in `packages/data/src/paid.ts` (`PaidClient`), and `tools/ops/src/buy-signal.ts` uses it.

## Endpoints

| Request                 | Paid | Returns                                                                            |
| ----------------------- | ---- | ---------------------------------------------------------------------------------- |
| `GET /signal`           | No   | The pairs on offer, the prices, the network, the payee and the facilitator         |
| `GET /signal/HBAR-USDC` | Yes  | `402 Payment Required` with the payment options, then, once paid, the signal below |

Errors are free: an unknown pair returns `404`, and a signal not yet computed (just after a restart) returns `503`, both before any payment is asked for.

### Payment options

Sent in the `PAYMENT-REQUIRED` header of the `402` response (x402 version 2):

| Scheme  | Network          | Asset             | Amount (atomic)       | Pay to         |
| ------- | ---------------- | ----------------- | --------------------- | -------------- |
| `exact` | `hedera:testnet` | USDC `0.0.429274` | `10000` (0.01 USDC)   | `0.0.11743476` |
| `exact` | `hedera:testnet` | HBAR `0.0.0`      | `10000000` (0.1 HBAR) | `0.0.11743476` |

The settling transaction comes back in the `PAYMENT-RESPONSE` header.

## The signal

```json
{
  "version": 1,
  "pair": "HBAR-USDC",
  "mode": "calm",
  "rationale": "volatility 0.35%/h, below 1.20%/h; news strength 0.02",
  "confidence": 0.9,
  "volatilityPerHour": 0.0035,
  "newsShock": 0.02,
  "poolPrice": 0.0487208,
  "referencePrice": 0.0484808,
  "deviation": 0.00495,
  "suggestedRange": {
    "tickLower": -76830,
    "tickUpper": -75600,
    "priceLower": 0.0460768,
    "priceUpper": 0.0521072,
    "halfSpread": 0.06189
  },
  "generatedAt": "2026-12-06T07:31:16.000Z",
  "dataAgeSeconds": 18,
  "agent": "uaid:aid:7hg8AbeZ196k6krtvbtJ3TtcVzP9uEosbbEoEKBoFj17cyzBdkkd7fciwd3dqCDZJD;uid=0;registry=hol;nativeId=hedera:testnet:0.0.11743476",
  "disclaimer": "Testnet market view from an autonomous agent. Not financial advice."
}
```

| Field               | Meaning                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`              | `calm`, `volatile`, `news_risk` or `pause`. `pause` means the agent has withdrawn: its data is stale or the pool is far from Chainlink |
| `rationale`         | Why, in words. When a paid model changed the rules' verdict, its reason is included                                                    |
| `confidence`        | 1 when the deciding feature is far from its threshold, lower near it                                                                   |
| `volatilityPerHour` | Realised volatility of the pool price over the last three hours, as a fraction per hour; `null` with too few samples                   |
| `newsShock`         | 0 (no market-moving news) to 1 (severe), from Decrypt and Cointelegraph headlines, weighted by relevance and age                       |
| `poolPrice`         | SaucerSwap V2 USDC/HBAR 0.15% pool price, USDC per HBAR                                                                                |
| `referencePrice`    | Chainlink HBAR/USD ÷ USDC/USD on Hedera, when fresh; otherwise `null`                                                                  |
| `deviation`         | \|pool − reference\| ÷ reference                                                                                                       |
| `suggestedRange`    | The range the agent would quote now, as ticks and prices; `halfSpread` is half its width as a share of the price. `null` when paused   |
| `dataAgeSeconds`    | Seconds since the Brain run that produced the signal (runs are about five minutes apart)                                               |
| `agent`             | The agent's HCS-14 universal agent ID                                                                                                  |

## Accountability

Every Brain run that changes the agent's view is written to its public HCS decisions topic (`0.0.11743478`), hash-chained and checkpointed with an ML-DSA-44 signature. A buyer can check that the signal they bought matches what the agent recorded and did. Each sale is a revenue entry on the ledger topic (`0.0.11743477`); sales from the builder's own accounts are marked as tests.

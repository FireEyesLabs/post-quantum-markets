# Economics

This document describes how Post-Quantum Markets earns and spends, and how each item is classified in the ledger. Figures marked _snapshot_ are point-in-time readings, kept for context. The live dashboard rebuilds the real numbers from HCS and the mirror node.

## 1. Ledger categories

Every ledger entry on the HCS `ledger` topic carries one of these categories. The dashboard and this document report them separately.

| Category            | Type                   | Counts as counterparty revenue?                                                                              | Recorded by                                                                |
| ------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `lp_fees`           | Revenue                | **Yes**: swap fees paid by outside traders through the agent's V2 range                                      | Range manager, from the `Collect` event when a position is withdrawn       |
| `x402_sales`        | Revenue                | **Yes**, for buyers other than the builder. Sales from builder accounts are marked `test: true` and excluded | Signal endpoint, after each settlement (D-45)                              |
| `v3_spread`         | Revenue (stretch goal) | Yes                                                                                                          | Not used: no V3 orders are placed (D-42)                                   |
| `lari_rewards`      | Incentive              | **No.** Protocol emissions, not payments from counterparties                                                 | Not yet recorded (mainnet only)                                            |
| `lp_gas`            | Cost                   | —                                                                                                            | Range manager: mint, withdraw and approve fees from the transaction record |
| `venue_fee`         | Cost                   | —                                                                                                            | Range manager: SaucerSwap's mint fee                                       |
| `treasury_gas`      | Cost                   | —                                                                                                            | `PQTreasury.release` fee from the transaction record                       |
| `x402_inference`    | Cost                   | —                                                                                                            | Brain: each paid model call, with the settling transaction (D-43)          |
| `compute`           | Cost                   | —                                                                                                            | Workers Paid plan, $5/month, recorded once a day                           |
| `treasury_transfer` | Deposit                | No. Capital moving from the treasury to the agent; Risk nets it out of P&L                                   | After each release                                                         |

HCS message fees (about $0.0008 a message) are not recorded per message: each ledger entry would need another entry for its own fee. They show in the agent's HBAR balance and so in the hourly `mark` valuation.

The `mark` entry (hourly, ledger topic) values everything the agent holds in USD and gives P&L over the last hour and day, net of deposits.

Profit and loss is reported in two forms:

- **Operating P&L**: counterparty revenue minus all costs. This is the figure used for the "most profitable" claim.
- **P&L including incentives**: operating P&L plus `lari_rewards`.

Mark-to-market inventory changes, such as impermanent loss, are reported in both forms.

## 2. Main earner: SaucerSwap V2 USDC/HBAR 0.15%

_Snapshot, 2026-12-05 (SaucerSwap API, pool id 9, contract `0.0.3964804`):_

**Pool figures**

- Liquidity: about $2.6–3.1M over the last 8 days.
- Daily volume over the last 7 days: $0.48M–$2.86M, averaging about **$1.34M/day** ($9.35M in total).
- Fee tier: 0.15%. Liquidity providers receive 5/6 of it (0.125%) and the protocol keeps 1/6.

**What the pool earns.** At $1.34M/day, liquidity providers share about $1.67k/day.

**What a small position would earn.** The pool pays about $0.07 per day for each $100 of liquidity (about 23% APR).

- If a position of a few hundred dollars is spread over the whole price range, it earns well under $1/day.
- A concentrated range earns several times more while the price stays inside it, at the cost of more frequent rebalancing.

**What a rebalance costs.** About $0.05 for the mint fee plus a few Hedera transaction fees. The Strategist rebalances only when the expected fee gain exceeds that cost.

## 3. Incentives: LARI (not counterparty revenue)

- V2 positions that are in range are enrolled in LARI automatically, weighted by liquidity-hours.
- _Snapshot:_ in epoch 84 (2026-11-30 to 2026-12-14), the USDC/HBAR pool's weight is **23.42%** of SAUCE emissions.
- Rewards are airdropped at the end of each epoch.
- They are recorded as `lari_rewards` and are never counted as counterparty revenue.

Source: https://api.saucerswap.finance/v2/rewards?display=true

## 4. Opportunity: SaucerSwap V3 HBAR/USDC order book (M7 stretch goal)

_Snapshot, 2026-12-05 (`orderbook-api.saucerswap.finance/depth/1`, `/books`):_

| Metric                | Value                         |
| --------------------- | ----------------------------- |
| Best bid / best ask   | 0.0433 / 0.0652 USDC per HBAR |
| Spread                | **40.37%**                    |
| Top of book           | bid 15,200 HBAR; ask 231 HBAR |
| 24 h volume           | $12,948.56                    |
| Maker fee / taker fee | 0 / 0.12%                     |
| Minimum order         | 15 USDC                       |

**Why this is an opportunity.** The book is wide and thin. A maker quoting a few percent around the V2 pool price would be the best price on both sides.

**Why it is only a stretch goal**

- Volume is small.
- An AMM backstop can route takers to V2 instead of to resting orders.
- There are no maker rebates.
- The testnet API is unavailable.

See DECISIONS D-03.

## 5. Fixed and per-action costs

| Item                                       | Cost (2026-12-05)                                                                                                           | Source                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Cloudflare Workers Paid                    | $5/month, amortised into `compute`                                                                                          | Cloudflare pricing                      |
| HCS message                                | about $0.0008 per message chunk (1024 B or less)                                                                            | Hedera fee schedule                     |
| HCS topic creation                         | $0.01                                                                                                                       | Hedera fee schedule                     |
| `PQTreasury` release (Falcon verification) | 3.69M gas for verification. At 189 tinybar per gas, about 6.98 HBAR ($0.31). A whole release costs 7.1–8.9 HBAR (section 7) | DECISIONS D-18 (measured on Hedera EVM) |
| Inference, rung 2                          | 0.003 USDC per request (Rhizo)                                                                                              | Live 402 response                       |
| Paid data                                  | $0.004–0.005 per call (Vouch)                                                                                               | Bazaar listing                          |
| SaucerSwap V2 mint or increase             | $0.05                                                                                                                       | `mintFee()` on-chain                    |

## 6. Capital

- **Capital cap.** Risk stops new positions when the agent holds more than the cap. The value is the Worker secret `CAPITAL_CAP_USD`, so the mainnet figure is not in the repository; without it, no new positions are opened (D-47).
- **Treasury.** Most capital is held in `PQTreasury`.
- **Operating account.** The agent's operating account holds a small working float. It is topped up by Falcon-authorized releases.
- **Sizing the float.** It is sized so that releases are infrequent relative to their cost (section 5).

## 7. Sizing treasury top-ups

Every top-up is a `PQTreasury.release`, and the agent pays its gas from the operating account. Most of that gas is the Falcon-512 verification.

**Cost of one release** (_snapshot, 2026-12-05_: 198 tinybar per gas, HBAR at about $0.044)

| Gas charged                                                      | HBAR | USD   |
| ---------------------------------------------------------------- | ---- | ----- |
| 3.6M: the release itself (about 3.58M), or 80% of the 4.5M limit | 7.1  | $0.32 |
| 4.5M: the whole gas limit (upper bound)                          | 8.9  | $0.40 |

**Measured** (first testnet release, 2026-12-06): 3.78M gas, fee **6.59 HBAR**, or about 174 tinybar per gas. That is less than the relay's quoted gas price.

Hedera charges at least 80% of the gas limit, so a release never costs less than 3.6M gas with the current 4.5M limit. Hedera prices gas in US dollars, so the dollar cost is stable and the HBAR cost moves with the HBAR price. The figures below use the upper bound: 9 HBAR, or $0.40.

**The gas share depends only on the top-up size.** For a top-up of `A`, the gas share is `9 HBAR / A`. How often top-ups happen changes only the yearly total, not the share.

| Gas share of the amount moved | Smallest top-up | At $0.044 per HBAR |
| ----------------------------- | --------------- | ------------------ |
| 5%                            | 180 HBAR        | $8                 |
| 2%                            | 450 HBAR        | $20                |
| **1%**                        | **900 HBAR**    | **$40**            |
| 0.5%                          | 1,800 HBAR      | $80                |

**Frequency follows from the burn rate.** The float pays HCS messages, rebalances (about $0.05 each plus fees) and the release gas itself. A top-up of `A` lasts `A / burn` days.

| Daily burn         | Top-up 450 HBAR       | Top-up 900 HBAR       | Top-up 1,800 HBAR     |
| ------------------ | --------------------- | --------------------- | --------------------- |
| $0.25 (6 HBAR/day) | every 80 days; 41/yr  | every 160 days; 21/yr | every 320 days; 10/yr |
| $1 (23 HBAR/day)   | every 20 days; 164/yr | every 40 days; 82/yr  | every 80 days; 41/yr  |
| $5 (113 HBAR/day)  | every 4 days; 822/yr  | every 8 days; 411/yr  | every 16 days; 206/yr |

The "/yr" figures are HBAR of release gas per year.

**The limit on the other side.** Everything released sits in the operating account, which is protected only by the agent's classical key (`SECURITY.md`). Larger top-ups cut the gas share but put more capital at risk if the Worker is compromised.

**Rule**

1. **Size.** Set the top-up to the larger of:
   - the amount that keeps gas at or below **1%** (about $40, or 900 HBAR at the snapshot price), and
   - **7 days** of the measured burn.

   Set the amount in US dollars, because the gas cost is fixed in dollars. Convert to HBAR at request time using the price feed.

2. **Trigger.** Request a top-up when the float falls below **3 days of burn plus 9 HBAR**. The 9 HBAR makes sure the agent can always pay the gas for the release it is asking for. Below that, the release could not be submitted.
3. **Ceilings.**
   - The top-up must not exceed what we accept holding under a classical key.
   - It must stay within `PQTreasury`'s payout cap per period. The mainnet cap is set to match, within the private capital cap.
   - If the 1% size is above either ceiling, accept a higher gas share rather than raise the ceiling.
4. **Releases on testnet are tests.** The M2 test payout moves 5 HBAR for about 7–9 HBAR of gas. It shows that the mechanism works, not what it costs.

**Other levers, not used yet**

- **One release for several assets.** Today each asset needs its own release and its own Falcon verification. Paying HBAR and USDC with one signature would halve the gas when both are needed.
- **Cheaper verification.** The share falls with any cheaper Falcon verification, for example a Hedera precompile or a more efficient verifier. A replacement must accept standard Falcon-512 signatures and pass the same vector tests as the current verifier.

## 8. Paid inputs and the signal

**What a paid input costs.** A Rhizo model call costs 0.003 USDC, or 0.063 HBAR (about $0.0031) when paid in HBAR. The agent pays in HBAR while it has HBAR above its gas floor, and in USDC otherwise. Spending is capped at 0.005 USDC or 0.08 HBAR a call and $0.05 a day on testnet.

**When it is worth it.** The gate buys only when the expected value exceeds 1.5 times the per-call cap (about $0.0075). The expected value is roughly:

`uncertainty × inventory × hourly volatility × 0.5`

For the agent's testnet inventory (about $0.25 of WHBAR and USDC) at 1.2% hourly volatility, with the rules completely unsure (uncertainty 1), this is about $0.0015: below the threshold. A paid opinion becomes worth buying at about **$1,250 of inventory** with the rules unsure, or about $2,500 when they are half sure. So on testnet the agent runs on free data and rules alone, which is the intended behaviour. Fee income is left out of the expected value for now (D-43), so these figures err towards not buying.

**Signal price.** 0.01 USDC or 0.1 HBAR a call (D-45). Serving a signal costs the agent a Durable Object read, and the facilitator pays the settlement fee. So every sale to an outside buyer is almost pure margin. At the price of one model call, 0.003 USDC, three sales would pay for one paid opinion.

_Snapshot, 2026-12-06:_ one test sale (0.1 HBAR, builder account, excluded from revenue) and one operator-forced paid inference (0.063 HBAR, labelled `forced`).

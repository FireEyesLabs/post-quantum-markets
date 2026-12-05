# Economics

This document describes how Post-Quantum Markets earns and spends, and how each item is classified in the ledger. Figures marked _snapshot_ are point-in-time readings, kept for context. The live dashboard rebuilds the real numbers from HCS and the mirror node.

## 1. Ledger categories

Every ledger entry on the HCS `ledger` topic carries one of these categories. The dashboard and this document report them separately.

| Category                    | Type                      | Counts as counterparty revenue?                                                          | Source of truth                                                                                                 |
| --------------------------- | ------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `swap_fees`                 | Revenue                   | **Yes**: fees paid by external traders who swap through the agent's V2 range             | SaucerSwap V2 position fees, collected on-chain                                                                 |
| `x402_sales`                | Revenue                   | **Yes**, for buyers other than the builder. Test traffic is labelled `test` and excluded | x402 settlements to the agent's account (mirror node)                                                           |
| `v3_spread`                 | Revenue (M7 stretch goal) | Yes                                                                                      | V3 fills (reactor settlement transactions)                                                                      |
| `lari_rewards`              | Incentive                 | **No.** These are protocol emissions, not payments from counterparties                   | LARI airdrops to the agent's account                                                                            |
| `network_fees`              | Cost                      | —                                                                                        | Hedera transaction records                                                                                      |
| `treasury_verification_gas` | Cost                      | —                                                                                        | `PQTreasury.release` transaction records                                                                        |
| `inference`                 | Cost                      | —                                                                                        | x402 payments to inference sellers                                                                              |
| `data`                      | Cost                      | —                                                                                        | x402 payments to data sellers                                                                                   |
| `compute`                   | Cost                      | —                                                                                        | Workers Paid plan at $5/month, amortised per ledger interval, plus the estimated usage above the included quota |
| `venue_fees`                | Cost                      | —                                                                                        | SaucerSwap V2 mint fee ($0.05 per mint or increase)                                                             |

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

| Item                                       | Cost (2026-12-05)                                                                                                             | Source                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Cloudflare Workers Paid                    | $5/month, amortised into `compute`                                                                                            | Cloudflare pricing                      |
| HCS message                                | about $0.0008 per message chunk (1024 B or less)                                                                              | Hedera fee schedule                     |
| HCS topic creation                         | $0.01                                                                                                                         | Hedera fee schedule                     |
| `PQTreasury` release (Falcon verification) | 3.69M gas for verification. At 189 tinybar per gas, about 6.98 HBAR ($0.31). A whole transaction is estimated at 7.6–8.5 HBAR | DECISIONS D-18 (measured on Hedera EVM) |
| Inference, rung 2                          | 0.003 USDC per request (Rhizo)                                                                                                | Live 402 response                       |
| Paid data                                  | $0.004–0.005 per call (Vouch)                                                                                                 | Bazaar listing                          |
| SaucerSwap V2 mint or increase             | $0.05                                                                                                                         | `mintFee()` on-chain                    |

## 6. Capital

- **Mainnet cap.** A hard-coded mainnet capital cap is enforced in code. The value lives in the typed config.
- **Treasury.** Most capital is held in `PQTreasury`.
- **Operating account.** The agent's operating account holds a small working float. It is topped up by Falcon-authorized releases.
- **Sizing the float.** It is sized so that releases are infrequent relative to their cost (section 5).

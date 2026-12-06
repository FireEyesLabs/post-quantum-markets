# Demo video script (4:00)

One video covering the ENS, Hedera Smartest DeFi Agent and Hedera Most Profitable Agent tracks. Base URL `https://pqm-agent.jayden-3af.workers.dev` (written `BASE` below). Everything shown is on testnet.

## 0:00–0:15 Hook

**Show:** README on GitHub, the top section.

**Say:**

> AI agents now hold and move money. Every key behind them will one day be breakable by a quantum computer. We built an agent whose money and identity are controlled by post-quantum keys. And we tested it on real networks.

## 0:15–1:05 Smartest DeFi: the agent makes decisions (50 s)

1. **Show:** `BASE/status`. Point at `brain.mode`, `brain.directive` and position #562.
   > This is our market maker, live on Hedera testnet. Every five minutes its Brain reads Chainlink prices, news and the pool, and makes decisions about our HBAR/USDC liquidity on SaucerSwap.
2. **Show:** the decisions topic `0.0.11743478` on HashScan. Open **message 32** (`brain.decision`).
   > Here it saw volatility at 1.47% an hour and switched to volatile mode. Risk checked loss limits, the capital cap and survival tiers: all within limits. Its directive was a wider range at 60% size.
3. **Show:** **message 38** (`brain.review`). Point at `rationale` and `risk`.
   > Then it reviewed our existing position. It was 615 ticks each side; the Brain wanted 1,515. That's past its threshold, so it replaced the position. The inputs, rationale, Risk verdict and transactions are all in this one public entry.
4. **Show:** the withdrawal tx, then the new-position tx, on HashScan.
   > Withdraw. Reopen at exactly the Brain's range. For timing, we started that review cycle by hand. The decision and the trades were the agent's own.

## 1:05–1:45 Post-quantum treasury (40 s)

1. **Show:** `BASE/operator`. Point at the queued 5 HBAR top-up (`topup-mxbncsov`).
   > The agent can't drain its own reserve. When it runs low, it asks.
2. **Show:** the offline signer (`operator-signer.html`). Load the request, point at the decoded summary, and sign with the Falcon key file.
   > I sign offline, in a single-file page. It decodes every request and refuses anything outside policy. This is a Falcon-512 signature, a post-quantum scheme.
3. **Show:** upload the signature on `BASE/operator`, then open the release tx on HashScan.
   > PQTreasury verifies it on chain and releases the funds. Falcon verification costs 3.69 million gas: about 6.59 HBAR per release. A key change takes two days to recover, treasury settings take three days, and payouts are capped per day.

**On-screen text:** `Falcon verify: 3.69M gas · 6.59 HBAR per release · timelocks: 2 d recovery, 3 d settings, 1 d payout cap`

## 1:45–2:30 Most Profitable: it pays its own way (45 s)

1. **Show:** the ledger topic `0.0.11743477` on HashScan. Open a `mark` entry.
   > The agent pays its own way, and every cost and sale is on a public ledger. Each hour it marks its value and P&L, net of deposits. Every entry is hash-chained and signed with ML-DSA, another post-quantum scheme.
2. **Show:** decisions message 32 again, the `paid.gate` line.
   > It uses free data first. It buys a model's opinion only when that's worth the price. Here the gate said no: $0.0002 of value against a $0.0075 cost.
3. **Show:** ledger **message 48**, the x402 sale, then its tx.
   > It earns by selling its market signal to other agents over x402. This is a sale to an outside account, not ours. It's our one outside sale so far, and we say so.
4. **Show:** `BASE/signal`.
   > It adapts, too. In volatile markets it widens and shrinks. When money runs low it slows down, and at the floor it closes its position and stops.

## 2:30–3:25 ENS: find, verify and pay (55 s)

1. **Show:** `BASE/ens`, the fleet list.
   > Agents need names that other agents can find, verify and pay. Ours live on ENSv2 under pqmarkets.eth. Every name is owned by an account that only acts on a Falcon signature. The root belongs to my offline key, and each agent can edit only its own records.
2. **Show:** `BASE/ens?name=mm.pqmarkets.eth`.
   > Before paying, the client checks four things on chain. Is every level of the name post-quantum controlled? Are the records signed? Does the key match? Is it the key we pinned before? mm.pqmarkets.eth passes all four, so it's payable.
3. **Show:** `BASE/ens?name=pqrnarkets.eth`.
   > A lookalike, r-n instead of m, held by an ordinary key. Refused.
4. **Show:** `BASE/ens?name=pqmarkets-mm.eth`.
   > A smarter impostor. It moved into a post-quantum account and copied our records. It passes the first check, but the signature isn't its own. Refused.
5. **Show:** scroll to the migration form on `BASE/ens`.
   > And any ENS holder can move their own name into a post-quantum account. Their old key and their new Falcon key sign the same statement.

## 3:25–3:50 Findings (25 s)

**Show:** the README "Findings" section and its key-numbers table.

> Building this, we found three real problems. ZKNOX's ML-DSA keys never verify on chain: issue 41. The Hiero SDK breaks Hedera writes on Cloudflare Workers: issue 4856. And Sepolia now charges seven and a half times more to deploy code: 8.68 million gas for one account, against 1.2 million locally. All three are documented, with fixes.

**On-screen text:** `ZKNOX #41 · hiero-sdk-js #4856 · EIP-8037: 8.68M gas on Sepolia vs 1.2M locally · 187 TypeScript + 103 Foundry tests`

## 3:50–4:00 Close

**Show:** the README top, with the live demo links.

> Post-Quantum Markets: an agent that makes decisions, pays its own way, and can be found, verified and paid, all under post-quantum keys. Testnet today. Open source.

## Pre-recording checklist (open in this order)

1. README: https://github.com/FireEyesLabs/post-quantum-markets
2. Status: https://pqm-agent.jayden-3af.workers.dev/status
3. Decisions topic, scrolled to messages 32 and 38: https://hashscan.io/testnet/topic/0.0.11743478
4. Withdrawal tx: https://hashscan.io/testnet/transaction/0xd4fec0395f72c88f184252afc4332f32ff75082efd5488884930dcf2b57cd0b3
5. New-position tx: https://hashscan.io/testnet/transaction/0xceb9dd00d27684b2a7c4a9c64d073f2b456e2ba32061485dddc4745d32b27d69
6. Operator page, with the queued top-up `topup-mxbncsov` visible: https://pqm-agent.jayden-3af.workers.dev/operator
7. Offline signer, opened from disk: `tools/operator-signer/dist/operator-signer.html`, with your Falcon key file ready (don't show its contents)
8. HashScan, an empty tab for the release tx (its link appears on `/operator` after upload)
9. Ledger topic, scrolled to messages 48 and 49: https://hashscan.io/testnet/topic/0.0.11743477
10. Outside sale tx: https://hashscan.io/testnet/transaction/1796546096.399280104
11. Signal: https://pqm-agent.jayden-3af.workers.dev/signal
12. https://pqm-agent.jayden-3af.workers.dev/ens
13. https://pqm-agent.jayden-3af.workers.dev/ens?name=mm.pqmarkets.eth
14. https://pqm-agent.jayden-3af.workers.dev/ens?name=pqrnarkets.eth
15. https://pqm-agent.jayden-3af.workers.dev/ens?name=pqmarkets-mm.eth
16. README "Findings" section: https://github.com/FireEyesLabs/post-quantum-markets#findings

**Before you hit record:** load tabs 2, 12, 13, 14 and 15 once, so they're cached. Don't show `.dev.vars`, the key file's contents or any private notes. If the release takes more than a few seconds, keep talking over the decoded request and cut to the tx afterwards.

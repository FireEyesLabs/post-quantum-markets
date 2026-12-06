# ETHGlobal submission (draft answers)

Draft answers for the submission form. Everything described runs on testnet.

## Project name

Post-Quantum Markets

## Tagline

A self-funding market-making agent on Hedera whose treasury and names can only be controlled with post-quantum signatures.

## Short description

An autonomous liquidity provider on SaucerSwap V2 (Hedera testnet) that earns swap fees and sells its market signal to other agents over x402, pays for its own inputs, and logs every cost, sale and decision on public HCS topics. Its treasury releases funds only on the operator's offline Falcon-512 signature, verified on chain. Its agents are named on ENSv2 under `pqmarkets.eth`, and a client checks on chain that a name is controlled only by post-quantum keys before paying it.

## Long description

Quantum computers will eventually break the ECDSA signatures that protect today's wallets. An agent that holds money and acts for its owner needs ownership and authorization that survive that change. Post-Quantum Markets builds that at the application layer and puts it to work in a live agent.

**The agent.** A Cloudflare Worker runs a market loop every minute and a "Brain" every five minutes. The Brain reads free data (Chainlink HBAR/USD on Hedera, news feeds, the pool's own price), classifies the market (calm, volatile, news risk, pause), and buys a paid model's opinion over x402 only when a cost-benefit gate says it is worth its price. A Risk stage applies loss limits, a capital cap and survival tiers, then hands the range manager a directive for its HBAR/USDC position on SaucerSwap V2. After each run the Brain reviews the open position against the range it would choose and replaces it if the width or centre differs by more than a quarter of that width. As the agent's float shrinks it moves to cheaper survival tiers, and at the floor it withdraws, posts a final statement and stops.

**Earning and accounting.** The agent sells its signal (mode, volatility, news score, prices and the range it would quote) for 0.1 HBAR or 0.01 USDC per call over x402, settled on Hedera and discoverable through the x402 Bazaar and the HOL registry. Every cost and every sale goes on a public HCS ledger topic with its settling transaction, and every decision goes on a decisions topic with its inputs and reasons. Both topics are hash-chained and checkpointed with ML-DSA-44 signatures, so anyone can verify them from the mirror node. Purchases by the builders are labelled as tests and excluded from revenue.

**Post-quantum treasury.** `PQAuthorizer` verifies Falcon-512 signatures on chain (ZKNOX verifiers) on Hedera, Ethereum Sepolia and Unichain Sepolia. The agent's reserve sits in `PQTreasury`, which pays out only on a Falcon signature from the operator, within per-period caps. The operator signs offline in a single-file HTML tool that decodes every request and refuses anything outside policy. The first release went through on Hedera testnet.

**Quantum-safe agent names on ENSv2.** The fleet is `pqmarkets.eth` on Sepolia, with `scout`, `strategist`, `risk` and `mm` below it. Every name is owned by a `PQAccount`, a smart account that acts only on a Falcon-512 signature. The root belongs to the operator's account, and Enhanced Access Control lets each agent edit only its own records. The records follow the agent ENSIPs (ENSIP-25 registry link to ERC-8004, ENSIP-26 context and endpoints, ENSIP-28 operated accounts with signed consent) plus the payee and accepted assets, all signed with the name's Falcon key. Before paying, a client checks on chain that every level of the name is post-quantum controlled (`QuantumSafeCheck`), that the records' signature verifies, that the key record matches the authorizer, and that the key matches the one pinned on first use. The live demo pays `mm.pqmarkets.eth`, and refuses a lookalike (`pqrnarkets.eth`) and an impostor that copied the records into a post-quantum account (`pqmarkets-mm.eth`). `PQNameMigrator` lets anyone move an existing `.eth` name into a post-quantum account, with both keys' consent.

**Honest scope.** Everything is on testnet. Hedera and Ethereum still use classical signatures for transactions and consensus; this project protects who may move funds, who controls a name and which records are genuine. Counterparty revenue so far is small, and swap fees on the quiet testnet pool are negligible. The x402 signal has made five sales to two outside accounts, 0.05 USDC in total: one from `0.0.11741433` ([tx](https://hashscan.io/testnet/transaction/1796546096.399280104)) and four from `0.0.11759570` (txs [1](https://hashscan.io/testnet/transaction/1796547725.146909104), [2](https://hashscan.io/testnet/transaction/1796547987.347593104), [3](https://hashscan.io/testnet/transaction/1796548055.998353429), [4](https://hashscan.io/testnet/transaction/1796555870.810793104)). The team has confirmed neither account is its own. The first liquidity position was opened by rules alone; since the Brain was connected it has made one on-chain action: it judged that position too narrow for a volatile market and replaced it with a wider one. The Brain run was triggered manually from the admin route for timing; the decision and its execution were the agent's own.

## How it's built

- **Agent:** TypeScript on Cloudflare Workers with Durable Objects (market loop, Brain and ledger), Hono for HTTP, viem and the Hiero SDK for Hedera, and the official x402 packages (`@x402/fetch`, `@x402/hedera`, Bazaar extension) with the Blocky402 facilitator.
- **DeFi:** SaucerSwap V2 concentrated liquidity on Hedera testnet, with our own tick math and range manager.
- **Post-quantum cryptography:** Falcon-512 verified on chain with the ZKNOX Solidity verifiers; ML-DSA-44 checkpoints for the HCS ledgers; keys derived per agent from one seed. The operator signs offline, in a single-file HTML tool.
- **Contracts (Solidity, Foundry, 103 tests):** `PQAuthorizer`, `PQTreasury`, `PQAccount` and its factory, `QuantumSafeCheck`, `PQNameMigrator`. Verified on Sourcify where listed.
- **ENS:** ENSv2 on Sepolia (`UserRegistry`, `PermissionedResolver`, Universal Resolver), ERC-8004 identity registry, and our `@pqm/ens` client library.
- **Hedera standards:** HCS topics for the ledger and decisions, HCS-11 profile, HCS-14 universal agent ID, HOL registry listing.
- **Notable details:** ENSv2's `PermissionedResolver` answers only through the extended `resolve(name, data)`, and Sepolia now prices contract code at 1,530 gas per byte (EIP-8037). That makes a `PQAccount` cost about 8.7M gas there against 1.2M locally. Both are documented.

## Findings

- **ZKNOX ML-DSA keys never verify on chain:** [ZKNoxHQ/ETHDILITHIUM#41](https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41). The upstream JavaScript helper leaves out the NTT and the 2^13 shift in key expansion. We confirmed it fails closed and ship a correct expansion (FIPS 204 Algorithm 41) in `@pqm/pq`.
- **The Hiero JavaScript SDK breaks HCS writes on Cloudflare Workers:** [hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856). It uses `window.crypto`, so writes failed after reaching consensus. We fixed it with a one-line patch, pinned and tested.
- **EIP-8037 makes contract code 7.65× more expensive on Sepolia** (1,530 gas per byte, up from 200). A 5,666-byte `PQAccount` measured 8,682,464 gas on Sepolia against about 1.2M in Foundry, which still charges 200 per byte.

**Key numbers**

| What                                                    | Value                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Falcon-512 verification on chain                        | 3.69M gas                                                                 |
| One Falcon-authorised treasury release (Hedera testnet) | 3.78M gas, 6.59 HBAR fee                                                  |
| Signature sizes                                         | Falcon-512 656 B (666 padded), ML-DSA-44 2,420 B                          |
| Tests                                                   | 187 TypeScript, 103 Foundry                                               |
| Timelocks                                               | key recovery 2 days; treasury setting changes 3 days; payout period 1 day |

## Prize tracks

| Track                                             | Enter? | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hedera: Most Profitable Agent**                 | Yes    | The agent has its own account that earns (x402 sales, swap fees) and spends (gas, paid inputs). Every transaction is on an HCS ledger, test traffic is labelled, and revenue is reported net of deposits. Its x402 revenue so far is five sales to two outside accounts, confirmed not to be ours. The revenue is small, and we say so.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Hedera: Smartest DeFi Agent**                   | Yes    | Live data, a cost-benefit gate for paid inputs, market modes, Risk limits and survival tiers drive a concentrated-liquidity position. The decision trail is on HCS, and the agent is discoverable through the HOL registry and x402 Bazaar. The Brain reviewed a rules-made position, found it too narrow for the volatile regime, and the agent replaced it: [withdrawal](https://hashscan.io/testnet/transaction/0xd4fec0395f72c88f184252afc4332f32ff75082efd5488884930dcf2b57cd0b3), [new position](https://hashscan.io/testnet/transaction/0xceb9dd00d27684b2a7c4a9c64d073f2b456e2ba32061485dddc4745d32b27d69), with the full decision on the decisions topic. The Brain run was triggered manually from the admin route for timing; the decision and its execution were the agent's own. |
| **ENS: Best Integration of AI Agents with ENSv2** | Yes    | ENS carries identity, discovery and safe payment. It uses a fleet subtree, Enhanced Access Control delegation, ENSIP-25/26/28 records, signed payment preferences, and an on-chain check that the whole name is post-quantum controlled, with a live demo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Uniswap: Build with Uniswap**                   | No     | The v4 hook was cut for time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Links

- Repository: https://github.com/ItsBreaker/post-quantum-markets
- Live demo: https://pqm-agent.jayden-3af.workers.dev
- ENS pay-by-name checks: https://pqm-agent.jayden-3af.workers.dev/ens
- Agent status: https://pqm-agent.jayden-3af.workers.dev/status
- x402 signal: https://pqm-agent.jayden-3af.workers.dev/signal
- Ledger topic: https://hashscan.io/testnet/topic/0.0.11743477
- Decisions topic: https://hashscan.io/testnet/topic/0.0.11743478
- Agent account: https://hashscan.io/testnet/account/0.0.11743476
- Deployments: [DEPLOYMENTS.md](DEPLOYMENTS.md)
- Prize checklist: [PRIZE_CHECKLIST.md](PRIZE_CHECKLIST.md)

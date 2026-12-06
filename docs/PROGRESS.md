# Progress

One short report per milestone. Milestones are defined in `docs/BUILD_BRIEF.md` §9. Every decision referred to here is recorded in `docs/DECISIONS.md`.

All work runs on test networks only. Mainnet steps are documented in `docs/MAINNET.md` and are not carried out by this project.

## M0–M2 (summary)

- **M0, research.** Every assumption in the brief was tested against live services (D-01 to D-22).
- **M1, contracts.** `PQAuthorizer` and `PQTreasury`, with Falcon-512 and ML-DSA-44 verification on-chain. Deployed and verified on Sepolia and Unichain Sepolia (D-23 to D-33).
- **M2, Hedera.** Contracts deployed on Hedera testnet, operator keys registered, and the first Falcon-authorized treasury release sent. The Worker writes hash-chained HCS ledgers with ML-DSA checkpoints. Agent identity: an HCS-14 UAID and an HCS-11 profile (D-34 to D-38).

## M3 — Liquidity provision (testnet)

**Done.**

- **Range manager on SaucerSwap V2 (D-39).** The Worker runs it every 30 seconds on the testnet USDC/HBAR 0.15% pool.
  - The pure policy lives in `@pqm/strategy`. Its tick and liquidity maths are exact ports of Uniswap's, checked against Uniswap's published values and the live pool.
  - The range follows the inventory: centred with both tokens, an ask range with HBAR only, a bid range with USDC only.
  - Each step re-reads the chain, so a lost Durable Object or a missed result cannot cause a second mint.
- **Live on testnet.**
  - Position #551 (ask range, 5 HBAR) was opened by the ops tool running the same code. Outside flow bought about 1.37 HBAR from it, and it earned 0.0001 USDC in fees.
  - The Worker withdrew #551 on an operator halt, then opened #552, a centred range, from the WHBAR and USDC it got back.
  - Every step is on the HCS ledgers, and both ledgers verify as VALID:
    - `lp.open`, `lp.withdraw` and `lp.approve` on the decisions topic;
    - `lp_gas`, `venue_fee` and `lp_fees` on the ledger topic.
- **Costs measured.** A full rebalance costs about 1.65 HBAR of gas plus the $0.05 mint fee, about $0.13 in total. HTS operations through the EVM are expensive (an `approve` used about 727,000 gas), so the HBAR side is kept as WHBAR between positions, which saves an unwrap of about 1.2 HBAR per rebalance.
- **Treasury gas in HBAR.** `treasury_gas` cost entries now record the HBAR fee from the transaction's Hedera record, not only gas units.
- **Queued signing requests (D-41).** Pending requests take consecutive nonces, so several can be signed in one session. Stale ones are marked expired.
- **Operator alerts (D-40).** Telegram is removed. Alerts appear on the operator page with a summary of the loop, the float and the position.
- **V3 order-book client (D-42).**
  - Built against the mainnet API, with order types taken from the verified reactor source. Built orders are checked field by field before signing.
  - Signatures were proven by simulation against SaucerSwap's testnet reactor: accepted, and a corrupted signature refused.
  - No orders were placed; placing orders is disabled in code.
- **Tests and CI.** 103 TypeScript tests and 67 Foundry tests pass. CI is green.

**Not yet observed.** The policy's own rebalance trigger has not fired on testnet. An outside account trades the pool back to its reference price within about 25 seconds, and the pool holds only about 0.3 USDC, so a test push cannot hold the price far enough away for long enough (D-39). The trigger is unit-tested, and both halves of a rebalance ran live through the Worker. The long-running operation (M7) will watch for a natural rebalance, and its report will say whether one happened.

**Balances at the end of M3 (testnet).**

| Account                     | Balance                               |
| --------------------------- | ------------------------------------- |
| Agent `0.0.11743476`        | 10.93 HBAR, 2.26 WHBAR, position #552 |
| `PQTreasury` `0.0.11757441` | 5 HBAR                                |
| Deployer `0.0.11743404`     | 23.91 HBAR                            |

The agent's float is close to its 10 HBAR top-up threshold. The top-up request will wait for the operator's batched signing session (`docs/OPERATOR_TODO.md`). Meanwhile, a 3 HBAR gas floor keeps the agent from opening positions it could not afford to withdraw.

## M4 — Brain and data (testnet)

**Done.**

- **Free data first (`@pqm/data`).** The Brain reads Chainlink HBAR/USD and USDC/USD on Hedera through the mirror node, Decrypt and Cointelegraph headlines (titles and links only), and the pool's own price, sampled once a minute for realised volatility. A failing source is noted and the others are used.
- **Decision logic (`@pqm/strategy`, all pure and unit-tested).**
  - the cost-benefit gate;
  - market modes with an ambiguity score, and the limits on a model's opinion;
  - Risk: loss limits net of deposits, data age, the capital cap, one-sided inventory and position size;
  - adaptive survival tiers;
  - the news score and realised volatility;
  - the signal payload.
- **The Brain in the Worker (D-43).** It runs every five minutes, and less often at lower survival tiers.
  - It sends the range manager a directive: width, staleness distance, a centre offset against inventory imbalance, size, whether to open, and whether to close. A directive older than 15 minutes stops new positions.
  - A paid model is asked only past the gate and within a daily budget. The model has no tools.
  - At the survival floor the agent withdraws, posts a final statement, seals both ledgers and stops.
- **Accountability on HCS.**
  - `brain.decision` entries on the decisions topic carry the features, the gate's numbers, the model's opinion and the Risk reasons.
  - Hourly `mark` entries on the ledger topic carry the valuation and P&L net of deposits.
  - Every paid input is an `x402_inference` cost entry and every sale an `x402_sales` revenue entry, each with its settling transaction.
- **The x402 signal endpoint (D-45, `docs/SIGNAL.md`).** `GET /signal/HBAR-USDC` costs 0.01 USDC or 0.1 HBAR, paid to the agent and settled by Blocky402. Errors are answered before payment. Sales from builder accounts are labelled as tests.
- **Live on testnet (2026-12-06).**
  - The gate skips paid inputs on the quiet testnet market: expected value $0.0007 against a $0.0075 threshold. ECONOMICS §8 shows why: a paid opinion pays off only at about $1,250 of inventory.
  - To prove the path, the operator forced one labelled purchase. The Worker paid Rhizo 0.063 HBAR from the agent's account and got a valid opinion back.
  - The deployer bought one signal for 0.1 HBAR. It is on the ledger as a test sale.
- **Capital cap as a secret (D-47).** Without it, no new positions are opened.
- **Tests and CI.** 156 TypeScript tests and 67 Foundry tests pass.

**Waiting for the operator.** The Worker's hostname (`OPERATOR_TODO.md` §3). Until it changes, Bazaar discovery is off, the registry profile does not name the endpoint, and the Discord post (drafted) cannot go out (D-46).

**Balances at the end of M4 (testnet).**

| Account                     | Balance                               |
| --------------------------- | ------------------------------------- |
| Agent `0.0.11743476`        | 10.84 HBAR, 2.26 WHBAR, position #552 |
| `PQTreasury` `0.0.11757441` | 5 HBAR                                |
| Deployer `0.0.11743404`     | 23.81 HBAR, 0.43 USDC                 |

## M5 — Quantum-safe agent names (ENSv2, Sepolia)

**Done, apart from one operator signing session.**

- **Names (D-48, D-49, `docs/ENS.md`).** `pqmarkets.eth` is registered on ENSv2 on Sepolia for one year. `scout`, `strategist`, `risk` and `mm` each have a `PQAccount`, their own resolver and an ERC-8004 identity entry (11983–11986).
- **Custody.** `pqmarkets.eth` belongs to the operator's `PQAccount`, controlled by the operator's offline Falcon key. It was registered straight to that account's deterministic address. The agents' seed-derived keys can only edit their own records. A first run that would have given the root to a seed-derived key was stopped before it did; those contracts are listed as retired and hold no power.
- **Records.** ENSIP-25 (identity registry link), ENSIP-26 (context and endpoints, including the x402 signal), ENSIP-28 (the agent's Hedera account, with signed consent), the payee and accepted assets, and a Falcon-512 signature over them that anyone can check with one `eth_call`.
- **Contracts.** `QuantumSafeCheck` checks that every level of a name is held by post-quantum accounts. `PQNameMigrator` moves any `.eth` name into a `PQAccount` with both the old and the new key's consent. 103 Foundry tests pass.
- **Pay by name (`@pqm/ens`, `pay-by-name.ts`, the `/ens` page).** A client refuses to pay unless the name is quantum-safe, its records are signed, its key record matches the authorizer, and its key matches the one pinned on first use.
  - `pqrnarkets.eth` (lookalike) is refused: it is not quantum-safe.
  - `pqmarkets-mm.eth` (an impostor moved into a `PQAccount`) is quantum-safe but refused: its copied signature does not verify.
  - `mm.pqmarkets.eth` resolves only after the operator signs (below).
- **The operator's tool** reviews Sepolia requests too. It decodes every call of an account batch and refuses anything except linking the fleet registry and registering a known agent's name to its known account and resolver, with no roles.
- **Hostname (D-46).** `agent.publicUrl` is the single source for every endpoint record, the x402 endpoint, the HOL profile (updated, profile topic `0.0.11759265`), README links and the demo link. A test fails if a document names another `workers.dev` host. Bazaar discovery is on.
- **Seed backup.** `AGENT_PQ_SEED` is a Worker secret. Recovery is in SECURITY.md.
- **Gas (D-50).** A `PQAccount` costs about 8.7M gas on Sepolia against 1.2M in Foundry, because Sepolia prices code at 1,530 gas per byte (EIP-8037). The whole ENS deployment cost about 0.0002 Sepolia ETH.
- **Fixed during the run.** `PermissionedResolver` answers only through `resolve(name, data)`. The deployment script read records with `text()` and quietly got nothing back, so reruns rewrote every record. It now reads through `resolve`.

**Waiting for the operator.** Two queued Sepolia requests (`OPERATOR_TODO.md` §2): register the operator's existing keys with `PQAuthorizer` on Sepolia, and one batch that links the fleet registry and registers the four agent names. After signing, `ens-fleet.ts` relays them and `mm.pqmarkets.eth` passes every check.

**Update, 2026-12-06 (final stretch).** The operator signed both requests and they were relayed. `mm.pqmarkets.eth` passes every pay-by-name check and was paid 0.01 HBAR by name; the lookalike and the impostor are refused. Scope is frozen for submission: M6 (Uniswap v4 hook) is cut (D-51), and M7/M8 are replaced by the submission documents ([SUBMISSION.md](SUBMISSION.md), [VIDEO_SCRIPT.md](VIDEO_SCRIPT.md), [PRIZE_CHECKLIST.md](PRIZE_CHECKLIST.md)).

**Brain review (D-52).** After each Brain run the agent reviews its open position against the range the Brain would choose. On 2026-12-06 the Brain found position #552 too narrow for the volatile regime and the agent replaced it with #562: the first on-chain action decided by the Brain. That Brain run was triggered manually from the admin route for timing; the decision and its execution were the agent's own.

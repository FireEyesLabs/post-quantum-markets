# Post-Quantum Markets — Build Brief

> Post-Quantum Markets (short name **pqm**) is a self-funding market-making agent on Hedera. Its ownership and authorization are secured with post-quantum signatures. It also includes a quantum-safe agent identity on ENS and a post-quantum liquidity lock for Uniswap v4.
>
> This brief is the design specification the project was built from. It is kept in the repository so reviewers can compare the intended design with the implementation.

**Revision 2 (2026-12-05).** This revision follows the M0 verification sweep. Every change from revision 1 is traced in `docs/DECISIONS.md` (entries D-01 to D-22).

## 1. Overview

AI agents are starting to hold and move real money. Every one of them, and every name and liquidity position they rely on, is secured by elliptic-curve keys. A cryptographically relevant quantum computer could break those keys. Post-Quantum Markets demonstrates an agent that pays its own way while securing ownership and authorization with post-quantum signatures.

| Component | Chain | Purpose |
|---|---|---|
| Market agent | Hedera | Earns swap fees as an active liquidity provider on SaucerSwap V2. Buys inference and data only when it's worth it. Publishes a signed ledger and decision log on HCS |
| PQ treasury | Hedera (EVM) | Holds most of the agent's capital. Releases funds to the agent's operating account only with a Falcon signature verified by `PQAuthorizer` |
| Quantum-safe names | Ethereum (Sepolia) | ENSv2 names owned by post-quantum smart accounts. Agents verify each other's records before paying |
| QuantumLock hook | Unichain (Sepolia) | Uniswap v4 hook: removing liquidity requires a Falcon signature tied to the position |
| PQ authorizer | All EVM targets | One shared contract that verifies post-quantum signatures, used by everything above |

**Scope of the security claims.** The underlying networks still use ECDSA, Ed25519 or BLS for transactions and consensus. Post-Quantum Markets protects *ownership and authorization* at the application layer, not consensus. The agent's small operating account is still controlled by a classical Hedera key. Every README must say this plainly.

## 2. Engineering principles

These apply to every line of code and every document.

1. **Minimal external dependencies.** Read data directly from chains and contracts wherever possible. Only call an external service when there is no on-chain or self-computed alternative. List every external service with its justification in `docs/EXTERNAL_SERVICES.md`.
2. **Free first, paid when worth it.** The agent uses free, open data before paying for anything (see §5.3). Each paid purchase must be justified by an expected benefit greater than its cost, and the reason is logged.
3. **Verify, don't assume.** Confirm current behaviour from official docs or source and test it before building on it. If reality differs from this brief, record the decision in `docs/DECISIONS.md` and choose the closest alternative. Never simulate a capability that does not work.
4. **No hard-coded demo values.** Everything shown in the demo comes from live chain state.
5. **No secrets in the repository.** Keys live in Cloudflare Worker secrets or a git-ignored `.dev.vars`. CI includes secret scanning.
6. **Testnet first.** Mainnet deployment happens only at milestone M7, with a hard-coded capital cap enforced in code.
7. **Production-quality open source.** The repository is public and will be read by judges and other developers. See §8.

## 3. Prize tracks: acceptance criteria

`docs/PRIZE_CHECKLIST.md` tracks each item with a link to its proof: a transaction, contract, or file and line.

### Hedera: Most Profitable Agent and Smartest DeFi Agent
Required:
- [ ] The agent has its own Hedera account that both earns and spends. It has received at least one payment for work done and paid for at least one input.
- [ ] All revenue comes from counterparties other than the builder. Test traffic is labelled as test and excluded from reported revenue. **Counterparty revenue means swap fees and x402 sales only.** LARI incentive rewards are reported separately (§5.5).
- [ ] A revenue and cost ledger covers the demo period, and every transaction can be viewed on HashScan.
- [ ] The AI decides on and executes at least one DeFi action.
- [ ] The README covers setup, architecture, the economic model and how the agent decides.
- [ ] Demo videos of 5 minutes or less (§9).

Extra points (target all):
- [ ] Mainnet with real revenue
- [ ] Earning from other teams' agents
- [ ] Ledger on HCS
- [ ] Decision audit trail on HCS
- [ ] Discoverable through a directory: the HOL registry and the x402 Bazaar. UCP has no Hedera directory (DECISIONS D-10).
- [ ] On-chain identity via HCS-14, which works on mainnet. ERC-8004 is used on testnet only as an addition (D-21).
- [ ] Reacts to live data
- [ ] Guardrails
- [ ] Multiple coordinating agents
- [ ] Pays for its own data via x402

### ENS: Best Integration of AI Agents with ENSv2
- [ ] ENS is essential to identity, discoverability and safe payment, not cosmetic.
- [ ] Names are registered and resolve on Sepolia (mainnet optional, at M7).
- [ ] A functional live demo URL with no hard-coded values.
- [ ] Uses all of the following:
  - the fleet as a subtree
  - Enhanced Access Control delegation
  - endpoint records (ENSIP-26)
  - an on-chain registry link (ENSIP-25)
  - operated accounts with signed consent (ENSIP-28)
  - preferred payment assets and chains

### Uniswap: Build with Uniswap
- [ ] v4 hook deployed and working on Unichain Sepolia (chain 1301).
- [ ] `FEEDBACK.md` in the repository root with genuine developer feedback.
- [ ] README links the exact contracts and line numbers of the integration.
- [ ] The Uniswap developer feedback form is submitted by the maintainer.

## 4. Repository layout

```
post-quantum-markets/
  apps/
    agent/          # Cloudflare Worker + Durable Objects: market loop, brain, x402 server
    dashboard/      # Vite + React, served as Worker static assets (live demo)
  packages/
    pq/             # @pqm/pq: post-quantum signing, verification and canonical encoding
    hedera/         # @pqm/hedera: HCS, HTS, mirror node, SaucerSwap clients
    data/           # @pqm/data: data sources, free-first resolver, cost-benefit gate
    shared/         # @pqm/shared: types, config schema, ledger schema
  contracts/        # Foundry
    src/PQAuthorizer.sol
    src/PQTreasury.sol
    src/PQAccount.sol
    src/ens/PQNameMigrator.sol
    src/ens/QuantumSafeCheck.sol
    src/uniswap/QuantumLockHook.sol
    lib/            # pinned dependencies, including the ZKNOX verifiers
    test/  script/
  docs/
    ARCHITECTURE.md  ECONOMICS.md  DECISIONS.md
    EXTERNAL_SERVICES.md  PRIZE_CHECKLIST.md  BUILD_BRIEF.md
  .github/workflows/  # CI: lint, typecheck, test, forge test, secret scan
  FEEDBACK.md  README.md  LICENSE  CONTRIBUTING.md  SECURITY.md
```

## 5. Hedera market agent

### 5.1 Runtime
The tooling below was verified at M0 (D-01, D-02, D-19).

**Cloudflare plan.** Runs on the **Cloudflare Workers Paid** plan, because the Free plan's 10 ms CPU limit is too low. The $5/month fee is recorded in the ledger as an amortised compute cost.

**Hedera tooling**
- **`@hiero-ledger/sdk`**, browser build, using gRPC-web over `fetch`. Used for HCS and Hedera transactions.
- **Mirror node REST.** Used for balances, history, HCS reads and read-only contract calls (`/contracts/call`).
- **`viem`** for EVM transactions, through Hashio as the primary JSON-RPC endpoint, with automatic failover to a free-tier provider (thirdweb public RPC).
- **HCS submission and mirror node reads never depend on the JSON-RPC relay.**
- **Hedera Agent Kit v4** (`@hashgraph/hedera-agent-kit`) is the Brain's tool layer. Risk limits are installed as an Agent Kit policy.

**Durable Objects**
- **`MarketMakerDO`:** a Durable Object with an alarm loop of about 5–10 s (tunable). Deterministic logic only, with no model calls.
- **`BrainDO`,** or a cron trigger every 5–15 minutes: the decision layer.

**Resource limits.** Cap alarm frequency and outbound requests. Record the estimated compute cost in the ledger. Generate keys offline, never inside a Worker.

### 5.2 Venue
**Primary venue: SaucerSwap V2** (concentrated liquidity), pool **USDC/HBAR at 0.15%** (D-03).
- The agent actively manages a range: it sets the width, recentres and withdraws.
- It reads pool state directly on-chain (`slot0`, `liquidity`) through the mirror node.
- It is built and tested on testnet first.
- Budget the $0.05 SaucerSwap fee on every mint or increase.

**Stretch goal (M7, mainnet only): SaucerSwap V3 order book.** Post maker-only quotes on HBAR/USDC, using the V2 pool price as fair value.
- The V3 testnet API is unavailable.
- Maker fees are currently 0; there are no rebates.
- `docs/ECONOMICS.md` records the current spread and volume as the opportunity.

**Custody**
- Most capital sits in `PQTreasury` (§6.3).
- The agent's own account holds only small working capital and its V2 position NFT.
- While a range is open, its liquidity sits in the SaucerSwap pool.
- The project adds no other custody contract.

### 5.3 Data and inference: free-first resolver
All inputs go through one resolver in `packages/data`. It tries sources in this order:

1. **Self-derived and on-chain (free):**
   - SaucerSwap pool state
   - the agent's own fills and position
   - realised volatility computed from on-chain swaps
   - Hedera mirror node data, including the network exchange rate
2. **Public open data (free):**
   - Chainlink Data Feeds on Hedera (HBAR/USD, USDC/USD), read with `eth_call`
   - headline-only RSS from Decrypt and Cointelegraph
   - Each source must be free to use and permitted by its terms. The Block's RSS is excluded by its terms (D-09).
3. **Paid via x402 (last resort):** used only when free sources are missing, stale or insufficient **and** the cost-benefit gate approves.
   - Sellers that settle on Hedera: Rhizo for inference, Vouch for data.
   - Settlement goes through the Blocky402 facilitator (D-07, D-08).

**Cost-benefit gate.** A paid purchase is approved only if its expected value is greater than its price plus a safety margin. Expected value is estimated from:
- the current inventory at risk
- the fee income at stake
- the volatility regime
- how stale or incomplete the free data is

Every decision to buy or skip is written to the HCS `decisions` topic with its reasoning.

**Inference escalation ladder:**
1. Deterministic rules (free).
2. A small, inexpensive model, called only when the market mode is ambiguous. Example: a Rhizo small model at 0.003 USDC per request.
3. A stronger model, called only for high-impact events such as a news shock or a large inventory imbalance. Rhizo offers these on mainnet only.

If no paid seller is reachable, the ladder falls back to rule 1 and logs that.

The agent pays for inference from its own Hedera account. Services billed to the operator, such as platform-billed inference, do not count as agent-paid.

The demo period must include at least one genuine paid purchase that the gate approved, so the bounty's "pays for its own inputs" requirement is met honestly. Make it early in the demo period.

### 5.4 Agents
- **Scout:** runs the free-first resolver and requests paid data through the gate.
- **Strategist:** picks a mode (`calm`, `volatile`, `news_risk`, `pause`). It then sets the range width, recentring threshold, size and inventory skew, with a short written rationale.
- **Risk:** deterministic limits with a veto:
  - maximum inventory
  - maximum hourly and daily loss
  - maximum position size
  - stale-data detection
  - the mainnet capital cap

  Risk is also installed as a Hedera Agent Kit policy, so LLM tool calls cannot get around it.
- **Adaptive survival:** as the balance falls, the agent widens ranges, reduces size, moves down the inference ladder and runs the Brain less often. Below a floor, it withdraws liquidity, posts a final signed statement to HCS and stops.
- **Guardrails:**
  - Spending limits are enforced by Risk in code. Hedera has no public agent spending-limit API (D-04).
  - Capital above the working float can only leave `PQTreasury` with an operator Falcon signature verified by `PQAuthorizer` (§6.3).
  - The operator is notified on Telegram when an approval is needed.

### 5.5 Revenue
Each revenue type is recorded under its own ledger category:

1. **Swap fees** earned by the V2 position from external traders. This is **counterparty revenue**.
2. **x402 signal sales.** A paid x402 signal endpoint (`/signal/:pair`) returns the current mode, volatility estimate and suggested range or spread. It is priced at cost plus a margin. Sales to parties other than the builder are **counterparty revenue**. The endpoint is listed in the HOL registry, the x402 Bazaar and the ENS records.
3. **LARI incentive rewards** (SAUCE and HBAR, airdropped per epoch). These are **incentives, not counterparty revenue**. They are tracked as a separate category in the ledger and in `docs/ECONOMICS.md`.
4. **Stretch goal (M7): V3 maker spread capture.** Counterparty revenue if achieved.

### 5.6 Ledger and identity
**HCS message format (D-06).** Each entry is one message of at most 1024 bytes. It carries `prevHash`, which links it to the previous entry on the same topic. Every N entries or minutes, the agent posts a checkpoint: the chain head hash, signed with ML-DSA-44.

**HCS `ledger` topic:**
- every fill and fee, by category:
  - swap fees
  - x402 sales
  - LARI rewards
  - network fees
  - `PQTreasury` verification gas
  - inference cost
  - data cost
  - compute cost, including the amortised Workers plan
- a mark-to-market P&L snapshot every N minutes

**HCS `decisions` topic:**
- inputs and data sources used (free or paid)
- buy-or-skip verdicts with reasoning
- the mode and its rationale
- the Risk verdict and the resulting action

**Identity (D-21):**
- an **HCS-14** universal agent ID, with an HCS-11 profile on the agent's Hedera mainnet account
- a listing in the **HOL registry** (`hashgraph-online`)
- ERC-8004 on Hedera testnet as an addition only, since it is not deployed on Hedera mainnet
- Registration runs from a one-off Node script and does not need to run in the Worker.

**Verifiable P&L:** the dashboard rebuilds profit and loss from HCS and the mirror node, so anyone can check it without relying on the project's own systems.

## 6. Post-quantum core

### 6.1 Off-chain (`packages/pq`, `@pqm/pq`)
- **Schemes:**
  - ML-DSA-44 for HCS checkpoints.
  - Falcon-512 for anything verified on-chain.
  - **ML-DSA-44 as the backup and recovery key**, verified on-chain (D-13).
  - An SLH-DSA key is generated and kept offline as a future, hash-based recovery option. It is not verifiable on-chain today.
- **Library:** `@noble/post-quantum` (D-11). It is pure TypeScript and is tested in `workerd`.
  - Falcon is Round 3, not FN-DSA (FIPS 206 is not final). Keys will need re-issuing once FIPS 206 is published.
- **Canonical encoding:** a domain tag, chain ID, verifying contract address, consumer contract address, subject, nonce and action hash. Shared test vectors, generated by `@pqm/pq` and consumed by Foundry tests, prove that the off-chain and on-chain encodings match.

### 6.2 On-chain (`PQAuthorizer.sol`)
- **Keys:** for each subject, it registers a Falcon-512 public key (primary) and the hash of an ML-DSA-44 public key (backup).
- **`authorize(subjectId, actionHash, nonce, sig)`:** verifies the signature and consumes the nonce.
  - The signed digest binds the chain, the authorizer and the calling consumer contract. This makes it replay-safe across chains and across consumers, and stops a third party from burning a nonce.
- **Rotation and recovery:**
  - Rotation requires a signature from the current key.
  - Recovery requires the ML-DSA-44 backup plus a timelock. The current key can cancel a pending recovery.
  - There is **no ECDSA fallback**.
- **Verifiers (D-12):**
  - Primary: ZKNOX `ZKNOX_falcon`, the NIST Falcon-512 verifier, pinned to a specific commit. It costs about 3.69M gas, measured identically on Ethereum and on Hedera's EVM.
  - Backup: ZKNOX `ZKNOX_dilithium` (ML-DSA-44).
  - Both are unaudited research code. `SECURITY.md` says so.
- **Trust assumption:** the primary and backup keys are both lattice-based. The backup protects against key loss or compromise, not against a break in lattice cryptography. `SECURITY.md` says so.

### 6.3 `PQTreasury.sol` (Hedera EVM)
A vault that holds most of the agent's capital, in HBAR and HTS tokens.

- **Release rule:** `release(asset, amount, nonce, sig)` sends funds **only to the agent's registered operating account**. It requires an operator Falcon signature verified through `PQAuthorizer`.
- **Destination is fixed:** changing the operating account is itself a Falcon-authorized action, and is delayed (below).
- **Payout cap (D-30):** each asset has a cap per period that the contract enforces even with a valid signature. Lowering a cap is immediate; raising one is delayed by `CHANGE_DELAY`.
- **Operating-account timelock (D-32):** a change of operating account takes effect only after `CHANGE_DELAY`, and can be cancelled until then.
- **Recovery pause (D-32):** while a recovery with the backup key is pending, all payouts are refused.
- **Operator key custody (D-31):** the Falcon key that signs treasury actions belongs to the operator and stays offline. It is never available to the agent Worker. The agent sends release requests, and the operator signs them in an offline signing tool. See `SECURITY.md`.
- **Deposits:** anyone can deposit.
- **No owner key:** there is no ECDSA owner and no admin bypass.
- **Cost:** about 7 HBAR of gas per release at 189 tinybar per gas (D-18). Releases are therefore infrequent top-ups, sized to the working float.

## 7. ENS and Uniswap integrations

### 7.1 Quantum-safe agent names (ENSv2, Sepolia)
ENSv2 is live on Sepolia (D-14).

**`PQAccount.sol`**
- A smart account that executes calls only after `PQAuthorizer` approves. Anyone can relay the transaction.
- It implements ERC-1155 receiving, because ENSv2 names are ERC-1155 tokens.
- It implements ERC-1271.
- It owns the fleet's root name.

**Fleet subnames:** `scout`, `strategist`, `risk` and `mm`.
- Each is owned by its own `PQAccount`.
- Each has **its own resolver instance**, so an agent can edit only its own records. The deployed `PermissionedResolver` grants roles per setter, not per name.

**Records per agent:**
- its endpoints: `agent-endpoint[mcp|a2a|web]` (ENSIP-26) and x402
- its Hedera account
- preferred payment assets and chains
- its HCS topic IDs
- its registry entry (ENSIP-25)
- its post-quantum public key or key hash
- operated accounts with signed consent (ENSIP-28)
- a live `status` record

**`QuantumSafeCheck.sol` (D-15):** `isQuantumSafe(node)` returns true only if both conditions hold for every name from `node` up to the **fleet's own name**:
- the owner is a `PQAccount`
- every account holding a role that can change ownership, resolver or records is a `PQAccount`

The root and `.eth` are controlled by ENS governance and are outside the check. The README states this.

**`PQNameMigrator.sol`, plus a dashboard page:** any ENS holder can move a name into a `PQAccount`, using a statement bound to both the old key and the new post-quantum key.

**Pay-by-name client:**
- resolves the name and checks `isQuantumSafe`
- verifies the post-quantum signatures on the records
- pins the post-quantum key the first time it sees one (trust on first use)
- refuses payment if any check fails

The demo includes a rejected lookalike address and a rejected tampered record.

### 7.2 QuantumLock hook (Uniswap v4, Unichain Sepolia)
**Position identity (D-16).** When liquidity changes go through `PositionManager`, the hook's `sender` is the `PositionManager`. A position is therefore identified by `(sender, tickLower, tickUpper, salt = tokenId)`.

**Hook functions**
- **`afterAddLiquidity`:** binds the position to a Falcon public key supplied in `hookData`.
- **`beforeRemoveLiquidity`:** requires a Falcon signature, verified by `PQAuthorizer`, over the position ID, liquidity delta and nonce.
  - Authority is tied to the post-quantum key, not to whoever holds the wallet or the position NFT.
- **Recovery:** the ML-DSA-44 backup plus a timelock.

**Deployment.** The hook address is mined so its permission flags are correct (low bits `0x600`). HookMiner is vendored into the repository.

**Tests:**
- a compromised ECDSA key cannot withdraw
- a valid post-quantum signature can
- replay fails
- the recovery timelock is enforced
- fuzzing

**`FEEDBACK.md`:** genuine feedback, written while building.

## 8. Code and documentation standards

### Code
- **TypeScript:**
  - strict mode, with ESLint and Prettier
  - no `any` without a comment explaining why
  - small modules with clear names
  - typed errors, never swallowed
- **Solidity:**
  - NatSpec on every external function
  - custom errors
  - checks-effects-interactions
  - events for every state change
  - no unused code
  - Slither runs clean, or each finding is explained
- **Tests:**
  - unit tests for the pricing, gate and risk logic
  - Foundry unit, fuzz and invariant tests for the contracts
  - one end-to-end testnet script
- **CI:** a GitHub Actions workflow runs lint, typecheck, tests, `forge test` and secret scanning on every push.
- **No leftovers:** the final submission has no dead code, commented-out blocks or unexplained TODOs. Open questions go in `docs/DECISIONS.md` or GitHub issues.
- **Commits:** small, descriptive commits (conventional commit style), so the history clearly shows the work done during the event.
- **Configuration:** all network addresses, limits and prices live in one typed config, validated at startup.

### Documentation
- **Tone:** clear, neutral and professional. Short sentences, no marketing filler, no exaggerated claims. Every security claim states its scope.
- **README:**
  - what it is and why it matters
  - a live demo link
  - an architecture diagram (Mermaid)
  - quick start (testnet)
  - deployed contract addresses, with explorer links
  - the economic model, summarised and linked to ECONOMICS.md
  - how the agent decides, summarised and linked to DECISIONS.md
  - security scope and limitations
  - a prize-track index pointing to the exact files and lines for each track
  - licence
- **Supporting files:**
  - `SECURITY.md`: how to report vulnerabilities (via GitHub private vulnerability reporting), the threat model and known limitations
  - `CONTRIBUTING.md`
  - an MIT `LICENSE`
- **Personal information:** documentation contains no personal details about the maintainer beyond what they choose to include in a credits section.

## 9. Demo assets
- **Live dashboard pages:**
  - live P&L, rebuilt from HCS, with swap fees, x402 sales and LARI rewards shown separately
  - the decision feed, showing each free-or-paid data choice
  - the fleet with quantum-safe badges
  - name migration
  - QuantumLock positions
  - `PQTreasury` balance and releases
- **Video A, Most Profitable:**
  - the books
  - revenue from external counterparties, shown on HashScan
  - free-first data use, then one gated paid purchase
  - adaptive behaviour as the balance falls
- **Video B, Smartest DeFi:** one decision end to end:
  - data arrives
  - the Strategist reasons
  - Risk checks it
  - the range moves
  - the entry appears on HCS
- **Video C, ENS and Uniswap:**
  - pay-by-name rejecting a poisoned address
  - migrating a name into a post-quantum account
  - QuantumLock blocking a compromised-key withdrawal and allowing the post-quantum-signed one
- **Scripts:** each video gets a timestamped script in `docs/`.

## 10. Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Verification sweep | Done. DECISIONS.md and EXTERNAL_SERVICES.md cover every VERIFY item. |
| M1 | Post-quantum core | `@pqm/pq` (Falcon-512, ML-DSA-44, SLH-DSA, canonical encoding, ZKNOX encoding) and `PQAuthorizer` + `PQTreasury` with the pinned ZKNOX verifiers. Shared test vectors, Foundry unit/fuzz tests and gas benchmarks. CI running. |
| M2 | Agent skeleton | Worker and Durable Objects deployed. Agent account created. HCS topics live with hash-chained entries and signed checkpoints. `PQTreasury` deployed on Hedera testnet with one authorized release. HCS-14 identity registered. |
| M3 | Liquidity provision (testnet) | V2 range placed, rebalanced and withdrawn on testnet. Fees and costs recorded in the ledger. V3 order client built against the mainnet API, with signing tested and no live orders. |
| M4 | Brain and data | Free-first resolver, cost-benefit gate, inference ladder, signal endpoint, Risk and adaptive survival. |
| M5 | ENS | Fleet on Sepolia, records, pay-by-name, migrator. |
| M6 | Uniswap | QuantumLock on Unichain Sepolia, tests, FEEDBACK.md. |
| M7 | Mainnet | Agent live on Hedera mainnet under the capital cap, with the ledger running for as long as possible. Stretch goal: V3 maker-only quotes. |
| M8 | Hardening | Security review, documentation, checklist complete, video scripts. |

**Priority if time is short:** a longer mainnet run (M7) matters more than the Uniswap hook (M6).

# Decisions

This file records each point where the build brief (`docs/BUILD_BRIEF.md`) was checked against current documentation, source code or live systems, what was found, and what the project does as a result.

Status values:

- **Confirmed**: the brief's assumption holds and was tested.
- **Accepted**: the brief's assumption did not hold. The alternative was approved by the maintainer on 2026-12-05 and is reflected in brief revision 2.
- **Open**: a decision the maintainer still has to make.

All checks were made on 2026-12-05 (milestone M0). "Tested" means the check was run, not only read in documentation. Local tests ran `wrangler` 4.171.0 (local `workerd`) and Foundry 1.9.0.

---

## Summary

| #    | Topic                                                    | Status                  | One-line result                                                                                                                                                                        |
| ---- | -------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-01 | Hedera tooling in Cloudflare Workers                     | Confirmed               | Hiero SDK (gRPC-web), Agent Kit v4, viem and the mirror node all run in `workerd`                                                                                                      |
| D-02 | Workers plan                                             | Accepted                | The Free plan's 10 ms CPU limit is too low, so the Workers Paid plan is needed                                                                                                         |
| D-03 | Trading venue                                            | Accepted                | The SaucerSwap V3 order book is real but mainnet-only, has no maker rebates and has thin flow. The proposal is a V2 range manager as the main earner, with V3 maker quotes added at M7 |
| D-04 | Agent spending limits                                    | Accepted                | There is no public "agent account spending limit" API, so limits are enforced in code and the claims are scoped to match                                                               |
| D-05 | Guardrail enforcement with `PQAuthorizer` on Hedera      | Accepted                | Funds held in a plain Hedera account cannot be gated by a contract. Enforcement happens in the agent, with the approval recorded on-chain                                              |
| D-06 | HCS message size and signing                             | Accepted                | Messages are limited to 1024 B. An ML-DSA-44 signature alone is 2420 B, so signing moves to hash-chained entries with signed checkpoints                                               |
| D-07 | x402 on Hedera                                           | Confirmed               | `@x402/hedera` v2 and Blocky402 work on testnet and mainnet. The server runs in `workerd` with lazy initialisation                                                                     |
| D-08 | Paid inference and data on Hedera                        | Confirmed, with risk    | Rhizo (LLM) and Vouch (data) accept Hedera payment. Both are young third-party services                                                                                                |
| D-09 | Free data sources                                        | Accepted                | "Uniswap prices via RPC" does not apply on Hedera, so Chainlink on Hedera and the SaucerSwap pools are used instead                                                                    |
| D-10 | Agent identity                                           | Superseded by D-21      | Use ERC-8004 on Hedera testnet plus HCS-14/HOL. The HOL broker has no Hedera ERC-8004 registry. UCP has no Hedera directory                                                            |
| D-11 | Post-quantum libraries (off-chain)                       | Confirmed               | `@noble/post-quantum` 0.7.1 provides ML-DSA, Falcon-512 and SLH-DSA, all tested in `workerd`                                                                                           |
| D-12 | Falcon verifier (on-chain) and gas                       | Confirmed               | ZKNOX NIST Falcon-512 costs 3.69M gas (measured). An end-to-end test with noble-generated signatures passes                                                                            |
| D-13 | SLH-DSA backup key on-chain                              | Accepted                | There is no Solidity verifier for the standard SLH-DSA parameter sets. The proposal is an ML-DSA-44 backup key instead                                                                 |
| D-14 | ENSv2 on Sepolia                                         | Confirmed, with changes | ENSv2 is live. Enhanced Access Control needs one resolver per agent, and `PQAccount` must accept ERC-1155                                                                              |
| D-15 | `isQuantumSafe` "up to the root"                         | Accepted                | It can never be true, because the root and `.eth` belong to ENS. The proposal is to check up to the fleet's own name                                                                   |
| D-16 | Uniswap v4 on Unichain Sepolia                           | Confirmed               | v4 is live (chain 1301). The hook sees `PositionManager` as the sender, so position identity comes from the token ID                                                                   |
| D-17 | Repository layout                                        | Done                    | `BUILD_BRIEF.md` was moved from the repository root to `docs/`, as §4 specifies                                                                                                        |
| D-18 | `PQTreasury` and the real cost of verification on Hedera | Accepted                | A vault on Hedera EVM. One Falcon verification costs 3,692,089 gas (measured on Hedera), about 6.98 HBAR or $0.31                                                                      |
| D-19 | Mainnet RPC                                              | Accepted                | Hashio first, with automatic failover to thirdweb's public RPC. HCS and mirror node reads never use the RPC                                                                            |
| D-20 | LARI rewards                                             | Accepted                | Tracked as incentives, separate from counterparty revenue                                                                                                                              |
| D-21 | Identity on mainnet                                      | Accepted                | HCS-14 UAID with an HCS-11 profile plus a HOL registry listing. ERC-8004 only as a testnet addition                                                                                    |
| D-22 | Project name                                             | Done                    | "Lattice" was renamed to "Post-Quantum Markets", short name `pqm`                                                                                                                      |
| D-23 | `PQAuthorizer` and `PQTreasury` design                   | Done                    | Digests bind chain, authorizer, consumer contract, subject, action and nonce. Recovery uses its own nonce and a delay that the primary key can cancel                                  |
| D-24 | ZKNOX ML-DSA key expansion (JS)                          | Done (workaround)       | The upstream JS helper omits the NTT(t1·2^13) step, so its keys reject valid signatures (it fails closed). `@pqm/pq` implements the expansion correctly                                |
| D-25 | TypeScript version                                       | Done                    | TypeScript is pinned to 6.0.3, because `typescript-eslint` 8.74 supports only TypeScript < 6.1                                                                                         |
| D-26 | Gas benchmarks (M1)                                      | Done (measured)         | Every authorized operation costs 3.5–4.1M gas. ML-DSA recovery costs 8.3M. All fit Hedera's 15M limit                                                                                  |
| D-27 | Testnet deployment cost (Sepolia, Unichain Sepolia)      | Done (dry-run)          | Deploying both verifiers and `PQAuthorizer` takes 66.3M gas on Sepolia (Glamsterdam state gas) and 9.3M on Unichain Sepolia                                                            |
| D-28 | Testnet deployer and funding                             | Done                    | A testnet-only deployer, funded with 0.05 Sepolia ETH. 0.01 was bridged to Unichain Sepolia                                                                                            |
| D-29 | Unichain Sepolia bridge                                  | Confirmed               | `L1StandardBridgeProxy` `0xea58…4Ce2`, matching Unichain's docs, the Superchain Registry and on-chain checks                                                                           |
| D-30 | `PQTreasury` payout cap                                  | Done                    | A per-asset cap per period, enforced on-chain even with a valid signature. Increases are delayed, decreases are immediate                                                              |
| D-31 | Operator key custody and signing tool                    | Accepted                | The treasury key stays offline with the operator. Proposed tool: a single offline HTML page                                                                                            |
| D-32 | Operating-account timelock and recovery pause            | Done                    | Operating-account changes wait `CHANGE_DELAY`. A pending recovery pauses all payouts until it is finalized or cancelled                                                                |
| D-33 | Testnet deployments (M1)                                 | Done                    | Verifiers and `PQAuthorizer` are live on Sepolia and Unichain Sepolia, with exact Sourcify matches. See `docs/DEPLOYMENTS.md`                                                          |
| D-34 | Hedera testnet budget and deployment (M2)                | Done                    | Contracts, operator registration and the first Falcon-authorized release are live on Hedera testnet. See `docs/DEPLOYMENTS.md`                                                         |
| D-35 | Patch to `@hiero-ledger/sdk` for Workers                 | Done                    | A one-line `pnpm patch` replaces `window.crypto` with `globalThis.crypto`. Reported upstream                                                                                           |
| D-36 | Ledger corrections and at-most-once costs                | Done                    | Costs are recorded at most once; duplicates are voided by correction entries                                                                                                           |
| D-37 | Operator key files kept out of git                       | Done                    | `.gitignore` and CI both refuse operator key files                                                                                                                                     |
| D-38 | Agent identity written directly over HCS (M2)            | Done                    | HCS-14 UAID and an HCS-11 profile stored as an HCS-1 file, written with the agent's own key                                                                                            |
| D-39 | V2 range manager (M3)                                    | Done                    | An inventory-aware range on SaucerSwap V2 USDC/HBAR 0.15%. Every step re-reads the chain, so a lost state cannot cause a second mint                                                   |
| D-40 | Operator alerts on the operator page                     | Done                    | Telegram is dropped. Alerts are kept in the market Durable Object and shown on the operator page                                                                                       |
| D-41 | Queued signing requests                                  | Done                    | Pending requests take consecutive nonces, so the operator can sign several in one session. Stale ones are marked expired                                                               |
| D-42 | V3 order-book client (M3)                                | Done (no live orders)   | Order types taken from the verified reactor source. Signatures proven against SaucerSwap's testnet reactor by simulation. Placing orders is disabled                                   |
| D-43 | The Brain: rules first, a model without tools            | Done                    | Deterministic rules choose the mode. A paid model is asked only past the cost-benefit gate, gets numbers and headlines, has no tools, and can move the mode one step at most           |
| D-44 | One patched Hedera SDK across the workspace              | Done                    | A pnpm override pins `@hiero-ledger/sdk` 2.91.0 (with the Workers patch) for `@x402/hedera`, which asks for 2.90.1                                                                     |
| D-45 | The x402 signal endpoint                                 | Done                    | `GET /signal/:pair`, 0.01 USDC or 0.1 HBAR to the agent, settled by Blocky402. Sales from builder accounts are labelled as tests                                                       |
| D-46 | The public hostname is one config value                  | Done                    | The operator chose the existing `workers.dev` address; `agent.publicUrl` drives every endpoint record, the x402 listing and the demo links                                             |
| D-47 | Capital cap as a secret, failing closed                  | Done                    | `CAPITAL_CAP_USD` is a Worker secret. Without it the agent opens no new positions                                                                                                      |
| D-48 | ENSv2 integration details (M5)                           | Done                    | Exact flows for registering, subregistries, per-agent resolvers and role checks, read from contracts-v2 v1.0.1 and checked on Sepolia                                                  |
| D-49 | Agent names, records and pay-by-name (M5)                | Done                    | `pqmarkets.eth` held by the operator's account; agents edit only their own records; signed records checked before paying                                                               |
| D-50 | Code deposit costs 1,530 gas per byte on Sepolia         | Done                    | EIP-8037 explains 8.7M gas per `PQAccount` on Sepolia against 1.2M in Foundry                                                                                                          |
| D-51 | The Uniswap v4 hook (M6) is cut                          | Done                    | Not deliverable with tests and a deployment in the time left; no Uniswap claims remain                                                                                                 |
| D-52 | The Brain reviews the open position after each run       | Done                    | Replaces a position whose width or centre differs from the Brain's choice by more than a quarter of its width; logged as `brain.review`                                                |

---

## D-01 Hedera tooling in Cloudflare Workers — Confirmed (tested)

The brief (§5.1) asks which Hedera tooling runs inside Workers.

| Tool                                                | Version                        | Runs in `workerd`?                                     | How it was tested                                                                                                                                                                                                                                                                                                                 | Gzipped bundle |
| --------------------------------------------------- | ------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `@hiero-ledger/sdk` (successor to `@hashgraph/sdk`) | 2.91.0                         | **Yes**, via the browser build (gRPC-web over `fetch`) | A `TransactionReceiptQuery` round trip to testnet consensus nodes returned `RECEIPT_NOT_FOUND` from the network, which proves the full gRPC-web path. Building and signing a `TopicMessageSubmitTransaction` (3000 B split into 3 chunks) also worked. The bundle contains `GrpcWebFrameParser` and no `@grpc/grpc-js` or `http2` | 661 KiB        |
| `@hashgraph/sdk`                                    | 2.81.0 (last release, 2026-03) | Not used                                               | Superseded by `@hiero-ledger/sdk`                                                                                                                                                                                                                                                                                                 | —              |
| `@hashgraph/hedera-agent-kit` (v4)                  | 4.2.0                          | **Yes**                                                | Imported core, plugins and policies, and listed 10 core plugins. The `hooks` entry imports Node `crypto` and `zlib`, so it needs `nodejs_compat`                                                                                                                                                                                  | 791 KiB        |
| `hedera-agent-kit` (v3, unscoped)                   | 3.8.2                          | Yes, but heavy                                         | It bundles LangChain, AI SDK, ElizaOS and `@hashgraph/sdk` 2.80, which means two copies of the SDK                                                                                                                                                                                                                                | 1667 KiB       |
| JSON-RPC relay (Hashio) with `viem`                 | viem 2.58.10                   | **Yes**                                                | `getBlockNumber` and `getChainId` (296) against `https://testnet.hashio.io/api`                                                                                                                                                                                                                                                   | —              |
| Mirror node REST                                    | API 0.167.1                    | **Yes**                                                | `fetch` for `/network/nodes` and `/topics/{id}/messages`                                                                                                                                                                                                                                                                          | —              |

Notes:

- **Free balance queries are gone.** `AccountBalanceQuery` is deprecated and the SDK refuses to send it. Balances come from the mirror node (`/api/v1/accounts/{id}`).
- **gRPC-web endpoints are hard-coded in the SDK** (`testnet-node0X-00-grpc.hedera.com:443`, `nodeNN.swirldslabs.com:443`). The address book's `grpc_proxy_endpoint` field (HIP-1046) is empty today, so a node change would need an SDK update.
- **Hashio is meant for development only.** Production should use a keyed RPC provider, because Workers share egress IPs and Hashio rate-limits per IP.
- **The relay rejects `eth_sendTransaction` and `eth_signTypedData`.** Transactions are signed locally and sent with `eth_sendRawTransaction`.
- **No SaucerSwap plugin in Agent Kit core.** A third-party plugin exists (`hak-saucerswap-plugin` 1.0.1), but it was not tested.

**Decision.** The market loop (`MarketMakerDO`) uses `@hiero-ledger/sdk`, the mirror node and `viem` directly. It is deterministic and has no LLM framework. The Brain uses Hedera Agent Kit **v4** (`@hashgraph/hedera-agent-kit`) for its tool layer: HCS, HTS, account queries and the policy hooks. This uses the same SDK copy, so only one SDK ends up in the bundle. The unscoped v3 package is not used.

Sources:

- https://github.com/hiero-ledger/hiero-sdk-js
- https://www.npmjs.com/package/@hiero-ledger/sdk
- https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-1046.md
- https://www.npmjs.com/package/@hashgraph/hedera-agent-kit
- https://github.com/hashgraph/hedera-agent-kit-js
- https://docs.hedera.com/hedera/core-concepts/smart-contracts/json-rpc-relay
- https://github.com/hiero-ledger/hiero-json-rpc-relay/blob/main/docs/rpc-api.md
- https://github.com/hiero-ledger/hiero-json-rpc-relay/blob/main/docs/rate-limiting.md
- https://docs.hedera.com/hedera/sdks-and-apis/rest-api

## D-02 Workers plan — Accepted

On the Workers Free plan, each request gets **10 ms of CPU**. On the Paid plan the default is 30 s (raisable to 5 min), and Durable Object alarms get 30 s by default. Measured costs in `workerd`:

- ML-DSA-44 signing: about 7 ms
- Falcon-512 signing: 3–6 ms
- Falcon-512 key generation: about 70 ms
- SLH-DSA signing: 0.2–1.7 s

A single tick that signs and talks to the network would not fit in 10 ms.

**Decision (accepted).** Use the **Workers Paid** plan on the maintainer's Cloudflare account. The $5/month fee is recorded in the ledger as an amortised compute cost. Generate all keys offline and never inside a Worker.

Sources:

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/

## D-03 Trading venue — Accepted

The brief (§5.2) assumed a SaucerSwap V3 order book with maker rebates and a testnet, and named a V2 concentrated-liquidity range as the fallback.

**Findings (tested against the live API)**

- **V3 is a real central limit order book**, launched on mainnet on 2026-06-12 after a Halborn audit.
  - Matching happens off-chain and settlement happens on-chain through `PartialFillLimitOrderReactor` (`0xa2c2713E82B47DCB3B0bae75199C81fcd185b86C`, `0.0.10527650`).
  - Orders are signed with EIP-712. They can also be signed with Hedera ED25519 keys through a prefix byte.
  - Tokens stay in the trader's own account until settlement, which matches the brief's "no custody" rule.
  - Order types include maker-only orders.
  - Orders are placed in two steps (`/orders/build`, then `/orders/save`) after a challenge-based login. There are WebSockets for market depth and user events.
- **No maker rebates.** `GET /books` returns `makerFeePips: 0` on all 5 markets. The rebates described in the docs are not live.
- **Little external flow.**
  - Only HBAR/USDC trades, at about $12.9k in 24 h. Its spread is about 40% (bid 0.0433, ask 0.0652).
  - The other 4 markets have had no volume in 24 h.
  - Minimum order size is 15 USDC.
  - An AMM backstop is enabled, so takers may route to the V2 pools instead of resting orders.
- **The testnet order-book API returns HTTP 503.** V3 cannot be developed on testnet.
- **Account onboarding.** V3 accounts go through onboarding, and terms are accepted server-side. The account holder must do that step.
- **V2 USDC/HBAR 0.15% is where the volume is.**
  - It has about $2.6M TVL and about $1.34M of daily volume (7-day average).
  - Testnet has 37 V2 pools, which is enough to test the plumbing, though there is no organic flow.
  - V2 positions also earn LARI rewards in SAUCE and HBAR.
  - Each mint or increase costs a $0.05 fee, read on-chain via `mintFee()`.

**Decision (accepted)**

Accepted with one adjustment: LARI rewards are tracked separately from swap fees (D-20). V3 quoting is a stretch goal for M7. The current V3 spread and volume are recorded in `docs/ECONOMICS.md` as the opportunity.

1. **Main earner: an active V2 USDC/HBAR 0.15% range manager.** This means the brief's fallback becomes the primary venue. It is built and tested on testnet in M3.
2. **Stretch goal for M7 (mainnet only): V3 HBAR/USDC maker-only quotes.** They use the V2 pool price as the fair-value reference. They are pitched as tightening a wide book, not as earning rebates. They are tested with minimum-size (15 USDC) orders under the capital cap.
3. **Scope of "no custody".** For V2, the funds sit in the SaucerSwap pool and the position NFT sits in the agent's own account. The only project contract that holds funds is `PQTreasury` (D-18), and it has no admin key. The README will say this.

Sources:

- https://docs.saucerswap.finance/protocol/saucerswap-v3.md
- https://docs.saucerswap.finance/changelog.md
- https://docs.saucerswap.finance/protocol/saucerswap-v3/fees.md
- https://docs.saucerswap.finance/api-reference/orderbook/authentication.md
- https://docs.saucerswap.finance/resources/market-makers.md
- https://docs.saucerswap.finance/developerx/contract-deployments
- https://docs.saucerswap.finance/developers/v2/liquidity/liquidity-position-fee.md
- https://docs.saucerswap.finance/protocol/saucerswap-v2/lari-weights.md
- Live: https://orderbook-api.saucerswap.finance/books
- Live: https://orderbook-api.saucerswap.finance/signature/domain

## D-04 Agent spending limits — Accepted

The brief (§5.4) assumes a "Hedera Agent Account spending limits" API.

**Findings**

- **"Hedera Agent Accounts" is only an early-access product page.** It has no public SDK, API or HIP. Secondary sources suggest testnet in Q1 2027; that is low confidence.
- **No HIP covers it.** None mentions "agent account" or "spending limit".
- **HIP-1195 (hooks on allowances)** is Approved, not Final, and hooks are disabled by default in v0.74.
- **What works today:**
  - HIP-336 allowances
  - threshold and KeyList keys
  - HIP-423 scheduled transactions
- **Hedera Agent Kit v4 policies** include only `MaxRecipientsPolicy` and `RejectToolPolicy`.

**Decision (accepted)**

- Spending limits are enforced by the Risk module in code. The Risk module also runs as a custom Agent Kit policy, so LLM tool calls cannot get around it.
- The hard on-chain bound comes from `PQTreasury` (D-18), not from an HIP-336 allowance. The agent's operating account holds only small working capital. Everything else can leave the treasury only with an operator Falcon signature.
- The README describes the limits on the operating account as software-enforced, and the limits on the treasury as contract-enforced.

Sources:

- https://hedera.com/agent-accounts
- https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-336.md
- https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-1195.md
- https://github.com/hashgraph/hedera-agent-kit-js/blob/main/docs/HOOKS_AND_POLICIES.md

## D-05 Guardrail enforcement with `PQAuthorizer` on Hedera — Accepted

The brief says that withdrawals and large moves need a Falcon-signed operator approval checked by `PQAuthorizer`. It also says funds stay in the agent's own Hedera account and the project has no custody contract.

Those two rules conflict. A plain Hedera account is controlled by its ED25519 or ECDSA key. No contract can block a transfer that this key signs.

**Superseded in part by D-18.** The maintainer added `PQTreasury`, a vault that releases funds only with a verified Falcon signature, so most capital is contract-enforced. The steps below still apply to the small operating account.

**Decision (accepted)**

1. Deploy `PQAuthorizer` on Hedera testnet and mainnet. ZKNOX Falcon verification fits under the 15M per-transaction gas cap and the 24 KB size limit.
2. Before a large move, the agent sends `authorize(...)` with the operator's Falcon approval and waits for success. This consumes the nonce and leaves a public record. Only then does the agent move the funds.
3. Enforcement is therefore in the agent's software, and the approval trail is on-chain. The README will state this scope.

Sources:

- https://docs.hedera.com/evm/development/gas-fees.md
- https://docs.hedera.com/evm/development/deploying

## D-06 HCS message size and signing — Accepted

**Findings (tested offline)**

- **Size and chunking.** One HCS message is at most **1024 bytes**. The SDK splits larger ones into separate transactions: 3000 B became 3 chunks, and the default limit is 20 chunks.
- **Fees.** Under the HIP-1261 simple fees, a submit costs about **$0.0008 per chunk** and topic creation costs $0.01. The fees page conflicts with an older submit page ($0.0001), so the exact figure is unconfirmed until M2.
- **Signature sizes:**
  - ML-DSA-44: 2420 B (3228 B as base64). One signed entry would need at least 4 chunks.
  - Falcon-512: 656 B.

**Decision (accepted)**

- Each ledger and decision entry is a compact JSON message of 1024 B or less. It carries a `prevHash` field that chains it to the previous entry on the same topic.
- Every N entries, or every few minutes, the agent posts a **checkpoint**: the chain head hash signed with ML-DSA-44, chunked into 3 messages.
- A verifier rebuilds the chain from the mirror node and checks each checkpoint signature. That covers every entry in between.
- Effect: the brief's choice of ML-DSA-44 for HCS stays, and the cost is about one chunk per entry instead of four.

Sources:

- https://docs.hedera.com/hedera/sdks-and-apis/sdks/consensus-service/submit-a-message
- https://docs.hedera.com/hedera/networks/mainnet/fees
- https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-991.md

## D-07 x402 on Hedera — Confirmed (tested)

**Findings**

- **The official x402 v2 packages support Hedera.**
  - Packages: `@x402/hedera`, `@x402/core`, `@x402/hono`, all at 2.33.0.
  - Network IDs: `hedera:testnet` and `hedera:mainnet`.
  - USDC token IDs (hard-coded in the package): `0.0.429274` on testnet and `0.0.456858` on mainnet.
- **How a payment works.** The client signs a partial `TransferTransaction`. The facilitator is the fee payer and submits it.
- **Blocky402** serves both `hedera:testnet` and `hedera:mainnet`, confirmed live via `/supported`. Mainnet fee payer is `0.0.10571514`.
  - Its own documentation still says mainnet is "coming soon" with an API key, which conflicts with the live endpoint.
  - No fee schedule is published.
- **Tested in `workerd`:**
  - A Hono paywall built with `@x402/hono` and `ExactHederaScheme` returned a correct `402` with a `PAYMENT-REQUIRED` header.
  - The client scheme built a signed Hedera payment payload inside the Worker.
- **Gotcha: initialise lazily.** The middleware fetches the facilitator's `/supported` list when it is built. Workers forbid I/O at global scope, so build it at module level and every request fails with HTTP 500. The fix is to create the middleware on the first request.

**Decision.** The signal endpoint (`/signal/:pair`) uses `@x402/hono` with Blocky402 and lazy initialisation. The agent pays with `@x402/hedera`'s client scheme. A hand-written fallback (402 header, then `/verify` and `/settle` calls) is kept in reserve, in case a package update breaks the Workers build.

Sources:

- https://github.com/coinbase/x402
- https://docs.hedera.com/solutions/ai/x402
- https://docs.hedera.com/solutions/ai/x402/exact-scheme
- https://docs.hedera.com/solutions/ai/x402/facilitators
- https://blocky402.com/docs/networks
- https://blocky402.com/docs/authentication
- Live: https://api.blocky402.com/supported
- Live: https://api.testnet.blocky402.com/supported

## D-08 Paid inference and data on Hedera — Confirmed, with risk

See `docs/EXTERNAL_SERVICES.md` for the full list.

**Findings**

- Rhizo's live `402` offers LLM inference for **0.003 USDC per request** on both `hedera:testnet` and `hedera:mainnet`. It can also be paid in HBAR.
- Larger models are mainnet-only and priced per token.
- Vouch sells price and news-sentiment data for $0.005 per call.
- Among the first 1000 of the ~92.7k listings in the CDP Bazaar, none settle on Hedera. Most x402 sellers are on Base or Solana.

**Decision**

- Inference ladder:
  - rung 2 is a Rhizo small model at $0.003
  - rung 3 is a Rhizo frontier model, mainnet only
- If Rhizo is unreachable, the ladder falls back to rung 1 (rules), and this is logged.
- No bridging to Base: it would break the "pays from its own Hedera account" claim.

**Risk.** Both sellers are young and run by third parties. The bounty requires one genuine paid purchase. We make it early in the demo period so there is time to react if a seller goes down.

## D-09 Free data sources — Accepted

Uniswap is not deployed on Hedera. Reading Uniswap prices on another chain through an RPC adds a cross-chain dependency for an asset (HBAR) that has little liquidity there.

**Decision (accepted).** Use these tier-2 references instead of Uniswap prices:

- Chainlink Data Feeds on Hedera (HBAR/USD, USDC/USD), read with `eth_call`. The proxy addresses are confirmed at M4.
- The mirror node's `/network/exchangerate`.
- SaucerSwap V2 pool state read on-chain with the mirror node's `/contracts/call` (`slot0`, `liquidity`).

News comes from the Decrypt and Cointelegraph RSS feeds, and only headlines and links are stored. The Block's terms forbid using its RSS outside an RSS reader, so it is excluded.

Sources:

- https://docs.chain.link/data-feeds/price-feeds/addresses?network=hedera
- https://dev.chain.link/changelog/data-feeds-on-hedera
- https://www.theblock.co/terms-service

## D-10 Agent identity — Superseded by D-21

**Findings**

- **ERC-8004** is still a draft ERC.
  - The official IdentityRegistry is deployed on **Hedera testnet** at `0x8004A818BFB912233c491871b3d84c89A494BD9e` (`0.0.7919997`).
  - It is **not deployed on Hedera mainnet**.
- **HCS-14** (Hashgraph Online universal agent ID) is a draft.
  - The HOL Registry Broker registers agents by REST (`POST /register`, paid with credits that can be bought with HBAR).
  - Its ERC-8004 targets do not include Hedera.
  - `@hashgraphonline/standards-sdk` is heavy for Workers (axios, `@hashgraph/sdk`).
- **UCP** (Universal Commerce Protocol) has no Hedera directory or integration.
  - The closest discovery channels on Hedera are the x402 Bazaar extension on Blocky402 and the HOL registry.

**Decision: superseded by D-21.** The maintainer asked for an identity standard that works on Hedera mainnet. The original proposal is kept below for the record.

- Register the agent in ERC-8004 on Hedera testnet, and in the HOL registry with an HCS-11 profile carrying an HCS-14 UAID. The UAID is computed in the Worker with WebCrypto SHA-384, and the broker is called with `fetch`.
- List the signal endpoint in the Blocky402 Bazaar.
- Mention UCP only as "not applicable on Hedera today". The "discoverable via UCP or a directory" item is met by the HOL registry and the Bazaar.
- On mainnet, identity relies on HCS-14/HOL, since ERC-8004 is testnet-only on Hedera.

Sources:

- https://eips.ethereum.org/EIPS/eip-8004
- https://github.com/erc-8004/erc-8004-contracts
- https://hol.org/docs/standards/hcs-14/
- https://hol.org/registry/api/v1/openapi.json
- https://github.com/universal-commerce-protocol/ucp

## D-11 Post-quantum libraries (off-chain) — Confirmed (tested)

`@noble/post-quantum` 0.7.1 provides ML-DSA (FIPS 204), SLH-DSA (FIPS 205, all 12 parameter sets) and Falcon-512/1024 (Round 3). It is pure TypeScript with no native modules. Measured in `workerd`:

| Scheme             | Public key | Signature          | Sign    | Verify |
| ------------------ | ---------- | ------------------ | ------- | ------ |
| ML-DSA-44          | 1312 B     | 2420 B             | ~7 ms   | <1 ms  |
| Falcon-512         | 897 B      | 656 B (666 padded) | 3–6 ms  | <1 ms  |
| SLH-DSA-SHAKE-128f | 32 B       | 17088 B            | ~200 ms | ~12 ms |
| SLH-DSA-SHA2-128s  | 32 B       | 7856 B             | ~1.7 s  | ~2 ms  |

Caveats:

- **Not independently audited.** The library was self-audited at version 0.6.1 (April 2026) and is not constant-time.
- **Falcon is Round 3, not FN-DSA.** FIPS 206 is not final and will probably be incompatible, so keys will need re-issuing when it is published.
- **Falcon key generation takes about 70 ms**, so it is done offline.

**Decision.** Use `@noble/post-quantum` for all three schemes. The audit status and the Round 3 versus FIPS 206 caveat go in `SECURITY.md`.

Sources:

- https://github.com/paulmillr/noble-post-quantum
- https://groups.google.com/a/list.nist.gov/g/pqc-forum/c/1HXzjlMUU6Y/m/HUXz-ml0AQAJ

## D-12 Falcon verifier (on-chain) and gas — Confirmed (tested)

I cloned the ZKNOX verifiers and ran their Foundry tests with `--gas-report`.

| Verifier             | Branch / commit                   | Standard?                          | `verify` gas (measured)                                    | Runtime size | JS signer                                                     |
| -------------------- | --------------------------------- | ---------------------------------- | ---------------------------------------------------------- | ------------ | ------------------------------------------------------------- |
| `ZKNOX_falcon`       | `main` @ `5d60fa1`                | NIST Falcon-512 Round 3 (SHAKE256) | **3,687,870** (KAT); 3.45–3.69M across 8 noble vectors     | 10,681 B     | **noble**, via the wrapper on `feat/noble-signer` @ `963967d` |
| `ZKNOX_ethfalcon`    | `main` @ `5d60fa1`                | EVM variant (Keccak), **not NIST** | 1,335,145–1,336,612                                        | 7,136 B      | None (Python and C only)                                      |
| `ZKNOX_falcon8`      | `exp/pq-verifier-gas` @ `012e080` | NIST Falcon-512                    | 635,694 in the gas report (README: 447,047 execution only) | —            | Needs a different key form and a Keccak helper contract       |
| `ZKNOX_falcon_fused` | `exp/pq-verifier-gas` @ `012e080` | NIST Falcon-512                    | 714,883                                                    | —            | Same as above                                                 |

**End-to-end test.** `NobleSigner_Test` passes on `feat/noble-signer`. Signatures made by noble `falcon512` and converted by `falcon/noble/zknox_falcon.mjs` verify on-chain, which proves that off-chain signing and on-chain checking match.

**Caveats**

- **Not audited.** Every ZKNOX verifier says "experimental, not audited: do not use in production". The 2026-11-16 audit mentioned in the README was internal.
- **No domain binding.** The verifiers do not bind chain, contract or nonce, so `PQAuthorizer`'s canonical encoding must include them, as the brief already requires.
- **The key must be in NTT form.** Applying the NTT twice gives a key that rejects every signature.
- **Gas versus block limits.** The standard verifier (3.69M) fits under Sepolia (~200M block), Unichain Sepolia (60M block) and Hedera (15M per transaction).

**Decision.** Use the standard NIST verifier, `ZKNOX_falcon`, pinned to a specific commit and vendored together with its noble wrapper. The brief prefers the standard scheme unless gas is impractical, and 3.69M gas is practical for rare actions such as approvals, withdrawals, rotations and liquidity removal. `ZKNOX_falcon8` (~0.45–0.64M) is recorded as a later optimisation. ETHFALCON is rejected because no JS signer exists for it.

Sources:

- https://github.com/ZKNoxHQ/ETHFALCON
- https://github.com/ethereum/EIPs/blob/master/EIPS/eip-8052.md
- https://eips.ethereum.org/EIPS/eip-7619

No chain has a Falcon precompile live yet.

## D-13 SLH-DSA backup key on-chain — Accepted

The brief keeps an SLH-DSA key hash as the backup for recovery, which must be verified on-chain.

**Findings**

- No Solidity verifier exists for the standard FIPS 205 parameter sets that noble implements (128s and 128f).
- `nconsigny/SPHINCS-` verifies a non-standard "SLH-DSA-SHA2-128-24" set for about 142k gas. Noble does not implement that set.
- Writing and testing our own SLH-DSA verifier would be a large unaudited component.

**Decision (accepted).** The backup key is **ML-DSA-44** (FIPS 204, a standard), verified on-chain by ZKNOX `ZKNOX_dilithium`. Its README reports about 8.1M gas on `main` and about 1.2M on branch `exp/packed-verifier`. These figures were not measured here, because the repository's verification tests need its Python signer (Foundry FFI). Measuring them is part of M1. That is acceptable for a rare, timelocked recovery. The SLH-DSA key is still generated and stored offline, and its hash is registered as a "future" key.

Trade-off: the primary (Falcon) and backup (ML-DSA) keys are both lattice-based. The backup protects against losing or compromising the primary key. It does **not** protect against a break in lattice cryptography. `SECURITY.md` states this.

Sources:

- https://github.com/ZKNoxHQ/ETHDILITHIUM
- https://github.com/nconsigny/SPHINCS-
- https://github.com/fireblocks-labs/evm-ml-dsa-verifier

## D-14 ENSv2 on Sepolia — Confirmed, with changes

**Findings (addresses checked with `cast code`; `MIN_COMMITMENT_AGE` read on-chain as 60 s)**

- **ENSv2 is live on Sepolia** (contracts-v2 v1.0.1; Sepolia redeploy of 2026-10-01). The v1 contracts are legacy.
  - RootRegistry: `0xb458d6a3a77919449d03e7a6903c26827c1ec43f`
  - ETHRegistry: `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4`
  - ETHRegistrar: `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`
  - UniversalResolverV2: `0x24e1d8e068620b647ca097f961a61055f4f42d72`
- **Registration** is a commit followed by `register`, paid in an ERC-20.
  - On Sepolia the token is a MockUSDC that anyone can mint: about 8 USDC per year, and the minimum term is 28 days.
  - Only Sepolia ETH for gas is needed.
- **Enhanced Access Control (EAC)** keeps a role bitmap for each resource and account.
  - In the deployed `PermissionedResolver`, the generic `grantRoles` always reverts.
  - Record permissions are granted per setter (for example one text key), and they are **not scoped per name**.
- **Names are ERC-1155 tokens.**
  - Contract owners must implement `onERC1155Received`.
  - Token IDs change when roles change, so code keys off the labelhash.
  - Transfers revert while other accounts hold roles on the name.
- **Text records** have no on-chain size cap; gas is the only limit.
- **Agent-related ENSIPs (all drafts):**
  - ENSIP-25: ERC-8004 registry link
  - ENSIP-26: `agent-endpoint[mcp|a2a|web]`, `agent-context`
  - ENSIP-28: owned or operated accounts, with EIP-712 consent

**Decision (accepted)**

- Each fleet subname (`scout`, `strategist`, `risk`, `mm`) gets its **own resolver instance** (via `VerifiableFactory`), owned by that agent's `PQAccount`. This is how "each agent edits only its own records" is achieved in v2.
- `PQAccount` implements the ERC-1155 receiver and ERC-1271 checks, the latter verifying Falcon through `PQAuthorizer`.
- Records use ENSIP-25, -26 and -28 keys where they exist. Payment preferences and HCS topics use namespaced text keys documented in the README.
- The v1.0.1 tag is pinned. `main` differs from what is deployed.

Sources:

- https://docs.ens.domains/learn/deployments/
- https://github.com/ensdomains/contracts-v2/releases
- https://docs.ens.domains/ensv2/enhanced-access-control
- https://docs.ens.domains/ensv2/permissioned-resolver
- https://docs.ens.domains/ensv2/subnames
- https://docs.ens.domains/ensip/25
- https://docs.ens.domains/ensip/26
- https://github.com/ensdomains/ensips/blob/master/ensips/28.md

## D-15 `isQuantumSafe` "up to the root" — Accepted

The brief (§7.1) says `isQuantumSafe(node)` returns true only if every owner up to the root is a `PQAccount`. The root registry and `.eth` registry are owned by ENS, not by this project, so the check as written always returns false.

In ENSv2, other accounts can also hold roles on a name, such as registrar or set-resolver. Checking owners alone is therefore not enough.

**Decision (accepted).** `isQuantumSafe(node)` returns true only if, for every name from `node` up to the **fleet's own name** (a second-level `.eth` name), both of these hold:

1. The owner is a `PQAccount`.
2. Every account holding a role that can change ownership, resolver or records is a `PQAccount`.

The README and the contract's NatSpec state that everything above the fleet name (`.eth` and the root) is controlled by ENS governance and is outside this check.

## D-16 Uniswap v4 on Unichain Sepolia — Confirmed

**Findings (checked with `cast`)**

- **Network.** Unichain Sepolia (chain **1301**) is the current testnet. Block gas limit is 60M.
- **Deployed contracts:**
  - PoolManager: `0x00b036b58a818b1bc34d502d3fe730db729e62ac`
  - PositionManager: `0xf969aee60879c54baaed9f3ed26147db216fd664`
  - StateView: `0xc199f1072a74d4e905aba1a84d9a45e2546b6222`
  - Permit2: `0x000000000022D473030F116dDEE9F6B43aC78BA3`
  - CREATE2 deployer: `0x4e59b44847b379578588920cA78FbF26c0B4956C`
- **Hook flags.** `AFTER_ADD_LIQUIDITY` is bit 10 and `BEFORE_REMOVE_LIQUIDITY` is bit 9, so the low address bits must be `0x600`.
- **Hook sender and data.**
  - When liquidity changes go through `PositionManager`, the hook's `sender` is the `PositionManager`.
  - `hookData` is passed through.
  - The position salt is `bytes32(tokenId)`.
- **HookMiner.** It was removed from `v4-periphery/src` in 2026-02. `v4-template` still imports it through OpenZeppelin `uniswap-hooks`, which pins periphery at `7ebd04b`.

**Decision**

- The hook keys positions by `(sender, tickLower, tickUpper, salt)`, so a `PositionManager` position is identified by its token ID.
- The Falcon public key is bound in `afterAddLiquidity` from `hookData`. `beforeRemoveLiquidity` requires a `PQAuthorizer` approval over the position ID, liquidity delta and nonce.
- HookMiner is vendored into `contracts/` instead of depending on a periphery path.
- The Falcon verifier stays in its own contract, called from the hook.

Sources:

- https://developers.uniswap.org/contracts/v4/deployments
- https://developers.uniswap.org/docs/unichain
- https://github.com/Uniswap/v4-core/blob/main/src/libraries/Hooks.sol
- https://github.com/Uniswap/v4-periphery
- https://github.com/Uniswap/v4-template

## D-17 Repository layout — Done

The brief was at the repository root. It was moved to `docs/BUILD_BRIEF.md` to match §4 of the brief.

---

## D-18 `PQTreasury` and the real cost of verification on Hedera — Accepted (measured)

**Maintainer decision.** Add a `PQTreasury` vault on Hedera EVM:

- It holds most of the capital.
- It releases funds only to the agent's operating account, and only with a Falcon signature verified through `PQAuthorizer`.
- The agent's own account holds only small working capital.

**Measurement**

- **Setup.** A probe contract deploys `ZKNOX_falcon` (commit `5d60fa1`), runs one `verify` on a NIST test vector inside its constructor, and returns the gas used.
- **Where it ran.** The contract creation was simulated with the mirror node's `/contracts/call` on Hedera testnet and on mainnet. That endpoint runs Hedera's own EVM. The same probe was run with `eth_call` on Sepolia.

| Network          | `verify` gas (call frame) | Result | Whole probe transaction (estimate) |
| ---------------- | ------------------------- | ------ | ---------------------------------- |
| Ethereum Sepolia | 3,692,089                 | `true` | —                                  |
| Hedera testnet   | 3,692,089                 | `true` | 6,514,718                          |
| Hedera mainnet   | 3,692,089                 | `true` | 7,042,692                          |

The probe transaction figure includes deploying the verifier, which happens once and is not paid per verification.

**Cost on Hedera mainnet (2026-12-05)**

- **Gas price:** 189 tinybar per gas for `ContractCall`, `ContractCreate` and `EthereumTransaction` (mirror node `/network/fees`).
- **HBAR price:** $0.045 (mirror node `/network/exchangerate`: 135,000 cents per 30,000 HBAR).
- **One verification:** 3,692,089 × 189 = 697,804,821 tinybar, which is **about 6.98 HBAR or $0.31**.
- **Full transaction:** a `release` transaction adds calldata (about 1.4 KB of signature), nonce storage and the transfer itself. Hedera charges for at least 80% of the gas limit, so the limit must be set close to the expected use.
- **Expected total:** roughly 4.0–4.5M gas, or 7.6–8.5 HBAR. This is confirmed with a real transaction at M2.

**Gas limit.** It fits within Hedera's 15M gas limit per transaction, with about 10M to spare.

**Consequence.** Releases are rare top-ups sized to the working float, not per-trade actions. Their gas is recorded in the ledger under its own category.

Sources:

- https://mainnet.mirrornode.hedera.com/api/v1/network/fees
- https://mainnet.mirrornode.hedera.com/api/v1/network/exchangerate
- https://docs.hedera.com/evm/development/gas-fees.md

## D-19 Mainnet RPC — Accepted

**Maintainer decision.** Hashio is the primary RPC, with automatic failover to a free-tier provider.

**Checked live (2026-12-05).** Each endpoint was sent `eth_chainId` without a key:

| Endpoint                                         | Mainnet (295) | Testnet (296) | Key needed |
| ------------------------------------------------ | ------------- | ------------- | ---------- |
| `mainnet.hashio.io/api`, `testnet.hashio.io/api` | Yes           | Yes           | No         |
| `295.rpc.thirdweb.com`, `296.rpc.thirdweb.com`   | Yes           | Yes           | No         |
| `rpc.ankr.com/hedera`                            | Refused (403) | —             | Yes        |
| Hgraph                                           | Refused       | —             | Yes        |

**Decision**

- `viem` uses a `fallback` transport, Hashio first and thirdweb second. The order and URLs live in the typed config.
- HCS submission uses the SDK's gRPC-web channel, and reads use the mirror node REST API. **Neither depends on the JSON-RPC relay.**

## D-20 LARI rewards — Accepted

**Maintainer decision.** LARI incentive rewards (SAUCE and HBAR) are recorded in their own ledger category and in `docs/ECONOMICS.md`.

Only swap fees earned from external traders, and x402 sales to parties other than the builder, count as counterparty revenue.

## D-21 Identity on mainnet — Accepted

**Maintainer decision.** Prefer an identity standard that works on Hedera mainnet, and use ERC-8004 only if nothing does.

**Findings (checked live)**

- **HCS-14 works on mainnet.** It is a draft, but it identifies an agent by a universal agent ID (UAID) whose `nativeId` can be `hedera:mainnet:0.0.x`.
- **HCS-11 profiles** are stored on HCS. HCS runs on mainnet.
- **The HOL Registry Broker has a native `hashgraph-online` registry.** It lists agents by HCS-14 UAID, and agents registered there are searchable today (`/registries/hashgraph-online/search`).
- **Tooling:** `@hashgraphonline/standards-sdk` 0.1.192 ships `hcs-14`, `hcs-11` and `hcs-10` modules and a registry broker client.
  - It is too heavy to bundle in a Worker.
  - Registration is a one-off, so it runs from a Node script in `scripts/` and not inside the Worker.
- **ERC-8004 is deployed only on Hedera testnet.**

**Decision**

- Mainnet identity: an HCS-14 UAID plus an HCS-11 profile on the agent's account, listed in the HOL `hashgraph-online` registry.
- ERC-8004 registration on Hedera testnet is an optional addition at M2.

Sources:

- https://hol.org/docs/standards/hcs-14/
- https://hol.org/registry/api/v1/openapi.json
- https://www.npmjs.com/package/@hashgraphonline/standards-sdk

## D-22 Project name — Done

The project was renamed from "Lattice" to **Post-Quantum Markets**:

- **Short name** in packages and code: `pqm` (for example `@pqm/pq`).
- **Repository:** `post-quantum-markets`.

## D-23 `PQAuthorizer` and `PQTreasury` design — Done

**What a signature commits to.** Every Falcon or ML-DSA signature is over

`keccak256(abi.encode(DOMAIN_TAG, chainId, authorizer, consumer, subjectId, actionHash, nonce))`

- `DOMAIN_TAG` is `keccak256("pqm.PQAuthorizer.v1")`.
- `consumer` is the contract that calls `authorize`, taken from `msg.sender`. A signature made for one `PQTreasury` cannot be replayed on another treasury, on another chain or against another authorizer.
- `actionHash` starts with a type tag (`pqm.treasury.release`, `pqm.rotateKey` and so on), so a signature for one kind of action cannot be reused for another.

**Subjects and keys**

- A subject is registered with its Falcon key and a commitment to its ML-DSA-44 backup key: the code hash of the SSTORE2 contract that will hold the expanded key.
- `subjectId` is `keccak256(abi.encode(falconKeyHash, backupKeyCodeHash))` at registration and never changes, even when keys rotate.
- Registration needs a Falcon signature (proof of possession). It uses nonce 0, so the first authorized action uses nonce 1.
- The nonce is incremented before the verifier is called. Every verifier failure, including a revert, is reported as `InvalidSignature`.

**Recovery**

- The backup key starts a recovery with an ML-DSA-44 signature. Recovery has its own nonce, so the primary key cannot block it by using up nonces.
- Recovery takes effect only after `RECOVERY_DELAY` (2 days by default, at most 365). Anyone may finalise it once the delay has passed.
- The primary key can cancel a pending recovery, and it can rotate the backup commitment. A stolen backup key alone therefore cannot take over a subject whose primary key is still held.

**`PQTreasury`**

- It has no owner and no admin function. Every state change needs an authorization from its subject.
- `release` always pays the current operating account. Changing that account is itself a signed action.
- `associateToken` associates the treasury with a Hedera token through HRC-719 and expects response code 22 (`SUCCESS`).
- Releases are also limited by a per-asset payout cap per period (D-30).

**Tests.** 50 Foundry tests (unit, fuzz and invariant) run on vectors generated by `@pqm/pq`, so the TypeScript and Solidity encodings are checked against each other. The invariant suite checks that random callers without valid signatures cannot move funds, change the operating account or change the nonce.

## D-24 ZKNOX ML-DSA key expansion in JavaScript — Done (workaround)

**Problem.** `ZKNOX_dilithium` expects the public key in an expanded form, `abi.encode(aHat, tr, t1)`, where `t1` is stored in the NTT domain after being multiplied by 2^13. The JavaScript helper in ETHDILITHIUM (commit `f9f4fe1`) leaves out that multiplication and transform. Keys it produces never verify on-chain.

**Fix in this repository.** `mlDsaZknoxExpandedKey` in `packages/pq/src/mldsa.ts` computes NTT(t1 · 2^13 mod q) using FIPS 204 Algorithm 41. Shared vectors and on-chain tests confirm that signatures from `@noble/post-quantum` verify through `ZKNOX_dilithium`.

**Does it fail closed? Yes (checked 2026-12-05).**

- **Tested.** A key expanded exactly as upstream `js/execute.js` does (raw `t1`, no NTT, no shift) was stored with `ZKNOX_dilithium.setKey`. A valid `@noble/post-quantum` signature was **rejected** (`0xffffffff`). The same signature was accepted with the correctly expanded key (`0x024ad318`).
- **Why forgery stays hard.** With the buggy key, the verifier uses `INTT(t1)` in place of `t1 · 2^13`. That is a full-size vector that nobody holds a short secret for. Forging a signature for it is the same lattice problem (SelfTargetMSIS) that protects ML-DSA itself. No shortcut is known.
- **Related upstream position.** Issue #39 on `ZKNoxHQ/ETHDILITHIUM` established that the verifier trusts whoever registers an expanded key. This project relies only on keys expanded by `@pqm/pq`, which shared vectors and on-chain tests cover.

**Upstream.**

- **Public issue.** Posted on 2026-12-05 with the maintainer's approval: https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41. It describes the fail-closed bug and the complete fix, and offers a fix PR.

## D-25 TypeScript version — Done

TypeScript is pinned to **6.0.3**. `typescript-eslint` 8.74.0 declares support for TypeScript `<6.1.0`, so newer TypeScript versions wait until it adds support.

## D-26 Gas benchmarks (M1) — Done (measured)

Measured with `forge test --match-contract Benchmarks --isolate`, so each call is a separate transaction. The raw numbers are in `contracts/snapshots/Benchmarks.json`. The figures are execution gas: they do not include the 21,000 base cost or calldata. Costs are at 189 tinybar per gas and $0.045 per HBAR (D-18).

| Operation                                     |       Gas | Hedera mainnet (HBAR) |  USD |
| --------------------------------------------- | --------: | --------------------: | ---: |
| `ZKNOX_falcon.verify` (ERC-7913)              | 3,685,976 |                  6.97 | 0.31 |
| `ZKNOX_falcon.setKey`                         |   293,881 |                  0.56 | 0.02 |
| `ZKNOX_dilithium.setKey` (expanded ML-DSA-44) | 4,837,783 |                  9.14 | 0.41 |
| `PQAuthorizer.register`                       | 4,048,498 |                  7.65 | 0.34 |
| `PQAuthorizer.rotateKey`                      | 4,006,773 |                  7.57 | 0.34 |
| `PQAuthorizer.initiateRecovery` (ML-DSA-44)   | 8,334,147 |                 15.75 | 0.71 |
| `PQAuthorizer.cancelRecovery`                 | 3,734,269 |                  7.06 | 0.32 |
| `PQAuthorizer.finalizeRecovery`               |   312,392 |                  0.59 | 0.03 |
| `PQTreasury.release` (native)                 | 3,576,200 |                  6.76 | 0.30 |
| `PQTreasury.release` (token)                  | 3,577,375 |                  6.76 | 0.30 |
| `PQTreasury.setOperatingAccount` (schedule)   | 3,762,068 |                  7.11 | 0.32 |
| `PQTreasury.associateToken`                   | 3,531,437 |                  6.67 | 0.30 |
| `PQTreasury.setPayoutCap` (schedule increase) | 3,749,688 |                  7.09 | 0.32 |
| `PQTreasury.setPayoutCap` (lower)             | 3,749,160 |                  7.09 | 0.32 |

**Result.** Every operation fits Hedera's 15M gas limit per transaction. Falcon verification cost varies by up to about 0.25M gas from one signature to another. A release costs about 6.8–7.2 HBAR of execution, including about 27,000 gas for the payout cap (D-30) and the recovery-pause check (D-32), which is within the 7.6–8.5 HBAR estimated for a full transaction in D-18. M2 confirms the figure with a real transaction.

The token release in the benchmark uses a test mock in place of an HTS token. On Hedera, the HTS system contract's own cost is added.

## D-27 Testnet deployment cost — Done (dry-run)

`contracts/script/DeployAuthorizer.s.sol` deploys `ZKNOX_falcon`, `ZKNOX_dilithium` and `PQAuthorizer`. It was simulated against both networks on 2026-12-05.

| Network                 | `ZKNOX_falcon` | `ZKNOX_dilithium` | `PQAuthorizer` | Total gas | Estimated cost  |
| ----------------------- | -------------: | ----------------: | -------------: | --------: | --------------- |
| Ethereum Sepolia        |          21.8M |             29.1M |          15.4M |     66.3M | ≈ 0.000062 ETH  |
| Unichain Sepolia (1301) |          3.07M |             4.09M |          2.17M |      9.3M | ≈ 0.0000093 ETH |

- **Sepolia:** Sepolia runs the Glamsterdam upgrade (since 2026-10-06). EIP-8037 charges creating new state about 7 times more gas, but meters it separately from the transaction gas cap, so the deployments still fit.
- **Gas price:** test network gas prices are very low and can spike. The funding request covers prices about 1,000 times higher than these and leaves room for M5 and M6.

## D-28 Testnet deployer and funding — Done

**Deployer.** `0x922fFAB0F7F6E74Ea5d47f1a0DD5F6405Fcfa6DB`.

- **Testnet only.** This key will never be used on any mainnet and must never hold real value. It deploys contracts on Ethereum Sepolia and Unichain Sepolia only.
- **Storage.** It was generated locally and is stored in `contracts/.env`, which git ignores. It has never been printed or committed.
- **Not an operator key.** It has no role in `PQAuthorizer` or `PQTreasury`. Once deployed, contracts have no owner, so this key has no special rights over them.

**Gas prices (30 days to 2026-12-05).**

- **Sepolia.** The base fee is almost zero: the 99th percentile is 0.0007 gwei and the maximum is 0.026 gwei. The priority fee decides the cost. 41% of recent transactions paid less than 0.01 gwei and were included; the median paid 0.05 gwei. Blocks were about half full.
- **Unichain Sepolia.** The base fee is 0.0005 gwei, and tips are about 0.001 gwei.
- **Budget prices.** 0.1 gwei on Sepolia (twice the median tip plus the highest base fee seen). 0.01 gwei on Unichain Sepolia (about 7 times the current price).

**Gas needed.** The deployment figures come from the M1 dry-run (D-27). M5 and M6 are estimates, with one full redeployment included as a contingency.

| Network              | Item                                                                                        |        Gas |
| -------------------- | ------------------------------------------------------------------------------------------- | ---------: |
| Sepolia              | M1: verifiers and `PQAuthorizer`                                                            |        66M |
| Sepolia              | M5: `PQAccount`, `QuantumSafeCheck`, `PQNameMigrator`, 5 accounts and 5 resolver instances  |        85M |
| Sepolia              | M5: 5 subject registrations, root name, 4 subnames, transfers                               |        42M |
| Sepolia              | M5: records (5 batched authorized calls) and about 20 authorized demo actions               |       125M |
| Sepolia              | Contingency: one full redeployment of M5                                                    |       150M |
| **Sepolia**          | **Total**                                                                                   | **≈ 470M** |
| Unichain Sepolia     | M1: verifiers and `PQAuthorizer`                                                            |       9.3M |
| Unichain Sepolia     | M6: hook, 2 test tokens, pool, liquidity, about 15 authorized removals, one ML-DSA recovery |        90M |
| Unichain Sepolia     | Contingency: one full redeployment                                                          |        50M |
| **Unichain Sepolia** | **Total**                                                                                   | **≈ 150M** |

**Amounts**

- **Sepolia:** 470M × 0.1 gwei ≈ 0.047 ETH, so **0.05 ETH**.
- **Unichain Sepolia:** 150M × 0.01 gwei ≈ 0.0015 ETH, plus L1 data fees that are tiny on Sepolia, so **0.01 ETH** (several times the need).
- **Funding route.** The proposal was 0.06 Sepolia ETH in total. The deployer bridges 0.01 ETH to Unichain Sepolia itself (D-29).

**Maintainer decision.** Use the 0.05 Sepolia ETH already funded. The 0.1 gwei budget is well above measured prices, so this covers the Sepolia work and the bridge. Report if the balance runs low.

**After M1 deployment (2026-12-05).**

- **Actual prices paid:** about 0.0505 gwei on Sepolia and 0.0015 gwei on Unichain Sepolia.
- **Balances left:** 0.0374 ETH on Sepolia and 0.00999 ETH on Unichain Sepolia (see `docs/DEPLOYMENTS.md`).
- **Sepolia outlook:** the remaining M5 estimate (about 400M gas) costs about 0.02 ETH at the price actually paid, so 0.0374 ETH is enough.

## D-29 Unichain Sepolia bridge — Confirmed

The deployer bridges ETH from Sepolia to Unichain Sepolia through the canonical OP Stack bridge, by calling `depositETH` on `L1StandardBridgeProxy`.

**Address:** `0xea58fcA6849d79EAd1f26608855c2D6407d54Ce2`. It was checked three ways on 2026-12-05:

- **Unichain's documentation.** "Get Funds on Unichain" lists it as the Sepolia canonical bridge contract.
- **OP Superchain Registry.** `superchain/configs/sepolia/unichain.toml` (chain ID 1301) lists it as `L1StandardBridgeProxy`.
- **On-chain checks.**
  - `OTHER_BRIDGE()` is `0x4200…0010`, the L2 standard bridge predeploy.
  - `messenger().portal()` is `0x0d83dab629f0e0F9d36c0Cbc89B69a489f0751bD`, the registry's `OptimismPortalProxy`.
  - `version()` is 2.8.2, and `paused()` is false.

The deployer's balance on Unichain Sepolia is confirmed before anything is deployed there.

Sources:

- https://developers.uniswap.org/docs/unichain/getting-started/get-funds-on-unichain
- https://github.com/ethereum-optimism/superchain-registry/blob/main/superchain/configs/sepolia/unichain.toml

## D-30 `PQTreasury` payout cap — Done

**Maintainer decision.** Add a per-period payout cap to `PQTreasury`. The contract enforces it even when the signature is valid.

**Design**

- **Per asset.** Each asset has its own cap per period; the native coin uses the zero address. The initial caps are set in the constructor. An asset without a cap cannot be released.
- **Fixed periods.** Periods are `PERIOD` seconds long, numbered `block.timestamp / PERIOD`. Up to twice the cap can therefore leave around a period boundary. This is simpler and cheaper than a rolling window, and the documentation states it.
- **Changing a cap.** `setPayoutCap(token, newCap)` is a signed action. A lower or equal cap applies at once and cancels any pending increase. A higher cap applies only after `CHANGE_DELAY` (D-32).
- **Order of checks.** The cap is checked and recorded before the signature is verified. A release over the cap fails without spending verification gas or using up the nonce.
- **Cost.** About 27,000 extra gas per release.

**Tests.** 11 new tests:

- A valid signature for more than the cap is refused, and the nonce is not used up.
- An asset with no cap cannot be released.
- Releases add up within a period, and the allowance resets at the next period.
- An increase takes effect exactly after the delay.
- A decrease takes effect at once and cancels a pending increase.
- A tampered cap action is rejected.
- Constructor validation.
- Fuzz tests compare the accounting with a reference model over random amounts and times.

**Values (proposed).** For the M2 testnet: a period of 1 day, an increase delay of 3 days, and caps sized to the working float. Mainnet caps are set at M7 from the capital cap.

## D-31 Operator key custody and signing tool — Accepted

**Maintainer decision.** The Falcon key that approves `PQTreasury` actions belongs to the operator and stays offline. It is never available to the agent Worker. The full custody model is in `SECURITY.md`.

**Proposed tool.** A single self-contained HTML page, `tools/operator-signer/signer.html`, opened by double-clicking it.

- **No network.** All code is inlined at build time. A strict Content Security Policy (`default-src 'none'; connect-src 'none'`, scripts allowed by hash) stops the browser from loading or sending anything.
- **Key setup.** The page creates the operator's Falcon, ML-DSA-44 and SLH-DSA keys and saves each one as a passphrase-encrypted file (scrypt and AES-256-GCM). It shows the public commitments needed for registration and signs the registration's proof of possession.
- **Signing.**
  - The operator loads a release request (a small JSON file or pasted text) and their key file.
  - The page rebuilds the action and the digest from the request's fields. It never signs a digest supplied from outside.
  - It shows the request in plain language: action, amount with symbol and decimals, destination, treasury, chain name and ID, nonce, and the key's fingerprint.
  - Treasuries and tokens it does not recognise are refused.
- **Output.** A signature to copy, plus a JSON file. The page checks the signature against the public key before showing it.
- **Coverage.** Every `PQTreasury` and `PQAuthorizer` action: release, set operating account, set payout cap, associate token, rotate key or backup, cancel recovery, and backup-key recovery.

**Alternative.** A VS Code task that runs a Node script with prompt boxes. It needs no browser, but the output appears in a terminal panel.

**Maintainer decision.** Build the offline HTML page in M2.

## D-32 Operating-account timelock and recovery pause — Done

**Maintainer decision.**

- An operating-account change waits for the same delay as a cap increase.
- Starting a recovery with the backup key pauses all payouts until the recovery is finalized or cancelled.

**Design**

- **One delay.** `CAP_INCREASE_DELAY` is renamed `CHANGE_DELAY`. It applies to both cap increases and operating-account changes.
- **Operating-account changes.**
  - `setOperatingAccount(new)` schedules the change. `operatingAccount()` returns the new account only once the delay has passed. The change is written to storage the next time it is used.
  - Signing the current account cancels a pending change.
  - A release signed for the old account still pays the old account during the delay. After the delay, it fails, because the signed recipient no longer matches.
- **Recovery pause.**
  - `release` reverts with `PayoutsPausedForRecovery` while `PQAuthorizer` holds a pending recovery for the operator. The check comes before the cap and the signature, so the nonce is not used up.
  - The pause also holds after the recovery delay has passed, until someone finalizes the recovery (anyone may).
  - Other treasury actions are not paused, so after recovery the new key can cancel a pending redirect and lower caps.
- **Known limit.** The primary key may cancel a recovery, which lifts the pause. `SECURITY.md` explains what this means if the primary key is stolen.

**Tests.** 7 new tests, all using valid signatures:

- The new account applies only after the delay, to the second.
- A release during the delay pays the old account.
- A release signed for the new account fails before the delay and succeeds after it.
- A pending change can be cancelled.
- A release is refused while a recovery is pending, including after the delay. The nonce is not used up.
- Releases resume after the recovery is cancelled, and after it is finalized.

## D-33 Testnet deployments (M1) — Done

`ZKNOX_falcon`, `ZKNOX_dilithium` and `PQAuthorizer` are deployed on Ethereum Sepolia and Unichain Sepolia. All six are verified on Sourcify with an exact match, and checked against the live chains with `script/CheckDeployment.s.sol`. Addresses, transactions and costs are in `docs/DEPLOYMENTS.md`.

`PQTreasury` is not deployed on these networks. It is deployed on Hedera testnet at M2.

## D-34 Hedera testnet budget and deployment (M2) — Done

**Maintainer decision.** The faucet gives 100 testnet HBAR a day, so M2 must fit in 100 HBAR:

- The deployments and the operator registration are unchanged.
- `PQTreasury` is funded with 10 HBAR, enough for one real test payout.
- The agent starts with 30 HBAR.
- The rest is kept for retries.

**Result so far.**

- `ZKNOX_falcon`, `ZKNOX_dilithium` and `PQAuthorizer` cost 13.6 HBAR (7.18M gas). Creating the agent account with 30 HBAR cost 31.1 HBAR. The deployer has about 55 HBAR left.
- The agent's float threshold is lowered from 20 to 10 HBAR, so the smaller balance does not trigger a top-up request at once.
- HashScan's own Sourcify server now redirects to the main Sourcify server, which supports Hedera testnet (chain 296). Contracts are verified there.
- The operator's keys were registered on 2026-12-06 (4.05M gas). The primary key fingerprint matched the one the operator read from the signing page before anything was sent.
- `PQTreasury` was deployed (1.87M gas), verified on Sourcify and funded with 10 HBAR. The deployer has about 35 HBAR left.
- Addresses, transactions and costs are in `docs/DEPLOYMENTS.md`.

## D-35 Patch to `@hiero-ledger/sdk` for Workers — Done

The SDK's browser build hashes transactions with `window.crypto`. Workers have no `window`, so every HCS write failed _after_ it reached consensus, and chunked messages stopped after the first chunk.

- **Fix.** A one-line `pnpm patch` (`patches/@hiero-ledger__sdk@2.91.0.patch`) uses `globalThis.crypto` instead. A global `window` shim was rejected: protobufjs and forge pick their global object by checking for `window`.
- **Reproducible.** The patch file is in git, `pnpm-workspace.yaml` lists it under `patchedDependencies`, and the lockfile records its hash, so every install (including CI's `--frozen-lockfile`) applies it. `packages/hedera/test/sdk-patch.test.ts` runs the SDK's browser SHA-384 code where `window` is undefined, so an upgrade that drops the patch fails CI.
- **Upstream.** Reported as [hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856) on 2026-12-06, with an offer of a PR. Remove the patch once a release includes the fix.
- **Deploy note.** Durable Objects kept running the old code for several minutes after the fix was deployed. After a deploy that changes Durable Object code, check one real write before relying on it.
- **Mirror node.** The topic-message query used `sequencenumber=gt:0`, which the mirror node rejects. It now uses `gte:1`. The unit test had the same wrong URL in its mock, so the test now uses the corrected URL.

## D-36 Ledger corrections and at-most-once costs — Done

HCS entries cannot be changed or deleted, so mistakes are fixed by appending.

- **Correction entries.** An entry of kind `correction` lists the `seq` numbers it voids, with a reason. P&L and reports skip voided entries. The first one (ledger topic, `seq` 7) voids four duplicate compute-cost entries written while the D-35 bug made successful writes report errors.
- **Daily compute cost.** The agent now marks the day as recorded _before_ it writes the entry. A write can reach consensus and still report an error, and a duplicate would overstate costs. A missed day shows in `lastError` on `/status`.
- **Resync.** After rebuilding its state from the mirror node, the ledger counts only the entries after the last checkpoint. It used to count every entry, which caused one extra checkpoint.

## D-37 Operator key files kept out of git — Done

The signing page saves `pqm-primary-falcon512.key.json`, `pqm-backup-mldsa44.key.json` and `pqm-offline-slhdsa.key.json`. None of these matched `.gitignore`. Now:

- `.gitignore` covers `*.key.json`, browser duplicates such as `*.key (1).json`, and `pqm-*key*`, in any folder.
- CI fails if any JSON file in the history contains `"format": "pqm.keyfile.v1"`. The files are encrypted, so gitleaks would not recognise them.
- Operators should still keep key files outside the repository (see `SECURITY.md`).

## D-38 Agent identity written directly over HCS (M2) — Done

- **HCS-14 UAID.** `uaid:aid:7hg8AbeZ196k6krtvbtJ3TtcVzP9uEosbbEoEKBoFj17cyzBdkkd7fciwd3dqCDZJD;uid=0;registry=hol;nativeId=hedera:testnet:0.0.11743476`, derived by the standards SDK from the agent's account.
- **HCS-11 profile.** An AI-agent profile (autonomous; capabilities 9 Market Intelligence and 18 Workflow Automation) that names the ledger and decisions topics, the ML-DSA-44 checkpoint key, `PQTreasury` and `PQAuthorizer`. It is stored as an HCS-1 file on topic `0.0.11757684`. The account memo is `hcs-11:hcs://1/0.0.11757684`.
- **Why not the SDK's inscription path.** `HCS11Client.createAndInscribeProfile` uploads through Kiloscribe, a third-party service. Its sign-in rejected the agent's ECDSA account with HTTP 401. The profile is instead written with the agent's own key, following HCS-1:
  - The topic has a submit key and no admin key, so the profile cannot be changed. A new version gets a new topic and a new memo.
  - The memo is the SHA-256 of the uncompressed JSON, then `:zstd:base64`.
  - Chunk 0 starts with `data:application/json;base64,`.
  - Each chunk fits in one HCS message.
- **Checks.**
  - The standards SDK's `fetchProfileByAccountId`, which reads through Kiloscribe's public CDN, returns the profile with the expected UAID.
  - Rebuilding the file from the mirror node gives a SHA-256 that matches the topic memo.
- **Cost.** About 0.46 HBAR for the topic, three messages and the memo update, paid by the agent.

## D-39 V2 range manager (M3) — Done

**Venue on testnet.** SaucerSwap V2 testnet has a USDC/HBAR 0.15% pool (`0x80A5…1860`, tick spacing 30). token0 is WHBAR and token1 is testnet USDC (`0.0.429274`). It holds about 13 HBAR and 0.19 USDC, so it is thin, but it is traded: an outside account (probably an arbitrage bot) moved the price back within 25 seconds of the deployer's test swap.

**Design.**

- **Pure policy** in `@pqm/strategy`: exact ports of Uniswap's `TickMath` and `LiquidityAmounts` in `bigint`, checked against Uniswap's published values and the live pool's `slot0`.
- **The range follows the inventory.** With both tokens it centres a range on the price (±600 ticks, about ±6%). With HBAR only it places an _ask_ range just above the price, which sells HBAR as the price rises. With USDC only it places a _bid_ range just below. It never swaps to rebalance its inventory: a swap would pay the pool fee and, on a thin pool, move the price against itself.
- **Rebalancing waits for staleness, not just leaving the range.** A one-sided range sits just outside the price by design, and a filled ask range becomes a bid range. A position is stale only when the price is more than `maxDistanceTicks` (150) from its nearest edge. It is then replaced after `staleMinSeconds` (10 minutes), at most once per `cooldownSeconds` (1 hour) and `maxRebalancesPerDay` (6) times a day. Each rebalance costs a mint fee (about $0.05) and gas (about 1.2 HBAR on testnet), so the limits bound that cost. M4 adds a cost-benefit gate.
- **Chain state, not memory.** Each step reads the pool, the agent's position NFTs and its balances from the mirror node. The Durable Object keeps only timers. After any transaction the manager waits 60 seconds (`SETTLE_SECONDS`) for the mirror node, so a mint whose result was missed cannot be repeated.
- **One transaction per step.** A rebalance withdraws in one step and opens the new range in a later one, from the balances the mirror node then shows.
- **The HBAR side is held as WHBAR between positions.** The first position is paid with native HBAR (`msg.value`, then `refundETH`). A withdrawal is one `multicall` of `decreaseLiquidity` and `collect` straight to the agent, so the HBAR side comes back as WHBAR. Later positions are minted from that WHBAR by allowance, and only the mint fee is sent as HBAR. Native HBAR stays as the gas float, which the treasury tops up.
  - **Why not collect into the position manager** and pay out with `unwrapWHBAR` and `sweepToken`, as SaucerSwap's guide does: on testnet the manager is not associated with the pool's USDC token, so `collect` fails with `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`.
  - **Why not unwrap after every withdrawal:** `unwrapWhbar` through SaucerSwap's WhbarHelper costs about 810,000 gas (about 1.2 HBAR), a quarter of a rebalance's cost. The ops tool can still unwrap to wind down (`lp.ts unwrap`).
  - The position manager pays WHBAR from its own HBAR balance when that balance covers the amount, which would spend the mint fee. So WHBAR funds a position only when it exceeds the fee.
- **The empty NFT is kept**, not burned, so its history stays readable and no NFT allowance is needed.
- **Limits.** A reserve of 10 HBAR always stays in the operating account for gas and HCS. At most 5 HBAR (or WHBAR) and 1 USDC go into a position. Allowances to the position manager (USDC and WHBAR) are bounded at ten positions' worth, never unlimited.
- **Gas.** Hedera charges at least 80% of the gas limit. Calls are simulated on the mirror node and sent with the estimate plus 20%. The exception is the mint: the mirror node cannot simulate the HTS NFT mint inside it (`INVALID_NFT_ID`), so it is sent with a fixed 1.1M limit. HTS operations through the EVM are priced from the HTS fee, not the EVM work: an `approve` used about 727,000 gas.

**Ledger entries.** `lp.open`, `lp.withdraw` and `lp.approve` on the decisions topic. On the ledger topic: `cost` with `lp_gas` (the HBAR fee from the transaction's Hedera record) and `venue_fee` (the factory's mint fee in US tinycents), and `revenue` with `lp_fees`. Fees are what `Collect` returned minus the principal `DecreaseLiquidity` released.

**Test flow on testnet.** The ops tool `tools/ops/src/lp.ts` runs the same `RangeManager` outside the Worker (`status`, `step --simulate`, `step`). Its `swap` command lets the testnet deployer trade in the pool, standing in for outside flow so that a range can be crossed on demand.

**Measured on testnet (2026-12-06).**

| Step                                            | Who                  | Gas used | HBAR fee | Notes                                                                                        |
| ----------------------------------------------- | -------------------- | -------- | -------- | -------------------------------------------------------------------------------------------- |
| Mint #551, ask range −76350 to −75750, 5 HBAR   | ops tool (same code) | 673,373  | 1.17     | Plus the mint fee, 1.02 HBAR ($0.05). The 5% fee margin was refunded in the same transaction |
| Withdraw #551 (operator halt)                   | Worker               | 240,353  | 0.42     | Returned 3.63 WHBAR and 0.0667 USDC: outside flow had bought about 1.37 HBAR from the range  |
| Approve USDC, then WHBAR, for the manager       | Worker               | 726,816  | 1.26     | Each; one-time                                                                               |
| Mint #552, centred −76800 to −75570, from WHBAR | Worker               | 704,164  | 1.23     | Plus the mint fee                                                                            |

**Rebalancing on testnet.** Both halves of a rebalance ran live through the Worker: the withdrawal of #551 and the opening of #552 from the tokens it returned. The policy's own rebalance trigger is covered by unit tests but has not fired on testnet yet. An outside account trades the pool back to its reference price within about 25 seconds of any push, and the pool holds only about 0.3 USDC, so the price cannot be held more than 150 ticks away for the 10-minute wait. A controlled attempt (three pushes totalling 9 HBAR by the deployer) reached 118 ticks outside the range before it was traded back. The long-running testnet operation is expected to show a natural rebalance; see `docs/PROGRESS.md`.

Position #551 earned 100 units (0.0001 USDC) of swap fees, recorded as `lp_fees` revenue. A full rebalance (withdraw and mint) costs about 1.65 HBAR of gas plus the $0.05 mint fee, about $0.13 in total at the current rate; that is the bar the M4 cost-benefit gate must clear.

## D-40 Operator alerts on the operator page — Done

The maintainer asked for alerts on the operator page instead of Telegram. Telegram code and secrets are removed.

- Alerts live in the market Durable Object. Each has a stable key (`float-low`, `loop-error`, `lp-error`, `lp-halted`, `request-<id>`), so a lasting condition refreshes one alert and counts repeats instead of adding new ones. Clearing the condition marks the alert resolved. The 20 most recent resolved alerts are kept.
- The operator page lists active alerts by severity, then recent resolved ones, then a summary of the loop, the float and the range manager.
- The page is public, like the HCS ledger it summarises. It shows no secrets; error messages come from the mirror node and the relay.

## D-41 Queued signing requests — Done

The maintainer will sign treasury requests in batches. Previously every pending request took the operator's current on-chain nonce, so only one of them could ever be used.

- A new request takes the next nonce after the highest pending one. The operator page lists pending requests oldest first, which is nonce order, and they must be uploaded in that order: the treasury rejects a nonce out of turn, and the agent's simulation catches it before any gas is spent.
- Each tick, a pending request whose nonce is below the operator's on-chain nonce is marked `expired`, since its signature can never be used.
- The agent still creates at most one automatic top-up at a time. More can be queued through the admin endpoint.

## D-42 V3 order-book client (M3) — Done, no live orders

The brief asks for a V3 order client built against the mainnet API, with signing tested and no live orders (D-03: V3 quoting is a mainnet-only stretch goal).

**What the docs leave out.** The API documentation gives the endpoints and the signature wire format (one mode byte, `0x00` for EIP-712, then the signature), but not the EIP-712 types of an order. They come from the verified source of the mainnet `PartialFillLimitOrderReactor` on Sourcify (`PartialFillLimitOrderLib.sol`):

```
PartialFillLimitOrder(OrderInfo info,PartialFillInputToken input,OutputToken output,bool makerOnly,bool takerOnce,uint32 maxTakerFeePips,uint32 maxMakerFeePips)
OrderInfo(address reactor,address swapper,uint256 nonce,uint256 deadline,address additionalValidationContract,bytes additionalValidationData)
OutputToken(address token,uint256 amount,address recipient)
PartialFillInputToken(address token,uint256 amount)
```

**Design (`packages/hedera/src/orderbook.ts`).**

- **Never sign what the server built without checking it.** The API builds each order and assigns its nonce. Before signing, `checkBuiltOrder` compares the built order with what the agent asked for. It refuses a different reactor, swapper, token or recipient; a larger input; a worse price; a later deadline; any validation contract or data; a missing maker-only flag; and fee caps above the configured maximum. This is the rule the operator's signing tool follows.
- **Maker quotes** (`makerIntent`) snap the size down to the market's size step and the price to whole quote units, rounding asks up and bids down, and refuse orders below the minimum notional (15 USDC on mainnet HBAR/USDC).
- **Cancelling.** Off-chain through the API, or on-chain: `cancelOrder` from the swapper, or `cancelOrderWithSignature`, which any account can relay with the swapper's signed `CancelOrder(bytes32 orderHash,uint256 deadline)`.
- **Off by default.** Building, saving and cancelling throw unless the client is created with `liveOrders: true`. Nothing in this repository sets it; the agent does not use the client yet.

**How the signing was proven (`tools/ops/src/orderbook-check.ts`, 2026-12-06).**

1. **Mainnet, read-only.** `GET /books` and `GET /signature/domain` on the mainnet API. The domain (`PartialFillLimitOrderReactor`, version 1, chain 295, `0xa2c2…b86C`) matches the reactor's own `eip712Domain()`, read through the mainnet mirror node.
2. **Against a deployed reactor.** The reactor verifies signatures through Hedera's account service (HIP-632), so the signer must be a real Hedera account. A throwaway key cannot be checked on mainnet, and this project never uses a mainnet account. So the agent's testnet account signed a test order and a cancellation of it, and the testnet mirror node _simulated_ a relayed `cancelOrderWithSignature` on SaucerSwap's testnet reactor (`0xA09d…7cF0`). The reactor checks both signatures before changing anything.
   - Result: **accepted**. With one byte of the order signature changed: **refused** with `InvalidSignature()` (`0x8baa579f`).
   - Nothing was sent; no order was placed.

**Still open for mainnet** (listed in `docs/MAINNET.md`): the auth challenge's signature scheme is undocumented (the client signs it as an EIP-191 message); the request envelopes of `/orders/build` and `/cancel` are undocumented; onboarding and terms acceptance must be done by the account holder; the token allowance's spender must be confirmed; and live fees differ from the docs (maker 0 pips, taker 1200 pips, minimum 15 USDC on all five markets).

## D-43 The Brain: rules first, a model without tools — Done

The Brain (`apps/agent/src/brain.ts`, pure logic in `@pqm/strategy`) runs every five minutes, more slowly at lower survival tiers. Each run:

1. **Scout, free sources only.** The pool price (every 30-second tick is sampled once a minute for realised volatility), Chainlink HBAR/USD and USDC/USD on Hedera read through the mirror node, and Decrypt and Cointelegraph headlines (titles and links only, refreshed every 15 minutes). A failing source is noted and the others are used.
2. **Strategist, rung 1.** Rules pick `calm`, `volatile`, `news_risk` or `pause`, and say how unsure they are (how close the deciding feature is to its threshold). A pool more than 5% from Chainlink, or stale pool data, is a hard pause.
3. **Rungs 2 and 3, behind the cost-benefit gate.** A paid opinion is bought only when its expected value exceeds 1.5 times its price, within a daily budget (0.05 USD on testnet), and only at survival tiers that allow it. The expected value is the loss a better decision could avoid plus the fees it could keep, scaled by how stale or ambiguous the free data is.
   - **Priced at the caps.** The gate prices a purchase at the per-call cap (0.005 USDC, or 0.08 HBAR), not the seller's lower quote, so it errs towards not buying.
   - **Fee income left out.** The position's fee income per hour is not yet estimated, so the gate counts only avoidable loss. This also errs towards not buying.
   - **No tools.** The model gets a short summary (prices, volatility, news score, the rules' verdict and up to eight headlines, marked as data, not instructions). Its reply must be a JSON object; anything else is discarded. The model can move the mode one step towards caution, or towards calm only when the rules were unsure, and cannot lift a hard pause. It has no tools, so it cannot call anything that moves money. This replaces the Agent Kit policy idea: with no tools there is nothing to police.
4. **Risk.** The agent's value is marked to market each run (native HBAR, WHBAR, the position and USDC at the pool price, in USD at Chainlink's HBAR price). P&L over the last hour and day is net of treasury deposits. A loss over 0.25 USD in an hour or 0.75 USD in a day closes the position. Data older than 15 minutes, or a value over the capital cap (D-47), stops new positions. A one-sided inventory or an oversized position cuts the size.
5. **Adaptive survival.** On the agent's own value (not the treasury's), on testnet: lean below 12 HBAR, critical below 8, terminal below 4. Lower tiers widen ranges, cut size, step down the inference ladder and slow the Brain. At terminal the agent withdraws, posts a final statement to the decisions topic, seals both ledgers with an ML-DSA checkpoint and stops.

**Output.** A directive the range manager applies on every step until the next run: width, distance before a range counts as stale, a centre offset against inventory imbalance, a size fraction, whether new positions are allowed, and whether to close now. A directive older than the data-age limit stops new positions.

**What goes on HCS.** A `brain.decision` entry on the decisions topic when the mode or the directive changes, whenever a paid input is considered, and at least hourly. It carries the features, the gate's numbers and verdict, the model's opinion and the Risk reasons. A `mark` entry (the valuation and P&L) on the ledger topic hourly. Every paid input is an `x402_inference` cost entry with the settling transaction.

**Live (2026-12-06).** On a quiet testnet market the gate skips: expected value 0.0007 USD against a threshold of 0.0075 USD. To prove the path, the operator forced one labelled purchase through the admin endpoint. The Worker paid Rhizo 0.063 HBAR from the agent's account (`0.0.7162784@1796542310.839344563`) and got back a valid `calm` opinion. The ledger entry is marked `forced: true`.

## D-44 One patched Hedera SDK across the workspace — Done

`@x402/hedera` 2.33.0 depends on `@hiero-ledger/sdk` 2.90.1. The workspace uses 2.91.0 with the Workers patch (see the upstream issue in `EXTERNAL_SERVICES.md`). Two copies would duplicate a 1 MB dependency in the Worker and give the x402 signer the unpatched SDK. A pnpm override pins 2.91.0 for everything. The x402 client signs and settles with it on testnet.

## D-45 The x402 signal endpoint — Done

- **What it sells.** `GET /signal/:pair` (only `HBAR-USDC` today) returns the Brain's latest view: mode, rationale, confidence, realised volatility, news score, pool and Chainlink prices, their deviation, and the range the agent would quote with its half-spread. It is the same data the agent trades on, from the same run.
- **Price.** 0.01 USDC or 0.1 HBAR a call, paid to the agent's account and settled by the Blocky402 testnet facilitator, which pays the transaction fee. The agent's cost per call is a Durable Object read; the price is set at the cost of the paid inference it may contain, plus a margin.
- **No charge for errors.** An unknown pair, a disabled endpoint or a signal not yet computed are answered before the payment step.
- **Revenue accounting.** Each settled sale is an `x402_sales` revenue entry with the payer and the transaction. Payers in `BUILDER_ACCOUNTS` (a Worker secret) and the agent itself are labelled `test: true` and are excluded from counterparty revenue.
- **Live (2026-12-06).** The deployer bought one signal for 0.1 HBAR (`0.0.7162784@1796542288.998393131`). It was recorded as a test sale.
- **Server details.** The x402 server is built on first use, because Workers allow no I/O outside a request. A free `GET /signal` describes prices, network and payee for clients deciding whether to buy. Usage is documented in `docs/SIGNAL.md`.

## D-46 The public hostname is one config value — Done

The endpoint can declare x402 Bazaar discovery metadata, so that a facilitator catalogues it after a sale, and the HOL registry profile can list it. Both publish the Worker's address. Until 2026-12-06 they were held back because the `workers.dev` address contains the Cloudflare account's subdomain, a personal name. On 2026-12-06 the operator chose to publish that address as it is.

The address is set once, as `agent.publicUrl` in the network configuration. The ENS endpoint records (D-49), the x402 discovery metadata (`signal.discoverable` is now on), the agent's HCS-11 profile and the demo links all derive from it. A test fails if a document names another host for the agent. Moving to a custom domain is therefore a single change: edit `publicUrl`, update the Worker route, rerun `ens-fleet.ts` (it re-signs the changed records) and the profile update.

## D-47 Capital cap as a secret, failing closed — Done

The capital cap (the most value the agent may hold before it stops opening positions) is the Worker secret `CAPITAL_CAP_USD`, so the mainnet value never appears in the repository. If the secret is missing or malformed, Risk opens no new positions and the operator page shows a warning. Testnet uses a value well above the agent's holdings.

## D-48 ENSv2 integration details (M5) — Done

Read from `ensdomains/contracts-v2` at v1.0.1 and checked read-only on Sepolia on 2026-12-06. Paths are relative to `contracts/src/` in that repository.

**Registering the fleet name** (`ETHRegistrar` `0xf633…a3d3`)

- `makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)` is `keccak256(abi.encode(...))`. Wait at least 60 s after `commit`, then call `register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)`.
- The caller pays (it must `approve` the registrar first); the owner can be another address. MockUSDC `0x240b…14aa` can be minted by anyone. A 5+ letter name costs 0.61 USDC for the 28-day minimum and 8 USDC for a year.
- The registrant gets `SET_SUBREGISTRY`, `SET_RESOLVER` (each with its admin role) and `CAN_TRANSFER_ADMIN`. It does not get renew or unregister.
- Names are minted as ERC-1155 tokens. A contract owner must accept the mint, and every later re-mint: changing roles in the regeneration set burns the token and mints it again under a new ID.

**Subnames.** A `UserRegistry` proxy is deployed through `VerifiableFactory` `0xda70…2991` with `deployProxy(implementation, salt, initData)`. The implementation is `0x0822…a126`, redeployed on 2026-11-11; the 2026-10-01 build is outdated. The initializer is `initialize(Grant[])`.

- The proxy is attached with `ETHRegistry.setSubregistry`.
- Subnames are created with `register(label, owner, registry, resolver, roleBitmap, expiry)`.
- **Independence.** A holder of `SET_RESOLVER`, `SET_SUBREGISTRY`, `UNREGISTER` or `UPGRADE` at the registry's root controls every subname. So the fleet name's account gets only `REGISTRAR`, `RENEW` and `SET_PARENT` on the fleet registry.

**One resolver per agent.** A `PermissionedResolver` proxy (implementation `0x115e…2b2c`) is deployed through the same factory with `initialize(Grant[], bytes[] calls)`. The initial records can be written in `calls` without holding a role.

- Setters take the DNS-encoded name: `setText(name, key, value)` and `setAddress(name, coinType, bytes)`.
- A root `UPGRADE` holder can replace the resolver's logic, so only the agent's own `PQAccount` holds roles on its resolver.

**Roles and counting.** Roles are 64 four-bit slots; an admin role is the same role shifted left by 128. Root roles (resource 0) apply to every resource.

- There is no on-chain list of role holders, but `roleCount(resource)` gives an exact count per role (at most 15). So a contract can check a candidate list supplied by the caller: if the number of listed holders equals the count, the list is complete.
- **Limits.** ERC-1155 operators (`setApprovalForAll`) inherit the owner's roles without being counted. Per-key resolver roles live on unbounded resources, so only named keys can be checked. `QuantumSafeCheck` handles both, as described in its NatSpec.

**Above the fleet name.** `ETHRegistry` is not upgradeable. Its registrar holds only `REGISTRAR` and `RENEW` at the root. The `eth` token in the `RootRegistry` is controlled by an ENS-operated EOA that can repoint all of `.eth`. This is the governance boundary in D-15.

## D-49 The fleet's names, records and pay-by-name checks (M5) — Done

**Names.** `pqmarkets.eth` is the fleet name, with `scout`, `strategist`, `risk` and `mm` below it. Each agent name has its own `PQAccount` (`PQAccountFactory`, salt 0) for its own `PQAuthorizer` subject, and its own `PermissionedResolver` on which only that account holds roles.

- **Root custody (operator's decision, 2026-12-06).** `pqmarkets.eth` belongs to the operator's `PQAccount`, controlled by the operator's offline Falcon key, the same key that approves treasury releases. The name was registered straight to that account's deterministic address (`PQAccountFactory.predict` for the operator's subject), so no other key held it at any point. The operator registers its existing keys on Sepolia and approves the agent names in one signing session; the signing tool decodes every call of such a batch and refuses anything else.
- **Agent keys.** The agents' Falcon-512 and ML-DSA-44 keys come from one secret, `AGENT_PQ_SEED`, through `deriveAgentKeys(seed, label)`. The seed is a Worker secret, with a copy in the builder's git-ignored `.dev.vars`. A key derived from it holds no root power.
- **Delegation (Enhanced Access Control).** The operator's account holds `REGISTRAR`, `RENEW`, `SET_PARENT`, `SET_RESOLVER` and `UNREGISTER` on the fleet's `UserRegistry`. It can create and renew agent names, and repoint or revoke the name of a compromised agent. Each agent account owns its name with no registry roles and holds every role on its own resolver, so it can edit its own records and nothing else. Nobody holds `UPGRADE` on the registry.
- **Registration.** The fleet name is registered for one year and paid in MockUSDC. The registry and resolver are set at registration.
- **Retired.** A first run, on 2026-12-06, derived a `fleet` subject from the seed for the root. It was stopped before that key received the name. Its subject, account, resolver and registry are listed under `retired` in `ens-sepolia.json` and hold no power over any live name.

**Records** (keys from the draft ENSIPs where they exist, otherwise `pqm.*`):

| Record                                                                 | Value                                                                                           |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `agent-context` (ENSIP-26)                                             | What the agent does                                                                             |
| `agent-registration[<ERC-7930 registry>][<id>]` (ENSIP-25)             | `"1"`: the agent's entry in the ERC-8004 identity registry on Sepolia, owned by its `PQAccount` |
| `accounts[296]`, `accounts[296][<addr>]`, `accounts-chains` (ENSIP-28) | The agent's Hedera EVM address, with that key's EIP-712 consent (one year)                      |
| address, coin type `0x80000128` (ENSIP-11, chain 296)                  | The agent's Hedera EVM address                                                                  |
| `pqm.hedera`                                                           | `hedera:testnet:0.0.11743476`                                                                   |
| `pqm.payment`                                                          | Accepted assets, most preferred first, as CAIP-19: testnet USDC, then HBAR                      |
| `pqm.hcs`, `pqm.uaid`                                                  | The HCS ledger and decision topics, and the HCS-14 agent ID                                     |
| `pqm.pq-key`                                                           | Subject ID, code hash of the Falcon key pointer, and the authorizer                             |
| `pqm.signed`, `pqm.records-sig`                                        | The records covered, and a Falcon-512 signature over them                                       |
| `status`                                                               | Live state; not signed                                                                          |

- **Record signature.** The digest is `keccak256(abi.encode(keccak256("pqm.ens.records.v1"), chainId, namehash, owner account, refs, values))`. The name's key signs it through the account's ERC-1271, so a client checks it with one `eth_call` to `isValidSignature`, and the Falcon verification runs on chain. A signature copied to another name or account fails.
- **Endpoints.** `agent-endpoint[web]` (ENSIP-26) points to the name's page on the agent's `/ens` view, and `mm` also carries `agent-endpoint[x402]`, the paid signal. Both come from `agent.publicUrl` (D-46) and are covered by the records signature. Pay-by-name pays the signed Hedera account directly.

**Pay-by-name** (`@pqm/ens` `inspectAgent`, demo `tools/ops/src/pay-by-name.ts`). It refuses to pay unless all of the following hold:

1. `QuantumSafeCheck.check` passes. The candidate list is the owners of each level, so any other role holder makes the counts disagree and the check fails.
2. The records signature verifies for the name's owner.
3. `pqm.pq-key` matches the subject and key pointer the authorizer holds for the owner.
4. The key matches the one pinned on first use.

ENSIP-28 consents are verified and shown, but they never choose the payee: per ENSIP-28 an operated account is not a payment address.

**Demo names the client refuses.**

- `pqrnarkets.eth` is a lookalike owned by an ordinary key, with `mm`'s records and signature copied.
- `pqmarkets-mm.eth` was registered by an ordinary key and moved into a `PQAccount` with `PQNameMigrator`, so it passes the ownership check. Its records were copied from `mm` with the payee swapped, so its signature fails.

## D-50 Code deposit costs 1,530 gas per byte on Sepolia (EIP-8037) — Done

Creating one `PQAccount` cost 9,009,303 gas on Sepolia on 2026-12-06 (transaction `0x2ab7b053…9012`), against 1.2M in Foundry. A replay with `cast run` shows 8,682,464 gas inside the account's creation, almost all of it the code deposit: 5,666 bytes × 1,530 gas = 8,668,980 gas. The remaining 13k gas is the constructor itself.

1,530 gas per byte is the code deposit price of [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037) (state creation gas cost increase), part of the Glamsterdam upgrade and live on Sepolia. The previous price was 200 gas per byte. Foundry's local EVM still prices code at 200 gas per byte, so it is not a measurement error and there is no local configuration to fix. Local gas reports understate deployment costs on Sepolia, and on mainnet once Glamsterdam activates there; call costs are unaffected.

Consequences: each subject registration (an SSTORE2 key pointer of about 1 KB, plus a Falcon verification) costs about 5.6M gas, and each resolver with its initial records about 14.6M. At Sepolia's 0.001 gwei this is negligible. Before mainnet, accounts become minimal proxies (Backlog).

## D-51 The Uniswap v4 hook (M6) is cut — Done

On 2026-12-06, with three hours left in the hackathon, the maintainer froze scope and allowed M6 only if the hook could be deployed to Unichain Sepolia and pass its tests within 45 minutes. No hook code existed yet: v4 dependencies, hook address mining, the hook itself, its tests and the deployment would not fit reliably in that window. The milestone is cut. Only `PQAuthorizer` (and its verifiers) remains deployed on Unichain Sepolia. The README and the prize checklist no longer claim a Uniswap integration, and no `FEEDBACK.md` is written.

## D-52 The Brain reviews the open position after each run — Done

Position #552 was opened by the range manager's rules before the Brain existed, and the range manager replaced a position only when the price left it. After each Brain run, the next range-manager step now compares the open position with the range the Brain would choose for the current regime (its half-width and centre offset). If the half-width or the centre differs by more than a quarter of the chosen half-width, and Risk allows new positions and the rebalance cooldown and daily limit allow it, the position is withdrawn and reopened at the chosen range. Otherwise it is kept. Either way a `brain.review` entry on the decisions topic records the inputs, the comparison, Risk's verdict and the transactions. A quarter of the width keeps small drifts from costing a mint fee.

First result, 2026-12-06. The Brain run was triggered manually from the admin route (`POST /admin/brain/run`, no forced paid input) so the review would happen within the demo window; the decision and its execution were the agent's own. In the volatile regime the Brain chose a half-width of 1,515 ticks against #552's 615 (threshold 375), so #552 was withdrawn (`0xd4fec039…`) and #562 opened at [-77580, -74550] (`0xceb9dd00…`).

## Changes accepted on 2026-12-05

The maintainer accepted proposals 1–10 from the M0 report, with the adjustments recorded in D-03, D-05, D-13, D-15, D-18, D-20 and D-21. Brief revision 2 reflects all of them.

## Backlog

- **Deploy `PQAccount`s as minimal proxies (before any mainnet ENS use).** A `PQAccount` (5.7 KB) costs 9.0M gas to create on Sepolia, because of EIP-8037 (D-50). A clone with immutable arguments (the subject ID) would deploy for a few hundred thousand gas. Sepolia gas is close to free, so the testnet fleet keeps full deployments. Added on 2026-12-06.

- **Backup-key freeze on `PQTreasury` (revisit after M7).** Give the ML-DSA-44 backup key a freeze on `PQTreasury` that only the backup key can lift. Today the primary key can cancel a recovery, which also lifts the recovery pause (D-32). A stolen primary key can therefore keep stopping a recovery. With a freeze held by the backup key, it could not. Added on 2026-12-05 at the maintainer's request.

- **Separate passphrase for the backup key file (before mainnet).** The signing page encrypts all three key files with one passphrase. For mainnet, let the operator choose a separate passphrase for the backup key file (and the SLH-DSA file stored with it), so one leaked passphrase cannot unlock both the primary and the backup. Added on 2026-12-06 at the maintainer's request.

## Open questions

None.

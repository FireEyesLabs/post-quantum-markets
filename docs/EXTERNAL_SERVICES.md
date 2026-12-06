# External services

Engineering principle 1 in the brief says to read from chains and contracts wherever possible. An external service is used only when there is no on-chain or self-computed alternative. Every service the project uses, or plans to use, is listed here with:

- why it is needed
- whether it costs money and how
- what happens if it fails

Status at M0 (2026-12-05):

- **Planned**: chosen and checked, not yet integrated.
- **Candidate**: checked, but the choice is not final.

## 1. Infrastructure

| Service                                                                                             | Use                                                                                    | Why it is needed                                                             | Cost                                                                                                                                           | Status                   | If it fails                                                                         |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| Cloudflare Workers + Durable Objects                                                                | Agent runtime, x402 server, dashboard hosting                                          | Brief §5.1                                                                   | Workers Paid plan, $5/month, recorded in the ledger as an amortised compute cost (DECISIONS D-02). The Free plan caps CPU at 10 ms per request | Planned                  | The agent stops. Risk posts a final statement on its next run                       |
| Hedera consensus nodes (gRPC-web proxies built into `@hiero-ledger/sdk`)                            | Submitting HCS messages and Hedera transactions                                        | No alternative: this is the network itself                                   | Network fees, paid by the agent                                                                                                                | Planned                  | The SDK retries on other nodes                                                      |
| Hedera mirror node (`{mainnet,testnet}.mirrornode.hedera.com`)                                      | Balances, transaction history, HCS reads, read-only contract calls (`/contracts/call`) | The network's own read layer. Free balance queries were removed from the SDK | Free, no key. Throttled at 50 requests/s per IP on mainnet                                                                                     | Planned                  | Back off. A second mirror provider (LinkPool, Validation Cloud) is the fallback     |
| Hedera JSON-RPC relay: Hashio (primary), thirdweb public RPC (`295/296.rpc.thirdweb.com`, failover) | EVM calls and deploys from `viem` and Foundry                                          | EVM access to Hedera                                                         | Both are free and need no key (checked 2026-12-05). Hashio is intended for development use                                                     | Planned (DECISIONS D-19) | `viem` fails over automatically. HCS and mirror node reads do not depend on the RPC |
| Ethereum Sepolia RPC                                                                                | ENS deploys and reads                                                                  | No alternative                                                               | Free public RPC (publicnode) or a keyed provider                                                                                               | Planned                  | Switch the RPC URL                                                                  |
| Unichain Sepolia RPC (`https://sepolia.unichain.org`)                                               | Uniswap v4 hook                                                                        | No alternative                                                               | Free and rate-limited                                                                                                                          | Planned                  | Switch to another provider                                                          |

Sources:

- https://developers.cloudflare.com/workers/platform/limits/
- https://docs.hedera.com/hedera/sdks-and-apis/rest-api
- https://docs.hedera.com/hedera/core-concepts/smart-contracts/json-rpc-relay
- https://developers.uniswap.org/docs/unichain

## 2. Trading venue

| Service                                                                             | Use                                                                                      | Why it is needed                                                                                                           | Cost                                                                                                                                            | Status                                                                                            | If it fails                                                 |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| SaucerSwap V2 contracts (Factory, NonfungiblePositionManager, SwapRouter, QuoterV2) | Main venue: managing a concentrated-liquidity range                                      | The venue itself, read and written directly on-chain                                                                       | $0.05 mint fee for each mint or increase (read on-chain via `mintFee()`), plus network fees. Liquidity providers keep 5/6 of the 0.15% pool fee | Planned                                                                                           | Withdraw the range and pause                                |
| SaucerSwap REST API (`api.saucerswap.finance`)                                      | Pool lists and historical volume for analysis only. Pool state comes from on-chain reads | Convenience. On-chain reads are the primary source                                                                         | Free, no key, per-IP rate limit. No API terms found                                                                                             | Candidate                                                                                         | Use on-chain reads only                                     |
| SaucerSwap V3 order-book API (`orderbook-api.saucerswap.finance`)                   | M7: maker-only quotes on HBAR/USDC                                                       | The order book matches orders off-chain, so the API cannot be avoided. Settlement is on-chain through the reactor contract | 0 maker fee, 0.12% taker fee. Minimum order 15 USDC. Needs a wallet login and account onboarding                                                | Client built and signing proven (D-42); no live orders. Mainnet only: the testnet API returns 503 | Cancel on-chain through the reactor contract. V2 stays live |

Sources:

- https://docs.saucerswap.finance/developerx/contract-deployments
- https://docs.saucerswap.finance/developers/v2/liquidity/liquidity-position-fee.md
- https://docs.saucerswap.finance/api-reference/overview.md
- https://docs.saucerswap.finance/protocol/saucerswap-v3.md
- https://docs.saucerswap.finance/protocol/saucerswap-v3/fees.md

## 3. Free data (resolver tiers 1 and 2)

| Source                                                                       | Tier | Data                                             | Terms and cost                                                                                                                                        | Status                                           |
| ---------------------------------------------------------------------------- | ---- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| SaucerSwap V2 pool contracts, read through the mirror node `/contracts/call` | 1    | `slot0`, `liquidity`, fee; the agent's own fills | Free. On-chain data                                                                                                                                   | Planned (tested by reading `slot0` on USDC/HBAR) |
| Mirror node `/network/exchangerate`                                          | 1    | Network HBAR/USD rate                            | Free                                                                                                                                                  | Planned                                          |
| Chainlink Data Feeds on Hedera (HBAR/USD, USDC/USD)                          | 2    | Independent price reference                      | Free to read with `eth_call` through the mirror node. Testnet proxies: HBAR/USD `0x59bC…2B4a`, USDC/USD `0xb632…B6B5` (8 decimals, 24-hour heartbeat) | In use (M4)                                      |
| Decrypt RSS (`decrypt.co/feed`), Cointelegraph RSS                           | 2    | Headlines for the `news_risk` mode               | No RSS clause found in their terms. Only the headline, link and timestamp are stored                                                                  | In use (M4). Refreshed every 15 minutes          |
| CoinDesk RSS                                                                 | 2    | Headlines                                        | Returned 429 to automated requests                                                                                                                    | Not used                                         |
| The Block RSS                                                                | —    | —                                                | Its terms allow use only in RSS readers                                                                                                               | **Excluded**                                     |
| CoinGecko Demo API                                                           | 2    | Cross-check prices                               | Needs a free key; 100 calls/min                                                                                                                       | Not planned. Only if Chainlink is unavailable    |

Uniswap pool prices are not used. Uniswap is not deployed on Hedera (see DECISIONS D-09).

Sources:

- https://docs.chain.link/data-feeds/price-feeds/addresses?network=hedera
- https://www.theblock.co/terms-service
- https://docs.coingecko.com/docs/common-errors-rate-limit

## 4. Paid data and inference via x402 (resolver tier 3)

The agent pays for all of these from its own Hedera account. Every one is gated by the cost-benefit check, and each buy-or-skip verdict is logged to HCS. The prices below come from the live 402 responses on 2026-12-05.

| Seller  | Endpoint                                                             | What it sells                                                                        | Price                                                                                                                             | Networks                           | Status                                                                                                                                                          |
| ------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rhizo   | `https://api.rhizo.reza.dev/v1/chat/completions` (OpenAI-compatible) | Rung 2: small models such as `nvidia/nemotron-3-super-120b`. Rung 3: frontier models | **0.003 USDC per request**, or 6,901,530 tinybar (about 0.069 HBAR). Frontier models are priced per token and run on mainnet only | `hedera:testnet`, `hedera:mainnet` | In use (M4) for rung 2 (`nvidia/nemotron-3.5-bolt`), behind the gate. Testnet HBAR price on 2026-12-06: 6,308,845 tinybar. Third party; operator not identified |
| Vouch   | `usevouch.fly.dev/v1/price`, `/v1/signal`                            | Price and news-sentiment signals                                                     | $0.005 USDC on mainnet; $0.004 on testnet (`/price`)                                                                              | testnet, mainnet                   | Candidate                                                                                                                                                       |
| oracle7 | `oracle7-production.up.railway.app/quote/:pair`                      | Quotes                                                                               | 0.01 HBAR                                                                                                                         | testnet only                       | Candidate (testnet demo only)                                                                                                                                   |

If every seller is unavailable, the inference ladder falls back to rung 1 (deterministic rules) and logs that. Paying sellers on Base or Solana would need bridged funds, which breaks the "pays from its own Hedera account" rule, so they are not used.

Sources:

- https://api.rhizo.reza.dev/v1/models
- https://api.blocky402.com/discovery/resources

## 5. Payments infrastructure

| Service                                                                  | Use                                                                                     | Cost                                                                                                                                                        | Status                                                          | If it fails                                                                 |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Blocky402 facilitator (`api.blocky402.com`, `api.testnet.blocky402.com`) | Verifies and settles x402 payments for the agent's signal endpoint. It is the fee payer | No fee schedule published. Testnet is limited to 100 requests/min per IP. Mainnet works without a key today, though its own docs say a key is "coming soon" | In use (M4): settles signal sales and the agent's own purchases | Switch to Launa (mainnet needs a free account) or `x402.org` (testnet only) |
| `@x402/hono`, `@x402/hedera`, `@x402/core` 2.33.0                        | Server middleware and client signer                                                     | Open source                                                                                                                                                 | Planned (tested in `workerd`)                                   | Fall back to the hand-written 402 → `/verify` → `/settle` flow              |

Sources:

- https://docs.hedera.com/solutions/ai/x402/facilitators
- https://blocky402.com/docs/networks
- https://blocky402.com/docs/authentication
- https://github.com/coinbase/x402

## 6. Identity and discovery

| Service                                                                                    | Use                                                                             | Cost                                                                  | Status                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| HOL Registry Broker (`hol.org/registry/api/v1`), `hashgraph-online` registry               | Mainnet identity: HCS-14 UAID plus an HCS-11 profile, and the directory listing | Credits paid in HBAR. Amount to be quoted at M2 via `/register/quote` | Planned (DECISIONS D-21). Registration runs from a one-off Node script |
| ERC-8004 IdentityRegistry on Hedera testnet (`0x8004A818BFB912233c491871b3d84c89A494BD9e`) | Optional extra identity on testnet                                              | Gas only                                                              | Optional. Not deployed on Hedera mainnet                               |
| Blocky402 Bazaar                                                                           | Discovery of the paid signal endpoint                                           | Included with the facilitator                                         | Ready, switched off until the Worker has a neutral hostname (D-46)     |
| ENS (Sepolia)                                                                              | Agent names and records. Contracts only, no external API                        | MockUSDC (anyone can mint) plus Sepolia gas                           | Planned                                                                |

Sources:

- https://github.com/erc-8004/erc-8004-contracts
- https://hol.org/docs/standards/hcs-14/
- https://hol.org/registry/api/v1/openapi.json
- https://docs.ens.domains/learn/deployments/

## 7. Notifications

| Service | Use | Cost | Status |
| ------- | --- | ---- | ------ |

## 8. Libraries pinned to specific commits (not services, but external code)

| Code                                                           | Version                                                                         | Audit status                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `@noble/post-quantum`                                          | 0.7.1                                                                           | Self-audited at 0.6.1, April 2026. Not independently audited |
| ZKNOX ETHFALCON `ZKNOX_falcon`                                 | `main` @ `5d60fa1`, plus the noble wrapper from `feat/noble-signer` @ `963967d` | Not audited (the repository says so)                         |
| ZKNOX ETHDILITHIUM `ZKNOX_dilithium` (backup key, if approved) | `main` @ `f9f4fe1`                                                              | Not audited                                                  |
| ENS contracts-v2                                               | v1.0.1                                                                          | See the ENS documentation                                    |
| Uniswap v4-core, OpenZeppelin uniswap-hooks                    | v4.0.0; periphery pinned at `7ebd04b`                                           | v4-core is audited                                           |

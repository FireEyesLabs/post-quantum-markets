# Post-Quantum Markets

A self-funding market-making agent on Hedera, secured with post-quantum signatures. It provides HBAR/USDC liquidity on SaucerSwap V2, sells its market signal to other agents over x402, records every cost, sale and decision on public HCS topics, and can only draw on its treasury with a Falcon-512 signature from its offline operator. Its agents are named on ENSv2, and a client checks on chain that a name is controlled only by post-quantum keys before paying it.

> **Testnet only.** Everything runs on Hedera testnet and Ethereum Sepolia. Nothing is deployed to mainnet. See [Scope and limitations](#scope-and-limitations).

**Live demo: [pqm-agent.jayden-3af.workers.dev](https://pqm-agent.jayden-3af.workers.dev)**, the agent's landing page with its current state and links to every page below.

| Page                                                                                                                                 | What it shows                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| [`/ens`](https://pqm-agent.jayden-3af.workers.dev/ens)                                                                               | Check any ENS name with the pay-by-name checks; the fleet; moving a name into a PQ account |
| [`/status`](https://pqm-agent.jayden-3af.workers.dev/status)                                                                         | The agent's live state: loop, Brain directive, position, ledgers                           |
| [`/signal`](https://pqm-agent.jayden-3af.workers.dev/signal)                                                                         | The paid market signal (x402), its price and format ([docs](docs/SIGNAL.md))               |
| [`/operator`](https://pqm-agent.jayden-3af.workers.dev/operator)                                                                     | The operator's page: alerts, signing requests waiting for the offline key                  |
| [Ledger topic](https://hashscan.io/testnet/topic/0.0.11743477) and [decisions topic](https://hashscan.io/testnet/topic/0.0.11743478) | Every cost, sale, mark and decision, hash-chained and signed with ML-DSA-44                |

All links derive from one configuration value, `agent.publicUrl` in [`packages/shared/config/testnet.json`](packages/shared/config/testnet.json).

## Findings

Building this turned up three problems that affect anyone doing the same. Each is reported or documented with numbers.

- **ZKNOX ML-DSA keys never verify on chain** ([ZKNoxHQ/ETHDILITHIUM#41](https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41)). The upstream JavaScript helper expands ML-DSA public keys without the NTT and the 2^13 shift that `ZKNOX_dilithium` expects, so its keys never verify. We tested that it fails closed (a valid signature is rejected) and fixed the expansion in `@pqm/pq`, using FIPS 204 Algorithm 41 (D-24).
- **The Hiero JavaScript SDK breaks HCS writes on Cloudflare Workers** ([hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856)). Its browser build hashes with `window.crypto`, which Workers do not have. Every HCS write failed after it had already reached consensus, and chunked messages stopped after the first chunk. A one-line patch, pinned in the lockfile and covered by a test, fixes it until upstream does (D-35).
- **Contract code is now 7.65× more expensive to deploy on Sepolia** ([EIP-8037](https://eips.ethereum.org/EIPS/eip-8037)). Code deposit costs 1,530 gas per byte, up from 200. Creating one 5,666-byte `PQAccount` measured 8,682,464 gas on Sepolia, against about 1.2M in Foundry, whose EVM still charges 200 per byte (5,666 × 1,530 = 8,668,980). Local gas reports understate deployments on upgraded networks (D-50).

**Key numbers**

| What                                                       | Value                                                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Falcon-512 verification on chain (`ZKNOX_falcon.verify`)   | 3.69M gas                                                                                                                                   |
| One treasury release on Hedera testnet (Falcon-authorised) | 3.78M gas, 6.59 HBAR fee ([tx](https://hashscan.io/testnet/transaction/0xf779a080a9849d86422df1ec9bc579f0a0c72339859aff449cee9ad378587a90)) |
| Signature sizes                                            | Falcon-512: 656 B (666 padded); ML-DSA-44: 2,420 B                                                                                          |
| Tests                                                      | 187 TypeScript, 103 Foundry                                                                                                                 |
| Key recovery delay (`PQAuthorizer.RECOVERY_DELAY`)         | 2 days                                                                                                                                      |
| Treasury setting changes (`PQTreasury.CHANGE_DELAY`)       | 3 days                                                                                                                                      |
| Treasury payout period                                     | 1 day, capped at 100 HBAR and 100 USDC                                                                                                      |

## How it works

```mermaid
flowchart LR
  subgraph CF["Cloudflare Worker (apps/agent)"]
    Loop["Market loop<br/>(Durable Object alarm, 1 min)"]
    Brain["Brain (5 min)<br/>rules → cost-benefit gate → paid model<br/>→ Risk → directive"]
    LP["Range manager"]
    Sig["x402 signal endpoint"]
    Ledger["Ledger DO<br/>hash chain + ML-DSA-44 checkpoints"]
  end
  Data["Free data: Chainlink on Hedera,<br/>news feeds, pool price"] --> Brain
  Paid["Paid model over x402<br/>(only past the gate)"] <--> Brain
  Brain -- directive --> LP
  Loop --> LP
  LP --> Saucer["SaucerSwap V2<br/>HBAR/USDC (Hedera testnet)"]
  Buyers["Other agents"] -- "x402 payment" --> Sig
  Sig --> Ledger
  Brain --> Ledger
  LP --> Ledger
  Ledger --> HCS["HCS topics<br/>ledger + decisions"]
  Operator["Operator, offline<br/>Falcon-512 key"] -- "signed release" --> Treasury["PQTreasury<br/>(Hedera)"]
  Treasury -- "top-up" --> Loop
  Operator -- "owns" --> ENS["pqmarkets.eth (ENSv2, Sepolia)<br/>scout · strategist · risk · mm"]
  Client["Payer"] -- "QuantumSafeCheck + signed records" --> ENS
```

- **The agent** has its own Hedera account. It earns swap fees and x402 sales, and it pays for gas, compute and paid inputs. Every one of these is an entry on the ledger topic, with its settling transaction ([ECONOMICS.md](docs/ECONOMICS.md)).
- **How it decides.** Every five minutes the Brain reads free data, classifies the market (calm, volatile, news risk, pause), and buys a model's opinion only when a cost-benefit gate says the expected value exceeds its price. Risk then applies loss limits, the capital cap and survival tiers, and the Brain hands the range manager a directive: range width, centre offset, size, whether to open or close. Each run is a `brain.decision` entry with its inputs, the gate's numbers and the Risk reasons.
- **Post-quantum authorization.** `PQAuthorizer` verifies Falcon-512 signatures on chain (ZKNOX verifiers). The treasury releases funds only on the operator's Falcon signature, made in an offline single-file signing tool that decodes and checks every request. The agent's ledgers are checkpointed with ML-DSA-44.
- **Quantum-safe names.** Every ENS name is owned by a `PQAccount` that acts only on a Falcon-512 signature. Records are signed by that key. A payer refuses unless the whole name is post-quantum controlled, the records verify, the key record matches the authorizer, and the key matches the one pinned on first use ([ENS.md](docs/ENS.md)).

## Prize-track index

The full checklist, with proof links, is in [docs/PRIZE_CHECKLIST.md](docs/PRIZE_CHECKLIST.md).

### Hedera: Most Profitable Agent / Smartest DeFi Agent

| What                                                   | Where                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Market loop and Brain step                             | [`apps/agent/src/market-maker-do.ts#L177`](apps/agent/src/market-maker-do.ts#L177) (tick), [`#L210`](apps/agent/src/market-maker-do.ts#L210) (LP step with the directive), [`#L310`](apps/agent/src/market-maker-do.ts#L310) (Brain step) |
| The Brain                                              | [`apps/agent/src/brain.ts#L217`](apps/agent/src/brain.ts#L217)                                                                                                                                                                            |
| Brain review of the open position (resize or recentre) | [`packages/strategy/src/range.ts#L82`](packages/strategy/src/range.ts#L82), logged by [`apps/agent/src/market-maker-do.ts#L281`](apps/agent/src/market-maker-do.ts#L281)                                                                  |
| Cost-benefit gate for paid inputs                      | [`packages/strategy/src/gate.ts#L63`](packages/strategy/src/gate.ts#L63)                                                                                                                                                                  |
| Market modes, Risk, survival tiers                     | [`modes.ts#L72`](packages/strategy/src/modes.ts#L72), [`risk.ts#L43`](packages/strategy/src/risk.ts#L43), [`survival.ts#L63`](packages/strategy/src/survival.ts#L63)                                                                      |
| Paid model over x402                                   | [`packages/data/src/paid.ts#L201`](packages/data/src/paid.ts#L201)                                                                                                                                                                        |
| Liquidity on SaucerSwap V2                             | [`packages/hedera/src/range-manager.ts#L259`](packages/hedera/src/range-manager.ts#L259)                                                                                                                                                  |
| x402 signal endpoint and Bazaar discovery              | [`apps/agent/src/signal-route.ts#L47`](apps/agent/src/signal-route.ts#L47), [`#L116`](apps/agent/src/signal-route.ts#L116)                                                                                                                |
| HCS ledger with ML-DSA-44 checkpoints                  | [`apps/agent/src/ledger-do.ts#L182`](apps/agent/src/ledger-do.ts#L182)                                                                                                                                                                    |
| Post-quantum treasury                                  | [`contracts/src/PQTreasury.sol#L168`](contracts/src/PQTreasury.sol#L168), [`PQAuthorizer.sol#L192`](contracts/src/PQAuthorizer.sol#L192)                                                                                                  |

### ENS: Best Integration of AI Agents with ENSv2

| What                                      | Where                                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Quantum-safe check of a whole name        | [`contracts/src/ens/QuantumSafeCheck.sol#L68`](contracts/src/ens/QuantumSafeCheck.sol#L68)                                                  |
| Moving a name into a post-quantum account | [`contracts/src/ens/PQNameMigrator.sol#L96`](contracts/src/ens/PQNameMigrator.sol#L96)                                                      |
| Name-owning account (ERC-1271, Falcon)    | [`contracts/src/PQAccount.sol#L68`](contracts/src/PQAccount.sol#L68), [`#L105`](contracts/src/PQAccount.sol#L105)                           |
| Pay-by-name checks                        | [`packages/ens/src/client.ts`](packages/ens/src/client.ts) (`inspectAgent`), [`tools/ops/src/pay-by-name.ts`](tools/ops/src/pay-by-name.ts) |
| Records (ENSIP-25, 26, 28, payment)       | [`packages/ens/src/records.ts`](packages/ens/src/records.ts)                                                                                |
| Fleet deployment and delegation           | [`tools/ops/src/ens-fleet.ts`](tools/ops/src/ens-fleet.ts)                                                                                  |
| Live demo                                 | [`apps/agent/src/ens-page.ts`](apps/agent/src/ens-page.ts), served at [`/ens`](https://pqm-agent.jayden-3af.workers.dev/ens)                |

## Deployed contracts

All testnet. Full tables, transactions and settings in [docs/DEPLOYMENTS.md](docs/DEPLOYMENTS.md).

| Contract or account                         | Network          | Address                                                                                                                             |
| ------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Agent account                               | Hedera testnet   | [`0.0.11743476`](https://hashscan.io/testnet/account/0.0.11743476)                                                                  |
| `PQAuthorizer`                              | Hedera testnet   | [`0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456`](https://hashscan.io/testnet/contract/0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456)     |
| `PQTreasury`                                | Hedera testnet   | [`0x5EF4A1413bf6537C94F0296250cC29edeF1Ce3Ec`](https://hashscan.io/testnet/contract/0x5EF4A1413bf6537C94F0296250cC29edeF1Ce3Ec)     |
| Ledger / decisions topics                   | Hedera testnet   | [`0.0.11743477`](https://hashscan.io/testnet/topic/0.0.11743477) / [`0.0.11743478`](https://hashscan.io/testnet/topic/0.0.11743478) |
| `PQAuthorizer`                              | Ethereum Sepolia | [`0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3`](https://sepolia.etherscan.io/address/0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3)     |
| `PQAccountFactory`                          | Ethereum Sepolia | [`0xf9a764cca705851d4486213b80425461320f6b72`](https://sepolia.etherscan.io/address/0xf9a764cca705851d4486213b80425461320f6b72)     |
| `QuantumSafeCheck`                          | Ethereum Sepolia | [`0xf4eb241806a2f659fe4e3f9fd00dabe1837f0f36`](https://sepolia.etherscan.io/address/0xf4eb241806a2f659fe4e3f9fd00dabe1837f0f36)     |
| `PQNameMigrator`                            | Ethereum Sepolia | [`0x4c994cdbdc3d70f233d845549d38c8533353b5bd`](https://sepolia.etherscan.io/address/0x4c994cdbdc3d70f233d845549d38c8533353b5bd)     |
| Operator `PQAccount` (owns `pqmarkets.eth`) | Ethereum Sepolia | [`0xacBf443da4B6B80Bbd832002e62D44F7C1DfE26F`](https://sepolia.etherscan.io/address/0xacBf443da4B6B80Bbd832002e62D44F7C1DfE26F)     |
| `mm.pqmarkets.eth` `PQAccount`              | Ethereum Sepolia | [`0x391e9BC6C167Ec8E30683399dA75a1E677099f37`](https://sepolia.etherscan.io/address/0x391e9BC6C167Ec8E30683399dA75a1E677099f37)     |

## Setup

Requirements: Node.js 24+, pnpm 12, Foundry.

```sh
pnpm install
pnpm -r typecheck && pnpm lint && pnpm -r test   # TypeScript packages
(cd contracts && forge test)                     # contracts
```

Run the agent locally with `pnpm --filter @pqm/agent dev` after filling `apps/agent/.dev.vars` (variables listed in [`apps/agent/src/env.ts`](apps/agent/src/env.ts)). Deploy with `pnpm run deploy` in `apps/agent`. Operational scripts are in [`tools/ops`](tools/ops); the offline signing tool is the single file [`tools/operator-signer/dist/operator-signer.html`](tools/operator-signer/dist/operator-signer.html).

Pay an agent by name (checks only, or with `--pay <hbar>`):

```sh
pnpm --filter @pqm/ops exec tsx src/pay-by-name.ts mm.pqmarkets.eth pqrnarkets.eth pqmarkets-mm.eth
```

## Scope and limitations

- **Testnet only.** Hedera testnet and Ethereum Sepolia. Revenue figures are testnet amounts.
- **Classical signatures remain underneath.** Hedera and Ethereum still sign transactions and reach consensus with classical cryptography. Post-Quantum Markets protects ownership and authorization at the application layer: who may release treasury funds, who controls a name, which records are genuine ([SECURITY.md](SECURITY.md)).
- **ENS governance.** The quantum-safe check stops at `pqmarkets.eth`. `.eth` and the ENS root are controlled by ENS governance.
- **Little counterparty revenue so far.** The testnet pool is quiet, so swap fees are tiny. The x402 signal has made five x402 sales to two outside accounts, 0.05 USDC in total: one from `0.0.11741433` ([tx](https://hashscan.io/testnet/transaction/1796546096.399280104)) and four from `0.0.11759570` (txs [1](https://hashscan.io/testnet/transaction/1796547725.146909104), [2](https://hashscan.io/testnet/transaction/1796547987.347593104), [3](https://hashscan.io/testnet/transaction/1796548055.998353429), [4](https://hashscan.io/testnet/transaction/1796555870.810793104)). The team has confirmed neither account is its own. Builder purchases are labelled as tests and excluded.
- **One Brain-driven action so far.** Position #552 was opened by the range manager's rules before the Brain was connected. After each run the Brain now reviews the open position against the range it would choose. On 2026-12-06 we triggered one Brain run manually from the admin route, so the review would happen within the demo window; the decision and its execution were the agent's own. It judged #552 too narrow for the volatile regime (half-width 615 against 1,515 ticks), Risk allowed it, and the agent [withdrew it](https://hashscan.io/testnet/transaction/0xd4fec0395f72c88f184252afc4332f32ff75082efd5488884930dcf2b57cd0b3) and [reopened it as #562](https://hashscan.io/testnet/transaction/0xceb9dd00d27684b2a7c4a9c64d073f2b456e2ba32061485dddc4745d32b27d69) at the Brain's range. Other reviews have kept the position.
- **The paid model is rarely worth it.** On the quiet testnet market the gate correctly skips the paid input; one purchase was forced and labelled to prove the path ([ECONOMICS.md](docs/ECONOMICS.md) §8).
- **Uniswap v4 hook not built.** A post-quantum liquidity lock for Uniswap v4 was planned and cut for time. Only `PQAuthorizer` is deployed on Unichain Sepolia (D-51).

## Documentation

- [Security model](SECURITY.md)
- [Decisions](docs/DECISIONS.md) and [build brief](docs/BUILD_BRIEF.md)
- [Economics](docs/ECONOMICS.md)
- [ENS names](docs/ENS.md)
- [Market signal (x402)](docs/SIGNAL.md)
- [Deployments](docs/DEPLOYMENTS.md)
- [External services](docs/EXTERNAL_SERVICES.md)
- [Progress reports](docs/PROGRESS.md)
- [Prize checklist](docs/PRIZE_CHECKLIST.md)

## Licence

[MIT](LICENSE)

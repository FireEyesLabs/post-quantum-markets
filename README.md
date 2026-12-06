# Post-Quantum Markets

A self-funding market-making agent on Hedera. Its ownership and authorization are secured with post-quantum signatures (Falcon-512 and ML-DSA-44). It also includes a quantum-safe agent identity on ENSv2 and a post-quantum liquidity lock for Uniswap v4.

> **Status:** in development. The design is in [docs/BUILD_BRIEF.md](docs/BUILD_BRIEF.md), and every verified assumption and design decision is in [docs/DECISIONS.md](docs/DECISIONS.md).

**Live on testnet:** [https://pqm-agent.jayden-3af.workers.dev/ens](https://pqm-agent.jayden-3af.workers.dev/ens) checks the agents' ENS names; [https://pqm-agent.jayden-3af.workers.dev/signal](https://pqm-agent.jayden-3af.workers.dev/signal) describes the paid market signal ([docs](docs/SIGNAL.md)); [https://pqm-agent.jayden-3af.workers.dev/status](https://pqm-agent.jayden-3af.workers.dev/status) shows the agent's state.

**Security scope:** the underlying networks still use classical signatures for transactions and consensus. Post-Quantum Markets protects ownership and authorization at the application layer. See [SECURITY.md](SECURITY.md).

## Quantum-safe agent names

The agents are named on ENSv2 (Sepolia) under `pqmarkets.eth`: `scout`, `strategist`, `risk` and `mm`. Every name is owned by a smart account that acts only on a Falcon-512 signature, and every identity record is signed by that key. Before paying an agent by name, a client checks on chain that the whole name, up to `pqmarkets.eth`, is controlled only by post-quantum accounts. See [docs/ENS.md](docs/ENS.md).

**Governance boundary.** The check stops at the fleet's own name. `.eth` and the ENS root are controlled by ENS governance, and no contract below them can defend against a change there.

The records use the agent ENSIPs where a key exists (ENSIP-25 registry link, ENSIP-26 agent context, ENSIP-28 operated accounts). Payment preferences, the Hedera account, the HCS topics and the post-quantum key use `pqm.*` text keys, listed in [docs/ENS.md](docs/ENS.md#records).

## Documentation

- [Build brief](docs/BUILD_BRIEF.md)
- [Decisions](docs/DECISIONS.md)
- [External services](docs/EXTERNAL_SERVICES.md)
- [Economics](docs/ECONOMICS.md)
- [ENS names](docs/ENS.md)
- [Market signal (x402)](docs/SIGNAL.md)
- [Deployments](docs/DEPLOYMENTS.md)

## Licence

[MIT](LICENSE)

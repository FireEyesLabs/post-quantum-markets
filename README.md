# Post-Quantum Markets

A self-funding market-making agent on Hedera. Its ownership and authorization are secured with post-quantum signatures (Falcon-512 and ML-DSA-44). It also includes a quantum-safe agent identity on ENSv2 and a post-quantum liquidity lock for Uniswap v4.

> **Status:** in development. The design is in [docs/BUILD_BRIEF.md](docs/BUILD_BRIEF.md), and every verified assumption and design decision is in [docs/DECISIONS.md](docs/DECISIONS.md).

**Security scope:** the underlying networks still use classical signatures for transactions and consensus. Post-Quantum Markets protects ownership and authorization at the application layer. See [SECURITY.md](SECURITY.md).

## Documentation

- [Build brief](docs/BUILD_BRIEF.md)
- [Decisions](docs/DECISIONS.md)
- [External services](docs/EXTERNAL_SERVICES.md)
- [Economics](docs/ECONOMICS.md)
- [Deployments](docs/DEPLOYMENTS.md)

## Licence

[MIT](LICENSE)

# Security

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a vulnerability**. Please do not open a public issue for security problems.

## Scope of the security claims

Post-Quantum Markets protects **ownership and authorization at the application layer** with post-quantum signatures. It does not change the security of the underlying networks:

- Hedera, Ethereum and Unichain still use ECDSA, Ed25519 or BLS for transactions and consensus.
- The agent's operating account on Hedera is controlled by a classical key. Only the small working float is exposed to that key. Capital held in `PQTreasury` can only be released with a Falcon signature.
- Contracts call `PQAuthorizer` to check post-quantum signatures. A transaction that carries such a signature is still sent from a classical account. The post-quantum signature decides *whether* an action is allowed, not *who* pays the gas.

## Known limitations

- **Primary and backup keys share one assumption.**
  - The primary key is Falcon-512 and the backup (recovery) key is ML-DSA-44. Both are lattice-based.
  - The backup protects against losing or compromising the primary key. It does **not** protect against a break in lattice cryptography itself.
  - An SLH-DSA (hash-based) key is generated and kept offline as a future recovery option. No Solidity verifier exists yet for the standard SLH-DSA parameter sets, so it cannot be used on-chain today.
- **Falcon is the Round 3 version, not FN-DSA.** The FIPS 206 (FN-DSA) standard is not final and is expected to be incompatible with Round 3 signatures. Keys will need to be re-issued once it is published.
- **Unaudited cryptography.**
  - The on-chain verifiers (ZKNOX `ZKNOX_falcon` and `ZKNOX_dilithium`) are research code that their authors describe as unaudited.
  - The off-chain library (`@noble/post-quantum`) has been self-audited but not independently audited. It is not constant-time.
  - This project pins specific commits of each but does not audit them.
- **Guardrails on the operating account are software-enforced.** Spending limits on the agent's operating account are enforced by the agent's Risk module. Limits on `PQTreasury` are enforced by the contract.
- **ENS scope.** `isQuantumSafe` checks ownership and roles only up to the fleet's own name. Everything above it (`.eth` and the root) is controlled by ENS governance.
- **Third-party services.** Paid inference and data come from young third-party x402 sellers. See `docs/EXTERNAL_SERVICES.md`.

A fuller threat model will be added in milestone M8.

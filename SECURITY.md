# Security

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a vulnerability**. Please do not open a public issue for security problems.

## Scope of the security claims

Post-Quantum Markets protects **ownership and authorization at the application layer** with post-quantum signatures. It does not change the security of the underlying networks:

- Hedera, Ethereum and Unichain still use ECDSA, Ed25519 or BLS for transactions and consensus.
- The agent's operating account on Hedera is controlled by a classical key. Only the small working float is exposed to that key. Capital held in `PQTreasury` can only be released with the operator's Falcon signature, and only up to a payout cap per period.
- Contracts call `PQAuthorizer` to check post-quantum signatures. A transaction that carries such a signature is still sent from a classical account. The post-quantum signature decides _whether_ an action is allowed, not _who_ pays the gas.

## Key custody

Each key has one holder and one job. No key that can move treasury funds is ever available to the agent.

| Key                     | Algorithm                | Held by          | Where it lives                                                                                                                      | What it can do                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator primary key    | Falcon-512               | The operator     | Offline, in a passphrase-encrypted file on the operator's own machine                                                               | Approve `PQTreasury` releases (within the payout cap), change the operating account or a payout cap, associate a token, rotate keys, cancel a recovery. Control the fleet's ENS name `pqmarkets.eth` and its registry: create, renew, repoint or revoke agent names |
| Operator backup key     | ML-DSA-44                | The operator     | Offline, stored separately from the primary key                                                                                     | Start a recovery, which takes effect only after `RECOVERY_DELAY`                                                                                                                                                                                                    |
| Operator hash-based key | SLH-DSA                  | The operator     | Offline                                                                                                                             | Nothing on-chain yet (see Known limitations)                                                                                                                                                                                                                        |
| Agent operating account | Hedera ECDSA or Ed25519  | The agent Worker | Cloudflare Worker secret                                                                                                            | Spend the working float only                                                                                                                                                                                                                                        |
| Agent signing keys      | Falcon-512 and ML-DSA-44 | The agent Worker | Derived from one seed, `AGENT_PQ_SEED`: a Cloudflare Worker secret, with a copy in the builder's git-ignored `apps/agent/.dev.vars` | Sign the agent's own records, and edit the records of its own ENS name only. They are separate `PQAuthorizer` subjects and cannot act on `PQTreasury` or on the fleet name                                                                                          |
| Testnet deployer        | ECDSA                    | Maintainers      | A git-ignored file on the build machine                                                                                             | Deploy contracts on test networks only. It is never used on a mainnet and never holds real value                                                                                                                                                                    |

**Storing the operator's key files**

The signing page saves each key as a passphrase-encrypted file (scrypt and AES-256-GCM). The encryption protects a file that leaks, but a leaked file can still be attacked offline by guessing the passphrase, so:

- Keep key files **outside any git repository** and outside folders synced to a cloud service. The repository's `.gitignore` and CI also refuse key files, as a second line of defence.
- Keep the **primary** and **backup** key files in different places, for example the primary on the computer you sign with and the backup on a USB drive kept elsewhere. One lost or stolen device must not expose both.
- The page encrypts all three files with the passphrase chosen when the keys are created. Use a long one, store it apart from the files, and do not lose it: it cannot be recovered.
- Keep the **SLH-DSA** key file with the backup key.

**How a top-up works**

1. The agent notices its working float is low. It prepares a release request: chain, treasury, asset, amount, operating account and the operator's current nonce. It sends the request to the operator.
2. The operator opens the request in the offline signing tool. The tool rebuilds the exact action from the request's fields and shows it in plain language. It never signs a digest supplied from outside.
3. The operator signs. The signature leaves the operator's machine, but the key does not.
4. Anyone, usually the agent, submits the signature in a `release` transaction. A signature is only valid for that exact asset, amount, destination, treasury, chain and nonce, so passing it over the network is safe.

**Limits that hold even with a valid signature**

- **Destination.** `release` pays only the treasury's current operating account. Changing that account takes effect only after `CHANGE_DELAY`. Until then, releases still pay the old account, and the change can be cancelled.
- **Payout cap.** Each asset has a cap per period, enforced by `PQTreasury`. An asset with no cap cannot be released. Lowering a cap takes effect at once. Raising one takes effect only after `CHANGE_DELAY`, the same delay as for an operating-account change. The period is fixed, so up to twice the cap can leave across a period boundary.
- **Recovery pause.** While a recovery of the operator's key is pending, every release is refused, even with a valid signature. Releases resume when the recovery is finalized or cancelled.
- **Replay.** Each signature is bound to a nonce, the chain, the authorizer and the treasury.

**If the operator's primary key is stolen**

- **Before the operator reacts.** The attacker can release up to the payout cap per period, but only to the current operating account, which the agent controls. A redirect to the attacker's own address, or a higher cap, takes effect only after `CHANGE_DELAY`.
- **When the operator reacts.** The operator starts a recovery with the backup key. All releases stop at once, so a redirect or cap increase that later becomes due cannot pay out while the recovery is pending.
- **What the attacker can still do.** The primary key is allowed to cancel a recovery; this protects against a stolen backup key. An attacker who keeps cancelling recoveries also lifts the pause each time. The operator must then start a new recovery each time, and should move the agent's working float out of the operating account.
- **After recovery.** The new primary key can cancel any pending redirect (by signing the current operating account) and lower any cap. Signatures made with the old key stop working.

**Choosing `CHANGE_DELAY`.** It should be longer than the time the operator needs to notice a problem and start a recovery. The payout cap then limits what can leave in that time.

**If the agent Worker is compromised**

- The attacker gets the working float in the operating account and the agent's own signing keys (`AGENT_PQ_SEED`).
- The attacker cannot move treasury funds. The most they can do is send fake release requests, which the operator sees in plain language before signing.
- The attacker can rewrite and re-sign the agents' ENS records, including the payee, until the operator acts. The operator then repoints or revokes the agent names (see "ENS names").

## ENS names

The fleet's names on ENSv2 (Sepolia) follow the same split as the treasury: the operator's offline key holds the root, and the agent's keys hold only what each agent needs (DECISIONS D-49, `docs/ENS.md`).

| What                                | Controlled by                                                   | Powers                                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pqmarkets.eth`                     | The operator's `PQAccount` (operator primary key)               | Owner of the name: set its resolver and its registry, transfer it                                                                          |
| The fleet registry (`UserRegistry`) | The operator's `PQAccount`                                      | `REGISTRAR`, `RENEW`, `SET_PARENT`, `SET_RESOLVER`, `UNREGISTER` at the root: create, renew, repoint or revoke any agent name. No upgrades |
| `pqmarkets.eth`'s resolver          | The operator's `PQAccount`                                      | The fleet name's records                                                                                                                   |
| `scout`, `strategist`, `risk`, `mm` | Each agent's own `PQAccount` (key derived from `AGENT_PQ_SEED`) | Owner of its name with **no registry roles**: it cannot transfer the name, repoint its resolver or touch another agent's name              |
| Each agent's resolver               | That agent's `PQAccount`                                        | Every role on its own resolver: write and sign its own records                                                                             |

- The name was registered straight to the operator account's deterministic address (`PQAccountFactory.predict`). Only the operator's subject can ever deploy code there, so no other key held the name at any point.
- The operator signs ENS changes in the same offline tool as treasury actions. For a Sepolia batch the tool decodes every call and refuses any call other than linking the fleet registry and registering a known agent's name to its known account and resolver. Role grants are spelled out.
- The agent keys never hold a role above their own resolver. A stolen seed lets an attacker rewrite and re-sign one fleet's agent records, but not take a name, create a new name under `pqmarkets.eth`, or touch the fleet name.

**If `AGENT_PQ_SEED` is stolen.** The operator, in one signed batch:

1. Revokes the agent names (`UNREGISTER`) or points them at fresh resolvers (`SET_RESOLVER`).
2. Registers them again to accounts derived from a new seed.

Clients that pinned the old key on first use refuse the new one until their user accepts it, so a quiet key swap does not go unnoticed.

**If `AGENT_PQ_SEED` is lost.** Two copies exist: the Worker secret, which the running agent uses but which Cloudflare never returns, and the builder's git-ignored `.dev.vars`. The seed itself is never printed or committed. If both are lost, nothing is locked: the operator re-issues the agent names to accounts from a new seed, as above. The agents' ML-DSA-44 backup keys come from the same seed, so they are not an independent recovery path; the operator's root is.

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
- **Guardrails on the operating account are software-enforced.** Spending limits on the agent's operating account are enforced by the agent's Risk module. Limits on `PQTreasury` (destination and payout cap) are enforced by the contract.
- **ML-DSA keys are trusted as registered.** `ZKNOX_dilithium` uses the expanded public key it is given and does not check it against a real ML-DSA public key. The verifier's authors treat this as intended: whoever registers a key is trusted to have expanded it correctly. `PQAuthorizer` stores a commitment to the backup key that only the primary key can set or change, and `@pqm/pq` computes that commitment from a real ML-DSA-44 public key.
- **ENS scope.** `isQuantumSafe` checks ownership and roles only up to the fleet's own name. Everything above it (`.eth` and the root) is controlled by ENS governance.
- **Agent records trust the agent's key.** A valid records signature proves the agent's key wrote them, not that the key is uncompromised. Pinning on first use catches a key change, not misuse of an unchanged key; the operator's revocation is the remedy.
- **Third-party services.** Paid inference and data come from young third-party x402 sellers. See `docs/EXTERNAL_SERVICES.md`.

A fuller threat model will be added in milestone M8.

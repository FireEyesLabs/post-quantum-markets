# Quantum-safe agent names (ENSv2)

The agents of Post-Quantum Markets are named on ENSv2 on Sepolia, under **`pqmarkets.eth`**:

| Name                       | Agent                                                                        |
| -------------------------- | ---------------------------------------------------------------------------- |
| `pqmarkets.eth`            | The fleet, held by the operator's offline Falcon key                         |
| `scout.pqmarkets.eth`      | Gathers free market data (Chainlink on Hedera, news feeds)                   |
| `strategist.pqmarkets.eth` | Turns the data into a market mode and a liquidity range                      |
| `risk.pqmarkets.eth`       | Enforces loss limits, the capital cap and the survival tiers                 |
| `mm.pqmarkets.eth`         | Provides HBAR/USDC liquidity on SaucerSwap V2 and sells its signal over x402 |

Every name is owned by a `PQAccount`: a smart account that acts only on a Falcon-512 signature from its own `PQAuthorizer` subject. No ECDSA key controls any of them. The fleet name belongs to the operator's account, whose key is kept offline; each agent name belongs to that agent's account, whose key the agent holds. Their identity records are signed by the same post-quantum key, and a client checks all of this on chain before paying an agent by name.

Addresses are in [DEPLOYMENTS.md](DEPLOYMENTS.md) and, machine-readable, in [`packages/shared/config/ens-sepolia.json`](../packages/shared/config/ens-sepolia.json). The design decisions are D-15, D-48 and D-49 in [DECISIONS.md](DECISIONS.md).

## What "quantum-safe" means here

`QuantumSafeCheck.isQuantumSafe(labels, candidates, recordKeys)` is true only if, for every name from the agent's up to the fleet's own name:

1. the owner is a `PQAccount` from the fleet's `PQAccountFactory`;
2. every account holding a role that can change the name, its registry or its resolver is such a `PQAccount` (renewing is the only role allowed to others);
3. every account holding a setter role for the records the client relies on is such a `PQAccount`;
4. no other account is an approved operator of the owner.

ENSv2 keeps a count of holders per role but no list, so the caller passes the holders it knows of and the contract checks that the list is complete. A holder missing from the list makes the check fail, never pass.

**Outside the check: `.eth` and the root.** They are controlled by ENS governance. The `eth` name in the root registry is held by an ENS-operated key that could repoint all of `.eth`. No contract below it can defend against that, so the check stops at the fleet's own name.

## Delegation

Enhanced Access Control gives each key only what it needs (custody in [SECURITY.md](../SECURITY.md#ens-names)):

- **The operator's account** (offline Falcon key) owns `pqmarkets.eth` and holds `REGISTRAR`, `RENEW`, `SET_PARENT`, `SET_RESOLVER` and `UNREGISTER` on the fleet's registry. It creates and renews agent names, and can repoint or revoke one whose key is compromised.
- **Each agent's account** (key derived from the agent's seed) owns its own name with **no registry roles**. It cannot transfer the name, change its resolver or touch another name.
- **Each agent's resolver** grants every role to that agent's account only, so an agent edits its own records and nobody else's.
- Nobody holds `UPGRADE` on the fleet registry, so its code cannot be replaced.

The operator approves registry changes in the same offline signing tool as treasury actions. For these batches the tool decodes every call and refuses anything except linking the fleet registry and registering a known agent's name to its known account and resolver.

## Records

| Record                                                         | Standard | Value                                                                                                               |
| -------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `agent-context`                                                | ENSIP-26 | What the agent does                                                                                                 |
| `agent-registration[<registry>][<id>]`                         | ENSIP-25 | `"1"`: links the name to the agent's entry in the ERC-8004 identity registry on Sepolia, which its `PQAccount` owns |
| `accounts-chains`, `accounts[296]`, `accounts[296][<address>]` | ENSIP-28 | The agent's Hedera account (EVM address), with that key's signed consent                                            |
| address, coin type `2147483944`                                | ENSIP-11 | The agent's Hedera EVM address (chain 296)                                                                          |
| `pqm.hedera`                                                   |          | The Hedera account payments go to: `hedera:testnet:0.0.11743476`                                                    |
| `pqm.payment`                                                  |          | Accepted assets, most preferred first (CAIP-19): testnet USDC, then HBAR                                            |
| `pqm.hcs`                                                      |          | The agent's public HCS ledger and decision topics                                                                   |
| `pqm.uaid`                                                     |          | The agent's HCS-14 universal agent ID                                                                               |
| `pqm.pq-key`                                                   |          | `falcon-512;subject=<id>;key=<code hash>;authorizer=eip155:11155111:<address>`                                      |
| `pqm.signed`                                                   |          | The records the signature covers                                                                                    |
| `pqm.records-sig`                                              |          | Falcon-512 signature over those records                                                                             |
| `status`                                                       |          | Live state, set by the agent. Not signed                                                                            |

`agent-endpoint[web]` points to the name's page on the agent's `/ens` view, and `mm` also has `agent-endpoint[x402]` for the paid signal. Both, like every link to the agent, come from the single configuration value `agent.publicUrl`.

**The records signature** covers `keccak256(abi.encode(keccak256("pqm.ens.records.v1"), chainId, namehash(name), owner, refs, values))`, where `refs` and `values` are the records listed in `pqm.signed`. The name's key signs it through its account's ERC-1271, so anyone can check it with one `eth_call` to the owner's `isValidSignature`. The Falcon-512 verification runs on chain. A signature copied to another name or another account does not verify.

## Paying an agent by name

`@pqm/ens` (`inspectAgent`) refuses to pay unless all four checks pass:

1. **Quantum-safe.** `QuantumSafeCheck` passes for the name.
2. **Signed records.** The records signature verifies for the name's owner, and it covers the payee, the accepted assets and the key record.
3. **Key record.** `pqm.pq-key` names the subject and key that `PQAuthorizer` actually holds for the owning account.
4. **Trust on first use.** The key matches the one the client pinned the first time it saw the name. A changed key is refused until the user accepts it.

The payee always comes from the signed `pqm.hedera` record. ENSIP-28 operated accounts are verified and shown, but per ENSIP-28 they are not payment addresses.

```sh
pnpm --filter @pqm/ops exec tsx src/pay-by-name.ts mm.pqmarkets.eth pqrnarkets.eth pqmarkets-mm.eth --pay 0.01
```

Two demo names exist to be refused:

- **`pqrnarkets.eth`** is a lookalike (`rn` for `m`), held by an ordinary key, with `mm`'s records and signature copied and the payee changed. It fails the quantum-safe check.
- **`pqmarkets-mm.eth`** was registered by an ordinary key and moved into a `PQAccount` with `PQNameMigrator`, so it passes the quantum-safe check. Its records were copied from `mm` with the payee changed, so its signature does not verify.

## Moving a name into a post-quantum account

`PQNameMigrator` moves any `.eth` name into a `PQAccount`. The holder's current key (ECDSA, or ERC-1271 for a contract wallet) and the account's Falcon key both sign the same EIP-712 statement: registry, token ID, holder, account and deadline. The move uses ENSv2's safe transfer, which succeeds only if the holder is the only holder of the roles that control the name, so nobody keeps control after the move. Each statement can be used once. `pqmarkets-mm.eth` was moved this way.

The agent's [`/ens` page](https://pqm-agent.jayden-3af.workers.dev/ens) offers the same flow in a browser: the wallet signs the statement and sends the transactions, and the visitor pastes the Falcon signature from their own signing tool. The page also checks any name with the pay-by-name checks.

## Redeploying

`tools/ops/src/ens-fleet.ts` deploys everything above, idempotently: each step checks the chain first, so a rerun continues where the last one stopped. The agents' keys come from `AGENT_PQ_SEED` (created in `apps/agent/.dev.vars` if missing), so a rerun with the same seed finds the same subjects and accounts. The fleet name is registered to the operator's account, and the steps that need the operator's key are queued on the agent's `/operator` page; after the operator signs them, the next run relays them.

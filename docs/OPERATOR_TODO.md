# Operator to-do

Everything that needs the operator, in one place. The agent and the build continue without these unless an item says it blocks something. Newest items first within each section.

## 1. Testnet funds

| Asked on   | What                                                                                          | To                                                                     | Why                                                                                                                                                                                 | Blocks                                                                  |
| ---------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 2026-12-06 | 20 testnet USDC from [faucet.circle.com](https://faucet.circle.com) (network: Hedera testnet) | Agent `0.0.11743476` (already associated with USDC `0.0.429274`)       | The testnet USDC/HBAR pool holds only about 0.3 USDC, so the agent cannot get USDC by swapping. With USDC it can provide two-sided ranges, which earn on trades in both directions. | Nothing. Without it the agent keeps quoting one-sided ranges            |
| 2026-12-06 | 300 testnet HBAR, about 100 a day from the [Hedera faucet](https://portal.hedera.com/faucet)  | Deployer `0.0.11743404` (`0x922fFAB0F7F6E74Ea5d47f1a0DD5F6405Fcfa6DB`) | All remaining testnet work: liquidity gas, treasury capital, about 30 days of HCS, agent listings and the final end-to-end run. No Sepolia or Unichain Sepolia ETH is needed.       | The treasury top-ups below. The agent's float is close to its threshold |

## 2. Signing session (Falcon key)

Sign everything below in one session with the offline signing tool (`tools/operator-signer/dist/operator-signer.html`), then upload each signature file on the operator page (`/operator`), in the order shown there.

| Queued on  | Request                 | Network          | What it does                                                                                                                                                                                         | Blocks                                                                                                                                        |
| ---------- | ----------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-06 | `ens-operator-register` | Ethereum Sepolia | Registers your existing Falcon and ML-DSA keys with `PQAuthorizer` on Sepolia (a proof that you hold the Falcon key, nonce 0). No new keys                                                           | Your control of `pqmarkets.eth`: the name is already registered to your account's address, which becomes usable once your keys are registered |
| 2026-12-06 | `ens-fleet-subnames`    | Ethereum Sepolia | From your account (nonce 1): links the fleet registry to `pqmarkets.eth` and registers `scout`, `strategist`, `risk` and `mm` to their agents' accounts, each with its own resolver and **no roles** | The agent names resolving, and the live pay-by-name demo                                                                                      |

The tool decodes both and refuses anything else; check that it reads "roles: none" for every agent name. After you upload them, I relay both to Sepolia (the deployer pays the gas) and create your account.

Treasury top-ups will join this list once the testnet HBAR above arrives (consecutive nonces, D-41).

## 3. Decisions

None open.

## 4. Public actions waiting for approval

These would appear under the maintainer's name. Each is drafted here or will be drafted before it is needed.

- **Make the repository public.** At the end of M8, after the final review.
- **Discord post announcing the x402 signal endpoint.** Draft below. Send it once the repository is public, since it links to the docs. Suggested channel: the hackathon's Hedera or x402 channel.

  > **A market signal you can buy with one HTTP call, settled on Hedera**
  >
  > Post-Quantum Markets is an autonomous liquidity provider on SaucerSwap V2 (Hedera testnet). It sells its own view of the HBAR/USDC market over x402: mode (calm, volatile, news risk or pause), realised volatility, a news score, pool versus Chainlink prices, and the range it would quote right now.
  >
  > - 0.01 USDC or 0.1 HBAR a call, paid to the agent's own account, settled by Blocky402 (the facilitator pays the fee)
  > - No account or API key. Any x402 client works: one line with `@x402/fetch` and `@x402/hedera`
  > - Free description at `GET https://pqm-agent.jayden-3af.workers.dev/signal`, paid data at `GET https://pqm-agent.jayden-3af.workers.dev/signal/HBAR-USDC`
  > - Every decision behind the signal is on a public HCS topic, hash-chained and signed with ML-DSA-44, so you can check it against what the agent did
  >
  > Docs and a client example: <repository link>/blob/main/docs/SIGNAL.md
  >
  > It is a testnet service. Feedback and test purchases are welcome.

- **Uniswap feedback form.** Drafted in M6.
- **Upstream pull requests.** Fix PRs were offered on [hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856) and [ZKNoxHQ/ETHDILITHIUM#41](https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41). If either maintainer accepts, the PR will be drafted here first.

## Done

- 2026-12-06: Hostname decided: the `workers.dev` address is public. It is set once as `agent.publicUrl` (D-46); discovery is on and the ENS endpoint records use it.
- 2026-12-06: `AGENT_PQ_SEED` stored as a Worker secret (SECURITY.md, "ENS names").

- 2026-12-06: Paid inputs proven on testnet: the agent bought a model opinion over x402 (forced, labelled) and sold one signal to the deployer (labelled as a test).

- 2026-12-06: Testnet funding estimate sent; local Claude Code permissions file created.
- 2026-12-06: Upstream issue posted on `hiero-sdk-js` (#4856).
- 2026-12-05: ZKNOX issue #41 posted.

# Operator to-do

Everything that needs the operator, in one place. The agent and the build continue without these unless an item says it blocks something. Newest items first within each section.

## 1. Testnet funds

| Asked on   | What                                                                                          | To                                                                     | Why                                                                                                                                                                                 | Blocks                                                                  |
| ---------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 2026-12-06 | 20 testnet USDC from [faucet.circle.com](https://faucet.circle.com) (network: Hedera testnet) | Agent `0.0.11743476` (already associated with USDC `0.0.429274`)       | The testnet USDC/HBAR pool holds only about 0.3 USDC, so the agent cannot get USDC by swapping. With USDC it can provide two-sided ranges, which earn on trades in both directions. | Nothing. Without it the agent keeps quoting one-sided ranges            |
| 2026-12-06 | 300 testnet HBAR, about 100 a day from the [Hedera faucet](https://portal.hedera.com/faucet)  | Deployer `0.0.11743404` (`0x922fFAB0F7F6E74Ea5d47f1a0DD5F6405Fcfa6DB`) | All remaining testnet work: liquidity gas, treasury capital, about 30 days of HCS, agent listings and the final end-to-end run. No Sepolia or Unichain Sepolia ETH is needed.       | The treasury top-ups below. The agent's float is close to its threshold |

## 2. Signing session (Falcon key)

No requests are queued yet. Once the HBAR above arrives, the deployer will fund `PQTreasury` and the agent will queue its release requests with consecutive nonces (D-41). They will appear on the operator page, oldest first, ready to be signed in one session with the offline signing tool. Upload them in the order shown.

## 3. Decisions

- **Worker address (now blocks discovery of the paid signal).** The Worker's `workers.dev` address includes the Cloudflare account's subdomain, which contains a personal name. Either rename the subdomain in the Cloudflare dashboard (Workers & Pages → Settings) or attach a custom domain, and tell me the new hostname. Until then:
  - the signal endpoint declares no x402 Bazaar metadata, so facilitators do not list it (D-46);
  - the agent's HOL registry profile does not name the endpoint;
  - the Discord post below cannot be sent.

  Once I have the hostname, I switch discovery on and update the agent's profile myself (agent actions under the agent's identity). Nothing in the repository uses the current address.

## 4. Public actions waiting for approval

These would appear under the maintainer's name. Each is drafted here or will be drafted before it is needed.

- **Make the repository public.** At the end of M8, after the final review.
- **Discord post announcing the x402 signal endpoint.** Draft below. Needs the hostname decision above. Suggested channel: the hackathon's Hedera or x402 channel.

  > **A market signal you can buy with one HTTP call, settled on Hedera**
  >
  > Post-Quantum Markets is an autonomous liquidity provider on SaucerSwap V2 (Hedera testnet). It sells its own view of the HBAR/USDC market over x402: mode (calm, volatile, news risk or pause), realised volatility, a news score, pool versus Chainlink prices, and the range it would quote right now.
  >
  > - 0.01 USDC or 0.1 HBAR a call, paid to the agent's own account, settled by Blocky402 (the facilitator pays the fee)
  > - No account or API key. Any x402 client works: one line with `@x402/fetch` and `@x402/hedera`
  > - Free description at `GET <host>/signal`, paid data at `GET <host>/signal/HBAR-USDC`
  > - Every decision behind the signal is on a public HCS topic, hash-chained and signed with ML-DSA-44, so you can check it against what the agent did
  >
  > Docs and a client example: <repository link>/blob/main/docs/SIGNAL.md
  >
  > It is a testnet service. Feedback and test purchases are welcome.

- **Uniswap feedback form.** Drafted in M6.
- **Upstream pull requests.** Fix PRs were offered on [hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856) and [ZKNoxHQ/ETHDILITHIUM#41](https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41). If either maintainer accepts, the PR will be drafted here first.

## Done

- 2026-12-06: Paid inputs proven on testnet: the agent bought a model opinion over x402 (forced, labelled) and sold one signal to the deployer (labelled as a test).

- 2026-12-06: Testnet funding estimate sent; local Claude Code permissions file created.
- 2026-12-06: Upstream issue posted on `hiero-sdk-js` (#4856).
- 2026-12-05: ZKNOX issue #41 posted.

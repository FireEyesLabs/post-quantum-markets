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

- **Worker address.** The Worker's `workers.dev` address includes the Cloudflare account's subdomain, which contains a personal name. Before anything is shared publicly, either rename the account's `workers.dev` subdomain in the Cloudflare dashboard (Workers & Pages → Settings) or attach a custom domain. Nothing in the repository uses the address.

## 4. Public actions waiting for approval

These would appear under the maintainer's name. Each is drafted here or will be drafted before it is needed.

- **Make the repository public.** At the end of M8, after the final review.
- **Discord post announcing the x402 signal endpoint.** Drafted in M4.
- **Uniswap feedback form.** Drafted in M6.
- **Upstream pull requests.** Fix PRs were offered on [hiero-ledger/hiero-sdk-js#4856](https://github.com/hiero-ledger/hiero-sdk-js/issues/4856) and [ZKNoxHQ/ETHDILITHIUM#41](https://github.com/ZKNoxHQ/ETHDILITHIUM/issues/41). If either maintainer accepts, the PR will be drafted here first.

## Done

- 2026-12-06: Testnet funding estimate sent; local Claude Code permissions file created.
- 2026-12-06: Upstream issue posted on `hiero-sdk-js` (#4856).
- 2026-12-05: ZKNOX issue #41 posted.

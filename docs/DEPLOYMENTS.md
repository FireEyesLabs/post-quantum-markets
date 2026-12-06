# Deployments

Every contract is verified on Sourcify with an **exact match**: both creation and runtime bytecode match the source in this repository. All were deployed on 2026-12-05 from commit `d6e44a8`, by the testnet-only deployer `0x922fFAB0F7F6E74Ea5d47f1a0DD5F6405Fcfa6DB` (D-28).

`PQAuthorizer` has no owner. Its `RECOVERY_DELAY` is 172,800 seconds (2 days).

> **The same addresses appear on both networks with different contracts behind them.** On Sepolia, nonce 0 was used for the bridge deposit, so each contract sits one nonce later there. Always pair an address with its chain.

## Ethereum Sepolia (chain 11155111)

| Contract          | Address                                                                                                                       | Deployment transaction                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ZKNOX_falcon`    | [`0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000`](https://repo.sourcify.dev/11155111/0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000) | [`0x2a02ae9d…`](https://sepolia.etherscan.io/tx/0x2a02ae9da41b2eda4441e768af93bd78509051fd2d7f149ee68fd8239e31b45b) |
| `ZKNOX_dilithium` | [`0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456`](https://repo.sourcify.dev/11155111/0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456) | [`0x0dae6f5f…`](https://sepolia.etherscan.io/tx/0x0dae6f5fd5420473904282b0460143e92758ea17d2faf63900cd6623bb6cd8e6) |
| `PQAuthorizer`    | [`0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3`](https://repo.sourcify.dev/11155111/0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3) | [`0xf45a50cc…`](https://sepolia.etherscan.io/tx/0xf45a50ccf39d4c2ff2e3a0896f8ab09e45cceb05a3342da40c95caf47af12551) |

Gas used: 51.0M in total, at about 0.0505 gwei, for 0.00258 ETH.

## Unichain Sepolia (chain 1301)

| Contract          | Address                                                                                                                   | Deployment transaction                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ZKNOX_falcon`    | [`0x1E0B2B9FEAeF60D6868B83Beb70f3ccD9C0B92b6`](https://repo.sourcify.dev/1301/0x1E0B2B9FEAeF60D6868B83Beb70f3ccD9C0B92b6) | [`0x6756ceb2…`](https://sepolia.uniscan.xyz/tx/0x6756ceb21a5ba58f5b1da5d346e101f83853452e5b5c6718dec85aa142ad2337) |
| `ZKNOX_dilithium` | [`0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000`](https://repo.sourcify.dev/1301/0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000) | [`0xfa7eab81…`](https://sepolia.uniscan.xyz/tx/0xfa7eab814ca5c6dd9e7b8ee8f9b425d63175bdf0bfdb3e8a703b39e48873b476) |
| `PQAuthorizer`    | [`0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456`](https://repo.sourcify.dev/1301/0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456) | [`0x5cec7963…`](https://sepolia.uniscan.xyz/tx/0x5cec7963b9c5b4cec8085148d7a81fa8678f1f989837b3c6a473ee5a98727946) |

Gas used: 7.2M in total, at 0.0015 gwei, for about 0.00001 ETH including L1 data fees.

## Hedera testnet (chain 296)

Deployed on 2026-12-05 by the same deployer, Hedera account `0.0.11743404`, through the Hashio relay. The addresses match Unichain Sepolia because the deployer's nonces were the same there; the contracts are separate.

| Contract          | Address                                                                                                                  | Hedera ID      | Deployment transaction                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ZKNOX_falcon`    | [`0x1E0B2B9FEAeF60D6868B83Beb70f3ccD9C0B92b6`](https://repo.sourcify.dev/296/0x1E0B2B9FEAeF60D6868B83Beb70f3ccD9C0B92b6) | `0.0.11743428` | [`0x686a5063…`](https://hashscan.io/testnet/transaction/0x686a5063bf7c04ff2626f38ad449af80d6becc5dcbb89252a44e6d7eeb03cb61) |
| `ZKNOX_dilithium` | [`0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000`](https://repo.sourcify.dev/296/0xF228f4EEE9Edd7cDf846B0a60457cf0Db5DAf000) | `0.0.11743430` | [`0xf8a022cb…`](https://hashscan.io/testnet/transaction/0xf8a022cb1ad018f22a1f68ae48391efe940fa7cb8e23259086857bf3521ddc06) |
| `PQAuthorizer`    | [`0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456`](https://repo.sourcify.dev/296/0xc53b8B75B8Ae0ddBb95877E38334c08eE7930456) | `0.0.11743431` | [`0x3c87127f…`](https://hashscan.io/testnet/transaction/0x3c87127f59dc447808f653b6cf7fa53201b6b56681c25f86bdc067808939e997) |

Gas used: 7.18M in total, at 1,980 gwei (198 tinybar per gas), for 13.6 HBAR.

| `PQTreasury` | [`0x5EF4A1413bf6537C94F0296250cC29edeF1Ce3Ec`](https://repo.sourcify.dev/296/0x5EF4A1413bf6537C94F0296250cC29edeF1Ce3Ec) | `0.0.11757441` | [`0x407b35f1…`](https://hashscan.io/testnet/transaction/0x407b35f1c25404139a17d5ce4b1e7ae2e82b8c7d235b70231ca505c885d43eaf) |

`PQTreasury` was deployed on 2026-12-06, after the operator registered. Its settings:

| Setting           | Value                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Operator subject  | `0xe207367b562a3025bd2a0fbbfdf42087552eec929d139a371a8c56af37220cbc`                                                                  |
| Operating account | the agent, `0x4aE06D0935482d213531E271Cce9584821891f21`                                                                               |
| Payout period     | 86,400 s (1 day)                                                                                                                      |
| `CHANGE_DELAY`    | 259,200 s (3 days)                                                                                                                    |
| Payout caps       | 100 HBAR and 100 USDC (`0.0.429274`) per period                                                                                       |
| Funding           | 10 HBAR ([`0x411baa1a…`](https://hashscan.io/testnet/transaction/0x411baa1afabece99fd29ee8dc3d6b6983647d774e74596d33d249c6923dd6677)) |

**Operator registration.** [`0x842632b2…`](https://hashscan.io/testnet/transaction/0x842632b2f16541f03d33ecc61c3d63e9be978248c760fade74742fc24a1eb98d), 4.05M gas. The primary key fingerprint is `0x4e59d3624fb1485604d33697421e8c35a3667c1d046a8c86270bd14466caae57`.

**Agent accounts and topics**

| What            | ID             | Notes                                                                          |
| --------------- | -------------- | ------------------------------------------------------------------------------ |
| Agent account   | `0.0.11743476` | EVM address `0x4aE06D0935482d213531E271Cce9584821891f21`; started with 30 HBAR |
| Ledger topic    | `0.0.11743477` | Costs, P&L and treasury movements; submit key is the agent's key; no admin key |
| Decisions topic | `0.0.11743478` | Requests and decisions; submit key is the agent's key; no admin key            |

| Agent profile (HCS-11) | `0.0.11757684` | HCS-1 file with the agent's HCS-11 profile; linked from the agent account's memo (D-38) |

Anyone can check both topics: `pnpm --filter @pqm/ops exec tsx src/verify-ledgers.ts` rebuilds them from the mirror node and checks every hash link and ML-DSA-44 checkpoint signature.

## Checks after deployment

- **Sourcify.** Exact match for all ten contracts.
- **Wiring.** On both chains, `FALCON_VERIFIER()` and `MLDSA_VERIFIER()` return the verifiers listed above, and `RECOVERY_DELAY()` returns 172800.
- **Verification against the live chains.** `script/CheckDeployment.s.sol` runs against each chain's deployed code, without broadcasting:
  - It stores test keys with the deployed verifiers.
  - It checks that a valid Falcon-512 signature and a valid ML-DSA-44 signature are accepted, and that both are rejected for a different digest.
  - It checks that the stored ML-DSA key's code hash equals the commitment computed by `@pqm/pq`.
  - All three chains pass. On Hedera, a registration signed by the offline signing page was also simulated on Hedera's own EVM through the mirror node: it passes, and the same registration with one changed signature byte is rejected.

## Funding

| Step                                                                                           | Transaction                                                                                                         | Result                                           |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Bridge 0.01 ETH, Sepolia to Unichain Sepolia, via `L1StandardBridgeProxy` `0xea58…4Ce2` (D-29) | [`0x87d93d2e…`](https://sepolia.etherscan.io/tx/0x87d93d2edd83bd6b3bb710d54ac870906d9be74ee9e2422112c53b0c3d3c7700) | Arrived on Unichain Sepolia; 635k gas on Sepolia |

**Deployer balances after deployment:** 0.03739 ETH on Sepolia and 0.00999 ETH on Unichain Sepolia.

## First treasury release (Hedera testnet)

On 2026-12-06 the operator signed a 5 HBAR release offline. The agent submitted it.

| What           | Value                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Request        | `topup-mxbf1qrh`, nonce 1                                                                                                                              |
| Transaction    | [`0xf779a080…`](https://hashscan.io/testnet/transaction/0xf779a080a9849d86422df1ec9bc579f0a0c72339859aff449cee9ad378587a90), sent by the agent account |
| Result         | 5 HBAR from `PQTreasury` to the operating account; the authorizer used up nonce 1                                                                      |
| Gas            | 3.78M used of a 4.5M limit; fee 6.59 HBAR                                                                                                              |
| Ledger entries | ledger topic `seq` 11 (`treasury.release`) and 12 (`treasury_gas` cost); decisions topic `seq` 7 (`treasury.topUpRequested`)                           |

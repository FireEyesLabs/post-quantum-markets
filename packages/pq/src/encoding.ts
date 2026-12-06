/**
 * Canonical encoding of post-quantum authorizations. Every function here has a Solidity
 * counterpart in `contracts/src/PQAuthorizer.sol` or `contracts/src/PQTreasury.sol`, and the
 * shared test vectors (`contracts/test/vectors/`) prove the two produce identical bytes.
 */
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";

/** Domain tag bound into every authorization digest. */
export const DOMAIN_TAG: Hex = keccak256(toHex("pqm.PQAuthorizer.v1"));

/** Type tags of the actions defined by `PQAuthorizer` and `PQTreasury`. */
export const ACTION_TAGS = {
  register: keccak256(toHex("pqm.register")),
  rotateKey: keccak256(toHex("pqm.rotateKey")),
  rotateBackup: keccak256(toHex("pqm.rotateBackup")),
  recover: keccak256(toHex("pqm.recover")),
  cancelRecovery: keccak256(toHex("pqm.cancelRecovery")),
  treasuryRelease: keccak256(toHex("pqm.treasury.release")),
  treasurySetOperatingAccount: keccak256(toHex("pqm.treasury.setOperatingAccount")),
  treasuryAssociate: keccak256(toHex("pqm.treasury.associate")),
  treasurySetPayoutCap: keccak256(toHex("pqm.treasury.setPayoutCap")),
} as const satisfies Record<string, Hex>;

/** Everything an authorization signature commits to. */
export interface AuthorizationContext {
  /** EIP-155 chain ID of the chain the authorizer is deployed on. */
  readonly chainId: bigint;
  /** Address of the `PQAuthorizer` contract. */
  readonly authorizer: Address;
  /**
   * Contract that calls `authorize` and acts on it, e.g. a `PQTreasury`. For the authorizer's own
   * operations (register, rotate, recover) this is the authorizer itself.
   */
  readonly consumer: Address;
  /** Subject whose key signs. */
  readonly subjectId: Hex;
  /** Hash of the action being authorized. */
  readonly actionHash: Hex;
  /** The subject's current nonce (or recovery nonce, for recovery). */
  readonly nonce: bigint;
}

/**
 * The 32-byte digest a subject signs:
 * `keccak256(abi.encode(DOMAIN_TAG, chainId, authorizer, consumer, subjectId, actionHash, nonce))`.
 */
export function authorizationDigest(ctx: AuthorizationContext): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint256" },
      ],
      [
        DOMAIN_TAG,
        ctx.chainId,
        ctx.authorizer,
        ctx.consumer,
        ctx.subjectId,
        ctx.actionHash,
        ctx.nonce,
      ],
    ),
  );
}

const bytes32Pair = [{ type: "bytes32" }, { type: "bytes32" }] as const;

/** Subject ID: `keccak256(abi.encode(falconKeyHash, backupKeyCodeHash))` at registration. */
export function subjectId(falconKeyHash: Hex, backupKeyCodeHash: Hex): Hex {
  return keccak256(encodeAbiParameters(bytes32Pair, [falconKeyHash, backupKeyCodeHash]));
}

/** Action hash for registering a subject (proof of possession of the Falcon key). */
export function registerAction(falconKeyHash: Hex, backupKeyCodeHash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, ...bytes32Pair],
      [ACTION_TAGS.register, falconKeyHash, backupKeyCodeHash],
    ),
  );
}

/** Action hash for replacing the primary Falcon key. */
export function rotateKeyAction(newFalconKeyHash: Hex): Hex {
  return keccak256(encodeAbiParameters(bytes32Pair, [ACTION_TAGS.rotateKey, newFalconKeyHash]));
}

/** Action hash for replacing the backup key commitment. */
export function rotateBackupAction(newBackupKeyCodeHash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(bytes32Pair, [ACTION_TAGS.rotateBackup, newBackupKeyCodeHash]),
  );
}

/** Action hash for a recovery signed with the ML-DSA backup key. */
export function recoverAction(newFalconKeyHash: Hex, newBackupKeyCodeHash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, ...bytes32Pair],
      [ACTION_TAGS.recover, newFalconKeyHash, newBackupKeyCodeHash],
    ),
  );
}

/** Action hash for cancelling the pending recovery that was started with `recoveryNonce`. */
export function cancelRecoveryAction(recoveryNonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }],
      [ACTION_TAGS.cancelRecovery, recoveryNonce],
    ),
  );
}

/** Action hash for a `PQTreasury` release. `token` is the zero address for the native coin. */
export function treasuryReleaseAction(token: Address, amount: bigint, recipient: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "address" }],
      [ACTION_TAGS.treasuryRelease, token, amount, recipient],
    ),
  );
}

/** Action hash for changing a `PQTreasury`'s operating account. */
export function treasurySetOperatingAccountAction(newAccount: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }],
      [ACTION_TAGS.treasurySetOperatingAccount, newAccount],
    ),
  );
}

/** Action hash for associating a `PQTreasury` with a Hedera token. */
export function treasuryAssociateAction(token: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }],
      [ACTION_TAGS.treasuryAssociate, token],
    ),
  );
}

/**
 * Action hash for changing a `PQTreasury`'s payout cap per period. `token` is the zero address for
 * the native coin. A higher cap takes effect only after the treasury's `CAP_INCREASE_DELAY`.
 */
export function treasurySetPayoutCapAction(token: Address, newCap: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint128" }],
      [ACTION_TAGS.treasurySetPayoutCap, token, newCap],
    ),
  );
}

/** Type tags of `PQAccount` (`contracts/src/PQAccount.sol`). */
export const ACCOUNT_TAGS = {
  execute: keccak256(toHex("pqm.account.execute")),
  erc1271: keccak256(toHex("pqm.account.erc1271")),
} as const satisfies Record<string, Hex>;

/** One call in a `PQAccount.execute` batch. */
export interface AccountCall {
  readonly target: Address;
  readonly value: bigint;
  readonly data: Hex;
}

/** `keccak256(abi.encode(EXECUTE_TAG, calls))`: the action a subject signs for a batch. */
export function accountExecuteAction(calls: readonly AccountCall[]): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        {
          type: "tuple[]",
          components: [
            { name: "target", type: "address" },
            { name: "value", type: "uint256" },
            { name: "data", type: "bytes" },
          ],
        },
      ],
      [ACCOUNT_TAGS.execute, calls.map((c) => ({ ...c }))],
    ),
  );
}

/**
 * The digest a subject signs for an ERC-1271 signature over `hash` by `account`:
 * `keccak256(abi.encode(ERC1271_TAG, chainId, account, hash))`.
 */
export function accountErc1271Digest(chainId: bigint, account: Address, hash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }],
      [ACCOUNT_TAGS.erc1271, chainId, account, hash],
    ),
  );
}

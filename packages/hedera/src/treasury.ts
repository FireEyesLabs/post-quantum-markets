/**
 * `PQAuthorizer` and `PQTreasury` helpers for the agent: read state through the mirror node,
 * build signing requests for the operator, check a returned signature by simulation, and submit
 * the release through the JSON-RPC relays.
 */
import {
  SIGNING_REQUEST_FORMAT,
  type NetworkConfig,
  type SignatureResponse,
  type SigningRequest,
} from "@pqm/shared";
import {
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";

import type { MirrorClient } from "./mirror.js";

export const authorizerAbi = parseAbi([
  "struct Subject { address falconKey; uint64 nonce; uint64 recoveryNonce; bytes32 backupKeyCodeHash; }",
  "struct PendingRecovery { bytes32 newFalconKeyHash; bytes32 newBackupKeyCodeHash; uint64 executableAt; uint64 recoveryNonce; }",
  "function register(bytes falconKey, bytes32 backupKeyCodeHash, bytes signature) returns (bytes32)",
  "function getSubject(bytes32 subjectId) view returns (Subject)",
  "function getPendingRecovery(bytes32 subjectId) view returns (PendingRecovery)",
]);

export const treasuryAbi = parseAbi([
  "function release(address token, uint256 amount, uint256 nonce, bytes signature)",
  "function operatingAccount() view returns (address)",
  "function payoutsPaused() view returns (bool)",
  "function availableToRelease(address token) view returns (uint256)",
  "function OPERATOR() view returns (bytes32)",
  "event Released(address indexed token, address indexed to, uint256 amount, uint256 nonce)",
]);

/** Gas limit for a release. Hedera charges at least 80% of the limit, so keep it close (D-18). */
export const RELEASE_GAS_LIMIT = 4_500_000n;

export interface TreasuryState {
  readonly treasury: Address;
  readonly authorizer: Address;
  readonly subjectId: Hex;
  readonly operatingAccount: Address;
  readonly nonce: bigint;
  readonly paused: boolean;
  readonly availableTinybars: bigint;
}

/** Error raised when the configuration lacks a deployed contract or the operator subject. */
export class TreasuryNotConfiguredError extends Error {
  override readonly name = "TreasuryNotConfiguredError";
}

function requireTreasury(config: NetworkConfig): {
  treasury: Address;
  authorizer: Address;
  subjectId: Hex;
} {
  const { treasury, authorizer } = config.contracts;
  const subjectId = config.operator.subjectId;
  if (treasury === null || authorizer === null || subjectId === null) {
    throw new TreasuryNotConfiguredError(
      "treasury, authorizer and operator subject must be configured",
    );
  }
  return { treasury, authorizer, subjectId };
}

/** Reads the treasury's live state through the mirror node. */
export async function readTreasuryState(
  mirror: MirrorClient,
  config: NetworkConfig,
): Promise<TreasuryState> {
  const { treasury, authorizer, subjectId } = requireTreasury(config);
  const [account, paused, available, subject] = await Promise.all([
    mirror.call(
      treasury,
      encodeFunctionData({ abi: treasuryAbi, functionName: "operatingAccount" }),
    ),
    mirror.call(treasury, encodeFunctionData({ abi: treasuryAbi, functionName: "payoutsPaused" })),
    mirror.call(
      treasury,
      encodeFunctionData({
        abi: treasuryAbi,
        functionName: "availableToRelease",
        args: [zeroAddress],
      }),
    ),
    mirror.call(
      authorizer,
      encodeFunctionData({ abi: authorizerAbi, functionName: "getSubject", args: [subjectId] }),
    ),
  ]);
  return {
    treasury,
    authorizer,
    subjectId,
    operatingAccount: decodeFunctionResult({
      abi: treasuryAbi,
      functionName: "operatingAccount",
      data: account,
    }),
    nonce: decodeFunctionResult({ abi: authorizerAbi, functionName: "getSubject", data: subject })
      .nonce,
    paused: decodeFunctionResult({ abi: treasuryAbi, functionName: "payoutsPaused", data: paused }),
    availableTinybars: decodeFunctionResult({
      abi: treasuryAbi,
      functionName: "availableToRelease",
      data: available,
    }),
  };
}

/** Builds a request for the operator to release `amount` tinybars to the operating account. */
export function buildReleaseRequest(
  config: NetworkConfig,
  state: TreasuryState,
  amount: bigint,
  id: string,
  now: Date,
): SigningRequest {
  return {
    format: SIGNING_REQUEST_FORMAT,
    id,
    network: config.network,
    chainId: config.hedera.chainId,
    authorizer: state.authorizer,
    consumer: state.treasury,
    subjectId: state.subjectId,
    nonce: state.nonce,
    action: {
      type: "treasury.release",
      token: zeroAddress,
      amount,
      recipient: state.operatingAccount,
    },
    createdAt: now.toISOString(),
  };
}

/** Calldata for the release a signed request authorizes. */
export function releaseCalldata(request: SigningRequest, response: SignatureResponse): Hex {
  if (request.action.type !== "treasury.release") throw new Error("not a release request");
  return encodeFunctionData({
    abi: treasuryAbi,
    functionName: "release",
    args: [request.action.token, request.action.amount, request.nonce, response.signature as Hex],
  });
}

/**
 * Simulates the release on the mirror node (Hedera's own EVM, including the Falcon verifier).
 * Throws with the revert reason if the signature or any treasury rule would reject it, so no gas
 * is spent on a bad signature.
 */
export async function simulateRelease(
  mirror: MirrorClient,
  from: Address,
  request: SigningRequest,
  response: SignatureResponse,
): Promise<void> {
  await mirror.call(
    request.consumer,
    releaseCalldata(request, response),
    from,
    Number(RELEASE_GAS_LIMIT),
  );
}

/** Sends the release through the relays and waits for the receipt. */
export async function submitRelease(
  clients: { publicClient: PublicClient; walletClient: WalletClient },
  request: SigningRequest,
  response: SignatureResponse,
): Promise<{ hash: Hex; status: "success" | "reverted"; gasUsed: bigint }> {
  const { walletClient, publicClient } = clients;
  if (walletClient.account === undefined) throw new Error("wallet client has no account");
  const hash = await walletClient.sendTransaction({
    account: walletClient.account,
    chain: walletClient.chain,
    to: request.consumer,
    data: releaseCalldata(request, response),
    gas: RELEASE_GAS_LIMIT,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
  return { hash, status: receipt.status, gasUsed: receipt.gasUsed };
}

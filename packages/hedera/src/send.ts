/**
 * Sends an EVM transaction on Hedera with a gas limit sized from a mirror-node simulation. Hedera
 * charges at least 80% of the gas limit whatever is used, so a tight limit saves real HBAR.
 */
import type { Address, Hex, Log, PublicClient, WalletClient } from "viem";

import { MirrorError, type MirrorClient } from "./mirror.js";

/** One tinybar in the relay's 18-decimal `value` unit (weibars). */
export const WEIBARS_PER_TINYBAR = 10n ** 10n;

export interface EvmCall {
  readonly to: Address;
  readonly data: Hex;
  readonly valueTinybars?: bigint;
}

export interface SentCall {
  readonly hash: Hex;
  readonly status: "success" | "reverted";
  readonly gasUsed: bigint;
  readonly gasLimit: bigint;
  /** HBAR charged for the transaction, from its Hedera record (null if the record is not found yet). */
  readonly feeTinybars: bigint | null;
  readonly logs: readonly Log[];
}

/** Error raised when the simulation shows the call would revert; nothing was sent. */
export class SimulationRevertedError extends Error {
  override readonly name = "SimulationRevertedError";
}

/**
 * Gas limit for a call: the simulated estimate plus `headroomBps`, at least `floor` and at most
 * `cap`. A call whose estimate exceeds `cap` is refused rather than sent with too little gas.
 */
export function sizeGasLimit(
  estimate: bigint,
  headroomBps: number,
  floor: bigint,
  cap: bigint,
): bigint {
  const sized = (estimate * BigInt(10_000 + headroomBps) + 9_999n) / 10_000n;
  if (estimate > cap)
    throw new Error(`estimated gas ${estimate.toString()} exceeds cap ${cap.toString()}`);
  if (sized < floor) return floor;
  return sized > cap ? cap : sized;
}

/** Simulates `call` from `from`; throws `SimulationRevertedError` with the mirror node's reason. */
export async function simulate(
  mirror: MirrorClient,
  from: Address,
  call: EvmCall,
  gas: bigint,
): Promise<Hex> {
  try {
    return await mirror.call(call.to, call.data, from, Number(gas), call.valueTinybars ?? 0n);
  } catch (error) {
    if (error instanceof MirrorError && error.status === 400) {
      throw new SimulationRevertedError(error.message);
    }
    throw error;
  }
}

/**
 * Simulates, estimates, sends and waits for `call`, then looks up the fee charged. The
 * simulation runs first so a call that would revert costs nothing.
 */
export async function sendCall(
  clients: { publicClient: PublicClient; walletClient: WalletClient },
  mirror: MirrorClient,
  call: EvmCall,
  gas: {
    readonly cap: bigint;
    readonly floor?: bigint;
    readonly headroomBps?: number;
    /**
     * False for calls the mirror node cannot simulate (a SaucerSwap mint, which mints an HTS NFT,
     * fails there with INVALID_NFT_ID); they are sent with the gas cap as the limit.
     */
    readonly simulate?: boolean;
  },
): Promise<SentCall> {
  const { walletClient, publicClient } = clients;
  const account = walletClient.account;
  if (account === undefined) throw new Error("wallet client has no account");
  let gasLimit = gas.cap;
  if (gas.simulate ?? true) {
    await simulate(mirror, account.address, call, gas.cap);
    const estimate = await mirror.estimateGas(
      call.to,
      call.data,
      account.address,
      call.valueTinybars ?? 0n,
    );
    gasLimit = sizeGasLimit(estimate, gas.headroomBps ?? 2_000, gas.floor ?? 21_000n, gas.cap);
  }
  const hash = await walletClient.sendTransaction({
    account,
    chain: walletClient.chain,
    to: call.to,
    data: call.data,
    value: (call.valueTinybars ?? 0n) * WEIBARS_PER_TINYBAR,
    gas: gasLimit,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
  let feeTinybars: bigint | null = null;
  // The mirror node usually has the record within a few seconds of the receipt.
  for (let attempt = 0; attempt < 5 && feeTinybars === null; attempt++) {
    try {
      feeTinybars = (await mirror.getEvmTransactionFee(hash)).chargedFeeTinybars;
    } catch (error) {
      if (!(error instanceof MirrorError && error.status === 404)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
  return {
    hash,
    status: receipt.status,
    gasUsed: receipt.gasUsed,
    gasLimit,
    feeTinybars,
    logs: receipt.logs,
  };
}

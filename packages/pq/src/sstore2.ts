import { concat, keccak256, type Hex } from "viem";

/**
 * Code hash of the SSTORE2 data contract that stores `data`.
 *
 * SSTORE2 (0xsequence/sstore2, used by the ZKNOX verifiers' `setKey`) deploys a contract whose
 * runtime code is `0x00 || data`, so its `EXTCODEHASH` is `keccak256(0x00 || data)`. This lets a
 * key be committed to on-chain by its code hash before the key itself is ever deployed.
 */
export function sstore2CodeHash(data: Hex): Hex {
  return keccak256(concat(["0x00", data]));
}

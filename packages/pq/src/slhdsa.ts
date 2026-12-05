/**
 * SLH-DSA (FIPS 205), parameter set SLH-DSA-SHAKE-128s.
 *
 * This key is generated and kept offline as a future, hash-based recovery option. No Solidity
 * verifier exists yet for the standard SLH-DSA parameter sets (see docs/DECISIONS.md, D-13), so
 * it is not used on-chain. Only its fingerprint is published.
 */
import { slh_dsa_shake_128s } from "@noble/post-quantum/slh-dsa.js";
import { bytesToHex, keccak256, type Hex } from "viem";

import { assertLength } from "./errors.js";

/** SLH-DSA-SHAKE-128s seed size (three 16-byte seeds). */
export const SLHDSA_SEED_BYTES = 48;
/** SLH-DSA-SHAKE-128s public key size. */
export const SLHDSA_PUBLIC_KEY_BYTES = 32;

/** An SLH-DSA-SHAKE-128s key pair. */
export interface SlhDsaKeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** Generates an SLH-DSA-SHAKE-128s key pair, deterministic when a 48-byte seed is given. */
export function slhDsaKeygen(seed?: Uint8Array): SlhDsaKeyPair {
  if (seed !== undefined) assertLength(seed, SLHDSA_SEED_BYTES, "SLH-DSA seed");
  const { publicKey, secretKey } = slh_dsa_shake_128s.keygen(seed);
  return { publicKey, secretKey };
}

/** Signs `message`. Signing takes about a second in JavaScript: do it offline. */
export function slhDsaSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return slh_dsa_shake_128s.sign(message, secretKey);
}

/** Verifies an SLH-DSA-SHAKE-128s signature. */
export function slhDsaVerify(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  assertLength(publicKey, SLHDSA_PUBLIC_KEY_BYTES, "SLH-DSA public key");
  return slh_dsa_shake_128s.verify(signature, message, publicKey);
}

/** Public fingerprint of the offline key: `keccak256(publicKey)`. */
export function slhDsaKeyFingerprint(publicKey: Uint8Array): Hex {
  assertLength(publicKey, SLHDSA_PUBLIC_KEY_BYTES, "SLH-DSA public key");
  return keccak256(bytesToHex(publicKey));
}

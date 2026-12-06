/**
 * Deterministic derivation of an agent's post-quantum keys from one secret seed, so the Worker
 * needs a single secret for all of its subjects. Each label (a fleet role such as `scout`) gets
 * independent Falcon-512 and ML-DSA-44 keys: different labels or algorithms never share a seed.
 */
import { shake256 } from "@noble/hashes/sha3.js";

import { FALCON_SEED_BYTES, falconKeygen, type FalconKeyPair } from "./falcon.js";
import { MLDSA_SEED_BYTES, mlDsaKeygen, type MlDsaKeyPair } from "./mldsa.js";
import { PqError } from "./errors.js";

const DOMAIN = "pqm agent key v1";

function subSeed(
  masterSeed: Uint8Array,
  algorithm: string,
  label: string,
  bytes: number,
): Uint8Array {
  if (masterSeed.length < 32)
    throw new PqError("INVALID_LENGTH", "master seed must be at least 32 bytes");
  if (!/^[a-z0-9-]{1,32}$/.test(label))
    throw new PqError("INVALID_ENCODING", `invalid key label "${label}"`);
  const prefix = new TextEncoder().encode(`${DOMAIN}|${algorithm}|${label}|`);
  const input = new Uint8Array(prefix.length + masterSeed.length);
  input.set(prefix, 0);
  input.set(masterSeed, prefix.length);
  return shake256(input, { dkLen: bytes });
}

export interface AgentKeys {
  readonly falcon: FalconKeyPair;
  readonly mlDsa: MlDsaKeyPair;
}

/** The Falcon-512 primary and ML-DSA-44 backup keys for `label`. */
export function deriveAgentKeys(masterSeed: Uint8Array, label: string): AgentKeys {
  return {
    falcon: falconKeygen(subSeed(masterSeed, "falcon-512", label, FALCON_SEED_BYTES)),
    mlDsa: mlDsaKeygen(subSeed(masterSeed, "ml-dsa-44", label, MLDSA_SEED_BYTES)),
  };
}

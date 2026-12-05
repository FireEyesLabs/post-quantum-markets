/**
 * ML-DSA-44 (FIPS 204) signing, plus the expanded public key format of the ZKNOX on-chain
 * verifier (`ZKNOX_dilithium`, https://github.com/ZKNoxHQ/ETHDILITHIUM, commit f9f4fe1).
 *
 * ML-DSA-44 is used for HCS checkpoints and as the on-chain backup (recovery) key. The expansion
 * below follows ZKNOX's MIT-licensed `js/utils_mldsa.js` and `js/pkDeploy.js`, with one fix: the
 * verifier at f9f4fe1 expects t1 in the NTT domain shifted by 2^d ("t1 is stored in the NTT
 * domain, with a 1<<d shift", `ZKNOX_dilithium.sol`), which the ZKNOX JavaScript helper omits.
 * See docs/DECISIONS.md, D-24.
 */
import { shake128, shake256 } from "@noble/hashes/sha3.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, encodeAbiParameters, type Hex } from "viem";

import { assertLength } from "./errors.js";
import { sstore2CodeHash } from "./sstore2.js";

const Q = 8380417;
const N = 256;
const K = 4; // rows of A for ML-DSA-44
const L = 4; // columns of A for ML-DSA-44
const RHO_BYTES = 32;
const T1_POLY_BYTES = 320; // 256 coefficients x 10 bits
const TR_BYTES = 64;
const D = 13; // dropped bits of t (FIPS 204, ML-DSA-44)
const ZETA = 1753n; // 512th root of unity mod q
const COMPACT_BITS = 32; // ZKNOX packs 8 coefficients of 32 bits per word

/** ML-DSA-44 seed size for deterministic key generation. */
export const MLDSA_SEED_BYTES = 32;
/** ML-DSA-44 public key size. */
export const MLDSA_PUBLIC_KEY_BYTES = 1312;
/** ML-DSA-44 signature size. */
export const MLDSA_SIGNATURE_BYTES = 2420;

/** An ML-DSA-44 key pair. */
export interface MlDsaKeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** Generates an ML-DSA-44 key pair, deterministic when a 32-byte seed is given. */
export function mlDsaKeygen(seed?: Uint8Array): MlDsaKeyPair {
  if (seed !== undefined) assertLength(seed, MLDSA_SEED_BYTES, "ML-DSA seed");
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  return { publicKey, secretKey };
}

/**
 * Signs `message` with an empty FIPS 204 context. The on-chain ERC-7913 entry point
 * `ZKNOX_dilithium.verify(bytes,bytes32,bytes)` verifies with an empty context too.
 */
export function mlDsaSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ml_dsa44.sign(message, secretKey);
}

/** Verifies an ML-DSA-44 signature (empty context) off-chain. */
export function mlDsaVerify(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  assertLength(publicKey, MLDSA_PUBLIC_KEY_BYTES, "ML-DSA public key");
  return ml_dsa44.verify(signature, message, publicKey);
}

/** RejNTTPoly (FIPS 204 Algorithm 30): samples one NTT-domain polynomial of A from rho. */
function rejectionSamplePoly(rho: Uint8Array, row: number, column: number): Uint32Array {
  const seed = new Uint8Array(RHO_BYTES + 2);
  seed.set(rho, 0);
  seed[RHO_BYTES] = column;
  seed[RHO_BYTES + 1] = row;
  const xof = shake128.create().update(seed);
  const out = new Uint32Array(N);
  let filled = 0;
  const block = new Uint8Array(168); // one SHAKE128 block; a multiple of 3
  while (filled < N) {
    xof.xofInto(block);
    for (let k = 0; filled < N && k + 3 <= block.length; k += 3) {
      const t =
        ((block[k] as number) |
          ((block[k + 1] as number) << 8) |
          ((block[k + 2] as number) << 16)) &
        0x7fffff;
      if (t < Q) out[filled++] = t;
    }
  }
  return out;
}

const brv8 = (k: number): number => {
  let r = 0;
  for (let i = 0; i < 8; i++) r |= ((k >> i) & 1) << (7 - i);
  return r;
};
const modPow = (base: bigint, exp: number): bigint => {
  let result = 1n;
  let b = base % BigInt(Q);
  for (let e = exp; e > 0; e >>= 1, b = (b * b) % BigInt(Q))
    if (e & 1) result = (result * b) % BigInt(Q);
  return result;
};
/** zetas[m] = 1753^brv8(m) mod q (FIPS 204, Appendix B). */
const ZETAS = Array.from({ length: N }, (_, m) => modPow(ZETA, brv8(m)));

/** Forward NTT (FIPS 204 Algorithm 41), in place, plain (non-Montgomery) representation. */
function ntt(w: Uint32Array): Uint32Array {
  const q = BigInt(Q);
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      m++;
      const z = ZETAS[m] as bigint;
      for (let j = start; j < start + len; j++) {
        const t = (z * BigInt(w[j + len] as number)) % q;
        const a = BigInt(w[j] as number);
        w[j + len] = Number((a - t + q) % q);
        w[j] = Number((a + t) % q);
      }
    }
  }
  return w;
}

/** NTT(t1 * 2^d mod q), the form in which the ZKNOX verifier stores t1. */
function t1ToNttDomain(t1: Uint32Array): Uint32Array {
  const shifted = new Uint32Array(N);
  for (let i = 0; i < N; i++)
    shifted[i] = Number((BigInt(t1[i] as number) << BigInt(D)) % BigInt(Q));
  return ntt(shifted);
}

/** Decodes one t1 polynomial: 256 little-endian 10-bit coefficients. */
function decodeT1Poly(bytes: Uint8Array): Uint32Array {
  const out = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    const bit = i * 10;
    const byte = bit >> 3;
    const shift = bit & 7;
    const v = (bytes[byte] as number) | ((bytes[byte + 1] as number) << 8);
    out[i] = (v >> shift) & 0x3ff;
  }
  return out;
}

/** Packs a polynomial into 32 words of 8 x 32-bit coefficients (coefficient i at bits 32*(i%8)). */
function compactPoly(coeffs: Uint32Array): bigint[] {
  const perWord = 256 / COMPACT_BITS;
  const words = new Array<bigint>((N * COMPACT_BITS) / 256).fill(0n);
  for (let i = 0; i < N; i++) {
    const idx = Math.floor(i / perWord);
    words[idx] =
      (words[idx] as bigint) |
      (BigInt(coeffs[i] as number) << BigInt((i % perWord) * COMPACT_BITS));
  }
  return words;
}

/**
 * The expanded public key that `ZKNOX_dilithium.setKey` stores and `verify` reads:
 * `abi.encode(bytes aHat, bytes tr, bytes t1)`, where `aHat = abi.encode(uint256[][][])` is the
 * NTT-domain matrix A expanded from rho, `tr = SHAKE256(pk, 64)`, and `t1 = abi.encode(uint256[][])`
 * holding NTT(t1 * 2^13).
 */
export function mlDsaZknoxExpandedKey(publicKey: Uint8Array): Hex {
  assertLength(publicKey, MLDSA_PUBLIC_KEY_BYTES, "ML-DSA public key");
  const rho = publicKey.subarray(0, RHO_BYTES);
  const aHat: bigint[][][] = [];
  for (let i = 0; i < K; i++) {
    const row: bigint[][] = [];
    for (let j = 0; j < L; j++) row.push(compactPoly(rejectionSamplePoly(rho, i, j)));
    aHat.push(row);
  }
  const t1: bigint[][] = [];
  for (let i = 0; i < K; i++) {
    const offset = RHO_BYTES + i * T1_POLY_BYTES;
    const raw = decodeT1Poly(publicKey.subarray(offset, offset + T1_POLY_BYTES));
    t1.push(compactPoly(t1ToNttDomain(raw)));
  }
  const tr = shake256(publicKey, { dkLen: TR_BYTES });
  const aHatEncoded = encodeAbiParameters([{ type: "uint256[][][]" }], [aHat]);
  const t1Encoded = encodeAbiParameters([{ type: "uint256[][]" }], [t1]);
  return encodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes" }, { type: "bytes" }],
    [aHatEncoded, bytesToHex(tr), t1Encoded],
  );
}

/**
 * Code hash of the SSTORE2 pointer that `ZKNOX_dilithium.setKey` creates for this key.
 * `PQAuthorizer` stores this hash as the backup-key commitment, so the expanded key only has to
 * be deployed if recovery is ever used.
 */
export function mlDsaKeyCodeHash(publicKey: Uint8Array): Hex {
  return sstore2CodeHash(mlDsaZknoxExpandedKey(publicKey));
}

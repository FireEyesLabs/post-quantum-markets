/**
 * Falcon-512 (NIST Round 3) signing with encodings for the ZKNOX on-chain verifier.
 *
 * Signing uses `@noble/post-quantum`. The conversions to the ZKNOX format (public key in the NTT
 * domain, `s2` reduced mod q, 16 coefficients packed per 256-bit word) are ported from ZKNOX's
 * MIT-licensed noble wrapper, `falcon/noble/zknox_falcon.mjs` on branch `feat/noble-signer`
 * (commit 963967d) of https://github.com/ZKNoxHQ/ETHFALCON.
 *
 * Falcon Round 3 is not FN-DSA (FIPS 206 is not final). See SECURITY.md.
 */
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { bytesToHex, concat, encodeAbiParameters, keccak256, numberToHex, type Hex } from "viem";

import { PqError, assertLength } from "./errors.js";
import { sstore2CodeHash } from "./sstore2.js";

const Q = 12289;
const N = 512;
const LOGN = 9;
const PK_HEADER = LOGN; // 0x09
const DETACHED_SIG_HEADER = 0x30 + LOGN; // noble detached signature header 0x39
const MAX_S2 = 6144; // |s2[i]| bound representable mod q in the ZKNOX encoding

/** Size of a Falcon-512 seed accepted by noble's deterministic key generation. */
export const FALCON_SEED_BYTES = 48;
/** NIST Falcon-512 public key size (header byte plus 14-bit packed coefficients). */
export const FALCON_PUBLIC_KEY_BYTES = 897;
/** NIST Falcon-512 secret key size. */
export const FALCON_SECRET_KEY_BYTES = 1281;
/** Falcon salt (nonce) size. */
export const FALCON_SALT_BYTES = 40;
/** Size of the ERC-7913 signature accepted by `ZKNOX_falcon.verify(bytes,bytes32,bytes)`. */
export const FALCON_ZKNOX_SIGNATURE_BYTES = FALCON_SALT_BYTES + 32 * 32;

/** A Falcon-512 key pair in NIST encodings. */
export interface FalconKeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** A Falcon-512 signature split into the parts the ZKNOX verifier consumes. */
export interface FalconSignatureParts {
  /** 40-byte salt. */
  readonly salt: Uint8Array;
  /** `s2` coefficients in centred form (-6144..6144). */
  readonly s2: Int16Array;
}

// NTT mod q, same transform as mq_NTT / mq_iNTT in the reference vrfy.c, in plain
// (non-Montgomery) representation: W[k] = 7^rev10(k), IW[k] = 7^-rev10(k) mod q.
const modpow = (base: number, exp: number): number => {
  let result = 1;
  let b = base % Q;
  for (let e = exp; e > 0; e >>= 1, b = (b * b) % Q) if (e & 1) result = (result * b) % Q;
  return result;
};
const rev10 = (k: number): number => {
  let r = 0;
  for (let i = 0; i < 10; i++) r |= ((k >> i) & 1) << (9 - i);
  return r;
};
const W = new Uint16Array(N);
for (let k = 0; k < N; k++) W[k] = modpow(7, rev10(k));

/** Element of a typed array known to be in bounds (loop indices below `N`). */
const at = (a: Uint16Array | Int16Array, i: number): number => a[i] as number;

/** Forward NTT, in place, of a polynomial with coefficients in [0, q). */
function ntt(a: Uint16Array): Uint16Array {
  let t = N;
  for (let m = 1; m < N; m <<= 1) {
    const ht = t >> 1;
    for (let i = 0, j1 = 0; i < m; i++, j1 += t) {
      const s = at(W, m + i);
      for (let j = j1; j < j1 + ht; j++) {
        const u = at(a, j);
        const v = (at(a, j + ht) * s) % Q;
        a[j] = (u + v) % Q;
        a[j + ht] = (u - v + Q) % Q;
      }
    }
    t = ht;
  }
  return a;
}

/** Decodes the 14-bit packed coefficients of a NIST public key body. */
function decode14(buf: Uint8Array): Uint16Array {
  const out = new Uint16Array(N);
  let acc = 0;
  let accLen = 0;
  let v = 0;
  for (let u = 0; u < N;) {
    acc = ((acc << 8) | (buf[v++] ?? 0)) & 0xffffff;
    accLen += 8;
    if (accLen >= 14) {
      accLen -= 14;
      const w = (acc >>> accLen) & 0x3fff;
      if (w >= Q) throw new PqError("OUT_OF_RANGE", "public key coefficient >= q");
      out[u++] = w;
    }
  }
  if (acc & ((1 << accLen) - 1)) {
    throw new PqError("INVALID_ENCODING", "non-zero padding in public key");
  }
  return out;
}

/** Decodes Falcon's compressed `s2` (strict, as the reference `comp_decode`). */
function compDecode(buf: Uint8Array): Int16Array {
  const out = new Int16Array(N);
  let acc = 0;
  let accLen = 0;
  let v = 0;
  const next = (): number => {
    if (v >= buf.length) throw new PqError("INVALID_ENCODING", "truncated compressed s2");
    return buf[v++] as number;
  };
  for (let u = 0; u < N; u++) {
    acc = ((acc << 8) | next()) & 0xffffff;
    const b = acc >>> accLen;
    const negative = (b & 128) !== 0;
    let m = b & 127;
    for (;;) {
      if (accLen === 0) {
        acc = ((acc << 8) | next()) & 0xffffff;
        accLen = 8;
      }
      accLen--;
      if ((acc >>> accLen) & 1) break;
      m += 128;
      if (m > 2047) throw new PqError("OUT_OF_RANGE", "compressed s2 coefficient too large");
    }
    if (negative && m === 0) throw new PqError("INVALID_ENCODING", '"-0" in compressed s2');
    out[u] = negative ? -m : m;
  }
  if (acc & ((1 << accLen) - 1)) {
    throw new PqError("INVALID_ENCODING", "non-zero padding in compressed s2");
  }
  if (v !== buf.length) throw new PqError("INVALID_ENCODING", "trailing bytes after s2");
  return out;
}

/** Packs 512 16-bit coefficients into 32 words: coefficient i at bits 16*(i%16) of word i/16. */
function compact(coeffs: Uint16Array): bigint[] {
  const words = new Array<bigint>(32).fill(0n);
  for (let i = 0; i < N; i++) {
    const word = words[i >> 4] as bigint;
    words[i >> 4] = word | (BigInt(at(coeffs, i)) << BigInt(16 * (i & 15)));
  }
  return words;
}

/**
 * Generates a Falcon-512 key pair. With a seed, the key is deterministic and the seed must be
 * exactly 48 bytes. Key generation takes tens of milliseconds: do it offline, not in a Worker.
 */
export function falconKeygen(seed?: Uint8Array): FalconKeyPair {
  if (seed !== undefined) assertLength(seed, FALCON_SEED_BYTES, "Falcon seed");
  const { publicKey, secretKey } = falcon512.keygen(seed);
  return { publicKey, secretKey };
}

/** Signs `message` (raw bytes, not pre-hashed) and returns noble's detached signature. */
export function falconSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  assertLength(secretKey, FALCON_SECRET_KEY_BYTES, "Falcon secret key");
  return falcon512.sign(message, secretKey);
}

/** Verifies a detached Falcon-512 signature off-chain. */
export function falconVerify(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  assertLength(publicKey, FALCON_PUBLIC_KEY_BYTES, "Falcon public key");
  return falcon512.verify(signature, message, publicKey);
}

/** Splits noble's detached signature (`0x39 || salt || compressed s2`) into salt and `s2`. */
export function falconSignatureParts(signature: Uint8Array): FalconSignatureParts {
  if (signature[0] !== DETACHED_SIG_HEADER) {
    throw new PqError("INVALID_ENCODING", "unexpected Falcon signature header");
  }
  const salt = signature.slice(1, 1 + FALCON_SALT_BYTES);
  assertLength(salt, FALCON_SALT_BYTES, "Falcon salt");
  return { salt, s2: compDecode(signature.subarray(1 + FALCON_SALT_BYTES)) };
}

/** Public key in the ZKNOX form: NTT(h), compacted into 32 words. */
export function falconZknoxPublicKey(publicKey: Uint8Array): bigint[] {
  assertLength(publicKey, FALCON_PUBLIC_KEY_BYTES, "Falcon public key");
  if (publicKey[0] !== PK_HEADER) {
    throw new PqError("INVALID_ENCODING", "bad Falcon public key header");
  }
  return compact(ntt(decode14(publicKey.subarray(1))));
}

/**
 * Key bytes accepted by `ZKNOX_falcon.setKey`: `abi.encode(uint256[] ntth)` with 32 words.
 * This is also the data stored in the key's SSTORE2 pointer.
 */
export function falconKeyEncoding(publicKey: Uint8Array): Hex {
  return encodeAbiParameters([{ type: "uint256[]" }], [falconZknoxPublicKey(publicKey)]);
}

/** `keccak256` of the `setKey` encoding. Used as the key's identifier in `PQAuthorizer`. */
export function falconKeyHash(publicKey: Uint8Array): Hex {
  return keccak256(falconKeyEncoding(publicKey));
}

/** Code hash of the SSTORE2 pointer that `ZKNOX_falcon.setKey` creates for this key. */
export function falconKeyCodeHash(publicKey: Uint8Array): Hex {
  return sstore2CodeHash(falconKeyEncoding(publicKey));
}

/**
 * Signature bytes for the ERC-7913 entry point `ZKNOX_falcon.verify(bytes,bytes32,bytes)`:
 * `salt (40 bytes) || s2 compacted mod q (32 big-endian words)`.
 */
export function falconZknoxSignature(signature: Uint8Array): Hex {
  const { salt, s2 } = falconSignatureParts(signature);
  const reduced = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    const c = at(s2, i);
    if (c > MAX_S2 || c < -MAX_S2) throw new PqError("OUT_OF_RANGE", "s2 coefficient too large");
    reduced[i] = c < 0 ? c + Q : c;
  }
  const words = compact(reduced).map((w) => numberToHex(w, { size: 32 }));
  return concat([bytesToHex(salt), ...words]);
}

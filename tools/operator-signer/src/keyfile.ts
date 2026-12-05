/**
 * Passphrase-encrypted key files. The secret key is encrypted with AES-256-GCM under a key derived
 * with scrypt (N = 2^17, r = 8, p = 1). The algorithm and public key are bound as associated data,
 * so a file whose header was edited does not decrypt.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { scrypt } from "@noble/hashes/scrypt.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { bytesToHex, hexToBytes, type Hex } from "viem";

export const KEYFILE_FORMAT = "pqm.keyfile.v1";
export const MIN_PASSPHRASE_LENGTH = 12;

export type KeyAlgorithm = "falcon-512" | "ml-dsa-44" | "slh-dsa-shake-128s";

export interface KeyFile {
  readonly format: typeof KEYFILE_FORMAT;
  readonly algorithm: KeyAlgorithm;
  /** What the key is for, shown to the operator. */
  readonly role: string;
  readonly publicKey: Hex;
  /** On-chain identifier: Falcon key hash, ML-DSA commitment, or SLH-DSA fingerprint. */
  readonly fingerprint: Hex;
  readonly createdAt: string;
  readonly kdf: {
    readonly name: "scrypt";
    readonly N: number;
    readonly r: number;
    readonly p: number;
    readonly salt: Hex;
  };
  readonly cipher: { readonly name: "aes-256-gcm"; readonly nonce: Hex };
  readonly ciphertext: Hex;
}

/** Error with a message that is safe to show to the operator. */
export class KeyFileError extends Error {
  override readonly name = "KeyFileError";
}

const KDF = { name: "scrypt", N: 2 ** 17, r: 8, p: 1 } as const;

function aad(algorithm: KeyAlgorithm, publicKey: Hex): Uint8Array {
  return utf8ToBytes(`${KEYFILE_FORMAT}|${algorithm}|${publicKey.toLowerCase()}`);
}

function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  kdf: { N: number; r: number; p: number },
): Uint8Array {
  return scrypt(utf8ToBytes(passphrase.normalize("NFKC")), salt, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    dkLen: 32,
  });
}

export function encryptKeyFile(
  input: {
    algorithm: KeyAlgorithm;
    role: string;
    publicKey: Uint8Array;
    secretKey: Uint8Array;
    fingerprint: Hex;
  },
  passphrase: string,
  random: (bytes: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
  now: Date = new Date(),
): KeyFile {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new KeyFileError(
      `The passphrase must have at least ${MIN_PASSPHRASE_LENGTH.toString()} characters.`,
    );
  }
  const salt = random(16);
  const nonce = random(12);
  const publicKey = bytesToHex(input.publicKey);
  const ciphertext = gcm(
    deriveKey(passphrase, salt, KDF),
    nonce,
    aad(input.algorithm, publicKey),
  ).encrypt(input.secretKey);
  return {
    format: KEYFILE_FORMAT,
    algorithm: input.algorithm,
    role: input.role,
    publicKey,
    fingerprint: input.fingerprint,
    createdAt: now.toISOString(),
    kdf: { ...KDF, salt: bytesToHex(salt) },
    cipher: { name: "aes-256-gcm", nonce: bytesToHex(nonce) },
    ciphertext: bytesToHex(ciphertext),
  };
}

/** Parses a key file and checks its shape. Does not decrypt. */
export function parseKeyFile(text: string): KeyFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new KeyFileError("This file is not a key file.");
  }
  const file = value as Partial<KeyFile>;
  if (file.format !== KEYFILE_FORMAT)
    throw new KeyFileError("This file is not a Post-Quantum Markets key file.");
  if (!["falcon-512", "ml-dsa-44", "slh-dsa-shake-128s"].includes(file.algorithm ?? "")) {
    throw new KeyFileError("Unknown key algorithm.");
  }
  if (file.kdf?.name !== "scrypt" || file.cipher?.name !== "aes-256-gcm") {
    throw new KeyFileError("Unsupported key file encryption.");
  }
  if (file.kdf.N < 2 ** 14 || file.kdf.N > 2 ** 20)
    throw new KeyFileError("Unsupported scrypt parameters.");
  return file as KeyFile;
}

/** Decrypts the secret key. Throws `KeyFileError` for a wrong passphrase or an edited file. */
export function decryptKeyFile(file: KeyFile, passphrase: string): Uint8Array {
  try {
    return gcm(
      deriveKey(passphrase, hexToBytes(file.kdf.salt), file.kdf),
      hexToBytes(file.cipher.nonce),
      aad(file.algorithm, file.publicKey),
    ).decrypt(hexToBytes(file.ciphertext));
  } catch {
    throw new KeyFileError("Wrong passphrase, or the key file was changed.");
  }
}

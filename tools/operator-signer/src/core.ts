/**
 * Signing logic of the offline operator tool, free of any DOM code so it can be unit-tested.
 * Nothing here touches the network.
 */
import {
  falconKeyEncoding,
  falconKeygen,
  falconKeyHash,
  falconSign,
  falconVerify,
  falconZknoxSignature,
  mlDsaKeyCodeHash,
  mlDsaKeygen,
  mlDsaSign,
  mlDsaVerify,
  slhDsaKeyFingerprint,
  slhDsaKeygen,
  subjectId as computeSubjectId,
} from "@pqm/pq";
import {
  requestDigest,
  reviewRequest,
  SIGNATURE_FORMAT,
  SIGNING_REQUEST_FORMAT,
  signerKeyFor,
  type EvmDeployment,
  type NetworkConfig,
  type SignatureResponse,
  type SigningRequest,
} from "@pqm/shared";
import { bytesToHex, hexToBytes, type Hex } from "viem";

import { encryptKeyFile, KeyFileError, type KeyFile } from "./keyfile.js";

export const REGISTRATION_FORMAT = "pqm.registration.v1";

/** The three operator keys, each in its own encrypted file. */
export interface OperatorKeyFiles {
  readonly primary: KeyFile;
  readonly backup: KeyFile;
  readonly offline: KeyFile;
}

/** Generates the Falcon-512 primary, ML-DSA-44 backup and SLH-DSA offline keys. */
export function createOperatorKeys(passphrase: string, now: Date = new Date()): OperatorKeyFiles {
  const falcon = falconKeygen();
  const mldsa = mlDsaKeygen();
  const slh = slhDsaKeygen();
  return {
    primary: encryptKeyFile(
      {
        algorithm: "falcon-512",
        role: "Primary key: approves treasury actions",
        ...falcon,
        fingerprint: falconKeyHash(falcon.publicKey),
      },
      passphrase,
      undefined,
      now,
    ),
    backup: encryptKeyFile(
      {
        algorithm: "ml-dsa-44",
        role: "Backup key: starts a recovery. Store it apart from the primary key.",
        ...mldsa,
        fingerprint: mlDsaKeyCodeHash(mldsa.publicKey),
      },
      passphrase,
      undefined,
      now,
    ),
    offline: encryptKeyFile(
      {
        algorithm: "slh-dsa-shake-128s",
        role: "Hash-based key: kept offline for a future recovery option",
        ...slh,
        fingerprint: slhDsaKeyFingerprint(slh.publicKey),
      },
      passphrase,
      undefined,
      now,
    ),
  };
}

/** What the agent needs to register the operator with `PQAuthorizer`. Public data only. */
export interface RegistrationBundle {
  readonly format: typeof REGISTRATION_FORMAT;
  readonly network: string;
  readonly chainId: number;
  readonly authorizer: Hex;
  readonly subjectId: Hex;
  readonly falconPublicKey: Hex;
  /** Argument `falconKey` of `PQAuthorizer.register`. */
  readonly falconKeyEncoding: Hex;
  readonly falconKeyHash: Hex;
  readonly backupPublicKey: Hex;
  /** Argument `backupKeyCodeHash` of `PQAuthorizer.register`. */
  readonly backupKeyCodeHash: Hex;
  /** Argument `signature` of `PQAuthorizer.register` (proof of possession). */
  readonly signature: Hex;
  readonly digest: Hex;
}

/** Builds the registration request for `config` and the operator's two on-chain keys. */
export function registrationRequest(
  config: NetworkConfig,
  primary: KeyFile,
  backup: KeyFile,
  now: Date = new Date(),
): SigningRequest {
  if (primary.algorithm !== "falcon-512")
    throw new KeyFileError("The primary key file must be a Falcon-512 key.");
  if (backup.algorithm !== "ml-dsa-44")
    throw new KeyFileError("The backup key file must be an ML-DSA-44 key.");
  const authorizer = config.contracts.authorizer;
  if (authorizer === null)
    throw new KeyFileError(`No PQAuthorizer is configured for ${config.network}.`);
  const falconHash = falconKeyHash(hexToBytes(primary.publicKey));
  const backupHash = mlDsaKeyCodeHash(hexToBytes(backup.publicKey));
  return {
    format: SIGNING_REQUEST_FORMAT,
    id: `register-${config.network}`,
    network: config.network,
    chainId: config.hedera.chainId,
    authorizer,
    consumer: authorizer,
    subjectId: computeSubjectId(falconHash, backupHash),
    nonce: 0n,
    action: { type: "register", falconKeyHash: falconHash, backupKeyCodeHash: backupHash },
    createdAt: now.toISOString(),
  };
}

/**
 * Signs `request` with the decrypted secret key of `keyFile`, after checking that the request has
 * no problems against `configs` and that this is the right key. The signature is verified with the
 * public key before it is returned.
 */
export function signRequest(
  request: SigningRequest,
  configs: readonly NetworkConfig[],
  keyFile: KeyFile,
  secretKey: Uint8Array,
  evmDeployments: readonly EvmDeployment[] = [],
): SignatureResponse {
  const review = reviewRequest(request, configs, evmDeployments);
  if (review.problems.length > 0)
    throw new KeyFileError(`Refusing to sign: ${review.problems.join(" ")}`);
  const needed = signerKeyFor(request.action);
  if (keyFile.algorithm !== needed) {
    throw new KeyFileError(
      `This request must be signed with your ${needed} key, not ${keyFile.algorithm}.`,
    );
  }
  const publicKey = hexToBytes(keyFile.publicKey);
  if (
    request.action.type === "register" &&
    request.action.falconKeyHash !== falconKeyHash(publicKey)
  ) {
    throw new KeyFileError("A registration must be signed by the Falcon key being registered.");
  }
  const digest = requestDigest(request);
  const message = hexToBytes(digest);
  if (needed === "falcon-512") {
    const signature = falconSign(message, secretKey);
    if (!falconVerify(signature, message, publicKey)) {
      throw new KeyFileError("The key file's secret and public keys do not match.");
    }
    return {
      format: SIGNATURE_FORMAT,
      requestId: request.id,
      digest,
      algorithm: "falcon-512",
      signature: falconZknoxSignature(signature),
      signerKeyHash: falconKeyHash(publicKey),
    };
  }
  const signature = mlDsaSign(message, secretKey);
  if (!mlDsaVerify(signature, message, publicKey)) {
    throw new KeyFileError("The key file's secret and public keys do not match.");
  }
  return {
    format: SIGNATURE_FORMAT,
    requestId: request.id,
    digest,
    algorithm: "ml-dsa-44",
    signature: bytesToHex(signature),
    signerKeyHash: mlDsaKeyCodeHash(publicKey),
  };
}

/** Assembles the registration bundle from the signed registration request. */
export function registrationBundle(
  request: SigningRequest,
  response: SignatureResponse,
  primary: KeyFile,
  backup: KeyFile,
): RegistrationBundle {
  if (request.action.type !== "register") throw new Error("not a registration request");
  return {
    format: REGISTRATION_FORMAT,
    network: request.network,
    chainId: request.chainId,
    authorizer: request.authorizer,
    subjectId: request.subjectId,
    falconPublicKey: primary.publicKey,
    falconKeyEncoding: falconKeyEncoding(hexToBytes(primary.publicKey)),
    falconKeyHash: request.action.falconKeyHash,
    backupPublicKey: backup.publicKey,
    backupKeyCodeHash: request.action.backupKeyCodeHash,
    signature: response.signature as Hex,
    digest: response.digest,
  };
}

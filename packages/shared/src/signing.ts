/**
 * Signing requests and responses exchanged between the agent and the operator's offline signing
 * tool (D-31).
 *
 * The tool never signs a digest it is given. It rebuilds the action hash and the digest from the
 * request's fields with `@pqm/pq`, checks every address against the embedded network
 * configuration, and shows the result in plain language with `describeRequest`.
 */
import {
  authorizationDigest,
  cancelRecoveryAction,
  recoverAction,
  registerAction,
  rotateBackupAction,
  rotateKeyAction,
  treasuryAssociateAction,
  treasuryReleaseAction,
  treasurySetOperatingAccountAction,
  treasurySetPayoutCapAction,
} from "@pqm/pq";
import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";

import { findToken, formatUnits, type NetworkConfig } from "./config.js";
import { addressToEntityId } from "./hedera-ids.js";

export const SIGNING_REQUEST_FORMAT = "pqm.signing-request.v1";
export const SIGNATURE_FORMAT = "pqm.signature.v1";

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v): Address => getAddress(v));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((v): Hex => v.toLowerCase() as Hex);
const uint = z
  .string()
  .regex(/^\d{1,78}$/)
  .transform((v) => BigInt(v));

export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("register"), falconKeyHash: bytes32, backupKeyCodeHash: bytes32 }),
  z.object({ type: z.literal("rotateKey"), newFalconKeyHash: bytes32 }),
  z.object({ type: z.literal("rotateBackup"), newBackupKeyCodeHash: bytes32 }),
  z.object({ type: z.literal("cancelRecovery"), recoveryNonce: uint }),
  z.object({
    type: z.literal("recover"),
    newFalconKeyHash: bytes32,
    newBackupKeyCodeHash: bytes32,
  }),
  z.object({
    type: z.literal("treasury.release"),
    token: address,
    amount: uint,
    recipient: address,
  }),
  z.object({ type: z.literal("treasury.setOperatingAccount"), newAccount: address }),
  z.object({ type: z.literal("treasury.setPayoutCap"), token: address, newCap: uint }),
  z.object({ type: z.literal("treasury.associateToken"), token: address }),
]);
export type SigningAction = z.infer<typeof actionSchema>;

export const signingRequestSchema = z
  .object({
    format: z.literal(SIGNING_REQUEST_FORMAT),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    network: z.enum(["testnet", "mainnet"]),
    chainId: z.number().int().positive(),
    authorizer: address,
    consumer: address,
    subjectId: bytes32,
    /** The subject's nonce, or its recovery nonce for `recover`. */
    nonce: uint,
    action: actionSchema,
    createdAt: z.iso.datetime(),
  })
  // Unknown fields (for example a ready-made digest) are rejected, never ignored.
  .strict();
export type SigningRequest = z.infer<typeof signingRequestSchema>;

/** Which of the operator's keys signs the request. */
export type SignerKey = "falcon-512" | "ml-dsa-44";

export const signatureResponseSchema = z.object({
  format: z.literal(SIGNATURE_FORMAT),
  requestId: z.string(),
  digest: bytes32,
  algorithm: z.enum(["falcon-512", "ml-dsa-44"]),
  /** ZKNOX ERC-7913 encoding for Falcon, raw FIPS 204 bytes for ML-DSA. */
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  /** `falconKeyHash` of the signing key, or the ML-DSA key's SSTORE2 code hash. */
  signerKeyHash: bytes32,
});
export type SignatureResponse = z.infer<typeof signatureResponseSchema>;

/** Encodes a request as JSON (bigints as decimal strings). */
export function serializeRequest(request: SigningRequest): string {
  return JSON.stringify(
    request,
    (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
}

/** The key type that must sign `action`. */
export function signerKeyFor(action: SigningAction): SignerKey {
  return action.type === "recover" ? "ml-dsa-44" : "falcon-512";
}

/** Rebuilds the action hash from the action's fields. */
export function actionHash(action: SigningAction): Hex {
  switch (action.type) {
    case "register":
      return registerAction(action.falconKeyHash, action.backupKeyCodeHash);
    case "rotateKey":
      return rotateKeyAction(action.newFalconKeyHash);
    case "rotateBackup":
      return rotateBackupAction(action.newBackupKeyCodeHash);
    case "cancelRecovery":
      return cancelRecoveryAction(action.recoveryNonce);
    case "recover":
      return recoverAction(action.newFalconKeyHash, action.newBackupKeyCodeHash);
    case "treasury.release":
      return treasuryReleaseAction(action.token, action.amount, action.recipient);
    case "treasury.setOperatingAccount":
      return treasurySetOperatingAccountAction(action.newAccount);
    case "treasury.setPayoutCap":
      return treasurySetPayoutCapAction(action.token, action.newCap);
    case "treasury.associateToken":
      return treasuryAssociateAction(action.token);
  }
}

/** Rebuilds the digest the operator signs. */
export function requestDigest(request: SigningRequest): Hex {
  return authorizationDigest({
    chainId: BigInt(request.chainId),
    authorizer: request.authorizer,
    consumer: request.consumer,
    subjectId: request.subjectId,
    actionHash: actionHash(request.action),
    nonce: request.nonce,
  });
}

/** A request checked against a network configuration and described for a human. */
export interface RequestReview {
  /** Problems that make the request unsafe to sign. Sign only when this is empty. */
  readonly problems: readonly string[];
  /** Plain-language description, one line per fact. */
  readonly summary: string;
  readonly lines: readonly { readonly label: string; readonly value: string }[];
  readonly signer: SignerKey;
  readonly digest: Hex;
}

function describeAccount(account: Address): string {
  const id = addressToEntityId(account);
  return id === undefined ? account : `${id} (${account})`;
}

/**
 * Checks a parsed request against the configuration of the network it names and describes it.
 * `configs` holds every network the tool knows.
 */
export function reviewRequest(
  request: SigningRequest,
  configs: readonly NetworkConfig[],
): RequestReview {
  const problems: string[] = [];
  const config = configs.find((c) => c.network === request.network);
  const lines: { label: string; value: string }[] = [];
  const add = (label: string, value: string): void => {
    lines.push({ label, value });
  };

  if (config === undefined) {
    problems.push(`Unknown network "${request.network}".`);
    return {
      problems,
      summary: "Unknown network",
      lines,
      signer: signerKeyFor(request.action),
      digest: requestDigest(request),
    };
  }
  const networkName = `Hedera ${config.network} (chain ID ${config.hedera.chainId.toString()})`;
  if (request.chainId !== config.hedera.chainId) {
    problems.push(`Chain ID ${request.chainId.toString()} does not match ${networkName}.`);
  }
  if (config.contracts.authorizer === null || request.authorizer !== config.contracts.authorizer) {
    problems.push(`PQAuthorizer ${request.authorizer} is not the known one for ${networkName}.`);
  }
  const isTreasuryAction = request.action.type.startsWith("treasury.");
  if (isTreasuryAction) {
    if (config.contracts.treasury === null || request.consumer !== config.contracts.treasury) {
      problems.push(`Treasury ${request.consumer} is not the known PQTreasury on ${networkName}.`);
    }
  } else if (request.consumer !== request.authorizer) {
    problems.push("Key-management actions must be addressed to PQAuthorizer itself.");
  }
  if (
    request.action.type !== "register" &&
    config.operator.subjectId !== null &&
    request.subjectId !== config.operator.subjectId
  ) {
    problems.push(`Subject ${request.subjectId} is not the configured operator subject.`);
  }

  const tokenLabel = (token: Address): string => {
    const known = findToken(config, token);
    if (known === undefined) {
      problems.push(`Token ${token} is not a known token on ${networkName}.`);
      return token;
    }
    return token === zeroAddress ? known.symbol : `${known.symbol} (${known.entityId ?? token})`;
  };
  const amountLabel = (token: Address, amount: bigint): string => {
    const known = findToken(config, token);
    return known === undefined
      ? `${amount.toString()} (unknown decimals)`
      : `${formatUnits(amount, known.decimals)} ${known.symbol}`;
  };

  let summary: string;
  const a = request.action;
  switch (a.type) {
    case "treasury.release":
      summary = `Release ${amountLabel(a.token, a.amount)} from the treasury to the operating account`;
      add("Asset", tokenLabel(a.token));
      add("Amount", amountLabel(a.token, a.amount));
      add("Destination", describeAccount(a.recipient));
      break;
    case "treasury.setOperatingAccount":
      summary = "Change the treasury's operating account (takes effect after the change delay)";
      add("New operating account", describeAccount(a.newAccount));
      break;
    case "treasury.setPayoutCap":
      summary = `Set the payout cap for ${tokenLabel(a.token)} to ${amountLabel(a.token, a.newCap)} per period`;
      add("Asset", tokenLabel(a.token));
      add("New cap per period", amountLabel(a.token, a.newCap));
      break;
    case "treasury.associateToken":
      summary = `Let the treasury hold ${tokenLabel(a.token)}`;
      add("Token", tokenLabel(a.token));
      break;
    case "register":
      summary = "Register the operator's keys with PQAuthorizer";
      add("Falcon key hash", a.falconKeyHash);
      add("Backup (ML-DSA-44) commitment", a.backupKeyCodeHash);
      break;
    case "rotateKey":
      summary = "Replace the operator's Falcon key";
      add("New Falcon key hash", a.newFalconKeyHash);
      break;
    case "rotateBackup":
      summary = "Replace the operator's backup key";
      add("New backup commitment", a.newBackupKeyCodeHash);
      break;
    case "cancelRecovery":
      summary = `Cancel the pending recovery (recovery nonce ${a.recoveryNonce.toString()})`;
      break;
    case "recover":
      summary = "Start a recovery with the backup key (pauses treasury payouts)";
      add("New Falcon key hash", a.newFalconKeyHash);
      add("New backup commitment", a.newBackupKeyCodeHash);
      break;
  }
  add("Network", networkName);
  add(isTreasuryAction ? "Treasury" : "Authorizer", describeAccount(request.consumer));
  add("Subject", request.subjectId);
  add(a.type === "recover" ? "Recovery nonce" : "Nonce", request.nonce.toString());
  add(
    "Signing key",
    signerKeyFor(a) === "falcon-512" ? "Falcon-512 (primary)" : "ML-DSA-44 (backup)",
  );

  return { problems, summary, lines, signer: signerKeyFor(a), digest: requestDigest(request) };
}

/**
 * HCS ledger and decision entries (D-06).
 *
 * Each entry is compact JSON of at most 1024 bytes and carries `prev`, the SHA-256 of the previous
 * entry's exact message bytes on the same topic. Every so often the agent posts a checkpoint entry
 * whose ML-DSA-44 signature covers the chain head. Anyone can rebuild a topic from the mirror node
 * with `verifyChain` and check every entry up to the last checkpoint.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { mlDsaSign, mlDsaVerify } from "@pqm/pq";
import { z } from "zod";

/** Largest entry that fits one HCS message chunk. Checkpoints are larger and are chunked. */
export const HCS_MAX_ENTRY_BYTES = 1024;
export const HCS_FORMAT_VERSION = 1;

/** Ledger categories (brief §5.5, §5.6). Only the first two are counterparty revenue. */
export const LEDGER_CATEGORIES = [
  "swap_fees",
  "x402_sales",
  "v3_spread",
  "lari_rewards",
  "network_fees",
  "treasury_gas",
  "inference",
  "data",
  "compute",
  "treasury_transfer",
] as const;
export type LedgerCategory = (typeof LEDGER_CATEGORIES)[number];

/** Which topic an entry belongs to. */
export type TopicRole = "ledger" | "decisions";

export const hcsEntrySchema = z.object({
  v: z.literal(HCS_FORMAT_VERSION),
  seq: z.number().int().nonnegative(),
  prev: z.string().regex(/^[0-9a-f]{64}$/),
  ts: z.iso.datetime(),
  kind: z.string().min(1).max(40),
  data: z.record(z.string(), z.unknown()),
});
export type HcsEntry = z.infer<typeof hcsEntrySchema>;

const checkpointDataSchema = z.object({
  alg: z.literal("ml-dsa-44"),
  key: z.string().regex(/^[0-9a-f]{16}$/),
  sig: z.string().min(1),
});

/** Where a chain lives; bound into its genesis hash and every checkpoint signature. */
export interface ChainContext {
  readonly network: string;
  readonly topicId: string;
}

/** SHA-256 of `bytes`, as lowercase hex. */
export function hashHex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** The `prev` of a topic's first entry. */
export function genesisHash(ctx: ChainContext): string {
  return hashHex(utf8ToBytes(`pqm.hcs.genesis.v1|${ctx.network}|${ctx.topicId}`));
}

/** Serialises an entry with a fixed key order. */
export function encodeEntry(entry: HcsEntry): Uint8Array {
  const { v, seq, prev, ts, kind, data } = entry;
  return utf8ToBytes(JSON.stringify({ v, seq, prev, ts, kind, data }));
}

/** Short fingerprint of the checkpoint key: the first 8 bytes of SHA-256(publicKey). */
export function checkpointKeyFingerprint(publicKey: Uint8Array): string {
  return hashHex(publicKey).slice(0, 16);
}

/** The bytes a checkpoint signature covers: the chain head before the checkpoint. */
export function checkpointMessage(ctx: ChainContext, seq: number, prev: string): Uint8Array {
  return utf8ToBytes(
    `pqm.hcs.checkpoint.v1|${ctx.network}|${ctx.topicId}|${seq.toString()}|${prev}`,
  );
}

/** A logical topic message (chunks already reassembled) as read from the mirror node. */
export interface TopicMessage {
  readonly bytes: Uint8Array;
  readonly consensusTimestamp: string;
}

export interface ChainVerification {
  /** True when every entry parsed, linked and every checkpoint signature verified. */
  readonly ok: boolean;
  readonly entries: readonly HcsEntry[];
  /** Number of entries covered by the last valid checkpoint (all entries before it). */
  readonly entriesCoveredByCheckpoint: number;
  /** Hash of the last entry; the next entry's `prev`. */
  readonly head: string;
  readonly errors: readonly string[];
}

/** Rebuilds a topic's chain and checks every link and checkpoint. */
export function verifyChain(
  messages: readonly TopicMessage[],
  ctx: ChainContext,
  checkpointPublicKey: Uint8Array,
): ChainVerification {
  const entries: HcsEntry[] = [];
  const errors: string[] = [];
  const fingerprint = checkpointKeyFingerprint(checkpointPublicKey);
  let head = genesisHash(ctx);
  let covered = 0;

  for (const [index, message] of messages.entries()) {
    let entry: HcsEntry;
    try {
      entry = hcsEntrySchema.parse(JSON.parse(new TextDecoder().decode(message.bytes)));
    } catch (error) {
      errors.push(`message ${index.toString()}: not a valid entry (${String(error)})`);
      break;
    }
    if (entry.seq !== index)
      errors.push(`entry ${index.toString()}: seq is ${entry.seq.toString()}`);
    if (entry.prev !== head)
      errors.push(`entry ${index.toString()}: prev does not match the chain`);
    if (entry.kind === "checkpoint") {
      const data = checkpointDataSchema.safeParse(entry.data);
      const valid =
        data.success &&
        data.data.key === fingerprint &&
        mlDsaVerify(
          Uint8Array.from(atob(data.data.sig), (c) => c.charCodeAt(0)),
          checkpointMessage(ctx, entry.seq, entry.prev),
          checkpointPublicKey,
        );
      if (valid) covered = index;
      else errors.push(`entry ${index.toString()}: checkpoint signature is invalid`);
    }
    entries.push(entry);
    head = hashHex(message.bytes);
    if (errors.length > 0) break;
  }
  return { ok: errors.length === 0, entries, entriesCoveredByCheckpoint: covered, head, errors };
}

/** Position of a chain: the next entry's `seq` and `prev`. */
export interface ChainHead {
  readonly nextSeq: number;
  readonly head: string;
}

/** Error raised when an entry would not fit one HCS chunk. */
export class EntryTooLargeError extends Error {
  override readonly name = "EntryTooLargeError";
}

/** Builds the next entry. Ordinary entries must fit one HCS chunk (1024 bytes). */
export function buildEntry(
  chain: ChainHead,
  kind: string,
  data: Record<string, unknown>,
  ts: Date,
): { entry: HcsEntry; bytes: Uint8Array } {
  const entry: HcsEntry = {
    v: HCS_FORMAT_VERSION,
    seq: chain.nextSeq,
    prev: chain.head,
    ts: ts.toISOString(),
    kind,
    data,
  };
  const bytes = encodeEntry(entry);
  if (kind !== "checkpoint" && bytes.length > HCS_MAX_ENTRY_BYTES) {
    throw new EntryTooLargeError(`${kind} entry is ${bytes.length.toString()} bytes`);
  }
  return { entry, bytes };
}

/** Builds a checkpoint entry whose ML-DSA-44 signature covers the current head. */
export function buildCheckpoint(
  chain: ChainHead,
  ctx: ChainContext,
  key: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array },
  ts: Date,
): { entry: HcsEntry; bytes: Uint8Array } {
  const signature = mlDsaSign(checkpointMessage(ctx, chain.nextSeq, chain.head), key.secretKey);
  return buildEntry(
    chain,
    "checkpoint",
    {
      alg: "ml-dsa-44",
      key: checkpointKeyFingerprint(key.publicKey),
      sig: btoa(String.fromCharCode(...signature)),
    },
    ts,
  );
}

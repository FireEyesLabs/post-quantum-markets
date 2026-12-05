/** Machine-readable reasons a post-quantum operation can fail. */
export type PqErrorCode = "INVALID_LENGTH" | "INVALID_ENCODING" | "OUT_OF_RANGE";

/** Error raised by `@pqm/pq` for malformed keys, signatures or encodings. */
export class PqError extends Error {
  override readonly name = "PqError";

  constructor(
    readonly code: PqErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Throws a `PqError` with code `INVALID_LENGTH` unless `bytes` has exactly `expected` bytes. */
export function assertLength(bytes: Uint8Array, expected: number, what: string): void {
  if (bytes.length !== expected) {
    throw new PqError("INVALID_LENGTH", `${what}: expected ${expected} bytes, got ${bytes.length}`);
  }
}

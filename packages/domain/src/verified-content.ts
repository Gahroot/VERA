import { createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

/** Bytes hashed per event-loop turn: a few milliseconds of SHA-256, never a long task. */
const HASH_SLICE_BYTES = 4 * 1024 * 1024;

/**
 * Proof that exactly these bytes were hashed to `sha256` by the code that created it, so later
 * stages can rely on that one verification instead of hashing the same 100 MiB again.
 *
 * It names the byte array by identity: a proof never covers a copy or a different array, and a
 * stage that receives bytes without one verifies them itself. Create one only where the digest was
 * actually computed over these bytes (a streamed vault read, `verifyContentDigest`).
 */
export class VerifiedContentDigest {
  private constructor(
    private readonly bytes: Uint8Array,
    readonly sha256: string,
  ) {}

  /**
   * For bytes whose digest the caller has just computed while reading them, such as a vault read
   * that hashed every chunk as it streamed and compared the result with its key.
   */
  static ofHashedRead(bytes: Uint8Array, sha256: string): VerifiedContentDigest {
    if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new TypeError("invalid SHA-256 digest");
    return new VerifiedContentDigest(bytes, sha256);
  }

  /** Hashes the bytes in slices that yield between them; null when they do not match. */
  static async verify(
    bytes: Uint8Array,
    sha256: string,
    signal?: AbortSignal,
  ): Promise<VerifiedContentDigest | null> {
    return (await sha256InSlices(bytes, signal)) === sha256
      ? new VerifiedContentDigest(bytes, sha256)
      : null;
  }

  covers(bytes: Uint8Array, sha256: string): boolean {
    return this.bytes === bytes && this.sha256 === sha256;
  }
}

/** SHA-256 of a large buffer without holding the event loop: one slice per turn. */
export async function sha256InSlices(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for (let offset = 0; offset < bytes.byteLength; offset += HASH_SLICE_BYTES) {
    signal?.throwIfAborted();
    if (offset > 0) await yieldToEventLoop();
    hash.update(bytes.subarray(offset, offset + HASH_SLICE_BYTES));
  }
  return hash.digest("hex");
}

/**
 * True when the bytes hash to `sha256`. A proof that covers exactly these bytes and this digest
 * stands for the hash already computed; otherwise the bytes are hashed here, once.
 */
export async function verifyContentDigest(
  bytes: Uint8Array,
  sha256: string,
  proof?: VerifiedContentDigest,
  signal?: AbortSignal,
): Promise<boolean> {
  if (proof?.covers(bytes, sha256) === true) return true;
  return (await sha256InSlices(bytes, signal)) === sha256;
}

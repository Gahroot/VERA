import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  type ExtractionPublicationKind,
  extractionPublicationSha256,
} from "./extraction-publication-hash.js";
import { canonicalSha256, sha256Hex } from "./semantic-key.js";
import { type TaskRunner, ThreadPool } from "./thread-pool.js";

/** Items per thread task: small enough that cloning one batch is never a long main-thread task. */
const BATCH_ITEMS = 256;
/** Inline hashing yields after this long, so even without threads no task runs over budget. */
const INLINE_SLICE_MS = 8;

export type CanonicalHashTask =
  | {
      readonly op: "publication";
      readonly kind: ExtractionPublicationKind;
      readonly values: readonly unknown[];
    }
  | { readonly op: "canonical"; readonly values: readonly unknown[] }
  | { readonly op: "text"; readonly values: readonly string[] };

/** Runs one batch; shared by the inline path and the thread entry so both hash identically. */
export function runCanonicalHashTask(task: CanonicalHashTask): string[] {
  if (task.op === "publication")
    return task.values.map((value) => extractionPublicationSha256(task.kind, value));
  if (task.op === "canonical") return task.values.map((value) => canonicalSha256(value));
  return task.values.map((value) => sha256Hex(value));
}

function sliceTask(task: CanonicalHashTask, start: number, end: number): CanonicalHashTask {
  if (task.op === "publication")
    return { op: "publication", kind: task.kind, values: task.values.slice(start, end) };
  if (task.op === "canonical") return { op: "canonical", values: task.values.slice(start, end) };
  return { op: "text", values: task.values.slice(start, end) };
}

export const CANONICAL_HASH_WORKER_ENTRY = new URL("./canonical-hash-worker.ts", import.meta.url);

/** A bounded pool of canonical-hashing threads; close it when the run ends. */
export function createCanonicalHashPool(
  options: { readonly size?: number; readonly maxQueue?: number } = {},
): ThreadPool {
  return new ThreadPool({
    entry: CANONICAL_HASH_WORKER_ENTRY,
    size: options.size ?? 2,
    ...(options.maxQueue === undefined ? {} : { maxQueue: options.maxQueue }),
  });
}

export interface HashedPayload {
  readonly payload: unknown;
  readonly payloadSha256: string;
}

/**
 * Canonical SHA-256 off the event loop: batches run on a thread pool when one is given, and are
 * otherwise time-sliced inline. Results are identical to `extractionPublicationSha256`,
 * `canonicalSha256` and `sha256Hex`.
 *
 * It remembers which digest it computed for which payload object, so the publication repository
 * can accept the digest the extraction worker computed through the same hasher instead of
 * computing it a second time. A payload it did not hash, or a digest it did not produce, is always
 * hashed and compared. Payloads must not be mutated after they are hashed.
 */
export class CanonicalHasher {
  private readonly produced = new WeakMap<object, Map<ExtractionPublicationKind, string>>();

  constructor(private readonly pool?: TaskRunner) {}

  async publicationSha256s(
    kind: ExtractionPublicationKind,
    payloads: readonly unknown[],
    signal?: AbortSignal,
  ): Promise<string[]> {
    const digests = await this.batches({ op: "publication", kind, values: payloads }, signal);
    payloads.forEach((payload, index) => {
      const digest = digests[index];
      if (typeof payload !== "object" || payload === null || digest === undefined) return;
      const kinds = this.produced.get(payload) ?? new Map<ExtractionPublicationKind, string>();
      kinds.set(kind, digest);
      this.produced.set(payload, kinds);
    });
    return digests;
  }

  /** Whether each publication's digest is its payload's canonical digest; verified at most once. */
  async publicationDigestsMatch(
    kind: ExtractionPublicationKind,
    publications: readonly HashedPayload[],
    signal?: AbortSignal,
  ): Promise<boolean[]> {
    const matches = publications.map((publication) => this.producedDigest(kind, publication));
    const unverified = publications.filter((_, index) => !matches[index]);
    if (unverified.length === 0) return matches;
    const digests = await this.batches(
      { op: "publication", kind, values: unverified.map((publication) => publication.payload) },
      signal,
    );
    let cursor = 0;
    return publications.map((publication, index) => {
      if (matches[index] === true) return true;
      const digest = digests[cursor];
      cursor += 1;
      return digest === publication.payloadSha256;
    });
  }

  canonicalSha256s(values: readonly unknown[], signal?: AbortSignal): Promise<string[]> {
    return this.batches({ op: "canonical", values }, signal);
  }

  textSha256s(values: readonly string[], signal?: AbortSignal): Promise<string[]> {
    return this.batches({ op: "text", values }, signal);
  }

  private producedDigest(kind: ExtractionPublicationKind, publication: HashedPayload): boolean {
    const { payload } = publication;
    if (typeof payload !== "object" || payload === null) return false;
    return this.produced.get(payload)?.get(kind) === publication.payloadSha256;
  }

  private async batches(task: CanonicalHashTask, signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted();
    if (task.values.length === 0) return [];
    if (this.pool === undefined) return inline(task, signal);
    const pool = this.pool;
    const parts: Promise<string[]>[] = [];
    for (let start = 0; start < task.values.length; start += BATCH_ITEMS) {
      const batch = sliceTask(task, start, start + BATCH_ITEMS);
      const expected = batch.values.length;
      const part = pool.run(batch, signal === undefined ? {} : { signal }).then((digests) => {
        if (
          !Array.isArray(digests) ||
          digests.length !== expected ||
          !digests.every((digest) => typeof digest === "string" && /^[a-f0-9]{64}$/u.test(digest))
        )
          throw new Error("canonical hash thread returned an invalid result");
        return digests.map(String);
      });
      // Handled here so a batch that fails while later ones are still being queued is not an
      // unhandled rejection; `Promise.all` below still reports it.
      part.catch(() => undefined);
      parts.push(part);
      // Cloning a batch is main-thread work; yield between batches so it never accumulates.
      await yieldToEventLoop();
      if (signal?.aborted === true) break;
    }
    signal?.throwIfAborted();
    const digests = (await Promise.all(parts)).flat();
    signal?.throwIfAborted();
    return digests;
  }
}

async function inline(task: CanonicalHashTask, signal?: AbortSignal): Promise<string[]> {
  const digests: string[] = [];
  let sliceStarted = performance.now();
  for (let start = 0; start < task.values.length; start += 16) {
    if (performance.now() - sliceStarted > INLINE_SLICE_MS) {
      await yieldToEventLoop();
      signal?.throwIfAborted();
      sliceStarted = performance.now();
    }
    digests.push(...runCanonicalHashTask(sliceTask(task, start, start + 16)));
  }
  return digests;
}

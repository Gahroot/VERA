import { afterAll, describe, expect, it } from "vitest";
import { CanonicalHasher, createCanonicalHashPool } from "./canonical-hasher.js";
import { extractionPublicationSha256 } from "./extraction-publication-hash.js";
import { canonicalSha256, sha256Hex } from "./semantic-key.js";

const pool = createCanonicalHashPool({ size: 2 });
afterAll(() => pool.close());

const payloads = Array.from({ length: 600 }, (_, index) =>
  Object.freeze({ id: index, nested: { b: [index, -0, "é"], a: null }, skipped: undefined }),
);

describe.each([
  ["a thread pool", () => new CanonicalHasher(pool)],
  ["inline slices", () => new CanonicalHasher()],
])("CanonicalHasher on %s", (_, create) => {
  it("hashes exactly as the synchronous canonical functions do, in order", async () => {
    const hasher = create();
    await expect(hasher.publicationSha256s("evidence", payloads)).resolves.toEqual(
      payloads.map((payload) => extractionPublicationSha256("evidence", payload)),
    );
    await expect(hasher.canonicalSha256s(payloads)).resolves.toEqual(
      payloads.map((payload) => canonicalSha256(payload)),
    );
    await expect(hasher.textSha256s(["", "quote", "é"])).resolves.toEqual(
      ["", "quote", "é"].map((text) => sha256Hex(text)),
    );
  });

  it("accepts its own digests once and verifies every other one", async () => {
    const hasher = create();
    const [first, second] = payloads;
    const [digest] = await hasher.publicationSha256s("entity", [first]);
    const own = { payload: first, payloadSha256: digest ?? "" };
    const honest = {
      payload: second,
      payloadSha256: extractionPublicationSha256("entity", second),
    };
    const forged = { payload: second, payloadSha256: "0".repeat(64) };
    // The same digest under another kind was never produced, so it is recomputed and fails.
    const otherKind = { payload: first, payloadSha256: digest ?? "" };

    await expect(hasher.publicationDigestsMatch("entity", [own, honest, forged])).resolves.toEqual([
      true,
      true,
      false,
    ]);
    await expect(hasher.publicationDigestsMatch("assertion", [otherKind])).resolves.toEqual([
      false,
    ]);
  });
});

it("fails an aborted multi-batch hash once, without unhandled rejections from batches", async () => {
  const hasher = new CanonicalHasher(pool);
  const controller = new AbortController();
  const many = Array.from({ length: 20 * 256 }, (_, index) => ({ index, text: "v".repeat(500) }));
  const pending = hasher.canonicalSha256s(many, controller.signal);
  setImmediate(() => controller.abort(new Error("lease lost")));
  await expect(pending).rejects.toThrow("lease lost");
  // The pool still serves after its aborted batches' threads were replaced.
  await expect(hasher.textSha256s(["x"])).resolves.toEqual([sha256Hex("x")]);
});

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256InSlices, VerifiedContentDigest, verifyContentDigest } from "./verified-content.js";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("verified content digests", () => {
  it("hashes large content in slices to the same digest", async () => {
    const bytes = new Uint8Array(9 * 1024 * 1024 + 7).map((_, index) => index % 251);
    await expect(sha256InSlices(bytes)).resolves.toBe(digest(bytes));
    await expect(sha256InSlices(new Uint8Array())).resolves.toBe(digest(new Uint8Array()));
  });

  it("stands for a verification only of the exact bytes and digest it was made for", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const sha256 = digest(bytes);
    const proof = await VerifiedContentDigest.verify(bytes, sha256);
    expect(proof?.covers(bytes, sha256)).toBe(true);
    expect(proof?.covers(Uint8Array.of(1, 2, 3), sha256)).toBe(false);
    expect(proof?.covers(bytes, "0".repeat(64))).toBe(false);
    await expect(VerifiedContentDigest.verify(bytes, "0".repeat(64))).resolves.toBeNull();
  });

  it("verifies bytes a proof does not cover instead of trusting it", async () => {
    const bytes = Uint8Array.of(9);
    const other = Uint8Array.of(8);
    const proof = VerifiedContentDigest.ofHashedRead(bytes, digest(bytes));
    await expect(verifyContentDigest(bytes, digest(bytes), proof)).resolves.toBe(true);
    await expect(verifyContentDigest(other, digest(bytes), proof)).resolves.toBe(false);
    await expect(verifyContentDigest(other, digest(other), proof)).resolves.toBe(true);
    expect(() => VerifiedContentDigest.ofHashedRead(bytes, "not-a-digest")).toThrow(TypeError);
  });
});

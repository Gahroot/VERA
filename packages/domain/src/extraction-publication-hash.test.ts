import { describe, expect, it } from "vitest";
import { extractionPublicationSha256 } from "./extraction-publication-hash.js";
import { canonicalSha256 } from "./semantic-key.js";

const payload = { id: "fixture", value: 42 };

describe("extraction publication hashes", () => {
  it("preserves the established idempotency envelopes", () => {
    expect(extractionPublicationSha256("structured_record", payload)).toBe(
      canonicalSha256({ kind: "structured_record", record: payload }),
    );
    expect(extractionPublicationSha256("evidence", payload)).toBe(
      canonicalSha256({ kind: "evidence", fragment: payload }),
    );
    expect(extractionPublicationSha256("assertion", payload)).toBe(
      canonicalSha256({ kind: "assertion", assertion: payload }),
    );
    expect(extractionPublicationSha256("derivation", payload)).toBe(
      canonicalSha256({ kind: "derivation", derivation: payload }),
    );
    expect(extractionPublicationSha256("relationship_assertion", payload)).toBe(
      canonicalSha256({ kind: "relationship_assertion", assertion: payload }),
    );
  });
});

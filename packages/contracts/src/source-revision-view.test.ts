import { describe, expect, it } from "vitest";
import { SourceRevisionViewSchema } from "./query.js";

const ID = "11111111-1111-5111-8111-111111111111";
const VIEW = {
  revision_id: ID,
  source_object_id: ID,
  source_key: "synthetic",
  scope_key: "synthetic.scope",
  native_object_id: "drive-1:item-1",
  native_revision_id: "1",
  content_sha256: "a".repeat(64),
  byte_length: 100,
  content_type: "application/pdf",
  source_modified_at: null,
  ingested_at: "2026-10-05T00:00:00.000Z",
  connector_key: "synthetic",
  connector_version: "1.0.0",
  tombstone: false,
};

describe("source revision document names", () => {
  it.each([
    ["absent", {}],
    ["unknown", { display_name: null }],
    ["named", { display_name: "Parkview lease – 2026.pdf" }],
  ])("accepts a %s document name", (_label, name) => {
    expect(SourceRevisionViewSchema.safeParse({ ...VIEW, ...name }).success).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["untrimmed", " lease.pdf"],
    ["header-breaking", "lease.pdf\r\nx-injected: 1"],
    ["oversized", "a".repeat(513)],
  ])("rejects a %s document name", (_label, displayName) => {
    expect(SourceRevisionViewSchema.safeParse({ ...VIEW, display_name: displayName }).success).toBe(
      false,
    );
  });
});

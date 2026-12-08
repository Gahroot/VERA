import { describe, expect, it } from "vitest";
import { StructuredRecordSchemaDefinitionSchema, StructuredSourceRecordSchema } from "./source.js";

const CREATED_AT = "2026-08-03T12:00:00.000Z";

describe("structured source record contracts", () => {
  it("accepts versioned schemas and complete nested normalized records", () => {
    expect(
      StructuredRecordSchemaDefinitionSchema.parse({
        schema_key: "fixture.lease.v1",
        schema_version: "1.0.0",
        source_key: "fixture.property",
        record_kind: "lease",
        schema_document: {
          type: "object",
          required: ["lease_id", "charges"],
          properties: {
            lease_id: { type: "string" },
            charges: { type: "array" },
          },
        },
        content_sha256: "a".repeat(64),
        created_at: CREATED_AT,
      }),
    ).toMatchObject({ schema_key: "fixture.lease.v1", schema_version: "1.0.0" });

    expect(
      StructuredSourceRecordSchema.parse({
        structured_record_id: "10000000-0000-4000-8000-000000000001",
        source_revision_id: "10000000-0000-4000-8000-000000000002",
        source_key: "fixture.property",
        schema_key: "fixture.lease.v1",
        schema_version: "1.0.0",
        record_key: "lease:1001",
        normalized_data: {
          lease_id: "1001",
          tenant: { name: "Synthetic Tenant" },
          charges: [
            { amount: 1250.5, currency: "USD" },
            { amount: null, currency: "USD" },
          ],
        },
        record_sha256: "b".repeat(64),
        extraction_version: "fixture-extractor.2",
        normalization_version: "lease-normalizer.1",
        recorded_at: CREATED_AT,
        security_labels: ["property.alpha"],
      }),
    ).toMatchObject({ record_key: "lease:1001", extraction_version: "fixture-extractor.2" });
  });

  it("rejects non-JSON normalized values and unknown envelope fields", () => {
    expect(
      StructuredSourceRecordSchema.safeParse({
        structured_record_id: "10000000-0000-4000-8000-000000000001",
        source_revision_id: "10000000-0000-4000-8000-000000000002",
        source_key: "fixture.property",
        schema_key: "fixture.lease.v1",
        schema_version: "1.0.0",
        record_key: "lease:1001",
        normalized_data: { invalid: undefined },
        record_sha256: "b".repeat(64),
        extraction_version: "fixture-extractor.2",
        normalization_version: "lease-normalizer.1",
        recorded_at: CREATED_AT,
        security_labels: [],
        raw_bytes: "must-not-be-stored",
      }).success,
    ).toBe(false);
  });
});

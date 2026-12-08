import { describe, expect, it } from "vitest";
import {
  ConnectorCapabilitiesSchema,
  ConnectorCheckpointSchema,
  EvidenceFragmentSchema,
  EvidenceLocatorSchema,
  PageCoverageSchema,
  RawSourceRecordSchema,
  SourceRevisionSchema,
  SourceScopeSchema,
  StructuredRecordSchemaDefinitionSchema,
  StructuredSourceRecordSchema,
} from "./source.js";

const REVISION_ID = "11111111-1111-5111-8111-111111111111";
const EVIDENCE_ID = "22222222-2222-5222-8222-222222222222";
const RECORD_ID = "33333333-3333-5333-8333-333333333333";
const RUN_ID = "44444444-4444-5444-8444-444444444444";
const INSTANT = "2026-08-05T12:00:00Z";
const HASH = "a".repeat(64);

function sourceRevision() {
  return {
    revision_id: REVISION_ID,
    source_key: "yardi",
    scope_key: "property.portfolio",
    native_object_id: "property-100",
    native_revision_id: "revision-7",
    content_sha256: HASH,
    byte_length: 128,
    content_type: "application/json",
    vault_uri: `sha256://${HASH}`,
    source_modified_at: "2026-08-05T11:59:00Z",
    ingested_at: INSTANT,
    connector_key: "yardi.production",
    connector_version: "1.2.0",
    lineage_roots: ["yardi:property-100"],
    security_labels: ["portfolio.internal"],
    tombstone: false,
  };
}

describe("source contracts", () => {
  it("accepts explicit connector capabilities and rejects undeclared flags", () => {
    const capabilities = {
      snapshot: true,
      delta: true,
      tombstones: true,
      stable_count: false,
      resumable_pagination: true,
    };

    expect(ConnectorCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(ConnectorCapabilitiesSchema.safeParse({ ...capabilities, webhooks: true }).success).toBe(
      false,
    );
    expect(ConnectorCapabilitiesSchema.safeParse({ ...capabilities, delta: "yes" }).success).toBe(
      false,
    );
  });

  it("validates source scopes and bounded security labels", () => {
    const scope = {
      scope_key: "property.portfolio",
      source_key: "yardi",
      description: "All active portfolio properties.",
      security_labels: ["portfolio.internal"],
    };

    expect(SourceScopeSchema.parse(scope)).toEqual(scope);
    expect(SourceScopeSchema.safeParse({ ...scope, scope_key: "Property Portfolio" }).success).toBe(
      false,
    );
    expect(
      SourceScopeSchema.safeParse({ ...scope, security_labels: Array(33).fill("internal") })
        .success,
    ).toBe(false);
  });

  it("requires complete coverage counts to agree", () => {
    const coverage = {
      scope_key: "property.portfolio",
      state: "complete",
      expected_count: 2,
      observed_count: 2,
      page_count: 1,
      checked_at: INSTANT,
      reason: null,
    };

    expect(PageCoverageSchema.parse(coverage)).toEqual(coverage);
    expect(PageCoverageSchema.safeParse({ ...coverage, observed_count: 1 }).success).toBe(false);
    expect(PageCoverageSchema.safeParse({ ...coverage, state: "partial" }).success).toBe(false);
    expect(
      PageCoverageSchema.safeParse({
        ...coverage,
        state: "denied",
        observed_count: 0,
        reason: "Connector token lacks the required scope.",
      }).success,
    ).toBe(true);
  });

  it("keeps raw source bytes, lineage, labels, and tombstone state explicit", () => {
    const record = {
      source_key: "yardi",
      scope_key: "property.portfolio",
      native_object_id: "property-100",
      native_revision_id: "revision-7",
      raw_bytes: new Uint8Array([123, 125]),
      content_type: "application/json",
      source_modified_at: null,
      lineage_roots: ["yardi:property-100"],
      security_labels: ["portfolio.internal"],
      tombstone: false,
    };

    expect(RawSourceRecordSchema.parse(record)).toEqual(record);
    expect(RawSourceRecordSchema.safeParse({ ...record, raw_bytes: "{}" }).success).toBe(false);
    expect(RawSourceRecordSchema.safeParse({ ...record, lineage_roots: [] }).success).toBe(false);
    expect(RawSourceRecordSchema.safeParse({ ...record, raw_text: "{}" }).success).toBe(false);
  });

  it("accepts only allowlisted source web links on raw records", () => {
    const record = {
      source_key: "m365",
      scope_key: "sharepoint.deals",
      native_object_id: "drive:item",
      native_revision_id: "etag-1",
      raw_bytes: new Uint8Array([1]),
      content_type: "application/pdf",
      source_modified_at: null,
      lineage_roots: ["m365:drive:item"],
      security_labels: [],
      tombstone: false,
    };
    const webUrl = "https://contoso.sharepoint.com/sites/Deals/a.pdf";

    expect(RawSourceRecordSchema.parse({ ...record, web_url: webUrl }).web_url).toBe(webUrl);
    expect(
      RawSourceRecordSchema.safeParse({ ...record, web_url: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(
      RawSourceRecordSchema.safeParse({ ...record, web_url: "https://evil.example/a" }).success,
    ).toBe(false);
  });

  it("validates immutable source revision coordinates and vault references", () => {
    expect(SourceRevisionSchema.parse(sourceRevision())).toEqual(sourceRevision());
    expect(
      SourceRevisionSchema.safeParse({ ...sourceRevision(), content_sha256: HASH.toUpperCase() })
        .success,
    ).toBe(false);
    expect(
      SourceRevisionSchema.safeParse({ ...sourceRevision(), vault_uri: `https://vault/${HASH}` })
        .success,
    ).toBe(false);
    expect(
      SourceRevisionSchema.safeParse({ ...sourceRevision(), connector_version: "version 1" })
        .success,
    ).toBe(false);
  });

  it("accepts bounded recursive JSON schema documents without executable values", () => {
    const definition = {
      schema_key: "yardi.property",
      schema_version: "1.0.0",
      source_key: "yardi",
      record_kind: "property",
      schema_document: {
        type: "object",
        required: ["property_id", "name"],
        properties: {
          property_id: { type: "string" },
          active: true,
          nullable_note: null,
        },
      },
      content_sha256: HASH,
      created_at: INSTANT,
    };

    expect(StructuredRecordSchemaDefinitionSchema.parse(definition)).toEqual(definition);
    expect(
      StructuredRecordSchemaDefinitionSchema.safeParse({
        ...definition,
        schema_document: { validator: () => true },
      }).success,
    ).toBe(false);
    expect(
      StructuredRecordSchemaDefinitionSchema.safeParse({
        ...definition,
        schema_document: { maximum: Number.POSITIVE_INFINITY },
      }).success,
    ).toBe(false);
  });

  it("pins normalized records to source revisions and schema versions", () => {
    const record = {
      structured_record_id: RECORD_ID,
      source_revision_id: REVISION_ID,
      source_key: "yardi",
      schema_key: "yardi.property",
      schema_version: "1.0.0",
      record_key: "property-100",
      normalized_data: { property_id: "property-100", active: true },
      record_sha256: HASH,
      extraction_version: "2.1.0",
      normalization_version: "1.4.0",
      recorded_at: INSTANT,
      security_labels: ["portfolio.internal"],
    };

    expect(StructuredSourceRecordSchema.parse(record)).toEqual(record);
    expect(StructuredSourceRecordSchema.safeParse({ ...record, schema_version: "" }).success).toBe(
      false,
    );
    expect(
      StructuredSourceRecordSchema.safeParse({
        ...record,
        normalized_data: ["not", "an", "object"],
      }).success,
    ).toBe(false);
  });
});

describe("source evidence contracts", () => {
  it.each([
    { kind: "text_offset", start: 0, end: 10 },
    { kind: "csv_cell", row: 1, column: "balance" },
    { kind: "json_pointer", pointer: "/loans/0/balance" },
  ])("accepts the $kind locator", (locator) => {
    expect(EvidenceLocatorSchema.parse(locator)).toEqual(locator);
  });

  it("rejects ambiguous or out-of-bounds evidence locators", () => {
    expect(
      EvidenceLocatorSchema.safeParse({ kind: "text_offset", start: 10, end: 10 }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({ kind: "csv_cell", row: 0, column: "id" }).success,
    ).toBe(false);
    expect(
      EvidenceLocatorSchema.safeParse({ kind: "json_pointer", pointer: "loans/0" }).success,
    ).toBe(false);
    expect(EvidenceLocatorSchema.safeParse({ kind: "xpath", expression: "//loan" }).success).toBe(
      false,
    );
  });

  it("requires evidence identity, provenance, content hash, quote, and labels", () => {
    const evidence = {
      evidence_id: EVIDENCE_ID,
      revision_id: REVISION_ID,
      evidence_sha256: HASH,
      locator: { kind: "json_pointer", pointer: "/balance" },
      quote: "1250000.00",
      created_at: INSTANT,
      security_labels: ["portfolio.internal"],
    };

    expect(EvidenceFragmentSchema.parse(evidence)).toEqual(evidence);
    expect(EvidenceFragmentSchema.safeParse({ ...evidence, quote: "" }).success).toBe(false);
    expect(EvidenceFragmentSchema.safeParse({ ...evidence, evidence_sha256: "a" }).success).toBe(
      false,
    );
    expect(EvidenceFragmentSchema.safeParse({ ...evidence, source_key: "yardi" }).success).toBe(
      false,
    );
  });

  it("validates resumable connector checkpoints", () => {
    const checkpoint = {
      connector_key: "yardi.production",
      scope_key: "property.portfolio",
      cursor: "page_002",
      committed_at: INSTANT,
      run_id: RUN_ID,
    };

    expect(ConnectorCheckpointSchema.parse(checkpoint)).toEqual(checkpoint);
    expect(ConnectorCheckpointSchema.safeParse({ ...checkpoint, cursor: null }).success).toBe(true);
    expect(
      ConnectorCheckpointSchema.safeParse({ ...checkpoint, run_id: "not-a-uuid" }).success,
    ).toBe(false);
  });
});

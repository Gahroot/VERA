import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { withOpenApiRecursionRef } from "./openapi-recursion.js";
import { sourceWebUrl } from "./source-web-url.js";

/** Bounds atomic ingestion publication, including locks, lineage and extraction jobs. */
export const MAX_INGESTION_PUBLICATION_BATCH_RECORDS = 100;

/** Bounds one batched write of source object links and folders. */
export const MAX_SOURCE_LOCATION_BATCH_RECORDS = 1_000;

export const SourceKindSchema = z.enum(["yardi", "power_bi", "m365", "monday", "fixture"]);

export const ConnectorCapabilitiesSchema = z
  .object({
    snapshot: z.boolean(),
    delta: z.boolean(),
    tombstones: z.boolean(),
    stable_count: z.boolean(),
    resumable_pagination: z.boolean(),
  })
  .strict();

export const SourceScopeSchema = z
  .object({
    scope_key: NonEmptyKeySchema,
    source_key: NonEmptyKeySchema,
    description: z.string().min(1).max(500),
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export const CoverageStateSchema = z.enum(["complete", "partial", "denied", "stale", "missing"]);

export const PageCoverageSchema = z
  .object({
    scope_key: NonEmptyKeySchema,
    state: CoverageStateSchema,
    expected_count: z.number().int().min(0).nullable(),
    observed_count: z.number().int().min(0),
    page_count: z.number().int().min(0),
    checked_at: InstantSchema,
    reason: z.string().min(1).max(500).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.state === "complete" &&
      value.expected_count !== null &&
      value.expected_count !== value.observed_count
    ) {
      context.addIssue({
        code: "custom",
        message: "complete coverage requires matching expected and observed counts",
        path: ["observed_count"],
      });
    }
    if (value.state !== "complete" && value.reason === null) {
      context.addIssue({
        code: "custom",
        message: "non-complete coverage requires a reason",
        path: ["reason"],
      });
    }
  });

export const RawSourceRecordSchema = z
  .object({
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    native_object_id: z.string().min(1).max(512),
    native_revision_id: z.string().min(1).max(512),
    raw_bytes: z.instanceof(Uint8Array),
    content_type: z.string().min(1).max(255),
    source_modified_at: InstantSchema.nullable(),
    lineage_roots: z.array(z.string().min(1).max(512)).min(1).max(32),
    security_labels: SecurityLabelsSchema,
    tombstone: z.boolean(),
    /**
     * Browser link to the object in its source system. Kept outside `raw_bytes` so an unchanged
     * revision can gain a link without changing its content hash.
     */
    web_url: z
      .string()
      .min(1)
      .max(2_048)
      .refine((value) => sourceWebUrl(value) !== null, "web_url must be an allowlisted source link")
      .optional(),
    /**
     * Library-relative folder holding the object (for SharePoint, from Graph `parentReference`).
     * Like `web_url`, it is recorded beside the revision, outside `raw_bytes`, so a known folder
     * never changes a content hash.
     */
    folder_path: z
      .string()
      .min(1)
      .max(1_024)
      .refine(
        (value) =>
          !value.startsWith("/") &&
          !value.endsWith("/") &&
          !value.includes("//") &&
          !/\p{Cc}/u.test(value),
        "folder_path must be a library-relative path without control characters",
      )
      .optional(),
    /**
     * Set instead of bytes when this exact revision's content is already in the vault: `raw_bytes`
     * is then empty and ingestion confirms the vault object by digest and length metadata rather
     * than reading or hashing the bytes again. Never set for content that is not yet stored.
     */
    stored_content: z
      .object({
        sha256: Sha256Schema,
        byte_length: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .optional(),
  })
  .strict();

export const SourceRevisionSchema = z
  .object({
    revision_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    native_object_id: z.string().min(1).max(512),
    native_revision_id: z.string().min(1).max(512),
    content_sha256: Sha256Schema,
    byte_length: z.number().int().min(0),
    content_type: z.string().min(1).max(255),
    vault_uri: z.string().startsWith("sha256://"),
    source_modified_at: InstantSchema.nullable(),
    ingested_at: InstantSchema,
    connector_key: NonEmptyKeySchema,
    connector_version: VersionSchema,
    lineage_roots: z.array(z.string().min(1).max(512)).min(1).max(32),
    security_labels: SecurityLabelsSchema,
    tombstone: z.boolean(),
  })
  .strict();

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

const JsonValueSchema: z.ZodType<JsonValue> = withOpenApiRecursionRef(
  z.lazy(() =>
    z.union([
      z.string(),
      z.number().finite(),
      z.boolean(),
      z.null(),
      z.array(JsonValueSchema),
      z.record(z.string(), JsonValueSchema),
    ]),
  ),
  "JsonValue",
);
const JsonObjectSchema = z.record(z.string(), JsonValueSchema);

/** Immutable versioned schema governing normalized structured records. */
export const StructuredRecordSchemaDefinitionSchema = z
  .object({
    schema_key: NonEmptyKeySchema,
    schema_version: VersionSchema,
    source_key: NonEmptyKeySchema,
    record_kind: NonEmptyKeySchema,
    schema_document: JsonObjectSchema,
    content_sha256: Sha256Schema,
    created_at: InstantSchema,
  })
  .strict();

/** Full normalized source record retained beside facts derived from the same revision. */
export const StructuredSourceRecordSchema = z
  .object({
    structured_record_id: UuidSchema,
    source_revision_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    schema_key: NonEmptyKeySchema,
    schema_version: VersionSchema,
    record_key: z.string().min(1).max(512),
    normalized_data: JsonObjectSchema,
    record_sha256: Sha256Schema,
    extraction_version: VersionSchema,
    normalization_version: VersionSchema,
    recorded_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export const EvidenceLocatorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("parsed_text"),
      parsed_text_id: UuidSchema,
      chunk_id: UuidSchema,
      start: z.number().int().nonnegative(),
      end: z.number().int().positive(),
    })
    .strict()
    .refine((value) => value.end > value.start, {
      message: "end must be after start",
      path: ["end"],
    }),
  z
    .object({
      kind: z.literal("text_offset"),
      start: z.number().int().min(0),
      end: z.number().int().positive(),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.end <= value.start) {
        context.addIssue({ code: "custom", message: "end must be after start", path: ["end"] });
      }
    }),
  z
    .object({
      kind: z.literal("csv_cell"),
      row: z.number().int().positive(),
      column: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      kind: z.literal("json_pointer"),
      pointer: z.string().startsWith("/").max(1024),
    })
    .strict(),
]);

export const EvidenceFragmentSchema = z
  .object({
    evidence_id: UuidSchema,
    revision_id: UuidSchema,
    evidence_sha256: Sha256Schema,
    locator: EvidenceLocatorSchema,
    quote: z.string().min(1).max(4_000),
    created_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export const ConnectorCheckpointSchema = z
  .object({
    connector_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    cursor: z.string().min(1).max(2_048).nullable(),
    committed_at: InstantSchema,
    run_id: UuidSchema,
  })
  .strict();

export type ConnectorCapabilities = z.infer<typeof ConnectorCapabilitiesSchema>;
export type ConnectorCheckpoint = z.infer<typeof ConnectorCheckpointSchema>;
export type CoverageState = z.infer<typeof CoverageStateSchema>;
export type EvidenceFragment = z.infer<typeof EvidenceFragmentSchema>;
export type PageCoverage = z.infer<typeof PageCoverageSchema>;
export type RawSourceRecord = z.infer<typeof RawSourceRecordSchema>;
export type SourceRevision = z.infer<typeof SourceRevisionSchema>;
export type SourceScope = z.infer<typeof SourceScopeSchema>;
export type StructuredRecordSchemaDefinition = z.infer<
  typeof StructuredRecordSchemaDefinitionSchema
>;
export type StructuredSourceRecord = z.infer<typeof StructuredSourceRecordSchema>;

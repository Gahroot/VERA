import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { DOCUMENT_PARSER_MAX_PAGES } from "./document-parser.js";

const TextOffsetSchema = z.number().int().min(0);
const ProcessorSchema = z.object({ key: NonEmptyKeySchema, version: VersionSchema }).strict();
export const ProcessingProvenanceSchema = z
  .object({
    source_content_sha256: Sha256Schema,
    parser: ProcessorSchema,
    renderer: ProcessorSchema.nullable(),
    pages: z
      .array(
        z
          .object({
            page_number: z.number().int().positive(),
            // `unreadable` records a page whose content could not be read as text -- a photograph
            // or diagram with nothing to recognize. Deliberately distinct from `blank`: blank
            // asserts the page is empty, `unreadable` admits a gap. Recording it keeps that gap
            // visible and auditable instead of letting one such page discard a whole document.
            origin: z.enum(["embedded", "ocr", "blank", "mixed", "unreadable"]),
            text_start: TextOffsetSchema,
            text_end: TextOffsetSchema,
            /** A spreadsheet page's worksheet name, as the workbook names it. */
            sheet_name: z.string().min(1).max(256).optional(),
            locators: z
              .array(
                z
                  .object({
                    anchor_key: z.string().min(1).max(256),
                    text_start: TextOffsetSchema,
                    text_end: TextOffsetSchema,
                    text_sha256: Sha256Schema,
                    origin: z.enum(["embedded", "ocr"]),
                    confidence: z.number().finite().min(0).max(1).nullable(),
                  })
                  .strict(),
              )
              .max(10_000),
            ocr: z
              .object({
                provider: ProcessorSchema,
                software: z.array(ProcessorSchema).max(32),
                models: z.array(ProcessorSchema.extend({ artifactSha256: Sha256Schema })).max(32),
                language: z.string().min(1).max(64).nullable(),
                mean_confidence: z.number().finite().min(0).max(1),
                warning_codes: z.array(z.string().min(1).max(128)).max(1000),
              })
              .strict()
              .nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(DOCUMENT_PARSER_MAX_PAGES),
  })
  .strict();

/** Immutable text extracted from one raw source revision by a versioned parser. */
export const ParsedTextArtifactSchema = z
  .object({
    parsed_text_id: UuidSchema,
    source_revision_id: UuidSchema,
    parser_key: NonEmptyKeySchema,
    parser_version: VersionSchema,
    text: z.string().min(1),
    text_sha256: Sha256Schema,
    parsed_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
    processing_provenance: ProcessingProvenanceSchema.optional(),
  })
  .strict();

export const GeometryPointSchema = z
  .object({
    x: z.number().finite().min(0),
    y: z.number().finite().min(0),
  })
  .strict();

/**
 * Parser-independent text-to-page anchor. Normalized coordinates are scale-stable;
 * point and pixel coordinates retain the source page's native coordinate system.
 */
export const StableGeometryAnchorSchema = z
  .object({
    geometry_anchor_id: UuidSchema,
    parsed_text_id: UuidSchema,
    anchor_key: z.string().min(1).max(256),
    page_number: z.number().int().positive(),
    text_start: TextOffsetSchema,
    text_end: z.number().int().positive(),
    coordinate_space: z.enum(["normalized", "points", "pixels"]),
    polygon: z.array(GeometryPointSchema).min(3).max(32),
    geometry_sha256: Sha256Schema,
    created_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.text_end <= value.text_start) {
      context.addIssue({
        code: "custom",
        message: "text_end must be after text_start",
        path: ["text_end"],
      });
    }
    if (
      value.coordinate_space === "normalized" &&
      value.polygon.some((point) => point.x > 1 || point.y > 1)
    ) {
      context.addIssue({
        code: "custom",
        message: "normalized polygon coordinates must be between 0 and 1",
        path: ["polygon"],
      });
    }
  });

/** Search-ready text span retaining the stable page anchors from which it was built. */
export const TextChunkSchema = z
  .object({
    chunk_id: UuidSchema,
    parsed_text_id: UuidSchema,
    chunk_key: z.string().min(1).max(512),
    ordinal: z.number().int().min(0),
    text_start: TextOffsetSchema,
    text_end: z.number().int().positive(),
    text: z.string().min(1),
    chunk_sha256: Sha256Schema,
    chunker_key: NonEmptyKeySchema,
    chunker_version: VersionSchema,
    geometry_anchor_ids: z.array(UuidSchema).max(256),
    created_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.text_end <= value.text_start) {
      context.addIssue({
        code: "custom",
        message: "text_end must be after text_start",
        path: ["text_end"],
      });
    }
    if (new Set(value.geometry_anchor_ids).size !== value.geometry_anchor_ids.length) {
      context.addIssue({
        code: "custom",
        message: "geometry_anchor_ids must be unique",
        path: ["geometry_anchor_ids"],
      });
    }
  });

/** Durable pointer from a local chunk to its representation in an external search index. */
export const ExternalIndexReferenceSchema = z
  .object({
    external_index_reference_id: UuidSchema,
    chunk_id: UuidSchema,
    index_provider: NonEmptyKeySchema,
    index_name: z.string().min(1).max(256),
    index_namespace: z.string().min(1).max(256).nullable(),
    external_document_id: z.string().min(1).max(1_024),
    external_chunk_id: z.string().min(1).max(1_024),
    indexed_content_sha256: Sha256Schema,
    indexer_version: VersionSchema,
    indexed_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export type ExternalIndexReference = z.infer<typeof ExternalIndexReferenceSchema>;
export type GeometryPoint = z.infer<typeof GeometryPointSchema>;
export type ParsedTextArtifact = z.infer<typeof ParsedTextArtifactSchema>;
export type StableGeometryAnchor = z.infer<typeof StableGeometryAnchorSchema>;
export type TextChunk = z.infer<typeof TextChunkSchema>;

export const ParsedDocumentEvidenceViewSchema = z
  .object({
    parsed_text_id: UuidSchema,
    chunk_id: UuidSchema,
    parsed_text_sha256: Sha256Schema,
    chunk_sha256: Sha256Schema,
    processing_provenance: ProcessingProvenanceSchema,
    geometry_anchors: z.array(StableGeometryAnchorSchema).max(256),
  })
  .strict();
export type ParsedDocumentEvidenceView = z.infer<typeof ParsedDocumentEvidenceViewSchema>;

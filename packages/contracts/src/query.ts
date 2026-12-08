import { z } from "zod";
import { AuditEventSchema } from "./audit.js";
import {
  EntitySummarySchema,
  InstantSchema,
  NonEmptyKeySchema,
  PaginationRequestSchema,
  PaginationSchema,
  Sha256Schema,
  TimeIntervalSchema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { DocumentFileKindSchema, DocumentPassageFormatSchema } from "./document-file-kind.js";
import { AssertionLineageSchema, ReviewStateSchema, TypedValueSchema } from "./fact.js";
import { ParsedDocumentEvidenceViewSchema } from "./parsed-text.js";
import {
  CoverageSnapshotSchema,
  ResolutionIssueCodeSchema,
  ResolutionMemberSchema,
  ResolutionStatusSchema,
} from "./policy.js";
import { EvidenceLocatorSchema } from "./source.js";
import { sourceWebUrl } from "./source-web-url.js";

export const CitationSchema = z
  .object({
    evidence_id: UuidSchema,
    revision_id: UuidSchema,
    evidence_sha256: Sha256Schema,
    locator: EvidenceLocatorSchema,
    quote: z.string().min(1).max(4_000),
  })
  .strict();

export const FactViewSchema = z
  .object({
    resolution_id: UuidSchema,
    semantic_key: Sha256Schema,
    predicate_key: NonEmptyKeySchema,
    status: ResolutionStatusSchema,
    value: TypedValueSchema.nullable(),
    members: z.array(ResolutionMemberSchema).max(256),
  })
  .strict();

export const PropertyAttributionSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("resolved"),
      property_address: z.string().trim().min(1).max(500),
    })
    .strict(),
  z.object({ status: z.literal("unavailable") }).strict(),
]);

export const EntityProfileSchema = EntitySummarySchema.extend({
  security_labels: z.array(NonEmptyKeySchema).max(32),
  property_attribution: PropertyAttributionSchema,
}).strict();

/** Why a search row was included beyond text matching: the caller's own nickname for it. */
export const EntitySearchMatchSchema = z
  .object({
    kind: z.literal("actor_nickname"),
    term: z.string().trim().min(1).max(256),
  })
  .strict();

export const EntityListItemSchema = EntityProfileSchema.omit({ security_labels: true })
  .extend({ search_match: EntitySearchMatchSchema.optional() })
  .strict();

export const FactHistoryEntrySchema = z
  .object({
    assertion_id: UuidSchema,
    semantic_key: Sha256Schema,
    predicate_key: NonEmptyKeySchema,
    value: TypedValueSchema,
    effective_interval: TimeIntervalSchema,
    observed_at: InstantSchema,
    recorded_at: InstantSchema,
    source_key: NonEmptyKeySchema,
    source_revision_id: UuidSchema,
    evidence_ids: z.array(UuidSchema).min(1).max(64),
    review_state: ReviewStateSchema,
  })
  .strict();

export const FactCriticalitySchema = z.enum(["critical", "important", "informational"]);

export const DiscrepancyViewSchema = z
  .object({
    discrepancy_id: UuidSchema,
    resolution_id: UuidSchema,
    semantic_key: Sha256Schema,
    entity_id: UuidSchema,
    entity_display_name: z.string().trim().min(1).max(512),
    predicate_key: NonEmptyKeySchema,
    fact_criticality: FactCriticalitySchema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    issue_code: ResolutionIssueCodeSchema,
    status: z.enum(["open", "acknowledged", "resolved"]),
    created_at: InstantSchema,
    /** The competing source values as resolved now: selected first, then conflicting ones. */
    values: z
      .array(
        z
          .object({
            source_key: NonEmptyKeySchema,
            value: TypedValueSchema,
            disposition: z.enum(["selected", "supporting", "conflicting", "excluded"]),
            evidence_ids: z.array(UuidSchema).max(64),
          })
          .strict(),
      )
      .max(32),
  })
  .strict();

export const SourceRevisionViewSchema = z
  .object({
    revision_id: UuidSchema,
    source_object_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    native_object_id: z.string().min(1).max(512),
    native_revision_id: z.string().min(1).max(512),
    content_sha256: Sha256Schema,
    byte_length: z.number().int().min(0),
    content_type: z.string().min(1).max(255),
    source_modified_at: InstantSchema.nullable(),
    ingested_at: InstantSchema,
    connector_key: NonEmptyKeySchema,
    connector_version: VersionSchema,
    tombstone: z.boolean(),
    /**
     * Browser link to the object in its source system (a Monday item or SharePoint file). Only set
     * inside evidence the caller may read, and only for allowlisted Monday/SharePoint hosts.
     */
    source_url: z
      .string()
      .max(2_048)
      .refine((value) => sourceWebUrl(value) === value, "source_url must be an allowlisted link")
      .nullable()
      .optional(),
    /**
     * The original document's file name as its source recorded it for these exact bytes (for
     * example `Parkview lease.pdf`). Only set inside evidence the caller may read; `null` or absent
     * when the source recorded no name, so readers fall back to generic labels.
     */
    display_name: z
      .string()
      .min(1)
      .max(512)
      .refine(
        (value) => value === value.trim() && !/\p{Cc}/u.test(value),
        "display_name must be trimmed text without control characters",
      )
      .nullable()
      .optional(),
  })
  .strict();

export const EvidenceViewSchema = z
  .object({
    evidence_id: UuidSchema,
    revision_id: UuidSchema,
    evidence_sha256: Sha256Schema,
    locator: EvidenceLocatorSchema,
    quote: z.string().min(1).max(4_000),
    created_at: InstantSchema,
    source_revision: SourceRevisionViewSchema,
    parsed_document: ParsedDocumentEvidenceViewSchema.optional(),
    render_path: z.string().regex(/^\/v1\/evidence\/[0-9a-f-]+\/content$/u),
  })
  .strict();

export const QueryEnvelopeBaseSchema = z
  .object({
    query_id: UuidSchema,
    requested_at: InstantSchema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    resolution_status: ResolutionStatusSchema,
    policy_version: VersionSchema,
    issues: z.array(ResolutionIssueCodeSchema).max(64),
    citations: z.array(CitationSchema).max(128),
    coverage: z.array(CoverageSnapshotSchema).max(128),
    pagination: PaginationSchema.nullable(),
    result_hash: Sha256Schema,
    fixture_mode: z.boolean(),
  })
  .strict();

export function createQueryEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return QueryEnvelopeBaseSchema.extend({ data: dataSchema.nullable() }).strict();
}

export const FactQueryEnvelopeSchema = createQueryEnvelopeSchema(FactViewSchema);
/**
 * A plain, value-free explanation of why an explicitly requested field has no answer, e.g. the only
 * carrier that held it is retired (wording: catalog/retired-carrier-coverage-messages).
 */
export const FactNoticeSchema = z
  .object({
    code: z.literal("required_field_no_current_source"),
    predicate_key: NonEmptyKeySchema,
    message: z.string().min(1).max(500),
  })
  .strict();
export type FactNotice = z.infer<typeof FactNoticeSchema>;
export const FactListQueryEnvelopeSchema = QueryEnvelopeBaseSchema.extend({
  data: z.array(FactViewSchema).max(50).nullable(),
  /** Additive: present only when a requested field is explained as unavailable. */
  notices: z.array(FactNoticeSchema).max(50).optional(),
}).strict();
export const FactHistoryQueryEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(FactHistoryEntrySchema).max(50),
);
export const RelationshipTraversalDirectionSchema = z.enum(["outbound", "inbound"]);
export const TraversableRelationshipPredicateKeySchema = z.enum([
  "manages",
  "owns",
  "occupies",
  "leases",
  "secures",
  "tracks",
  "borrows",
  "lends",
  "amends",
  "governs",
  "belongs-to",
  "canonical-identity",
  "funds",
  "documents",
]);

export const RelationshipTraversalProvenanceSchema = z
  .object({
    assertion_id: UuidSchema,
    relationship_key: Sha256Schema,
    source_revision_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    evidence_ids: z.array(UuidSchema).min(1).max(64),
    lineage: AssertionLineageSchema,
    observed_at: InstantSchema,
    recorded_at: InstantSchema,
    review_state: ReviewStateSchema,
  })
  .strict();

export const TraversedRelationshipEdgeSchema = z
  .object({
    relationship_key: Sha256Schema,
    predicate_key: TraversableRelationshipPredicateKeySchema,
    predicate_version: VersionSchema,
    source_entity: EntitySummarySchema,
    target_entity: EntitySummarySchema,
    direction: RelationshipTraversalDirectionSchema,
    depth: z.number().int().min(1).max(3),
    effective_interval: TimeIntervalSchema,
    resolution_status: z.literal("verified"),
    provenance: RelationshipTraversalProvenanceSchema,
  })
  .strict();

/** Relationship summaries intentionally omit profile-only property attribution. */
export const RelationshipTraversalResultSchema = z
  .object({
    root_entity: EntitySummarySchema,
    direction: RelationshipTraversalDirectionSchema,
    max_depth: z.number().int().min(1).max(3),
    edges: z.array(TraversedRelationshipEdgeSchema).max(200),
    truncated: z.boolean(),
  })
  .strict();

export const EntityRelationshipListQueryEnvelopeSchema = createQueryEnvelopeSchema(
  RelationshipTraversalResultSchema.extend({
    edges: RelationshipTraversalResultSchema.shape.edges.max(50),
  }).strict(),
);

export const EntityQueryEnvelopeSchema = createQueryEnvelopeSchema(EntityProfileSchema);
export const EntityListQueryEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(EntityListItemSchema).max(50),
);
/** A record type people can filter by, with the human name to show for it. */
export const EntityTypeOptionSchema = z
  .object({
    entity_type: NonEmptyKeySchema,
    title: z.string().trim().min(1).max(100),
    plural_title: z.string().trim().min(1).max(100),
  })
  .strict();
/** The known record types, from the domain ontology. Schema metadata only: no record values. */
export const EntityTypeListEnvelopeSchema = z
  .object({ data: z.array(EntityTypeOptionSchema).max(64) })
  .strict();
export type EntityTypeOption = z.infer<typeof EntityTypeOptionSchema>;
export type EntityTypeList = z.infer<typeof EntityTypeListEnvelopeSchema>;
/**
 * Counts only, over stored conflict cases on entities the actor may see: why a list holds no
 * current conflict. Present when the whole authorized history was scanned in this request.
 */
export const DiscrepancyHistorySummarySchema = z
  .object({
    stored_cases: z.number().int().nonnegative(),
    still_conflicted: z.number().int().nonnegative(),
    now_resolved: z.number().int().nonnegative(),
    withheld: z.number().int().nonnegative(),
    note: z.string().min(1).max(500),
  })
  .strict();
export const DiscrepancyListQueryEnvelopeSchema = QueryEnvelopeBaseSchema.extend({
  data: z.array(DiscrepancyViewSchema).max(50).nullable(),
  /** Additive: counts-only explanation of stored cases that no longer conflict. */
  history: DiscrepancyHistorySummarySchema.optional(),
}).strict();
export const EvidenceQueryEnvelopeSchema = createQueryEnvelopeSchema(EvidenceViewSchema);
export const SourceRevisionQueryEnvelopeSchema =
  createQueryEnvelopeSchema(SourceRevisionViewSchema);
export const SourceRevisionListQueryEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(SourceRevisionViewSchema).max(50),
);
export const CoverageQueryEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(CoverageSnapshotSchema).max(50),
);
export const AuditEventsQueryEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(AuditEventSchema).max(50),
);

export const BitemporalQuerySchema = z
  .object({
    valid_at: InstantSchema,
    known_at: InstantSchema,
  })
  .strict();

export const PaginationRequestBaseSchema = z
  .object({
    cursor: z.string().min(1).max(512).optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();

export const SearchEntitiesRequestBaseSchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    entity_type: NonEmptyKeySchema.optional(),
  })
  .strict();

export const FactListRequestBaseSchema = z
  .object({
    valid_at: InstantSchema,
    known_at: InstantSchema,
    predicate_key: NonEmptyKeySchema.optional(),
  })
  .strict();

export const ConflictListRequestBaseSchema = z
  .object({
    entity_id: UuidSchema.optional(),
    q: z.string().trim().min(1).max(200).optional(),
    criticality: FactCriticalitySchema.optional(),
  })
  .strict();

export const CoverageRequestBaseSchema = z
  .object({
    known_at: InstantSchema.optional(),
  })
  .strict();

export const CompareSourcesRequestBaseSchema = z
  .object({
    entity_id: UuidSchema,
    predicate_key: NonEmptyKeySchema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    source_keys: z.array(NonEmptyKeySchema).min(2).max(10),
  })
  .strict();

export const FactListRequestSchema = PaginationRequestSchema.extend(
  FactListRequestBaseSchema.shape,
).strict();

export const SearchEntitiesRequestSchema = PaginationRequestSchema.extend(
  SearchEntitiesRequestBaseSchema.shape,
).strict();

export const CoverageRequestSchema = PaginationRequestSchema.extend(
  CoverageRequestBaseSchema.shape,
).strict();

export const ConflictListRequestSchema = PaginationRequestSchema.extend(
  ConflictListRequestBaseSchema.shape,
).strict();

export const CompareSourcesRequestSchema = CompareSourcesRequestBaseSchema.superRefine(
  (value, context) => {
    if (new Set(value.source_keys).size !== value.source_keys.length) {
      context.addIssue({
        code: "custom",
        message: "source keys must be unique",
        path: ["source_keys"],
      });
    }
  },
);

export const AuditQueryLookupSchema = z.object({ query_id: UuidSchema }).strict();

export interface QueryEnvelope<T> {
  query_id: string;
  requested_at: string;
  valid_at: string;
  known_at: string;
  data: T | null;
  resolution_status: z.infer<typeof ResolutionStatusSchema>;
  policy_version: string;
  issues: z.infer<typeof ResolutionIssueCodeSchema>[];
  citations: z.infer<typeof CitationSchema>[];
  coverage: z.infer<typeof CoverageSnapshotSchema>[];
  pagination: z.infer<typeof PaginationSchema> | null;
  result_hash: string;
  fixture_mode: boolean;
}

export type Citation = z.infer<typeof CitationSchema>;
export type DiscrepancyView = z.infer<typeof DiscrepancyViewSchema>;
export type DiscrepancyHistorySummary = z.infer<typeof DiscrepancyHistorySummarySchema>;
export type EntityProfile = z.infer<typeof EntityProfileSchema>;
export type PropertyAttribution = z.infer<typeof PropertyAttributionSchema>;
export type EvidenceView = z.infer<typeof EvidenceViewSchema>;
export type FactHistoryEntry = z.infer<typeof FactHistoryEntrySchema>;
export type FactView = z.infer<typeof FactViewSchema>;
export type SourceRevisionView = z.infer<typeof SourceRevisionViewSchema>;

/** Subjects one `across` search reads at most. */
export const MAX_DOCUMENT_SEARCH_SUBJECTS = 50;

/** One subject of an `across` search. `no_readable_match` never says whether a hidden file exists. */
export const DocumentSearchSubjectSchema = z
  .object({
    subject: z.string().min(1).max(128),
    status: z.enum(["found", "no_readable_match", "unavailable", "not_read"]),
    passages: z.number().int().nonnegative(),
  })
  .strict();

export const DocumentSearchRequestSchema = z
  .object({
    q: z.string().trim().min(1).max(512),
    limit: z.number().int().min(1).max(25).optional(),
    /**
     * Only documents under this debt document location (its `location_key` from the governed
     * catalog). An unknown key is rejected rather than widened to every folder.
     */
    location: z
      .string()
      .max(128)
      .regex(/^[a-z0-9]+(?:[-.][a-z0-9]+)*$/u)
      .optional()
      .describe("A debt document location_key, to search only that approved folder."),
    /**
     * `text_and_names` (the default) also matches file names and folder paths, so a document is
     * found by its name even when its text lacks the words; `text` matches passage text only. A string, not a
     * boolean, so a query string carries it unchanged.
     */
    match: z
      .enum(["text", "text_and_names"])
      .optional()
      .describe("Default `text_and_names` also matches file and folder names; `text` skips them."),
    /**
     * With `text_and_names`: row label words (a spreadsheet line such as "base rent" or "NOI")
     * that rank the passages of the name-matched files, so the row holding that figure comes
     * first. It never widens or narrows which files match.
     */
    // Bounded by the service (MAX_QUERY_LENGTH), so the MCP schema stays inside its budget.
    row: z.string().optional(),
    /**
     * Only documents classified as one of these types (`document_type` on a passage). Comma
     * separated, so a query string carries it unchanged. Types the search catalog doesn't list
     * are ignored rather than matching nothing.
     */
    document_types: z
      .string()
      .max(256)
      .regex(/^[a-z_]+(?:,[a-z_]+){0,7}$/u)
      .optional(),
    /**
     * A `source_revision_id` from an earlier result: search only that file's passages, any query
     * word matching, so more of a found file can be read. Authorized like any other read.
     */
    within: z.string().uuid().optional(),
    /**
     * One bounded search per subject (loan or property names, `|` separated, at most
     * {@link MAX_DOCUMENT_SEARCH_SUBJECTS}): each reads `<subject> <q>` for its best passage, so a
     * term across many loans is one call. The response's `across` reports each subject's status
     * and how many were covered within the read budget.
     */
    // Bounded by the refinement (50 subjects of 128 characters), so the MCP schema stays lean.
    across: z
      .string()
      .refine((value) => {
        const subjects = value.split("|").map((subject) => subject.trim());
        return (
          subjects.length <= MAX_DOCUMENT_SEARCH_SUBJECTS &&
          subjects.every((subject) => subject.length > 0 && subject.length <= 128)
        );
      }, "1-50 non-empty '|'-separated subjects of at most 128 characters")
      .optional(),
    valid_at: InstantSchema,
    known_at: InstantSchema,
  })
  .strict();

/** A loan the passage's document is linked to by a reviewed (`verified`/`approved`) link. */
export const DocumentLinkedEntitySchema = z
  .object({
    entity_id: UuidSchema,
    entity_type: z.literal("loan"),
    display_name: z.string().min(1).max(512),
    review_state: z.enum(["verified", "approved"]),
  })
  .strict();

export const DocumentPassageSchema = z
  .object({
    chunk_id: UuidSchema,
    parsed_text_id: UuidSchema,
    source_revision_id: UuidSchema,
    source_content_sha256: Sha256Schema.optional(),
    text: z.string().min(1).max(2_000),
    text_start: z.number().int().nonnegative(),
    text_end: z.number().int().positive(),
    quote_sha256: Sha256Schema,
    score: z.number().finite().nonnegative(),
    // When the document's SharePoint scope last completed a sync, present only when a document
    // window wider than one day admitted it, so the answer can say how old it may be.
    scope_as_of: InstantSchema.optional(),
    /** The document's file name as its source recorded it; omitted when unknown or not readable. */
    document_name: z
      .string()
      .min(1)
      .max(512)
      .refine(
        (value) => value === value.trim() && !/\p{Cc}/u.test(value),
        "document_name must be trimmed text without control characters",
      )
      .optional(),
    /** Allowlisted browser link to the document (for example SharePoint); omitted when unknown. */
    source_url: z
      .string()
      .max(2_048)
      .refine((value) => sourceWebUrl(value) === value, "source_url must be an allowlisted link")
      .optional(),
    /**
     * The document's type from its first-page heading (`heading`) or file name (`file_name`), by
     * the governed document search types; omitted when neither names one.
     */
    document_type: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/u)
      .optional(),
    document_type_basis: z.enum(["heading", "file_name"]).optional(),
    /**
     * True when the query named a document type and this document is of another known type: it
     * only mentions the words, so it is ranked after documents of the named type.
     */
    incidental_match: z.boolean().optional(),
    /**
     * Rows of the passage's chunk past `text` whose label holds the requested `row` words (or a
     * spreadsheet variant), each after its nearest column header line; cells joined by " | ".
     */
    row_lines: z.array(z.string().min(1).max(400)).max(8).optional(),
    /**
     * An email passage that holds its header block: the parsed text right after `text`, so the
     * message body is readable. Not part of the cited quote; read it, quote only `text`.
     */
    message_continuation: z.string().min(1).max(800).optional(),
    /**
     * A prose passage cut at its bound or mid-sentence at a page break: the rest of its chunk, then
     * the start of the document's next readable chunk, so a split definition or table reads on.
     * Not part of the cited quote.
     */
    continued_text: z.string().min(1).max(1200).optional(),
    /**
     * What kind of file the document is (`spreadsheet`, `pdf`, `word`, ...), from its stored
     * content type and then its file name's extension. A spreadsheet is never a signed document.
     */
    file_kind: DocumentFileKindSchema.optional(),
    /**
     * `spreadsheet_rows` when `text` and `row_lines` are rows and cells of a sheet (tabular data,
     * not quotable prose); `prose` otherwise.
     */
    passage_format: DocumentPassageFormatSchema.optional(),
    /** The worksheet the passage's rows come from, when the parsed text names it. */
    sheet_name: z
      .string()
      .min(1)
      .max(128)
      .refine(
        (value) => value === value.trim() && !/\p{Cc}/u.test(value),
        "sheet_name must be trimmed text without control characters",
      )
      .optional(),
    /**
     * The passage's sheet position (`Sheet 3 of 7`) when no `sheet_name` is stored: cite its rows
     * with this label, never an invented sheet name.
     */
    sheet_label: z
      .string()
      .regex(/^Sheet \d{1,5} of \d{1,5}$/u)
      .optional(),
    /** How to read the passage: spreadsheet rows of a named sheet, or quotable prose. */
    reading_note: z.string().min(1).max(400).optional(),
    /** The document's folder in its source (for example its SharePoint library path). */
    folder_path: z.string().min(1).max(1_024).optional(),
    /** Loans the document is linked to by a reviewed link that you may see. */
    linked_entities: z.array(DocumentLinkedEntitySchema).max(8).optional(),
    /** Reviewed links from the document that are hidden from you. Counted, never named. */
    linked_entities_withheld: z.number().int().nonnegative().optional(),
  })
  .strict();

/**
 * A readable file whose name or folder matched but whose content was never indexed. Cite its name
 * (the quote of `evidence_id`); nothing of its content is known.
 */
export const DocumentTitleMatchSchema = z
  .object({
    source_revision_id: UuidSchema,
    document_name: z.string().min(1).max(512),
    evidence_id: UuidSchema,
    content_indexed: z.literal(false),
    match_basis: z.enum(["file_name", "folder_path"]),
    file_kind: DocumentFileKindSchema,
    folder_path: z.string().min(1).max(1_024).optional(),
    source_url: z
      .string()
      .max(2_048)
      .refine((value) => sourceWebUrl(value) === value, "source_url must be an allowlisted link")
      .optional(),
    reading_note: z.string().min(1).max(400),
  })
  .strict();
export type DocumentTitleMatch = z.infer<typeof DocumentTitleMatchSchema>;

export const DocumentSearchEnvelopeSchema = createQueryEnvelopeSchema(
  z.array(DocumentPassageSchema).max(MAX_DOCUMENT_SEARCH_SUBJECTS),
)
  .extend({
    /**
     * More passages match the query text than one search ranks, and fewer passages came back
     * than asked: narrow the query or set `document_types`. Present only on a verified result.
     */
    more_matches_beyond_window: z.literal(true).optional(),
    /**
     * Nothing you may read matched the query: say no accessible document was found. Not a
     * failure, and never evidence a document is absent: hidden and missing files look the same.
     */
    no_readable_match: z.literal(true).optional(),
    /**
     * Readable files found by name or folder whose content isn't indexed: cite the file name, say
     * the content isn't indexed, and never describe its contents.
     */
    title_matches: z.array(DocumentTitleMatchSchema).max(10).optional(),
    /**
     * An `across` search: `covered` of `total` subjects were searched within the read budget;
     * `not_read` subjects are left for another call. Each subject's passages are counted only.
     */
    across: z
      .object({
        total: z.number().int().min(1).max(MAX_DOCUMENT_SEARCH_SUBJECTS),
        covered: z.number().int().nonnegative().max(MAX_DOCUMENT_SEARCH_SUBJECTS),
        subjects: z.array(DocumentSearchSubjectSchema).max(MAX_DOCUMENT_SEARCH_SUBJECTS),
      })
      .strict()
      .optional(),
  })
  .strict();

export type DocumentSearchRequest = z.infer<typeof DocumentSearchRequestSchema>;
export type DocumentPassage = z.infer<typeof DocumentPassageSchema>;

/** Persist references, not document excerpts. Opening one requires current API authorization. */
export const DocumentPassageReferenceSchema = CitationSchema.omit({ quote: true })
  .extend({
    source_content_sha256: Sha256Schema,
  })
  .strict()
  .refine((reference) => reference.locator.kind === "parsed_text");
export type DocumentPassageReference = z.infer<typeof DocumentPassageReferenceSchema>;
export const DocumentPassageResponseSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("complete"),
      known_at: InstantSchema,
      references: z.array(DocumentPassageReferenceSchema).min(1).max(10),
    })
    .strict(),
  z
    .object({
      status: z.literal("unavailable"),
      known_at: InstantSchema,
      references: z.array(DocumentPassageReferenceSchema).max(0),
    })
    .strict(),
]);
export type DocumentPassageResponse = z.infer<typeof DocumentPassageResponseSchema>;

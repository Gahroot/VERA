import { z } from "zod";

export const UuidSchema = z.uuid();
// Provider call identifiers are opaque and case-sensitive, unlike the platform's lowercase keys. They
// are replayed to the provider verbatim, so they are validated, never rewritten. OpenAI Responses
// models pair the call and item ids with a pipe (`call_<id>|fc_<id>`).
export const ToolCallIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:|-]*$/u);
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u, "expected lowercase SHA-256");
export const InstantSchema = z.iso.datetime({ offset: true });
export const LocalDateSchema = z.iso.date();
export const NonEmptyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/u);
/**
 * Namespaced provider identifier, e.g. `prestyj/openai`. Same charset as NonEmptyKeySchema plus
 * exactly one `/` separator, so it stays a bounded audit key rather than free text.
 */
export const ProviderKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._:-]*(?:\/[a-z0-9][a-z0-9._:-]*)?$/u);
export const VersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u);
export const SecurityLabelSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/u);
export const SecurityLabelsSchema = z.array(SecurityLabelSchema).max(32);
/** Most `m365.acl:*` permission-root labels one actor may carry (ADR 0018). */
export const MAX_ACTOR_SHAREPOINT_ACL_LABELS = 4_096;
/**
 * Most distinct permission roots one access sweep reads and checks. This bounds the tenant's whole
 * root list, which is larger than any one person's view: production had 5,344 roots on 2026-11-29,
 * about 56% of them visible to a typical person. The per-person bound above still applies to what a
 * person can open.
 */
export const MAX_SHAREPOINT_PERMISSION_ROOTS = 32_768;
/**
 * An actor's labels: at most 32 ordinary labels plus up to 4,096 `m365.acl:*` labels from the
 * person's Microsoft 365 access snapshot. Stored rows keep {@link SecurityLabelsSchema}.
 */
export const ActorSecurityLabelsSchema = z
  .array(SecurityLabelSchema)
  .max(32 + MAX_ACTOR_SHAREPOINT_ACL_LABELS)
  .superRefine((labels, context) => {
    let acl = 0;
    for (const label of labels) if (label.startsWith("m365.acl:")) acl += 1;
    if (labels.length - acl > 32) {
      context.addIssue({ code: "custom", message: "at most 32 labels besides m365.acl:*" });
    }
    if (acl > MAX_ACTOR_SHAREPOINT_ACL_LABELS) {
      context.addIssue({ code: "custom", message: "too many m365.acl:* labels" });
    }
  });
export const CursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/u);
export const DecimalStringSchema = z
  .string()
  .regex(/^-?(?:0|[1-9]\d{0,37})(?:\.\d{1,18})?$/u, "expected fixed-precision decimal");
export const JsonScalarSchema = z.union([
  z.string().max(16_000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export const JsonLeafSchema = z.union([JsonScalarSchema, z.array(JsonScalarSchema).max(256)]);
export const BoundedJsonSchema = z.union([
  JsonLeafSchema,
  z.record(z.string().min(1).max(128), JsonLeafSchema),
]);

export const TimeIntervalSchema = z
  .object({
    start: InstantSchema,
    end: InstantSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.end !== null && Date.parse(value.end) <= Date.parse(value.start)) {
      context.addIssue({ code: "custom", message: "end must be after start", path: ["end"] });
    }
  });

export const PeriodSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("as_of"), date: LocalDateSchema }).strict(),
  z
    .object({ kind: z.literal("range"), start: LocalDateSchema, end: LocalDateSchema })
    .strict()
    .superRefine((value, context) => {
      if (value.end < value.start) {
        context.addIssue({ code: "custom", message: "end must not precede start", path: ["end"] });
      }
    }),
]);

export const ActorSchema = z
  .object({
    subject: z.string().min(1).max(256),
    actor_type: z.enum(["user", "service"]),
    tenant_id: NonEmptyKeySchema.optional(),
    scopes: z.array(NonEmptyKeySchema).max(64),
    security_labels: ActorSecurityLabelsSchema,
    delegated_by: z.string().min(1).max(128).optional(),
  })
  .strict();

export const PaginationRequestSchema = z
  .object({
    cursor: CursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();

export const PaginationSchema = z
  .object({
    limit: z.number().int().min(1).max(50),
    next_cursor: CursorSchema.nullable(),
    returned: z.number().int().min(0).max(50),
  })
  .strict();

export const EntitySummarySchema = z
  .object({
    entity_id: UuidSchema,
    entity_type: NonEmptyKeySchema,
    display_name: z.string().min(1).max(256),
    external_identifiers: z.record(NonEmptyKeySchema, z.string().min(1).max(256)),
  })
  .strict();

/** Most failing request fields one error reports; the rest are dropped, never summarized. */
export const API_ERROR_FIELD_LIMIT = 20;

/**
 * One failing request field: a dotted path of schema keys and array indices (`$` is the whole
 * request) and a stable snake_case reason. It names where the request is wrong, never a value.
 */
export const ApiErrorFieldSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .max(256)
      .regex(/^(?:\$|[A-Za-z0-9_*]+(?:\.[A-Za-z0-9_*]+)*)$/u),
    reason: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/u),
  })
  .strict();

/** A closed operation or stage identifier, e.g. `receivables.aging_facts`; never free text. */
export const ReadOperationNameSchema = z.string().regex(/^[a-z][a-z0-9_.:-]{0,95}$/u);

/** At most this many of a slow request's reads are named in its diagnostics. */
export const MAX_READ_DIAGNOSTIC_READS = 5;

/**
 * Why a read-heavy request stopped, for a caller (and the model behind it) to act on: which read
 * or step was running, how long the request took against its budget, and the slowest reads. Only
 * closed identifiers and timings; never SQL, values, counts of rows or anything about hidden data.
 *
 * `retry_hint`: `retry` (a transient limit; the same request may succeed), `narrow` (the request
 * itself is heavy: ask for fewer rows, one property or a month), `retry_later` (capacity is busy).
 */
export const ReadDiagnosticsSchema = z
  .object({
    operation: ReadOperationNameSchema,
    stage: ReadOperationNameSchema.nullable(),
    elapsed_ms: z.number().int().nonnegative(),
    budget_ms: z.number().int().nonnegative(),
    limit_ms: z.number().int().nonnegative().nullable(),
    reads: z.number().int().nonnegative(),
    db_ms: z.number().int().nonnegative(),
    slowest_reads: z
      .array(
        z
          .object({
            operation: ReadOperationNameSchema,
            duration_ms: z.number().int().nonnegative(),
            outcome: z.enum([
              "ok",
              "statement_timeout",
              "deadline_exceeded",
              "cancelled",
              "failed",
            ]),
          })
          .strict(),
      )
      .max(MAX_READ_DIAGNOSTIC_READS),
    retry_hint: z.enum(["retry", "narrow", "retry_later"]),
  })
  .strict();
export type ReadDiagnostics = z.infer<typeof ReadDiagnosticsSchema>;

export const ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: NonEmptyKeySchema,
        message: z.string().min(1).max(500),
        request_id: UuidSchema,
        fields: z.array(ApiErrorFieldSchema).min(1).max(API_ERROR_FIELD_LIMIT).optional(),
        /** Timeouts and capacity refusals: where and why the request stopped. */
        diagnostics: ReadDiagnosticsSchema.optional(),
        retry_after_seconds: z.number().int().min(1).max(300).optional(),
      })
      .strict(),
  })
  .strict();

export type Actor = z.infer<typeof ActorSchema>;
export type ApiErrorField = z.infer<typeof ApiErrorFieldSchema>;
export type EntitySummary = z.infer<typeof EntitySummarySchema>;
export type Pagination = z.infer<typeof PaginationSchema>;
export type Period = z.infer<typeof PeriodSchema>;
export type TimeInterval = z.infer<typeof TimeIntervalSchema>;

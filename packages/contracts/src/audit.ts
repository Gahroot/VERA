import { z } from "zod";
import {
  ActorSchema,
  InstantSchema,
  NonEmptyKeySchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";

export const AuditVersionReferenceSchema = z
  .object({
    kind: NonEmptyKeySchema,
    key: z.string().trim().min(1).max(512),
    version: VersionSchema,
    content_sha256: Sha256Schema.nullable(),
  })
  .strict();

export const AuditSourceWatermarkSchema = z
  .object({
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema.nullable(),
    source_revision_ids: z.array(UuidSchema).max(10_000),
    coverage_ids: z.array(UuidSchema).max(256),
    complete_through: InstantSchema.nullable(),
    captured_at: InstantSchema,
    watermark_sha256: Sha256Schema,
  })
  .strict();

export const AuditReturnedEvidenceSchema = z
  .object({
    evidence_id: UuidSchema,
    revision_id: UuidSchema.nullable(),
    evidence_sha256: Sha256Schema.nullable(),
  })
  .strict();

/** How many returned assertion ids an audit event lists; larger sets are recorded by count and digest. */
export const MAX_AUDIT_RETURNED_ASSERTION_IDS = 256;
export const MAX_AUDIT_RETURNED_EVIDENCE_IDS = 256;

export const AuditEventSchema = z
  .object({
    audit_event_id: UuidSchema,
    query_id: UuidSchema,
    occurred_at: InstantSchema,
    actor: ActorSchema,
    actor_subject: z.string().min(1).max(256),
    actor_type: z.enum(["user", "service"]),
    delegated_by: z.string().min(1).max(128).nullable(),
    service: NonEmptyKeySchema,
    operation: NonEmptyKeySchema,
    normalized_plan: z.record(z.string().min(1).max(128), z.json()),
    catalog_versions: z.array(AuditVersionReferenceSchema).max(128),
    policy_versions: z.array(AuditVersionReferenceSchema).min(1).max(128),
    source_watermarks: z.array(AuditSourceWatermarkSchema).max(256),
    inputs: z.record(z.string().max(128), z.json()),
    normalized_arguments: z.record(z.string().max(128), z.json()),
    policy_version: VersionSchema,
    schema_version: VersionSchema,
    /** The complete set, sorted, when it has at most 256 members; otherwise its first 256. */
    returned_assertion_ids: z.array(UuidSchema).max(MAX_AUDIT_RETURNED_ASSERTION_IDS),
    /**
     * Size and canonical SHA-256 of the complete sorted set of returned assertion ids. Null only
     * on events recorded before the set was digested, whose id list is complete.
     */
    returned_assertion_count: z.number().int().min(0).nullable().default(null),
    returned_assertion_set_sha256: Sha256Schema.nullable().default(null),
    returned_evidence: z.array(AuditReturnedEvidenceSchema).max(256),
    returned_evidence_ids: z.array(UuidSchema).max(MAX_AUDIT_RETURNED_EVIDENCE_IDS),
    result_hash: Sha256Schema,
    outcome: z.enum(["success", "unavailable", "denied", "error"]),
    request_id: UuidSchema,
    correlation_id: UuidSchema,
  })
  .strict()
  .superRefine((event, context) => {
    if (
      event.actor.subject !== event.actor_subject ||
      event.actor.actor_type !== event.actor_type ||
      (event.actor.delegated_by ?? null) !== event.delegated_by
    ) {
      context.addIssue({ code: "custom", message: "actor columns must match the actor snapshot" });
    }
    if (JSON.stringify(event.inputs) !== JSON.stringify(event.normalized_arguments)) {
      context.addIssue({ code: "custom", message: "inputs must match normalized arguments" });
    }
    if (
      (event.returned_assertion_count === null) !==
      (event.returned_assertion_set_sha256 === null)
    ) {
      context.addIssue({
        code: "custom",
        message: "returned assertion count and digest must be recorded together",
      });
    }
    if (
      event.returned_assertion_count !== null &&
      event.returned_assertion_ids.length !==
        Math.min(event.returned_assertion_count, MAX_AUDIT_RETURNED_ASSERTION_IDS)
    ) {
      context.addIssue({
        code: "custom",
        message: "returned assertion ids must be the leading members of the counted set",
      });
    }
    const evidenceIds = event.returned_evidence.map((evidence) => evidence.evidence_id);
    if (JSON.stringify(evidenceIds) !== JSON.stringify(event.returned_evidence_ids)) {
      context.addIssue({
        code: "custom",
        message: "returned evidence ids must match returned evidence",
      });
    }
    const uniqueLists: Array<[readonly string[], string]> = [
      [event.returned_assertion_ids, "returned assertion ids"],
      [event.returned_evidence_ids, "returned evidence ids"],
      [event.source_watermarks.map((watermark) => watermark.watermark_sha256), "watermarks"],
      [
        event.catalog_versions.map(
          (reference) => `${reference.kind}:${reference.key}@${reference.version}`,
        ),
        "catalog versions",
      ],
      [
        event.policy_versions.map(
          (reference) => `${reference.kind}:${reference.key}@${reference.version}`,
        ),
        "policy versions",
      ],
    ];
    for (const [values, label] of uniqueLists) {
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `${label} must be unique` });
      }
    }
  });

export const AuditQueryEnvelopeSchema = z
  .object({
    query_id: UuidSchema,
    events: z.array(AuditEventSchema).min(1).max(100),
  })
  .strict();

export type AuditVersionReference = z.infer<typeof AuditVersionReferenceSchema>;
export type AuditSourceWatermark = z.infer<typeof AuditSourceWatermarkSchema>;
export type AuditReturnedEvidence = z.infer<typeof AuditReturnedEvidenceSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;

declare const validatedAuditEvent: unique symbol;

/**
 * An audit event that has passed `AuditEventSchema`. Only `parseAuditEvent` produces one, so a
 * sink typed on it (the audit repository) can store it without validating the event again.
 */
export type ValidatedAuditEvent = AuditEvent & { readonly [validatedAuditEvent]: true };

/** Validates an audit event once; the result is the only way to obtain a `ValidatedAuditEvent`. */
export function parseAuditEvent(input: unknown): ValidatedAuditEvent {
  return AuditEventSchema.parse(input) as ValidatedAuditEvent;
}

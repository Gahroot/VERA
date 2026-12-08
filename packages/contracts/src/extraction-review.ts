import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { FactAssertionSchema } from "./fact.js";
import { BusinessRuleDefinitionSchema } from "./rule-catalog.js";

const ReviewActorSchema = z.string().trim().min(1).max(256);
const ReviewNoteSchema = z.string().trim().min(1).max(2_000);

export const DocumentExecutionStatusSchema = z.enum([
  "draft",
  "partially_executed",
  "executed",
  "terminated",
  "expired",
]);
export type DocumentExecutionStatus = z.infer<typeof DocumentExecutionStatusSchema>;

export const ExtractionReviewSubjectKindSchema = z.enum(["extracted_fact", "extracted_rule"]);
export const ExtractionReviewStatusSchema = z.enum([
  "pending",
  "in_review",
  "approved",
  "rejected",
  "expired",
  "published",
]);
export const ExtractionReviewPrioritySchema = z.enum(["low", "normal", "high"]);

export const ExtractedFactReviewSubjectSchema = z
  .object({
    kind: z.literal("extracted_fact"),
    source_revision_id: UuidSchema,
    assertion: FactAssertionSchema,
  })
  .strict()
  .superRefine((subject, context) => {
    if (subject.assertion.source_revision_id !== subject.source_revision_id) {
      context.addIssue({
        code: "custom",
        message: "fact candidate must reference the designated source revision",
        path: ["assertion", "source_revision_id"],
      });
    }
    if (subject.assertion.review_state !== "unreviewed") {
      context.addIssue({
        code: "custom",
        message: "an extracted fact candidate must be unreviewed",
        path: ["assertion", "review_state"],
      });
    }
  });

export const ExtractedRuleReviewSubjectSchema = z
  .object({
    kind: z.literal("extracted_rule"),
    source_revision_id: UuidSchema,
    catalog_key: NonEmptyKeySchema,
    catalog_version: VersionSchema,
    rule: BusinessRuleDefinitionSchema,
  })
  .strict()
  .superRefine((subject, context) => {
    if (subject.rule.approval.state !== "in_review") {
      context.addIssue({
        code: "custom",
        message: "an extracted rule candidate must be in review",
        path: ["rule", "approval", "state"],
      });
    }
  });

export const ExtractionReviewSubjectSchema = z.discriminatedUnion("kind", [
  ExtractedFactReviewSubjectSchema,
  ExtractedRuleReviewSubjectSchema,
]);

/** Trusted designation selected by deterministic ingestion policy, never by a model. */
export const ExtractionReviewDesignationSchema = z
  .object({
    policy_key: NonEmptyKeySchema,
    policy_version: VersionSchema,
    policy_sha256: Sha256Schema,
    subject_kind: ExtractionReviewSubjectKindSchema,
    subject_key: NonEmptyKeySchema,
    review_ttl_seconds: z.number().int().min(60).max(2_592_000),
    approval_ttl_seconds: z.number().int().min(60).max(31_536_000).nullable(),
    allow_correction: z.boolean(),
    allow_requester_decision: z.literal(false),
    publication_mode: z.literal("manual"),
  })
  .strict();

export const ExtractionReviewReasonSchema = z
  .object({
    code: NonEmptyKeySchema,
    note: ReviewNoteSchema,
  })
  .strict();

export const ExtractionReviewSubmissionSchema = z
  .object({
    request_id: UuidSchema,
    review_id: UuidSchema,
    subject: ExtractionReviewSubjectSchema,
    designation: ExtractionReviewDesignationSchema,
    priority: ExtractionReviewPrioritySchema,
    requested_by: ReviewActorSchema,
    requested_at: InstantSchema,
    expires_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((submission, context) => {
    if (submission.designation.subject_kind !== submission.subject.kind) {
      context.addIssue({
        code: "custom",
        message: "review designation subject kind must match the candidate",
        path: ["designation", "subject_kind"],
      });
    }
    const subjectKey =
      submission.subject.kind === "extracted_fact"
        ? submission.subject.assertion.context.predicate_key
        : submission.subject.rule.rule_key;
    if (submission.designation.subject_key !== subjectKey) {
      context.addIssue({
        code: "custom",
        message: "review designation subject key must match the candidate",
        path: ["designation", "subject_key"],
      });
    }
    if (Date.parse(submission.expires_at) <= Date.parse(submission.requested_at)) {
      context.addIssue({
        code: "custom",
        message: "review expiry must be after submission",
        path: ["expires_at"],
      });
    }
    if (
      submission.subject.kind === "extracted_fact" &&
      submission.subject.assertion.security_labels.some(
        (label) => !submission.security_labels.includes(label),
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "review labels must include every fact candidate label",
        path: ["security_labels"],
      });
    }
    if (
      submission.subject.kind === "extracted_rule" &&
      submission.subject.rule.security_labels.some(
        (label) => !submission.security_labels.includes(label),
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "review labels must include every rule candidate label",
        path: ["security_labels"],
      });
    }
  });

export const ExtractionReviewCorrectionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("extracted_fact"),
      value: FactAssertionSchema.shape.value,
      original_lexical_value: FactAssertionSchema.shape.original_lexical_value,
    })
    .strict(),
  z
    .object({
      kind: z.literal("extracted_rule"),
      rule: BusinessRuleDefinitionSchema,
    })
    .strict(),
]);

export const ExtractionReviewDecisionSchema = z
  .object({
    decision_id: UuidSchema,
    review_id: UuidSchema,
    outcome: z.enum(["approved", "rejected"]),
    reviewer_subject: ReviewActorSchema,
    reason: ExtractionReviewReasonSchema,
    correction: ExtractionReviewCorrectionSchema.nullable(),
    original_candidate_sha256: Sha256Schema,
    decided_candidate_sha256: Sha256Schema,
    decided_at: InstantSchema,
    approval_expires_at: InstantSchema.nullable(),
    idempotency_key: Sha256Schema,
  })
  .strict()
  .superRefine((decision, context) => {
    if (decision.outcome === "rejected" && decision.correction !== null) {
      context.addIssue({
        code: "custom",
        message: "a rejected candidate cannot carry a correction",
        path: ["correction"],
      });
    }
    if (decision.outcome === "rejected" && decision.approval_expires_at !== null) {
      context.addIssue({
        code: "custom",
        message: "a rejection cannot expire as an approval",
        path: ["approval_expires_at"],
      });
    }
    if (
      decision.approval_expires_at !== null &&
      Date.parse(decision.approval_expires_at) <= Date.parse(decision.decided_at)
    ) {
      context.addIssue({
        code: "custom",
        message: "approval expiry must be after the decision",
        path: ["approval_expires_at"],
      });
    }
  });

export const ExtractionReviewPublicationSchema = z
  .object({
    publication_id: UuidSchema,
    review_id: UuidSchema,
    decision_id: UuidSchema,
    subject_kind: ExtractionReviewSubjectKindSchema,
    published_record_id: z.string().trim().min(1).max(256),
    published_candidate_sha256: Sha256Schema,
    published_by: ReviewActorSchema,
    published_at: InstantSchema,
    idempotency_key: Sha256Schema,
  })
  .strict();

export const ExtractionReviewCaseSchema = z
  .object({
    review_id: UuidSchema,
    subject: ExtractionReviewSubjectSchema,
    candidate_sha256: Sha256Schema,
    designation: ExtractionReviewDesignationSchema,
    priority: ExtractionReviewPrioritySchema,
    status: ExtractionReviewStatusSchema,
    requested_by: ReviewActorSchema,
    requested_at: InstantSchema,
    expires_at: InstantSchema,
    assigned_to: ReviewActorSchema.nullable(),
    version: z.number().int().positive(),
    decision: ExtractionReviewDecisionSchema.nullable(),
    publication: ExtractionReviewPublicationSchema.nullable(),
    expired_at: InstantSchema.nullable(),
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((review, context) => {
    const hasDecision = review.decision !== null;
    const hasPublication = review.publication !== null;
    if (review.status === "pending" && review.assigned_to !== null) {
      context.addIssue({
        code: "custom",
        message: "pending review cannot be assigned",
        path: ["assigned_to"],
      });
    }
    if (
      ["in_review", "approved", "rejected", "published"].includes(review.status) &&
      review.assigned_to === null
    ) {
      context.addIssue({
        code: "custom",
        message: "active or resolved review must be assigned",
        path: ["assigned_to"],
      });
    }
    const decisionRequired = ["approved", "rejected", "published"].includes(review.status);
    const decisionForbidden = ["pending", "in_review"].includes(review.status);
    if ((decisionRequired && !hasDecision) || (decisionForbidden && hasDecision)) {
      context.addIssue({
        code: "custom",
        message: "resolved review must have exactly one decision",
        path: ["decision"],
      });
    }
    if ((review.status === "published") !== hasPublication) {
      context.addIssue({
        code: "custom",
        message: "published review must have exactly one publication",
        path: ["publication"],
      });
    }
    if ((review.status === "expired") !== (review.expired_at !== null)) {
      context.addIssue({
        code: "custom",
        message: "expired status requires an expiry timestamp",
        path: ["expired_at"],
      });
    }
    if (
      review.decision !== null &&
      (review.decision.review_id !== review.review_id ||
        review.decision.original_candidate_sha256 !== review.candidate_sha256)
    ) {
      context.addIssue({
        code: "custom",
        message: "review decision must bind this review and its original candidate hash",
        path: ["decision"],
      });
    }
    if (
      review.publication !== null &&
      (review.publication.review_id !== review.review_id ||
        review.publication.subject_kind !== review.subject.kind ||
        review.publication.decision_id !== review.decision?.decision_id)
    ) {
      context.addIssue({
        code: "custom",
        message: "review publication must bind this review, subject, and decision",
        path: ["publication"],
      });
    }
  });

export const CreateExtractionReviewRequestSchema = z
  .object({
    request_id: UuidSchema,
    review_id: UuidSchema,
    subject: ExtractionReviewSubjectSchema,
    designation: ExtractionReviewDesignationSchema,
    priority: ExtractionReviewPrioritySchema.default("normal"),
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export const ExtractionReviewVersionRequestSchema = z
  .object({ request_id: UuidSchema, expected_version: z.number().int().positive() })
  .strict();

export const DecideExtractionReviewRequestSchema = ExtractionReviewVersionRequestSchema.extend({
  reason: ExtractionReviewReasonSchema,
  correction: ExtractionReviewCorrectionSchema.nullable().default(null),
}).strict();

export const ExtractionReviewCaseEnvelopeSchema = z
  .object({ data: ExtractionReviewCaseSchema })
  .strict();
export const ExtractionReviewListEnvelopeSchema = z
  .object({
    data: z.array(ExtractionReviewCaseSchema).max(50),
    next_cursor: UuidSchema.nullable(),
  })
  .strict();

export type CreateExtractionReviewRequest = z.infer<typeof CreateExtractionReviewRequestSchema>;
export type DecideExtractionReviewRequest = z.infer<typeof DecideExtractionReviewRequestSchema>;
export type ExtractionReviewCase = z.infer<typeof ExtractionReviewCaseSchema>;
export type ExtractionReviewCorrection = z.infer<typeof ExtractionReviewCorrectionSchema>;
export type ExtractionReviewDecision = z.infer<typeof ExtractionReviewDecisionSchema>;
export type ExtractionReviewDesignation = z.infer<typeof ExtractionReviewDesignationSchema>;
export type ExtractionReviewPriority = z.infer<typeof ExtractionReviewPrioritySchema>;
export type ExtractionReviewPublication = z.infer<typeof ExtractionReviewPublicationSchema>;
export type ExtractionReviewStatus = z.infer<typeof ExtractionReviewStatusSchema>;
export type ExtractionReviewSubject = z.infer<typeof ExtractionReviewSubjectSchema>;
export type ExtractionReviewSubmission = z.infer<typeof ExtractionReviewSubmissionSchema>;
export type ExtractionReviewVersionRequest = z.infer<typeof ExtractionReviewVersionRequestSchema>;

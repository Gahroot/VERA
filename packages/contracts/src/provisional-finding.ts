import { z } from "zod";
import {
  AnalysisEntitlementPartitionSchema,
  AnalysisPromotionReviewerRoleSchema,
} from "./analysis-artifact.js";
import {
  InstantSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { FactAssertionSchema } from "./fact.js";
import { CitationSchema } from "./query.js";

const FindingActorSchema = z.string().trim().min(1).max(256);
const FindingTextSchema = z.string().trim().min(1).max(2_000);
const MAX_FINDING_APPROVALS = 5;

export const ProvisionalFindingResultLocationSchema = z
  .object({
    output_key: NonEmptyKeySchema,
    row_key: z.string().min(1).max(512).nullable(),
  })
  .strict();

/** An immutable, entitlement-bound version of a structured query-time finding. */
export const ProvisionalFindingVersionSchema = z
  .object({
    schema_version: z.literal("1.0"),
    finding_id: UuidSchema,
    version: z.number().int().positive(),
    supersedes_version: z.number().int().positive().nullable(),
    source_artifact_id: UuidSchema,
    source_artifact_content_sha256: Sha256Schema,
    source_query_id: UuidSchema,
    source_result_hash: Sha256Schema,
    result_location: ProvisionalFindingResultLocationSchema,
    assertion: FactAssertionSchema,
    candidate_content_sha256: Sha256Schema,
    citations: z.array(CitationSchema).min(1).max(64),
    entitlement_partition: AnalysisEntitlementPartitionSchema,
    security_labels: SecurityLabelsSchema,
    created_by: FindingActorSchema,
    created_at: InstantSchema,
    expires_at: InstantSchema,
    audit_event_id: UuidSchema,
    content_sha256: Sha256Schema,
  })
  .strict()
  .superRefine((finding, context) => {
    if (
      (finding.version === 1 && finding.supersedes_version !== null) ||
      (finding.version > 1 && finding.supersedes_version !== finding.version - 1)
    ) {
      context.addIssue({
        code: "custom",
        message: "finding versions must form a contiguous immutable chain",
        path: ["supersedes_version"],
      });
    }
    if (finding.assertion.review_state !== "unreviewed") {
      context.addIssue({
        code: "custom",
        message: "a provisional finding assertion must remain unreviewed",
        path: ["assertion", "review_state"],
      });
    }
    if (Date.parse(finding.expires_at) <= Date.parse(finding.created_at)) {
      context.addIssue({
        code: "custom",
        message: "finding expiry must be after creation",
        path: ["expires_at"],
      });
    }
    const citationIds = finding.citations.map((citation) => citation.evidence_id);
    if (new Set(citationIds).size !== citationIds.length) {
      context.addIssue({
        code: "custom",
        message: "finding citation evidence ids must be unique",
        path: ["citations"],
      });
    }
    if (
      finding.assertion.evidence_ids.length !== citationIds.length ||
      finding.assertion.evidence_ids.some((evidenceId) => !citationIds.includes(evidenceId))
    ) {
      context.addIssue({
        code: "custom",
        message: "finding citations must exactly match assertion evidence ids",
        path: ["citations"],
      });
    }
    if (
      !finding.citations.some(
        (citation) => citation.revision_id === finding.assertion.source_revision_id,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "the assertion source revision must be represented by a finding citation",
        path: ["assertion", "source_revision_id"],
      });
    }
    if (
      finding.assertion.security_labels.some((label) => !finding.security_labels.includes(label))
    ) {
      context.addIssue({
        code: "custom",
        message: "finding labels must include every assertion label",
        path: ["security_labels"],
      });
    }
  });

export const ProvisionalFindingReviewRequestSchema = z
  .object({
    review_request_id: UuidSchema,
    finding_id: UuidSchema,
    finding_version: z.number().int().positive(),
    finding_content_sha256: Sha256Schema,
    candidate_content_sha256: Sha256Schema,
    requested_by: FindingActorSchema,
    requested_at: InstantSchema,
    expires_at: InstantSchema,
    rationale: FindingTextSchema,
    required_approvals: z.number().int().min(1).max(MAX_FINDING_APPROVALS),
    required_reviewer_roles: z
      .array(AnalysisPromotionReviewerRoleSchema)
      .min(1)
      .max(MAX_FINDING_APPROVALS),
    separation_of_duties: z.boolean(),
    audit_event_id: UuidSchema,
    idempotency_key: Sha256Schema,
  })
  .strict()
  .superRefine((request, context) => {
    if (Date.parse(request.expires_at) <= Date.parse(request.requested_at)) {
      context.addIssue({
        code: "custom",
        message: "review request expiry must be after its request time",
        path: ["expires_at"],
      });
    }
    if (new Set(request.required_reviewer_roles).size !== request.required_reviewer_roles.length) {
      context.addIssue({
        code: "custom",
        message: "required finding reviewer roles must be unique",
        path: ["required_reviewer_roles"],
      });
    }
    if (request.required_approvals < request.required_reviewer_roles.length) {
      context.addIssue({
        code: "custom",
        message: "required approvals must cover every required finding reviewer role",
        path: ["required_approvals"],
      });
    }
  });

export const ProvisionalFindingApprovalSchema = z
  .object({
    approval_id: UuidSchema,
    review_request_id: UuidSchema,
    reviewer_subject: FindingActorSchema,
    reviewer_role: AnalysisPromotionReviewerRoleSchema,
    reviewed_at: InstantSchema,
    comment: FindingTextSchema.nullable(),
    audit_event_id: UuidSchema,
    idempotency_key: Sha256Schema,
  })
  .strict();

export const ProvisionalFindingRejectionSchema = z
  .object({
    rejection_id: UuidSchema,
    review_request_id: UuidSchema,
    reviewer_subject: FindingActorSchema,
    reviewer_role: AnalysisPromotionReviewerRoleSchema,
    rejected_at: InstantSchema,
    reason: FindingTextSchema,
    audit_event_id: UuidSchema,
    idempotency_key: Sha256Schema,
  })
  .strict();

export const ProvisionalFindingPromotionSchema = z
  .object({
    promotion_id: UuidSchema,
    review_request_id: UuidSchema,
    finding_id: UuidSchema,
    finding_version: z.number().int().positive(),
    finding_content_sha256: Sha256Schema,
    candidate_content_sha256: Sha256Schema,
    assertion_id: UuidSchema,
    assertion_content_sha256: Sha256Schema,
    promoted_by: FindingActorSchema,
    promoted_at: InstantSchema,
    audit_event_id: UuidSchema,
    idempotency_key: Sha256Schema,
  })
  .strict();

export const ProvisionalFindingReviewStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "promoted",
]);

export const ProvisionalFindingReviewSchema = z
  .object({
    request: ProvisionalFindingReviewRequestSchema,
    status: ProvisionalFindingReviewStatusSchema,
    approvals: z.array(ProvisionalFindingApprovalSchema).max(MAX_FINDING_APPROVALS),
    rejection: ProvisionalFindingRejectionSchema.nullable(),
    promotion: ProvisionalFindingPromotionSchema.nullable(),
  })
  .strict()
  .superRefine((review, context) => {
    const request = review.request;
    if (
      review.approvals.some((approval) => approval.review_request_id !== request.review_request_id)
    ) {
      context.addIssue({
        code: "custom",
        message: "approvals must bind the review request",
        path: ["approvals"],
      });
    }
    if (
      new Set(review.approvals.map((approval) => approval.reviewer_subject)).size !==
      review.approvals.length
    ) {
      context.addIssue({
        code: "custom",
        message: "each finding reviewer may approve only once",
        path: ["approvals"],
      });
    }
    review.approvals.forEach((approval, index) => {
      if (!request.required_reviewer_roles.includes(approval.reviewer_role)) {
        context.addIssue({
          code: "custom",
          message: "finding approvals must use a required reviewer role",
          path: ["approvals", index, "reviewer_role"],
        });
      }
      if (Date.parse(approval.reviewed_at) < Date.parse(request.requested_at)) {
        context.addIssue({
          code: "custom",
          message: "finding approval cannot precede the request",
          path: ["approvals", index, "reviewed_at"],
        });
      }
      if (request.separation_of_duties && approval.reviewer_subject === request.requested_by) {
        context.addIssue({
          code: "custom",
          message: "the finding requester cannot approve under separation of duties",
          path: ["approvals", index, "reviewer_subject"],
        });
      }
    });

    const approvedRoles = new Set(review.approvals.map((approval) => approval.reviewer_role));
    const thresholdMet =
      review.approvals.length >= request.required_approvals &&
      request.required_reviewer_roles.every((role) => approvedRoles.has(role));
    if (
      (["approved", "promoted"].includes(review.status) && !thresholdMet) ||
      (review.status === "pending" && thresholdMet)
    ) {
      context.addIssue({
        code: "custom",
        message: "finding approval status must match its configured threshold and roles",
        path: ["status"],
      });
    }
    if ((review.status === "rejected") !== (review.rejection !== null)) {
      context.addIssue({
        code: "custom",
        message: "rejected finding reviews require exactly one rejection",
        path: ["rejection"],
      });
    }
    if (
      review.rejection !== null &&
      (review.rejection.review_request_id !== request.review_request_id ||
        review.approvals.length > 0)
    ) {
      context.addIssue({
        code: "custom",
        message: "finding rejection must bind an unapproved review request",
        path: ["rejection"],
      });
    }
    if ((review.status === "promoted") !== (review.promotion !== null)) {
      context.addIssue({
        code: "custom",
        message: "promoted finding reviews require exactly one promotion",
        path: ["promotion"],
      });
    }
    if (
      review.promotion !== null &&
      (review.promotion.review_request_id !== request.review_request_id ||
        review.promotion.finding_id !== request.finding_id ||
        review.promotion.finding_version !== request.finding_version ||
        review.promotion.finding_content_sha256 !== request.finding_content_sha256 ||
        review.promotion.candidate_content_sha256 !== request.candidate_content_sha256)
    ) {
      context.addIssue({
        code: "custom",
        message: "finding promotion must bind the exact reviewed finding version",
        path: ["promotion"],
      });
    }
  });

export const ProvisionalFindingStateSchema = z.enum([
  "active",
  "expired",
  "review_pending",
  "review_approved",
  "rejected",
  "promoted",
]);

export const ProvisionalFindingViewSchema = z
  .object({
    finding: ProvisionalFindingVersionSchema,
    state: ProvisionalFindingStateSchema,
    review: ProvisionalFindingReviewSchema.nullable(),
  })
  .strict();

export type ProvisionalFindingVersion = z.infer<typeof ProvisionalFindingVersionSchema>;
export type ProvisionalFindingReviewRequest = z.infer<typeof ProvisionalFindingReviewRequestSchema>;
export type ProvisionalFindingApproval = z.infer<typeof ProvisionalFindingApprovalSchema>;
export type ProvisionalFindingRejection = z.infer<typeof ProvisionalFindingRejectionSchema>;
export type ProvisionalFindingPromotion = z.infer<typeof ProvisionalFindingPromotionSchema>;
export type ProvisionalFindingReview = z.infer<typeof ProvisionalFindingReviewSchema>;
export type ProvisionalFindingView = z.infer<typeof ProvisionalFindingViewSchema>;

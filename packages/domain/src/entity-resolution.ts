import {
  CanonicalEntityReferenceSchema,
  type IdentityAlias,
  IdentityAliasSchema,
  type IdentityCrosswalk,
  IdentityCrosswalkSchema,
  type IdentityMerge,
  IdentityMergeSchema,
  type IdentityReversal,
  IdentityReversalSchema,
  IdentityReviewSchema,
  type IdentitySplit,
  IdentitySplitSchema,
  InstantSchema,
  LocalDateSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  UuidSchema,
  VersionSchema,
} from "@vera/contracts";
import { z } from "zod";
import { DomainEntityTypeSchema } from "./ontology.js";
import { canonicalSha256 } from "./semantic-key.js";
import { deepFreeze } from "./typed-value.js";

const ResolutionTextSchema = z.string().trim().min(1).max(1_000);
const ReviewerRoleSchema = z.enum(["data_steward", "source_owner", "compliance"]);
const DecisionStateSchema = z.enum(["proposed", "approved", "rejected"]);

export const EntityResolutionReferenceSchema = CanonicalEntityReferenceSchema.extend({
  entity_type: DomainEntityTypeSchema,
}).strict();

export const EntityMatchFeatureValueSchema = z.union([
  z.string().max(2_000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const EntityMatchCandidateSchema = z
  .object({
    candidate_id: UuidSchema,
    candidate_key: z.string().regex(/^[a-f0-9]{64}$/u),
    left_entity: EntityResolutionReferenceSchema,
    right_entity: EntityResolutionReferenceSchema,
    generation_method: z.enum([
      "exact_identifier",
      "governed_rule",
      "probabilistic_model",
      "manual_referral",
    ]),
    generator_key: NonEmptyKeySchema,
    generator_version: VersionSchema,
    features: z.record(NonEmptyKeySchema, EntityMatchFeatureValueSchema),
    score: z.number().min(0).max(1).nullable(),
    proposed_action: z.enum(["merge", "keep_separate", "review"]),
    decision: DecisionStateSchema,
    review: IdentityReviewSchema,
    evidence_revision_ids: z.array(UuidSchema).min(1).max(64),
    security_labels: SecurityLabelsSchema,
    supersedes_candidate_id: UuidSchema.nullable(),
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((candidate, context) => {
    if (candidate.left_entity.canonical_id === candidate.right_entity.canonical_id) {
      context.addIssue({
        code: "custom",
        message: "a match candidate requires two different canonical entities",
        path: ["right_entity", "canonical_id"],
      });
    }
    if (candidate.left_entity.entity_type !== candidate.right_entity.entity_type) {
      context.addIssue({
        code: "custom",
        message: "match candidate entities must have the same entity type",
        path: ["right_entity", "entity_type"],
      });
    }
    if (
      candidate.candidate_key !==
      createEntityMatchCandidateKey(candidate.left_entity, candidate.right_entity)
    ) {
      context.addIssue({
        code: "custom",
        message: "candidate key must identify the unordered canonical entity pair",
        path: ["candidate_key"],
      });
    }
    if (Object.keys(candidate.features).length === 0) {
      context.addIssue({
        code: "custom",
        message: "a match candidate requires at least one recorded feature",
        path: ["features"],
      });
    }
    if (
      candidate.features["identity.conflict.blocked"] === true &&
      candidate.proposed_action !== "keep_separate"
    ) {
      context.addIssue({
        code: "custom",
        message: "strong identifier conflicts must propose keeping entities separate",
        path: ["proposed_action"],
      });
    }
    if (candidate.generation_method === "probabilistic_model" && candidate.score === null) {
      context.addIssue({
        code: "custom",
        message: "probabilistic candidates require a score",
        path: ["score"],
      });
    }
    if (candidate.generation_method === "exact_identifier" && candidate.score !== 1) {
      context.addIssue({
        code: "custom",
        message: "exact-identifier candidates require score 1",
        path: ["score"],
      });
    }
    const expectedReviewStatus =
      candidate.decision === "proposed"
        ? "pending"
        : candidate.decision === "approved"
          ? "approved"
          : "rejected";
    if (candidate.review.status !== expectedReviewStatus) {
      context.addIssue({
        code: "custom",
        message: `${candidate.decision} candidates require a ${expectedReviewStatus} review`,
        path: ["review", "status"],
      });
    }
    if (!candidate.review.required_reviewer_roles.includes("data_steward")) {
      context.addIssue({
        code: "custom",
        message: "entity match candidates require data steward review",
        path: ["review", "required_reviewer_roles"],
      });
    }
    if (new Set(candidate.evidence_revision_ids).size !== candidate.evidence_revision_ids.length) {
      context.addIssue({
        code: "custom",
        message: "candidate evidence revision IDs must be unique",
        path: ["evidence_revision_ids"],
      });
    }
    if (candidate.supersedes_candidate_id === candidate.candidate_id) {
      context.addIssue({
        code: "custom",
        message: "a match candidate cannot supersede itself",
        path: ["supersedes_candidate_id"],
      });
    }
  });

export const EntityReviewerDecisionSchema = z
  .object({
    reviewer_decision_id: UuidSchema,
    subject_kind: z.enum([
      "match_candidate",
      "alias",
      "crosswalk",
      "merge",
      "split",
      "reversal",
      "correction",
    ]),
    subject_id: UuidSchema,
    outcome: z.enum(["approved", "rejected", "needs_more_evidence"]),
    before_status: z.enum(["proposed", "pending", "approved", "rejected"]),
    after_status: z.enum(["pending", "approved", "rejected"]),
    reviewer_subject: z.string().trim().min(1).max(256),
    reviewer_role: ReviewerRoleSchema,
    reason: ResolutionTextSchema,
    evidence_seen_revision_ids: z.array(UuidSchema).min(1).max(64),
    security_labels: SecurityLabelsSchema,
    decided_at: InstantSchema,
    expires_at: InstantSchema.nullable(),
    supersedes_decision_id: UuidSchema.nullable(),
  })
  .strict()
  .superRefine((decision, context) => {
    const expectedAfterStatus =
      decision.outcome === "approved"
        ? "approved"
        : decision.outcome === "rejected"
          ? "rejected"
          : "pending";
    if (decision.after_status !== expectedAfterStatus) {
      context.addIssue({
        code: "custom",
        message: `${decision.outcome} reviewer decisions require ${expectedAfterStatus} after-status`,
        path: ["after_status"],
      });
    }
    if (
      decision.expires_at !== null &&
      Date.parse(decision.expires_at) <= Date.parse(decision.decided_at)
    ) {
      context.addIssue({
        code: "custom",
        message: "review decision expiry must be after its decision time",
        path: ["expires_at"],
      });
    }
    if (
      new Set(decision.evidence_seen_revision_ids).size !==
      decision.evidence_seen_revision_ids.length
    ) {
      context.addIssue({
        code: "custom",
        message: "reviewed evidence revision IDs must be unique",
        path: ["evidence_seen_revision_ids"],
      });
    }
    if (decision.supersedes_decision_id === decision.reviewer_decision_id) {
      context.addIssue({
        code: "custom",
        message: "a reviewer decision cannot supersede itself",
        path: ["supersedes_decision_id"],
      });
    }
  });

export const EntityCorrectionSchema = z
  .object({
    correction_id: UuidSchema,
    subject_kind: z.enum(["match_candidate", "alias", "crosswalk", "review_decision"]),
    supersedes_record_id: UuidSchema,
    replacement_record_id: UuidSchema,
    effective_date: LocalDateSchema,
    reason: ResolutionTextSchema,
    evidence_revision_ids: z.array(UuidSchema).min(1).max(64),
    security_labels: SecurityLabelsSchema,
    decision: DecisionStateSchema,
    review: IdentityReviewSchema,
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((correction, context) => {
    if (correction.supersedes_record_id === correction.replacement_record_id) {
      context.addIssue({
        code: "custom",
        message: "a correction must identify a new replacement record",
        path: ["replacement_record_id"],
      });
    }
    const expectedReviewStatus =
      correction.decision === "proposed"
        ? "pending"
        : correction.decision === "approved"
          ? "approved"
          : "rejected";
    if (correction.review.status !== expectedReviewStatus) {
      context.addIssue({
        code: "custom",
        message: `${correction.decision} corrections require a ${expectedReviewStatus} review`,
        path: ["review", "status"],
      });
    }
    if (!correction.review.required_reviewer_roles.includes("data_steward")) {
      context.addIssue({
        code: "custom",
        message: "identity corrections require data steward review",
        path: ["review", "required_reviewer_roles"],
      });
    }
    if (
      new Set(correction.evidence_revision_ids).size !== correction.evidence_revision_ids.length
    ) {
      context.addIssue({
        code: "custom",
        message: "correction evidence revision IDs must be unique",
        path: ["evidence_revision_ids"],
      });
    }
  });

export const EntityAliasSchema = IdentityAliasSchema;
export const EntityIdentityCrosswalkSchema = IdentityCrosswalkSchema;
export const EntityMergeRecordSchema = IdentityMergeSchema;
export const EntitySplitRecordSchema = IdentitySplitSchema;
export const EntitySplitReversalSchema = IdentityReversalSchema.refine(
  (reversal) => reversal.reverses_operation_kind === "split",
  {
    message: "entity split reversals must reverse a split operation",
    path: ["reverses_operation_kind"],
  },
);
export const EntityMergeReversalSchema = IdentityReversalSchema.refine(
  (reversal) => reversal.reverses_operation_kind === "merge",
  {
    message: "entity merge reversals must reverse a merge operation",
    path: ["reverses_operation_kind"],
  },
);

export function createEntityMatchCandidateKey(
  leftInput: z.input<typeof EntityResolutionReferenceSchema>,
  rightInput: z.input<typeof EntityResolutionReferenceSchema>,
): string {
  const left = EntityResolutionReferenceSchema.parse(leftInput);
  const right = EntityResolutionReferenceSchema.parse(rightInput);
  const canonicalIds = [left.canonical_id, right.canonical_id].sort();
  return canonicalSha256({ entity_type: left.entity_type, canonical_ids: canonicalIds });
}

export function validateEntityMatchCandidate(
  input: EntityMatchCandidate,
): Readonly<EntityMatchCandidate> {
  return deepFreeze(EntityMatchCandidateSchema.parse(input));
}

export function validateEntityReviewerDecision(
  input: EntityReviewerDecision,
): Readonly<EntityReviewerDecision> {
  return deepFreeze(EntityReviewerDecisionSchema.parse(input));
}

export function validateEntityCorrection(input: EntityCorrection): Readonly<EntityCorrection> {
  return deepFreeze(EntityCorrectionSchema.parse(input));
}

export type EntityResolutionReference = z.infer<typeof EntityResolutionReferenceSchema>;
export type EntityMatchFeatureValue = z.infer<typeof EntityMatchFeatureValueSchema>;
export type EntityMatchCandidate = z.infer<typeof EntityMatchCandidateSchema>;
export type EntityReviewerDecision = z.infer<typeof EntityReviewerDecisionSchema>;
export type EntityCorrection = z.infer<typeof EntityCorrectionSchema>;
export type EntityAlias = IdentityAlias;
export type EntityIdentityCrosswalk = IdentityCrosswalk;
export type EntityMergeRecord = IdentityMerge;
export type EntitySplitRecord = IdentitySplit;
export type EntitySplitReversal = IdentityReversal;
export type EntityMergeReversal = IdentityReversal;

import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { QueryResultEnvelopeSchema } from "./query-result.js";

const MAX_ANALYSIS_DEPENDENCIES = 512;
const MAX_ANALYSIS_AUDIT_EVENTS = 256;
const MAX_PROMOTION_APPROVALS = 5;
const AnalysisTextSchema = z.string().trim().min(1).max(2_000);

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function sameMembers(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

/** Coordinates that must match exactly before a stored result can be reused. */
export const AnalysisReuseCoordinatesSchema = z
  .object({
    normalized_plan_hash: Sha256Schema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    catalog_snapshot_hash: Sha256Schema,
    policy_snapshot_hash: Sha256Schema,
    executor_version: VersionSchema,
  })
  .strict();

/**
 * Opaque authorization partition. The fingerprint must cover every effective scope, label,
 * portfolio/entity restriction, and deny rule used to project the source result.
 */
export const AnalysisEntitlementPartitionSchema = z
  .object({
    tenant_key: NonEmptyKeySchema,
    sharing_scope: z.enum(["actor", "entitlement_set"]),
    entitlement_fingerprint: Sha256Schema,
    actor_subject_hash: Sha256Schema.nullable(),
    authorization_policy_version: VersionSchema,
  })
  .strict()
  .superRefine((partition, context) => {
    if (partition.sharing_scope === "actor" && partition.actor_subject_hash === null) {
      context.addIssue({
        code: "custom",
        message: "actor-scoped analysis partitions require an actor subject hash",
        path: ["actor_subject_hash"],
      });
    }
    if (partition.sharing_scope === "entitlement_set" && partition.actor_subject_hash !== null) {
      context.addIssue({
        code: "custom",
        message: "entitlement-set partitions cannot contain an actor subject hash",
        path: ["actor_subject_hash"],
      });
    }
  });

export const AnalysisDependencyKindSchema = z.enum([
  "source_revision",
  "evidence_revision",
  "coverage_snapshot",
  "semantic_catalog",
  "rule_catalog",
  "authority_policy",
  "executor",
]);

export const AnalysisDependencySchema = z
  .object({
    kind: AnalysisDependencyKindSchema,
    dependency_key: z.string().trim().min(1).max(512),
    version: VersionSchema,
    content_sha256: Sha256Schema,
  })
  .strict();

export const AnalysisEvidenceProvenanceSchema = z
  .object({
    evidence_id: UuidSchema,
    revision_id: UuidSchema,
    evidence_sha256: Sha256Schema,
  })
  .strict();

export const AnalysisCoverageProvenanceSchema = z
  .object({
    coverage_id: UuidSchema,
    captured_at: InstantSchema,
  })
  .strict();

/** Complete lineage needed to explain and invalidate a stored analysis. */
export const AnalysisProvenanceSchema = z
  .object({
    query_id: UuidSchema,
    normalized_plan_hash: Sha256Schema,
    result_hash: Sha256Schema,
    evidence: z.array(AnalysisEvidenceProvenanceSchema).max(MAX_ANALYSIS_DEPENDENCIES),
    coverage: z.array(AnalysisCoverageProvenanceSchema).max(MAX_ANALYSIS_DEPENDENCIES),
    dependencies: z.array(AnalysisDependencySchema).min(1).max(MAX_ANALYSIS_DEPENDENCIES),
    audit_event_ids: z.array(UuidSchema).min(1).max(MAX_ANALYSIS_AUDIT_EVENTS),
  })
  .strict()
  .superRefine((provenance, context) => {
    const uniqueLists: Array<[readonly string[], string]> = [
      [
        provenance.evidence.map(
          (item) => `${item.evidence_id}:${item.revision_id}:${item.evidence_sha256}`,
        ),
        "evidence provenance",
      ],
      [provenance.coverage.map((item) => item.coverage_id), "coverage provenance"],
      [
        provenance.dependencies.map((item) => `${item.kind}:${item.dependency_key}`),
        "analysis dependencies",
      ],
      [provenance.audit_event_ids, "analysis audit event ids"],
    ];
    uniqueLists.forEach(([values, label]) => {
      if (hasDuplicates(values)) {
        context.addIssue({ code: "custom", message: `${label} must be unique` });
      }
    });
  });

export const AnalysisReusePolicySchema = z
  .object({
    mode: z.enum(["disabled", "exact_context"]),
    expires_at: InstantSchema,
    delete_after: InstantSchema,
    retention_class: NonEmptyKeySchema,
  })
  .strict()
  .superRefine((policy, context) => {
    if (Date.parse(policy.delete_after) < Date.parse(policy.expires_at)) {
      context.addIssue({
        code: "custom",
        message: "delete_after must not precede expires_at",
        path: ["delete_after"],
      });
    }
  });

export const AnalysisInvalidationReasonSchema = z.enum([
  "source_revision_changed",
  "coverage_changed",
  "catalog_changed",
  "policy_changed",
  "entitlement_changed",
  "executor_withdrawn",
  "manual_withdrawal",
]);

export const AnalysisInvalidationReferenceSchema = z
  .object({
    event_id: UuidSchema,
    invalidated_at: InstantSchema,
    reason: AnalysisInvalidationReasonSchema,
    audit_event_id: UuidSchema,
  })
  .strict();

/** Append-only storage envelope for a query result; it is never a canonical business fact. */
export const StoredAnalysisArtifactV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    artifact_id: UuidSchema,
    stored_at: InstantSchema,
    artifact_content_sha256: Sha256Schema,
    result: QueryResultEnvelopeSchema,
    reuse_coordinates: AnalysisReuseCoordinatesSchema,
    entitlement_partition: AnalysisEntitlementPartitionSchema,
    provenance: AnalysisProvenanceSchema,
    // Optional only to decode append-only legacy snapshots; API reads require a complete inventory.
    authorization_dependencies: z
      .object({
        version: z.literal("1"),
        source_revision_ids: z.array(UuidSchema).max(10_000),
        coverage_ids: z.array(UuidSchema).max(10_000),
      })
      .strict()
      .optional(),
    reuse_policy: AnalysisReusePolicySchema,
    invalidation: AnalysisInvalidationReferenceSchema.nullable(),
    storage_audit_event_id: UuidSchema,
  })
  .strict()
  .superRefine((artifact, context) => {
    if (Date.parse(artifact.reuse_policy.expires_at) <= Date.parse(artifact.stored_at)) {
      context.addIssue({
        code: "custom",
        message: "analysis expiration must be after storage time",
        path: ["reuse_policy", "expires_at"],
      });
    }
    if (Date.parse(artifact.result.requested_at) > Date.parse(artifact.stored_at)) {
      context.addIssue({
        code: "custom",
        message: "a result cannot be stored before it was requested",
        path: ["stored_at"],
      });
    }
    if (artifact.reuse_policy.mode === "exact_context" && artifact.result.status !== "complete") {
      context.addIssue({
        code: "custom",
        message: "only complete query results may be reusable",
        path: ["reuse_policy", "mode"],
      });
    }

    const coordinatePairs: Array<[string, string, string]> = [
      [
        artifact.reuse_coordinates.normalized_plan_hash,
        artifact.result.normalized_plan_hash,
        "normalized_plan_hash",
      ],
      [artifact.reuse_coordinates.valid_at, artifact.result.valid_at, "valid_at"],
      [artifact.reuse_coordinates.known_at, artifact.result.known_at, "known_at"],
    ];
    coordinatePairs.forEach(([storedValue, resultValue, field]) => {
      if (storedValue !== resultValue) {
        context.addIssue({
          code: "custom",
          message: `reuse ${field} must match the stored result`,
          path: ["reuse_coordinates", field],
        });
      }
    });

    const provenancePairs: Array<[string, string, string]> = [
      [artifact.provenance.query_id, artifact.result.query_id, "query_id"],
      [
        artifact.provenance.normalized_plan_hash,
        artifact.result.normalized_plan_hash,
        "normalized_plan_hash",
      ],
      [artifact.provenance.result_hash, artifact.result.result_hash, "result_hash"],
    ];
    provenancePairs.forEach(([provenanceValue, resultValue, field]) => {
      if (provenanceValue !== resultValue) {
        context.addIssue({
          code: "custom",
          message: `provenance ${field} must match the stored result`,
          path: ["provenance", field],
        });
      }
    });

    const resultEvidence = artifact.result.citations.map(
      (citation) => `${citation.evidence_id}:${citation.revision_id}:${citation.evidence_sha256}`,
    );
    const provenanceEvidence = artifact.provenance.evidence.map(
      (item) => `${item.evidence_id}:${item.revision_id}:${item.evidence_sha256}`,
    );
    if (!sameMembers(resultEvidence, provenanceEvidence)) {
      context.addIssue({
        code: "custom",
        message: "analysis provenance must include exactly the result citations",
        path: ["provenance", "evidence"],
      });
    }

    const resultCoverage = artifact.result.coverage.map(
      (snapshot) => `${snapshot.coverage_id}:${snapshot.captured_at}`,
    );
    const provenanceCoverage = artifact.provenance.coverage.map(
      (snapshot) => `${snapshot.coverage_id}:${snapshot.captured_at}`,
    );
    if (!sameMembers(resultCoverage, provenanceCoverage)) {
      context.addIssue({
        code: "custom",
        message: "analysis provenance must include exactly the result coverage snapshots",
        path: ["provenance", "coverage"],
      });
    }
    if (!sameMembers(artifact.result.audit_event_ids, artifact.provenance.audit_event_ids)) {
      context.addIssue({
        code: "custom",
        message: "analysis provenance must include exactly the result audit event ids",
        path: ["provenance", "audit_event_ids"],
      });
    }
  });

export const StoredAnalysisArtifactSchema = StoredAnalysisArtifactV1Schema;

export const AnalysisInvalidationEventV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    event_id: UuidSchema,
    invalidated_at: InstantSchema,
    reason: AnalysisInvalidationReasonSchema,
    dependency: AnalysisDependencySchema.nullable(),
    previous_content_sha256: Sha256Schema.nullable(),
    current_content_sha256: Sha256Schema.nullable(),
    affected_artifact_ids: z.array(UuidSchema).min(1).max(10_000),
    recorded_by: z.string().trim().min(1).max(256),
    audit_event_id: UuidSchema,
  })
  .strict()
  .superRefine((event, context) => {
    if (hasDuplicates(event.affected_artifact_ids)) {
      context.addIssue({
        code: "custom",
        message: "affected analysis artifact ids must be unique",
        path: ["affected_artifact_ids"],
      });
    }
    if (event.reason === "manual_withdrawal") {
      if (
        event.dependency !== null ||
        event.previous_content_sha256 !== null ||
        event.current_content_sha256 !== null
      ) {
        context.addIssue({
          code: "custom",
          message: "manual invalidation cannot claim a changed dependency",
          path: ["dependency"],
        });
      }
      return;
    }
    if (
      event.dependency === null ||
      event.previous_content_sha256 === null ||
      event.current_content_sha256 === null
    ) {
      context.addIssue({
        code: "custom",
        message: "dependency invalidation requires the dependency and both content hashes",
        path: ["dependency"],
      });
      return;
    }
    if (event.previous_content_sha256 === event.current_content_sha256) {
      context.addIssue({
        code: "custom",
        message: "dependency invalidation content hashes must differ",
        path: ["current_content_sha256"],
      });
    }
  });

export const AnalysisInvalidationEventSchema = AnalysisInvalidationEventV1Schema;

export const AnalysisReuseRequestSchema = z
  .object({
    evaluated_at: InstantSchema,
    coordinates: AnalysisReuseCoordinatesSchema,
    entitlement_partition: AnalysisEntitlementPartitionSchema,
  })
  .strict();

export const AnalysisReuseMissReasonSchema = z.enum([
  "not_reusable",
  "coordinates_changed",
  "invalidated",
  "expired",
]);

export const AnalysisReuseDecisionSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("reused"),
      evaluated_at: InstantSchema,
      artifact_id: UuidSchema,
      artifact_content_sha256: Sha256Schema,
      query_id: UuidSchema,
      result_hash: Sha256Schema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("miss"),
      evaluated_at: InstantSchema,
      reason: AnalysisReuseMissReasonSchema,
    })
    .strict(),
]);

function sameEntitlementPartition(
  left: z.infer<typeof AnalysisEntitlementPartitionSchema>,
  right: z.infer<typeof AnalysisEntitlementPartitionSchema>,
): boolean {
  return (
    left.tenant_key === right.tenant_key &&
    left.sharing_scope === right.sharing_scope &&
    left.entitlement_fingerprint === right.entitlement_fingerprint &&
    left.actor_subject_hash === right.actor_subject_hash &&
    left.authorization_policy_version === right.authorization_policy_version
  );
}

function sameReuseCoordinates(
  left: z.infer<typeof AnalysisReuseCoordinatesSchema>,
  right: z.infer<typeof AnalysisReuseCoordinatesSchema>,
): boolean {
  return (
    left.normalized_plan_hash === right.normalized_plan_hash &&
    left.valid_at === right.valid_at &&
    left.known_at === right.known_at &&
    left.catalog_snapshot_hash === right.catalog_snapshot_hash &&
    left.policy_snapshot_hash === right.policy_snapshot_hash &&
    left.executor_version === right.executor_version
  );
}

/**
 * Deterministically evaluates reuse without disclosing whether another entitlement partition has a
 * matching artifact. Callers receive the same `not_reusable` miss for disabled and foreign entries.
 */
export function evaluateAnalysisReuse(
  storedArtifact: unknown,
  reuseRequest: unknown,
): z.infer<typeof AnalysisReuseDecisionSchema> {
  const artifact = StoredAnalysisArtifactSchema.parse(storedArtifact);
  const request = AnalysisReuseRequestSchema.parse(reuseRequest);
  const miss = (
    reason: z.infer<typeof AnalysisReuseMissReasonSchema>,
  ): z.infer<typeof AnalysisReuseDecisionSchema> => ({
    outcome: "miss",
    evaluated_at: request.evaluated_at,
    reason,
  });

  if (
    artifact.reuse_policy.mode === "disabled" ||
    !sameEntitlementPartition(artifact.entitlement_partition, request.entitlement_partition)
  ) {
    return miss("not_reusable");
  }
  if (artifact.invalidation !== null) return miss("invalidated");
  if (Date.parse(request.evaluated_at) >= Date.parse(artifact.reuse_policy.expires_at)) {
    return miss("expired");
  }
  if (!sameReuseCoordinates(artifact.reuse_coordinates, request.coordinates)) {
    return miss("coordinates_changed");
  }

  return AnalysisReuseDecisionSchema.parse({
    outcome: "reused",
    evaluated_at: request.evaluated_at,
    artifact_id: artifact.artifact_id,
    artifact_content_sha256: artifact.artifact_content_sha256,
    query_id: artifact.result.query_id,
    result_hash: artifact.result.result_hash,
  });
}

export const AnalysisPromotionTargetSchema = z
  .object({
    kind: z.enum([
      "registered_analysis_candidate",
      "semantic_catalog_candidate",
      "rule_catalog_candidate",
      "assertion_candidate",
    ]),
    target_key: NonEmptyKeySchema,
    candidate_schema_version: VersionSchema,
    candidate_content_sha256: Sha256Schema,
  })
  .strict();

export const AnalysisPromotionReviewerRoleSchema = z.enum([
  "data_steward",
  "domain_owner",
  "policy_owner",
  "compliance",
]);

export const AnalysisPromotionApprovalSchema = z
  .object({
    reviewer_subject: z.string().trim().min(1).max(256),
    reviewer_role: AnalysisPromotionReviewerRoleSchema,
    reviewed_at: InstantSchema,
    comment: AnalysisTextSchema.nullable(),
    audit_event_id: UuidSchema,
  })
  .strict();

export const AnalysisPromotionReviewSchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected"]),
    requested_by: z.string().trim().min(1).max(256),
    requested_at: InstantSchema,
    required_approvals: z.number().int().min(1).max(MAX_PROMOTION_APPROVALS),
    required_reviewer_roles: z
      .array(AnalysisPromotionReviewerRoleSchema)
      .min(1)
      .max(MAX_PROMOTION_APPROVALS),
    separation_of_duties: z.boolean(),
    approvals: z.array(AnalysisPromotionApprovalSchema).max(MAX_PROMOTION_APPROVALS),
    rejection_reason: AnalysisTextSchema.nullable(),
  })
  .strict()
  .superRefine((review, context) => {
    if (hasDuplicates(review.required_reviewer_roles)) {
      context.addIssue({
        code: "custom",
        message: "required promotion reviewer roles must be unique",
        path: ["required_reviewer_roles"],
      });
    }
    if (review.required_approvals < review.required_reviewer_roles.length) {
      context.addIssue({
        code: "custom",
        message: "required approvals must cover every required reviewer role",
        path: ["required_approvals"],
      });
    }
    if (hasDuplicates(review.approvals.map((approval) => approval.reviewer_subject))) {
      context.addIssue({
        code: "custom",
        message: "each promotion reviewer may approve only once",
        path: ["approvals"],
      });
    }
    review.approvals.forEach((approval, index) => {
      if (!review.required_reviewer_roles.includes(approval.reviewer_role)) {
        context.addIssue({
          code: "custom",
          message: "approvals must use a required promotion reviewer role",
          path: ["approvals", index, "reviewer_role"],
        });
      }
      if (Date.parse(approval.reviewed_at) < Date.parse(review.requested_at)) {
        context.addIssue({
          code: "custom",
          message: "promotion approval cannot precede the request",
          path: ["approvals", index, "reviewed_at"],
        });
      }
      if (review.separation_of_duties && approval.reviewer_subject === review.requested_by) {
        context.addIssue({
          code: "custom",
          message: "the promotion requester cannot approve under separation of duties",
          path: ["approvals", index, "reviewer_subject"],
        });
      }
    });

    if (review.status === "pending") {
      if (review.approvals.length >= review.required_approvals) {
        context.addIssue({
          code: "custom",
          message: "a pending promotion cannot satisfy its approval threshold",
          path: ["approvals"],
        });
      }
      if (review.rejection_reason !== null) {
        context.addIssue({
          code: "custom",
          message: "pending promotions cannot have a rejection reason",
          path: ["rejection_reason"],
        });
      }
      return;
    }

    if (review.status === "rejected") {
      if (review.approvals.length > 0 || review.rejection_reason === null) {
        context.addIssue({
          code: "custom",
          message: "rejected promotions require a reason and cannot contain approvals",
        });
      }
      return;
    }

    const approvedRoles = new Set(review.approvals.map((approval) => approval.reviewer_role));
    if (
      review.rejection_reason !== null ||
      review.approvals.length < review.required_approvals ||
      review.required_reviewer_roles.some((role) => !approvedRoles.has(role))
    ) {
      context.addIssue({
        code: "custom",
        message: "approved promotions must satisfy the threshold and every required reviewer role",
      });
    }
  });

export const PromotedAnalysisRecordSchema = z
  .object({
    record_id: UuidSchema,
    version: VersionSchema,
    content_sha256: Sha256Schema,
    published_at: InstantSchema,
    audit_event_id: UuidSchema,
  })
  .strict();

/** Review record for moving a query-time finding into a governed candidate workflow. */
export const AnalysisPromotionV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    promotion_id: UuidSchema,
    source_artifact_id: UuidSchema,
    source_artifact_content_sha256: Sha256Schema,
    source_result_hash: Sha256Schema,
    target: AnalysisPromotionTargetSchema,
    rationale: AnalysisTextSchema,
    review: AnalysisPromotionReviewSchema,
    promoted_record: PromotedAnalysisRecordSchema.nullable(),
  })
  .strict()
  .superRefine((promotion, context) => {
    if (promotion.review.status === "approved") {
      if (promotion.promoted_record === null) {
        context.addIssue({
          code: "custom",
          message: "approved promotions require an immutable promoted record",
          path: ["promoted_record"],
        });
        return;
      }
      if (promotion.promoted_record.content_sha256 !== promotion.target.candidate_content_sha256) {
        context.addIssue({
          code: "custom",
          message: "promoted content must match the reviewed candidate",
          path: ["promoted_record", "content_sha256"],
        });
      }
      const lastApprovalTime = Math.max(
        ...promotion.review.approvals.map((approval) => Date.parse(approval.reviewed_at)),
      );
      if (Date.parse(promotion.promoted_record.published_at) < lastApprovalTime) {
        context.addIssue({
          code: "custom",
          message: "promoted content cannot be published before its approvals",
          path: ["promoted_record", "published_at"],
        });
      }
      return;
    }
    if (promotion.promoted_record !== null) {
      context.addIssue({
        code: "custom",
        message: "pending or rejected promotions cannot publish a record",
        path: ["promoted_record"],
      });
    }
  });

export const AnalysisPromotionSchema = AnalysisPromotionV1Schema;

export type AnalysisReuseCoordinates = z.infer<typeof AnalysisReuseCoordinatesSchema>;
export type AnalysisEntitlementPartition = z.infer<typeof AnalysisEntitlementPartitionSchema>;
export type AnalysisDependency = z.infer<typeof AnalysisDependencySchema>;
export type AnalysisProvenance = z.infer<typeof AnalysisProvenanceSchema>;
export type StoredAnalysisArtifactV1 = z.infer<typeof StoredAnalysisArtifactV1Schema>;
export type StoredAnalysisArtifact = z.infer<typeof StoredAnalysisArtifactSchema>;
export type AnalysisInvalidationEvent = z.infer<typeof AnalysisInvalidationEventSchema>;
export type AnalysisReuseRequest = z.infer<typeof AnalysisReuseRequestSchema>;
export type AnalysisReuseDecision = z.infer<typeof AnalysisReuseDecisionSchema>;
export type AnalysisPromotion = z.infer<typeof AnalysisPromotionSchema>;

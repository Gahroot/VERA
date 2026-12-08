import { z } from "zod";
import {
  InstantSchema,
  LocalDateSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { SameSiteBasisSchema } from "./same-site.js";

const IdentityTextSchema = z.string().trim().min(1).max(1_000);
const IdentityDecisionSchema = z.enum(["proposed", "approved", "rejected"]);
const ReviewerRoleSchema = z.enum(["data_steward", "source_owner", "compliance"]);

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

export const CanonicalIdSchema = UuidSchema;

export const CanonicalEntityReferenceSchema = z
  .object({
    canonical_id: CanonicalIdSchema,
    entity_type: NonEmptyKeySchema,
  })
  .strict();

export const CanonicalIdentitySchema = z
  .object({
    canonical_id: CanonicalIdSchema,
    entity_type: NonEmptyKeySchema,
    lifecycle_state: z.enum(["active", "retired"]),
    security_labels: SecurityLabelsSchema,
    created_at: InstantSchema,
    retired_by_operation_id: UuidSchema.nullable(),
  })
  .strict()
  .superRefine((identity, context) => {
    if (identity.lifecycle_state === "active" && identity.retired_by_operation_id !== null) {
      context.addIssue({
        code: "custom",
        message: "active canonical identities cannot reference a retirement operation",
        path: ["retired_by_operation_id"],
      });
    }
    if (identity.lifecycle_state === "retired" && identity.retired_by_operation_id === null) {
      context.addIssue({
        code: "custom",
        message: "retired canonical identities require a retirement operation",
        path: ["retired_by_operation_id"],
      });
    }
  });

export const SourceIdentifierSchema = z
  .object({
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    source_object_type: NonEmptyKeySchema,
    native_object_id: z.string().trim().min(1).max(512),
  })
  .strict();

export const IdentityEffectivePeriodSchema = z
  .object({
    effective_from: LocalDateSchema,
    effective_to: LocalDateSchema.nullable(),
  })
  .strict()
  .superRefine((period, context) => {
    if (period.effective_to !== null && period.effective_to <= period.effective_from) {
      context.addIssue({
        code: "custom",
        message: "effective_to must be after effective_from",
        path: ["effective_to"],
      });
    }
  });

export const IdentityReviewApprovalSchema = z
  .object({
    reviewer_subject: z.string().trim().min(1).max(256),
    reviewer_role: ReviewerRoleSchema,
    reviewed_at: InstantSchema,
    comment: IdentityTextSchema.nullable(),
  })
  .strict();

export const IdentityReviewSchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected"]),
    requested_by: z.string().trim().min(1).max(256),
    requested_at: InstantSchema,
    required_approvals: z.number().int().min(1).max(3),
    required_reviewer_roles: z
      .array(ReviewerRoleSchema)
      .min(1)
      .max(3)
      .refine((roles) => !hasDuplicates(roles), { message: "reviewer roles must be unique" }),
    separation_of_duties: z.boolean(),
    approvals: z.array(IdentityReviewApprovalSchema).max(3),
    rejection_reason: IdentityTextSchema.nullable(),
  })
  .strict()
  .superRefine((review, context) => {
    if (review.required_approvals < review.required_reviewer_roles.length) {
      context.addIssue({
        code: "custom",
        message: "required approvals must cover every required reviewer role",
        path: ["required_approvals"],
      });
    }

    const reviewerSubjects = review.approvals.map((approval) => approval.reviewer_subject);
    if (hasDuplicates(reviewerSubjects)) {
      context.addIssue({
        code: "custom",
        message: "each reviewer may approve only once",
        path: ["approvals"],
      });
    }

    if (
      review.separation_of_duties &&
      review.approvals.some((approval) => approval.reviewer_subject === review.requested_by)
    ) {
      context.addIssue({
        code: "custom",
        message: "the requester cannot approve when separation of duties is required",
        path: ["approvals"],
      });
    }

    if (review.status === "pending") {
      if (review.approvals.length >= review.required_approvals) {
        context.addIssue({
          code: "custom",
          message: "a pending review cannot already satisfy its approval threshold",
          path: ["approvals"],
        });
      }
      if (review.rejection_reason !== null) {
        context.addIssue({
          code: "custom",
          message: "pending reviews cannot have a rejection reason",
          path: ["rejection_reason"],
        });
      }
      return;
    }

    if (review.status === "rejected") {
      if (review.approvals.length > 0) {
        context.addIssue({
          code: "custom",
          message: "rejected reviews cannot contain approvals",
          path: ["approvals"],
        });
      }
      if (review.rejection_reason === null) {
        context.addIssue({
          code: "custom",
          message: "rejected reviews require a reason",
          path: ["rejection_reason"],
        });
      }
      return;
    }

    if (review.rejection_reason !== null) {
      context.addIssue({
        code: "custom",
        message: "approved reviews cannot have a rejection reason",
        path: ["rejection_reason"],
      });
    }
    if (review.approvals.length < review.required_approvals) {
      context.addIssue({
        code: "custom",
        message: "approved reviews must satisfy the approval threshold",
        path: ["approvals"],
      });
    }
    for (const role of review.required_reviewer_roles) {
      if (!review.approvals.some((approval) => approval.reviewer_role === role)) {
        context.addIssue({
          code: "custom",
          message: `approved reviews require a ${role} approval`,
          path: ["approvals"],
        });
      }
    }
  });

type ReviewLike = z.infer<typeof IdentityReviewSchema>;
type RefinementContext = z.RefinementCtx;

function validateDecisionReview(
  decision: z.infer<typeof IdentityDecisionSchema>,
  review: ReviewLike,
  context: RefinementContext,
  highRisk: boolean,
): void {
  const expectedStatus =
    decision === "proposed" ? "pending" : decision === "approved" ? "approved" : "rejected";
  if (review.status !== expectedStatus) {
    context.addIssue({
      code: "custom",
      message: `${decision} identity decisions require a ${expectedStatus} review`,
      path: ["review", "status"],
    });
  }

  if (!review.required_reviewer_roles.includes("data_steward")) {
    context.addIssue({
      code: "custom",
      message: "identity decisions require data steward review",
      path: ["review", "required_reviewer_roles"],
    });
  }

  if (
    highRisk &&
    (review.required_approvals < 2 ||
      !review.separation_of_duties ||
      !review.required_reviewer_roles.includes("source_owner"))
  ) {
    context.addIssue({
      code: "custom",
      message:
        "high-risk identity decisions require separated data steward and source owner approvals",
      path: ["review"],
    });
  }
}

const EvidenceRevisionIdsSchema = z
  .array(UuidSchema)
  .min(1)
  .max(64)
  .refine((ids) => !hasDuplicates(ids), { message: "evidence revision IDs must be unique" });

export const IdentityAliasKindSchema = z.enum([
  "display_name",
  "legal_name",
  "former_name",
  "dba_name",
  "organizational_nickname",
  "postal_address",
  "source_label",
  "business_code",
  "loan_number",
  "agreement_number",
  "registration_number",
]);

export const IdentityAliasSchema = z
  .object({
    alias_id: UuidSchema,
    canonical_entity: CanonicalEntityReferenceSchema,
    alias_kind: IdentityAliasKindSchema,
    value: z.string().trim().min(1).max(512),
    normalized_value: z.string().trim().min(1).max(512),
    normalization_algorithm: z.enum(["name", "identifier", "us_address"]).default("name"),
    normalization_version: VersionSchema,
    semantic_field_key: NonEmptyKeySchema.default("identity.legacy-alias"),
    source_field_name: IdentityTextSchema.nullable().default(null),
    source_revision_id: UuidSchema.nullable().default(null),
    mapping_pack_key: NonEmptyKeySchema.nullable().default(null),
    locale: z.string().trim().min(2).max(35).nullable(),
    effective_period: IdentityEffectivePeriodSchema,
    evidence_revision_ids: EvidenceRevisionIdsSchema,
    security_labels: SecurityLabelsSchema,
    decision: IdentityDecisionSchema,
    review: IdentityReviewSchema,
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((alias, context) => {
    validateDecisionReview(alias.decision, alias.review, context, false);
    const sourceProvenance = [
      alias.source_field_name,
      alias.source_revision_id,
      alias.mapping_pack_key,
    ];
    if (
      sourceProvenance.some((value) => value !== null) &&
      sourceProvenance.some((value) => value === null)
    ) {
      context.addIssue({
        code: "custom",
        message: "source alias provenance must provide field, revision, and mapping pack together",
        path: ["source_revision_id"],
      });
    }
    if (
      alias.source_revision_id !== null &&
      !alias.evidence_revision_ids.includes(alias.source_revision_id)
    ) {
      context.addIssue({
        code: "custom",
        message: "the source alias revision must be included in evidence revisions",
        path: ["source_revision_id"],
      });
    }
  });

export const IdentityMatchComparatorSchema = z.enum([
  "exact",
  "normalized_exact",
  "name_similarity",
  "address_similarity",
]);

export const IdentityMatchRuleSchema = z
  .object({
    rule_key: NonEmptyKeySchema,
    version: VersionSchema,
    entity_type: NonEmptyKeySchema,
    source_scope_keys: z.array(NonEmptyKeySchema).min(1).max(100),
    blocking_semantic_keys: z.array(NonEmptyKeySchema).min(1).max(20),
    comparisons: z
      .array(
        z
          .object({
            semantic_field_key: NonEmptyKeySchema,
            comparator: IdentityMatchComparatorSchema,
            weight: z.number().positive().max(1),
            required: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    conflicting_identifier_keys: z.array(NonEmptyKeySchema).max(20),
    threshold: z.number().min(0).max(1),
    action: z.enum(["auto_link", "review_only"]),
  })
  .strict()
  .superRefine((rule, context) => {
    if (
      rule.action === "auto_link" &&
      (rule.threshold !== 1 ||
        rule.comparisons.some((comparison) => comparison.comparator !== "exact"))
    ) {
      context.addIssue({
        code: "custom",
        message: "automatic links require threshold 1 and exact comparisons only",
        path: ["action"],
      });
    }
  });

/**
 * Match-candidate feature naming the record a steward's approval keeps; approving links the other
 * record onto it. Absent on candidates that propose no link.
 */
export const APPROVED_LINK_SURVIVOR_FEATURE = "identity.link.surviving-canonical-id";
/**
 * Match-candidate features under this prefix orient a reviewer (names, codes, addresses). They are
 * not match evidence, so differing left and right values are not a conflict.
 */
export const REFERENCE_FEATURE_PREFIX = "reference.";
/** How many counterparts the referral rule found for the record being linked. */
export const REFERRAL_COUNTERPART_COUNT_FEATURE = "referral.counterpart-count";

/**
 * Where a candidate's review stands. It stays `pending` until a steward approves or rejects it
 * (`needs_more_evidence` keeps it pending); after that, the latest approval or rejection decides.
 * `decided_by_caller` says whether the caller made that decision, without naming who did.
 */
export const IdentityCandidateReviewStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z
    .object({
      status: z.enum(["approved", "rejected"]),
      reviewer_decision_id: UuidSchema,
      decided_at: InstantSchema,
      decided_by_caller: z.boolean(),
    })
    .strict(),
]);

export const IdentityMatchCandidateViewSchema = z
  .object({
    candidate_id: UuidSchema,
    left_entity: CanonicalEntityReferenceSchema,
    right_entity: CanonicalEntityReferenceSchema,
    generation_method: z.enum(["exact_identifier", "governed_rule", "probabilistic_model"]),
    generator_key: NonEmptyKeySchema,
    generator_version: VersionSchema,
    features: z.record(
      NonEmptyKeySchema,
      z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()]),
    ),
    score: z.number().min(0).max(1).nullable(),
    proposed_action: z.enum(["merge", "keep_separate", "review"]),
    evidence_revision_ids: z.array(UuidSchema).min(1).max(128),
    recorded_at: InstantSchema,
    review_status: IdentityCandidateReviewStatusSchema,
  })
  .strict();

export const IdentityMatchCandidateDecisionRequestSchema = z
  .object({
    decision_id: UuidSchema,
    outcome: z.enum(["approved", "rejected", "needs_more_evidence"]),
    reason: IdentityTextSchema,
    evidence_revision_ids: z.array(UuidSchema).min(1).max(64),
  })
  .strict();

/**
 * The link record a decision wrote, if any: `linked` joins the retired record to the surviving one;
 * `unlinked` reverses a link that was in force.
 */
export const IdentityLinkChangeSchema = z
  .object({
    kind: z.enum(["linked", "unlinked"]),
    link_id: UuidSchema,
    retired_entity_id: UuidSchema,
    surviving_entity_id: UuidSchema,
    recorded_at: InstantSchema,
  })
  .strict();

export const IDENTITY_CANDIDATE_ALREADY_DECIDED = "identity_candidate_already_decided";

/** 409 body when a decision targets a candidate that is no longer pending. */
export const IdentityCandidateAlreadyDecidedEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: z.literal(IDENTITY_CANDIDATE_ALREADY_DECIDED),
        message: z.string().min(1).max(500),
        request_id: UuidSchema,
      })
      .strict(),
    current: IdentityCandidateReviewStatusSchema,
  })
  .strict();

const MatchDetailSchema = z.string().trim().min(1).max(200);

/**
 * Governed facts that tell look-alike records apart, each resolved and authorized for the caller.
 * A field is absent when it is hidden, conflicted, unresolved or not recorded, never a guess.
 */
export const EntityMatchDetailsSchema = z
  .object({
    /** The record's own name, e.g. "Example Campus - Building B" for one part of a campus. */
    name: MatchDetailSchema.optional(),
    /** What kind of asset it is, e.g. "Retail", "Office", "Multifamily". */
    asset_class: MatchDetailSchema.optional(),
    /** Building size, already formatted for reading, e.g. "8,848 sq ft". */
    building_size: MatchDetailSchema.optional(),
    street_address: MatchDetailSchema.optional(),
    city: MatchDetailSchema.optional(),
    state: MatchDetailSchema.optional(),
    code: MatchDetailSchema.optional(),
    legal_entity: MatchDetailSchema.optional(),
    /** The record's governed status, e.g. "Active" or "Sold". */
    status: MatchDetailSchema.optional(),
    /** Sources with a visible approved identity link to the record, sorted, e.g. ["monday", "yardi"]. */
    sources: z.array(NonEmptyKeySchema).min(1).max(20).optional(),
    /** The property this one is a reviewed part of (a building of a campus, one site of a yard). */
    part_of: MatchDetailSchema.optional(),
    /**
     * How many reviewed parts this property has. Absent when any part is hidden from the reader,
     * so a count never silently covers less than the whole.
     */
    part_count: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export type EntityMatchDetails = z.infer<typeof EntityMatchDetailsSchema>;

export const EntityReferenceMatchSchema = z
  .object({
    canonical_id: UuidSchema,
    entity_type: NonEmptyKeySchema,
    display_name: z.string().trim().min(1).max(512),
    matched_on: IdentityAliasKindSchema.or(z.enum(["canonical_id", "source_identifier"])),
    /** Present only when several records matched. */
    details: EntityMatchDetailsSchema.optional(),
    /** Only the details that differ between the matches, ready to show beside the name. */
    hint: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const EntityReferenceResolutionRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(512),
    entity_type: NonEmptyKeySchema.optional(),
    valid_at: InstantSchema,
    known_at: InstantSchema,
    /**
     * Records the conversation already established, most recent first. When the reference stays
     * ambiguous and exactly one of its authorized matches is among them, that match is the answer.
     */
    prefer_entity_ids: z.array(UuidSchema).max(25).optional(),
    /** The data domain the conversation is working in; a name tie breaks to its one holder. */
    domain: z.enum(["receivables"]).optional(),
  })
  .strict();

export const EntityAliasResolutionRequestSchema = z
  .object({
    value: z.string().trim().min(1).max(512),
    entity_type: NonEmptyKeySchema.optional(),
    valid_at: InstantSchema,
    known_at: InstantSchema,
  })
  .strict();

export const EntitySourceIdentifierResolutionRequestSchema = SourceIdentifierSchema.extend({
  valid_at: InstantSchema,
  known_at: InstantSchema,
}).strict();

export const IdentityDocumentEntityMentionSchema = z
  .object({
    mention_id: UuidSchema,
    document_entity: CanonicalEntityReferenceSchema,
    target_entity: CanonicalEntityReferenceSchema,
    semantic_role: NonEmptyKeySchema,
    mention_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    evidence_revision_ids: z.array(UuidSchema).min(1).max(128),
    evidence_locator_ids: z.array(UuidSchema).min(1).max(128),
    effective_period: IdentityEffectivePeriodSchema,
    security_labels: SecurityLabelsSchema,
    decision: IdentityDecisionSchema,
    review: IdentityReviewSchema,
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((mention, context) => {
    validateDecisionReview(mention.decision, mention.review, context, true);
    if (mention.document_entity.entity_type !== "document") {
      context.addIssue({
        code: "custom",
        message: "mention source must be a document",
        path: ["document_entity"],
      });
    }
    if (mention.document_entity.canonical_id === mention.target_entity.canonical_id) {
      context.addIssue({
        code: "custom",
        message: "document mention target must be another entity",
        path: ["target_entity"],
      });
    }
  });

export const EntityReferenceResolutionSchema = z
  .object({
    status: z.enum(["resolved", "not_found", "ambiguous", "unavailable"]),
    matches: z.array(EntityReferenceMatchSchema).max(25),
    /**
     * Why a non-exact reference resolved: `unique_all_words` means it is no alias, but exactly one
     * record (counted across all records) has a name holding every word of it. `only_domain_data`
     * means several records share the name and only this one holds data in the requested domain
     * (open receivables). `sole_active_namesake` means several records share the name and this
     * is the only Active one, every other being Sold: say a sold namesake exists. `name_suffix`
     * means exactly one matched name ends with the whole reference. Name it when used.
     */
    basis: z
      .enum(["unique_all_words", "only_domain_data", "sole_active_namesake", "name_suffix"])
      .optional(),
    /**
     * The tool to call next when a property reference stayed open: `property_financials` narrows
     * addresses and names to one Yardi ledger itself, listing candidates only when it cannot.
     */
    next_step: z
      .object({ tool: z.literal("property_financials"), instruction: z.string().min(1).max(240) })
      .strict()
      .optional(),
    /**
     * The ambiguous matches are one site or one tenant split into records (one street address,
     * one shared name, or a plural umbrella name): answer every match, never ask which one.
     */
    same_site: z
      .object({
        basis: SameSiteBasisSchema,
        instruction: z.string().min(1).max(300),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((resolution, context) => {
    if (
      resolution.same_site !== undefined &&
      (resolution.status !== "ambiguous" || resolution.matches.length < 2)
    ) {
      context.addIssue({
        code: "custom",
        message: "only an ambiguous reference with several matches is one site",
        path: ["same_site"],
      });
    }
    if (
      resolution.next_step !== undefined &&
      resolution.status !== "ambiguous" &&
      resolution.status !== "not_found"
    ) {
      context.addIssue({
        code: "custom",
        message: "only an ambiguous or unmatched reference carries a next step",
        path: ["next_step"],
      });
    }
    if (resolution.basis !== undefined && resolution.status !== "resolved") {
      context.addIssue({
        code: "custom",
        message: "only a resolved reference carries a match basis",
        path: ["basis"],
      });
    }
    const expected =
      resolution.status === "resolved" ? 1 : resolution.status === "ambiguous" ? null : 0;
    if (
      (expected !== null && resolution.matches.length !== expected) ||
      (resolution.status === "ambiguous" && resolution.matches.length < 1)
    ) {
      context.addIssue({
        code: "custom",
        message: "reference resolution status and matches disagree",
        path: ["matches"],
      });
    }
  });

export const IdentityMatchMethodSchema = z.enum(["exact_source_id", "governed_rule", "manual"]);

export const IdentityCrosswalkSchema = z
  .object({
    crosswalk_id: UuidSchema,
    source_identifier: SourceIdentifierSchema,
    canonical_entity: CanonicalEntityReferenceSchema,
    effective_period: IdentityEffectivePeriodSchema,
    match_method: IdentityMatchMethodSchema,
    match_rule_key: NonEmptyKeySchema.nullable(),
    confidence: z.number().min(0).max(1),
    evidence_revision_ids: EvidenceRevisionIdsSchema,
    security_labels: SecurityLabelsSchema,
    supersedes_crosswalk_id: UuidSchema.nullable(),
    decision: IdentityDecisionSchema,
    review: IdentityReviewSchema,
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((crosswalk, context) => {
    validateDecisionReview(
      crosswalk.decision,
      crosswalk.review,
      context,
      crosswalk.match_method === "manual",
    );

    if (crosswalk.match_method === "exact_source_id") {
      if (crosswalk.confidence !== 1) {
        context.addIssue({
          code: "custom",
          message: "exact source-ID matches require confidence 1",
          path: ["confidence"],
        });
      }
      if (crosswalk.match_rule_key !== null) {
        context.addIssue({
          code: "custom",
          message: "exact source-ID matches cannot reference a match rule",
          path: ["match_rule_key"],
        });
      }
    } else if (crosswalk.match_method === "governed_rule" && crosswalk.match_rule_key === null) {
      context.addIssue({
        code: "custom",
        message: "governed-rule matches require a match rule key",
        path: ["match_rule_key"],
      });
    } else if (crosswalk.match_method === "manual" && crosswalk.match_rule_key !== null) {
      context.addIssue({
        code: "custom",
        message: "manual matches cannot reference an automated match rule",
        path: ["match_rule_key"],
      });
    }

    if (crosswalk.supersedes_crosswalk_id === crosswalk.crosswalk_id) {
      context.addIssue({
        code: "custom",
        message: "a crosswalk cannot supersede itself",
        path: ["supersedes_crosswalk_id"],
      });
    }
  });

const IdentityOperationBaseShape = {
  operation_id: UuidSchema,
  effective_date: LocalDateSchema,
  reason: IdentityTextSchema,
  evidence_revision_ids: EvidenceRevisionIdsSchema,
  affected_crosswalk_ids: z
    .array(UuidSchema)
    .min(1)
    .max(10_000)
    .refine((ids) => !hasDuplicates(ids), { message: "affected crosswalk IDs must be unique" }),
  security_labels: SecurityLabelsSchema,
  decision: IdentityDecisionSchema,
  review: IdentityReviewSchema,
  recorded_at: InstantSchema,
  recorded_by: z.string().trim().min(1).max(256),
};

export const IdentityMergeSchema = z
  .object({
    ...IdentityOperationBaseShape,
    operation_kind: z.literal("merge"),
    surviving_entity: CanonicalEntityReferenceSchema,
    retired_entities: z.array(CanonicalEntityReferenceSchema).min(1).max(1_000),
  })
  .strict()
  .superRefine((merge, context) => {
    validateDecisionReview(merge.decision, merge.review, context, true);
    const retiredIds = merge.retired_entities.map((entity) => entity.canonical_id);
    if (hasDuplicates(retiredIds)) {
      context.addIssue({
        code: "custom",
        message: "retired canonical IDs must be unique",
        path: ["retired_entities"],
      });
    }
    for (const [index, entity] of merge.retired_entities.entries()) {
      if (entity.canonical_id === merge.surviving_entity.canonical_id) {
        context.addIssue({
          code: "custom",
          message: "the surviving canonical ID cannot also be retired",
          path: ["retired_entities", index, "canonical_id"],
        });
      }
      if (entity.entity_type !== merge.surviving_entity.entity_type) {
        context.addIssue({
          code: "custom",
          message: "merge participants must have the same entity type",
          path: ["retired_entities", index, "entity_type"],
        });
      }
    }
  });

export const IdentitySplitAllocationSchema = z
  .object({
    successor_entity: CanonicalEntityReferenceSchema,
    source_crosswalk_ids: z
      .array(UuidSchema)
      .min(1)
      .max(10_000)
      .refine((ids) => !hasDuplicates(ids), {
        message: "allocated source crosswalk IDs must be unique",
      }),
  })
  .strict();

export const IdentitySplitSchema = z
  .object({
    ...IdentityOperationBaseShape,
    operation_kind: z.literal("split"),
    retired_entity: CanonicalEntityReferenceSchema,
    source_crosswalk_snapshot_ids: z
      .array(UuidSchema)
      .min(2)
      .max(10_000)
      .refine((ids) => !hasDuplicates(ids), {
        message: "source crosswalk snapshot IDs must be unique",
      }),
    allocations: z.array(IdentitySplitAllocationSchema).min(2).max(1_000),
  })
  .strict()
  .superRefine((split, context) => {
    validateDecisionReview(split.decision, split.review, context, true);
    const successorIds = split.allocations.map(
      (allocation) => allocation.successor_entity.canonical_id,
    );
    if (hasDuplicates(successorIds)) {
      context.addIssue({
        code: "custom",
        message: "split successor canonical IDs must be unique",
        path: ["allocations"],
      });
    }
    for (const [index, allocation] of split.allocations.entries()) {
      if (allocation.successor_entity.canonical_id === split.retired_entity.canonical_id) {
        context.addIssue({
          code: "custom",
          message: "a split successor must use a new canonical ID",
          path: ["allocations", index, "successor_entity", "canonical_id"],
        });
      }
      if (allocation.successor_entity.entity_type !== split.retired_entity.entity_type) {
        context.addIssue({
          code: "custom",
          message: "split successors must have the same entity type as the retired identity",
          path: ["allocations", index, "successor_entity", "entity_type"],
        });
      }
    }

    const snapshotIds = new Set(split.source_crosswalk_snapshot_ids);
    if (
      snapshotIds.size !== split.affected_crosswalk_ids.length ||
      split.affected_crosswalk_ids.some((crosswalkId) => !snapshotIds.has(crosswalkId))
    ) {
      context.addIssue({
        code: "custom",
        message: "the affected crosswalk list must equal the split source snapshot",
        path: ["affected_crosswalk_ids"],
      });
    }

    const allocatedIds = split.allocations.flatMap((allocation) => allocation.source_crosswalk_ids);
    if (hasDuplicates(allocatedIds)) {
      context.addIssue({
        code: "custom",
        message: "a source crosswalk may be allocated to only one split successor",
        path: ["allocations"],
      });
    }
    if (
      new Set(allocatedIds).size !== snapshotIds.size ||
      allocatedIds.some((crosswalkId) => !snapshotIds.has(crosswalkId))
    ) {
      context.addIssue({
        code: "custom",
        message: "split allocations must exactly partition the source crosswalk snapshot",
        path: ["allocations"],
      });
    }
  });

export const IdentityReversalCrosswalkSchema = z
  .object({
    supersedes_crosswalk_id: UuidSchema,
    replacement_crosswalk_id: UuidSchema,
  })
  .strict()
  .refine((change) => change.supersedes_crosswalk_id !== change.replacement_crosswalk_id, {
    message: "a reversal must create a new replacement crosswalk",
    path: ["replacement_crosswalk_id"],
  });

export const IdentityReversalSchema = z
  .object({
    ...IdentityOperationBaseShape,
    operation_kind: z.literal("reversal"),
    reverses_operation_id: UuidSchema,
    reverses_operation_kind: z.enum(["merge", "split"]),
    restored_entities: z.array(CanonicalEntityReferenceSchema).min(1).max(1_000),
    retired_entities: z.array(CanonicalEntityReferenceSchema).max(1_000),
    crosswalk_replacements: z.array(IdentityReversalCrosswalkSchema).min(1).max(10_000),
  })
  .strict()
  .superRefine((reversal, context) => {
    validateDecisionReview(reversal.decision, reversal.review, context, true);
    if (reversal.operation_id === reversal.reverses_operation_id) {
      context.addIssue({
        code: "custom",
        message: "a reversal cannot reference itself",
        path: ["reverses_operation_id"],
      });
    }

    const restoredIds = reversal.restored_entities.map((entity) => entity.canonical_id);
    const retiredIds = reversal.retired_entities.map((entity) => entity.canonical_id);
    if (hasDuplicates(restoredIds) || hasDuplicates(retiredIds)) {
      context.addIssue({
        code: "custom",
        message: "reversal canonical ID lists must not contain duplicates",
        path: ["restored_entities"],
      });
    }
    if (restoredIds.some((canonicalId) => retiredIds.includes(canonicalId))) {
      context.addIssue({
        code: "custom",
        message: "a reversal cannot both restore and retire the same canonical ID",
        path: ["restored_entities"],
      });
    }

    const entityTypes = [...reversal.restored_entities, ...reversal.retired_entities].map(
      (entity) => entity.entity_type,
    );
    if (new Set(entityTypes).size !== 1) {
      context.addIssue({
        code: "custom",
        message: "reversal participants must have the same entity type",
        path: ["restored_entities"],
      });
    }
    if (reversal.reverses_operation_kind === "merge" && reversal.retired_entities.length !== 0) {
      context.addIssue({
        code: "custom",
        message: "a merge reversal restores retired identities without retiring the survivor",
        path: ["retired_entities"],
      });
    }
    if (
      reversal.reverses_operation_kind === "split" &&
      (reversal.restored_entities.length !== 1 || reversal.retired_entities.length < 2)
    ) {
      context.addIssue({
        code: "custom",
        message: "a split reversal restores one predecessor and retires at least two successors",
        path: ["restored_entities"],
      });
    }

    const supersededIds = reversal.crosswalk_replacements.map(
      (change) => change.supersedes_crosswalk_id,
    );
    const replacementIds = reversal.crosswalk_replacements.map(
      (change) => change.replacement_crosswalk_id,
    );
    if (hasDuplicates(supersededIds) || hasDuplicates(replacementIds)) {
      context.addIssue({
        code: "custom",
        message: "reversal crosswalk replacements must be one-to-one",
        path: ["crosswalk_replacements"],
      });
    }
    if (
      supersededIds.length !== reversal.affected_crosswalk_ids.length ||
      supersededIds.some((crosswalkId) => !reversal.affected_crosswalk_ids.includes(crosswalkId))
    ) {
      context.addIssue({
        code: "custom",
        message: "reversal replacements must cover every affected crosswalk",
        path: ["crosswalk_replacements"],
      });
    }
  });

export const IdentityOperationSchema = z.discriminatedUnion("operation_kind", [
  IdentityMergeSchema,
  IdentitySplitSchema,
  IdentityReversalSchema,
]);

export function sourceIdentifierKey(identifier: z.infer<typeof SourceIdentifierSchema>): string {
  const parsed = SourceIdentifierSchema.parse(identifier);
  return JSON.stringify([
    parsed.source_key,
    parsed.scope_key,
    parsed.source_object_type,
    parsed.native_object_id,
  ]);
}

export function identityReviewIsApproved(review: z.infer<typeof IdentityReviewSchema>): boolean {
  return IdentityReviewSchema.safeParse(review).success && review.status === "approved";
}

export type CanonicalEntityReference = z.infer<typeof CanonicalEntityReferenceSchema>;
export type CanonicalIdentity = z.infer<typeof CanonicalIdentitySchema>;
export type SourceIdentifier = z.infer<typeof SourceIdentifierSchema>;
export type IdentityEffectivePeriod = z.infer<typeof IdentityEffectivePeriodSchema>;
export type IdentityReview = z.infer<typeof IdentityReviewSchema>;
export type IdentityAliasKind = z.infer<typeof IdentityAliasKindSchema>;
export type IdentityAlias = z.infer<typeof IdentityAliasSchema>;
export type IdentityMatchRule = z.infer<typeof IdentityMatchRuleSchema>;
export type IdentityMatchCandidateView = z.infer<typeof IdentityMatchCandidateViewSchema>;
export type IdentityCandidateReviewStatus = z.infer<typeof IdentityCandidateReviewStatusSchema>;
export type IdentityLinkChange = z.infer<typeof IdentityLinkChangeSchema>;
export type IdentityCandidateAlreadyDecidedEnvelope = z.infer<
  typeof IdentityCandidateAlreadyDecidedEnvelopeSchema
>;
export type IdentityMatchCandidateDecisionRequest = z.infer<
  typeof IdentityMatchCandidateDecisionRequestSchema
>;
export type IdentityDocumentEntityMention = z.infer<typeof IdentityDocumentEntityMentionSchema>;
export type EntityReferenceResolutionRequest = z.infer<
  typeof EntityReferenceResolutionRequestSchema
>;
export type EntityReferenceResolution = z.infer<typeof EntityReferenceResolutionSchema>;
export type IdentityCrosswalk = z.infer<typeof IdentityCrosswalkSchema>;
export type IdentityMerge = z.infer<typeof IdentityMergeSchema>;
export type IdentitySplit = z.infer<typeof IdentitySplitSchema>;
export type IdentityReversal = z.infer<typeof IdentityReversalSchema>;
export type IdentityOperation = z.infer<typeof IdentityOperationSchema>;

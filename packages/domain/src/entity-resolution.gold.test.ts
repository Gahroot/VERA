import {
  IdentityReversalSchema,
  type IdentityReview,
  IdentitySplitSchema,
} from "@vera/contracts";
import { describe, expect, it } from "vitest";
import {
  normalizeEntityAlias,
  resolveCanonicalEntityCandidates,
} from "./canonical-entity-resolution.js";
import {
  createEntityMatchCandidateKey,
  EntityCorrectionSchema,
  EntityIdentityCrosswalkSchema,
  EntityMatchCandidateSchema,
  EntityMergeRecordSchema,
} from "./entity-resolution.js";

const ENTITY_A = {
  canonical_id: "10000000-0000-4000-8000-000000000001",
  entity_type: "property" as const,
};
const ENTITY_B = {
  canonical_id: "10000000-0000-4000-8000-000000000002",
  entity_type: "property" as const,
};
const ENTITY_C = {
  canonical_id: "10000000-0000-4000-8000-000000000003",
  entity_type: "property" as const,
};
const CROSSWALK_A = "20000000-0000-4000-8000-000000000001";
const CROSSWALK_B = "20000000-0000-4000-8000-000000000002";
const CROSSWALK_C = "20000000-0000-4000-8000-000000000003";
const CROSSWALK_D = "20000000-0000-4000-8000-000000000004";
const EVIDENCE_ID = "30000000-0000-4000-8000-000000000001";
const LABEL = "restricted.identity";

function approvedReview(highRisk = false): IdentityReview {
  return {
    status: "approved",
    requested_by: "matcher-service",
    requested_at: "2026-08-01T00:00:00.000Z",
    required_approvals: highRisk ? 2 : 1,
    required_reviewer_roles: highRisk ? ["data_steward", "source_owner"] : ["data_steward"],
    separation_of_duties: true,
    approvals: [
      {
        reviewer_subject: "steward@example.test",
        reviewer_role: "data_steward",
        reviewed_at: "2026-08-01T00:01:00.000Z",
        comment: "Compared the governed identity evidence.",
      },
      ...(highRisk
        ? [
            {
              reviewer_subject: "owner@example.test",
              reviewer_role: "source_owner" as const,
              reviewed_at: "2026-08-01T00:02:00.000Z",
              comment: "Approved the identity-boundary change.",
            },
          ]
        : []),
    ],
    rejection_reason: null,
  };
}

function crosswalk(
  crosswalkId: string,
  matchMethod: "exact_source_id" | "governed_rule",
  matchRuleKey: string | null,
) {
  return {
    crosswalk_id: crosswalkId,
    source_identifier: {
      source_key: "fixture.identity-gold",
      scope_key: "fixture.identity-gold.properties",
      source_object_type: "property",
      native_object_id: "property-42",
    },
    canonical_entity: ENTITY_A,
    effective_period: { effective_from: "2026-01-01", effective_to: null },
    match_method: matchMethod,
    match_rule_key: matchRuleKey,
    confidence: 1,
    evidence_revision_ids: [EVIDENCE_ID],
    security_labels: [LABEL],
    supersedes_crosswalk_id: null,
    decision: "approved" as const,
    review: approvedReview(),
    recorded_at: "2026-08-01T00:03:00.000Z",
    recorded_by: "matcher-service",
  };
}

function highRiskOperationBase() {
  return {
    effective_date: "2026-08-02",
    reason: "Governed evidence requires an identity-boundary change.",
    evidence_revision_ids: [EVIDENCE_ID],
    affected_crosswalk_ids: [CROSSWALK_A, CROSSWALK_B],
    security_labels: [LABEL],
    decision: "approved" as const,
    review: approvedReview(true),
    recorded_at: "2026-08-02T00:01:00.000Z",
    recorded_by: "steward@example.test",
  };
}

describe("entity resolution gold cases", () => {
  it("joins an exact source ID only at confidence 1", () => {
    const exactJoin = crosswalk(CROSSWALK_A, "exact_source_id", null);

    expect(EntityIdentityCrosswalkSchema.parse(exactJoin)).toEqual(exactJoin);
    expect(
      EntityIdentityCrosswalkSchema.safeParse({ ...exactJoin, confidence: 0.999 }).success,
    ).toBe(false);
    expect(
      EntityIdentityCrosswalkSchema.safeParse({ ...exactJoin, match_rule_key: "property.by-id" })
        .success,
    ).toBe(false);
  });

  it("normalizes aliases deterministically and converges duplicate alias evidence", () => {
    expect(normalizeEntityAlias("  ＣＯＭＭＥＲＣＥ\t Center  ")).toBe("commerce center");

    expect(
      resolveCanonicalEntityCandidates([
        {
          canonical_entity: ENTITY_A,
          match_record_id: CROSSWALK_B,
          required_security_labels: [LABEL],
        },
        {
          canonical_entity: ENTITY_A,
          match_record_id: CROSSWALK_A,
          required_security_labels: [LABEL],
        },
      ]),
    ).toEqual({
      status: "resolved",
      canonical_entity: ENTITY_A,
      matched_record_ids: [CROSSWALK_A, CROSSWALK_B],
      required_security_labels: [LABEL],
    });
  });

  it("pins governed deterministic rules and stable unordered candidate keys", () => {
    const governedJoin = crosswalk(CROSSWALK_A, "governed_rule", "property.tax-id.v1");
    const candidate = {
      candidate_id: "40000000-0000-4000-8000-000000000001",
      candidate_key: createEntityMatchCandidateKey(ENTITY_A, ENTITY_B),
      left_entity: ENTITY_A,
      right_entity: ENTITY_B,
      generation_method: "governed_rule" as const,
      generator_key: "property.tax-id.v1",
      generator_version: "1.0.0",
      features: { normalized_tax_id_exact: true },
      score: 1,
      proposed_action: "merge" as const,
      decision: "approved" as const,
      review: approvedReview(),
      evidence_revision_ids: [EVIDENCE_ID],
      security_labels: [LABEL],
      supersedes_candidate_id: null,
      recorded_at: "2026-08-01T00:03:00.000Z",
      recorded_by: "matcher-service",
    };

    expect(EntityIdentityCrosswalkSchema.parse(governedJoin)).toEqual(governedJoin);
    expect(EntityMatchCandidateSchema.parse(candidate)).toEqual(candidate);
    expect(candidate.candidate_key).toBe(createEntityMatchCandidateKey(ENTITY_B, ENTITY_A));
    expect(
      EntityIdentityCrosswalkSchema.safeParse({ ...governedJoin, match_rule_key: null }).success,
    ).toBe(false);
  });

  it("reports ambiguous candidates without selecting either identity", () => {
    expect(
      resolveCanonicalEntityCandidates([
        {
          canonical_entity: ENTITY_B,
          match_record_id: CROSSWALK_B,
          required_security_labels: ["restricted.source-b"],
        },
        {
          canonical_entity: ENTITY_A,
          match_record_id: CROSSWALK_A,
          required_security_labels: [LABEL],
        },
      ]),
    ).toEqual({
      status: "ambiguous",
      canonical_entity: null,
      matched_record_ids: [CROSSWALK_A, CROSSWALK_B],
      required_security_labels: [LABEL, "restricted.source-b"],
    });
  });

  it("prevents false merges without independent high-risk approval", () => {
    const merge = {
      operation_id: "50000000-0000-4000-8000-000000000001",
      operation_kind: "merge" as const,
      surviving_entity: ENTITY_A,
      retired_entities: [ENTITY_B],
      ...highRiskOperationBase(),
    };

    expect(EntityMergeRecordSchema.parse(merge)).toEqual(merge);
    expect(
      EntityMergeRecordSchema.safeParse({ ...merge, review: approvedReview(false) }).success,
    ).toBe(false);
  });

  it("models corrections as append-only replacements", () => {
    const correction = {
      correction_id: "60000000-0000-4000-8000-000000000001",
      subject_kind: "crosswalk" as const,
      supersedes_record_id: CROSSWALK_A,
      replacement_record_id: CROSSWALK_B,
      effective_date: "2026-08-02",
      reason: "The original exact-ID join used an obsolete source identifier.",
      evidence_revision_ids: [EVIDENCE_ID],
      security_labels: [LABEL],
      decision: "approved" as const,
      review: approvedReview(),
      recorded_at: "2026-08-02T00:01:00.000Z",
      recorded_by: "steward@example.test",
    };

    expect(EntityCorrectionSchema.parse(correction)).toEqual(correction);
    expect(
      EntityCorrectionSchema.safeParse({ ...correction, replacement_record_id: CROSSWALK_A })
        .success,
    ).toBe(false);
  });

  it("requires splits to exactly partition their crosswalk snapshot", () => {
    const split = {
      operation_id: "70000000-0000-4000-8000-000000000001",
      operation_kind: "split" as const,
      retired_entity: ENTITY_A,
      source_crosswalk_snapshot_ids: [CROSSWALK_A, CROSSWALK_B],
      allocations: [
        { successor_entity: ENTITY_B, source_crosswalk_ids: [CROSSWALK_A] },
        { successor_entity: ENTITY_C, source_crosswalk_ids: [CROSSWALK_B] },
      ],
      ...highRiskOperationBase(),
    };

    expect(IdentitySplitSchema.parse(split)).toEqual(split);
    expect(
      IdentitySplitSchema.safeParse({
        ...split,
        allocations: [
          { successor_entity: ENTITY_B, source_crosswalk_ids: [CROSSWALK_A] },
          { successor_entity: ENTITY_C, source_crosswalk_ids: [CROSSWALK_A] },
        ],
      }).success,
    ).toBe(false);
  });

  it("makes split decisions reversible with one-to-one crosswalk replacements", () => {
    const reversal = {
      operation_id: "80000000-0000-4000-8000-000000000001",
      operation_kind: "reversal" as const,
      reverses_operation_id: "70000000-0000-4000-8000-000000000001",
      reverses_operation_kind: "split" as const,
      restored_entities: [ENTITY_A],
      retired_entities: [ENTITY_B, ENTITY_C],
      crosswalk_replacements: [
        { supersedes_crosswalk_id: CROSSWALK_A, replacement_crosswalk_id: CROSSWALK_C },
        { supersedes_crosswalk_id: CROSSWALK_B, replacement_crosswalk_id: CROSSWALK_D },
      ],
      ...highRiskOperationBase(),
    };

    expect(IdentityReversalSchema.parse(reversal)).toEqual(reversal);
    expect(
      IdentityReversalSchema.safeParse({
        ...reversal,
        crosswalk_replacements: [
          { supersedes_crosswalk_id: CROSSWALK_A, replacement_crosswalk_id: CROSSWALK_C },
          { supersedes_crosswalk_id: CROSSWALK_B, replacement_crosswalk_id: CROSSWALK_C },
        ],
      }).success,
    ).toBe(false);
  });
});

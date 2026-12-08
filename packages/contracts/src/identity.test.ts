import { describe, expect, it } from "vitest";
import {
  CanonicalIdentitySchema,
  IdentityAliasSchema,
  IdentityCrosswalkSchema,
  IdentityEffectivePeriodSchema,
  IdentityMatchRuleSchema,
  IdentityMergeSchema,
  IdentityReversalSchema,
  IdentitySplitSchema,
  identityReviewIsApproved,
  sourceIdentifierKey,
} from "./identity.js";

const IDS = {
  alias: "00000000-0000-4000-8000-000000000001",
  canonicalA: "00000000-0000-4000-8000-000000000002",
  canonicalB: "00000000-0000-4000-8000-000000000003",
  canonicalC: "00000000-0000-4000-8000-000000000004",
  crosswalkA: "00000000-0000-4000-8000-000000000005",
  crosswalkB: "00000000-0000-4000-8000-000000000006",
  crosswalkC: "00000000-0000-4000-8000-000000000007",
  evidence: "00000000-0000-4000-8000-000000000008",
  operation: "00000000-0000-4000-8000-000000000009",
  priorOperation: "00000000-0000-4000-8000-00000000000a",
  replacementA: "00000000-0000-4000-8000-00000000000b",
  replacementB: "00000000-0000-4000-8000-00000000000c",
} as const;

function stewardReview(status: "pending" | "approved" | "rejected" = "approved") {
  return {
    status,
    requested_by: "identity-service",
    requested_at: "2026-08-01T12:00:00Z",
    required_approvals: 1,
    required_reviewer_roles: ["data_steward"],
    separation_of_duties: true,
    approvals:
      status === "approved"
        ? [
            {
              reviewer_subject: "steward@example.test",
              reviewer_role: "data_steward",
              reviewed_at: "2026-08-01T13:00:00Z",
              comment: "Source record and evidence agree.",
            },
          ]
        : [],
    rejection_reason: status === "rejected" ? "The records describe different assets." : null,
  } as const;
}

function highRiskReview(status: "pending" | "approved" | "rejected" = "approved") {
  return {
    status,
    requested_by: "requester@example.test",
    requested_at: "2026-08-01T12:00:00Z",
    required_approvals: 2,
    required_reviewer_roles: ["data_steward", "source_owner"],
    separation_of_duties: true,
    approvals:
      status === "approved"
        ? [
            {
              reviewer_subject: "steward@example.test",
              reviewer_role: "data_steward",
              reviewed_at: "2026-08-01T13:00:00Z",
              comment: "Identity history is consistent.",
            },
            {
              reviewer_subject: "owner@example.test",
              reviewer_role: "source_owner",
              reviewed_at: "2026-08-01T14:00:00Z",
              comment: "The source-system disposition is confirmed.",
            },
          ]
        : [],
    rejection_reason: status === "rejected" ? "The requested change is not supported." : null,
  } as const;
}

function entity(canonicalId: string, entityType = "property") {
  return { canonical_id: canonicalId, entity_type: entityType };
}

const operationBase = {
  operation_id: IDS.operation,
  effective_date: "2026-08-01",
  reason: "Approved correction to the property identity boundary.",
  evidence_revision_ids: [IDS.evidence],
  affected_crosswalk_ids: [IDS.crosswalkA, IDS.crosswalkB],
  security_labels: ["internal"],
  decision: "approved",
  review: highRiskReview(),
  recorded_at: "2026-08-01T15:00:00Z",
  recorded_by: "identity-service",
} as const;

describe("identity semantics contracts", () => {
  it("keeps canonical IDs opaque, labeled, and permanently retired by an operation", () => {
    const retired = CanonicalIdentitySchema.parse({
      canonical_id: IDS.canonicalA,
      entity_type: "property",
      lifecycle_state: "retired",
      security_labels: ["internal"],
      created_at: "2026-07-01T12:00:00Z",
      retired_by_operation_id: IDS.operation,
    });

    expect(retired.canonical_id).toBe(IDS.canonicalA);
    expect(
      CanonicalIdentitySchema.safeParse({
        ...retired,
        lifecycle_state: "active",
      }).success,
    ).toBe(false);
  });

  it("validates canonical aliases and exact source-to-canonical crosswalks", () => {
    const alias = IdentityAliasSchema.parse({
      alias_id: IDS.alias,
      canonical_entity: entity(IDS.canonicalA),
      alias_kind: "former_name",
      value: "100 Main Street",
      normalized_value: "100 main street",
      normalization_algorithm: "name",
      normalization_version: "1.0.0",
      semantic_field_key: "property.name",
      source_field_name: "Property Name",
      source_revision_id: IDS.evidence,
      mapping_pack_key: "yardi.property-master-to-semantic.v1",
      locale: "en-US",
      effective_period: { effective_from: "2020-01-01", effective_to: "2024-01-01" },
      evidence_revision_ids: [IDS.evidence],
      security_labels: ["internal"],
      decision: "approved",
      review: stewardReview(),
      recorded_at: "2026-08-01T15:00:00Z",
      recorded_by: "identity-service",
    });
    const crosswalk = IdentityCrosswalkSchema.parse({
      crosswalk_id: IDS.crosswalkA,
      source_identifier: {
        source_key: "yardi",
        scope_key: "yardi.properties",
        source_object_type: "property",
        native_object_id: "p:100|main",
      },
      canonical_entity: entity(IDS.canonicalA),
      effective_period: { effective_from: "2020-01-01", effective_to: null },
      match_method: "exact_source_id",
      match_rule_key: null,
      confidence: 1,
      evidence_revision_ids: [IDS.evidence],
      security_labels: ["internal"],
      supersedes_crosswalk_id: null,
      decision: "approved",
      review: stewardReview(),
      recorded_at: "2026-08-01T15:00:00Z",
      recorded_by: "identity-service",
    });

    expect(alias.canonical_entity.canonical_id).toBe(IDS.canonicalA);
    expect(crosswalk.source_identifier.native_object_id).toBe("p:100|main");
    expect(identityReviewIsApproved(crosswalk.review)).toBe(true);
  });

  it("keeps fuzzy name and address rules review-only", () => {
    const fuzzyRule = {
      rule_key: "property.name-address-review",
      version: "1.0.0",
      entity_type: "property",
      source_scope_keys: ["yardi.properties"],
      blocking_semantic_keys: ["property.address.postal-code"],
      comparisons: [
        {
          semantic_field_key: "property.name",
          comparator: "name_similarity",
          weight: 1,
          required: true,
        },
      ],
      conflicting_identifier_keys: ["property.identifier.yardi-code"],
      threshold: 0.9,
      action: "review_only",
    } as const;

    expect(IdentityMatchRuleSchema.parse(fuzzyRule).action).toBe("review_only");
    expect(IdentityMatchRuleSchema.safeParse({ ...fuzzyRule, action: "auto_link" }).success).toBe(
      false,
    );
  });

  it("uses an unambiguous source identifier tuple and rejects empty effective periods", () => {
    const first = sourceIdentifierKey({
      source_key: "yardi",
      scope_key: "yardi.properties",
      source_object_type: "property",
      native_object_id: "a|b",
    });
    const second = sourceIdentifierKey({
      source_key: "yardi",
      scope_key: "yardi.properties",
      source_object_type: "property",
      native_object_id: "a",
    });

    expect(first).not.toBe(second);
    expect(
      IdentityEffectivePeriodSchema.safeParse({
        effective_from: "2026-08-01",
        effective_to: "2026-08-01",
      }).success,
    ).toBe(false);
  });

  it("requires manual crosswalks to receive separated high-risk review", () => {
    const result = IdentityCrosswalkSchema.safeParse({
      crosswalk_id: IDS.crosswalkA,
      source_identifier: {
        source_key: "monday",
        scope_key: "monday.properties",
        source_object_type: "item",
        native_object_id: "item-100",
      },
      canonical_entity: entity(IDS.canonicalA),
      effective_period: { effective_from: "2026-01-01", effective_to: null },
      match_method: "manual",
      match_rule_key: null,
      confidence: 0.8,
      evidence_revision_ids: [IDS.evidence],
      security_labels: ["internal"],
      supersedes_crosswalk_id: null,
      decision: "approved",
      review: stewardReview(),
      recorded_at: "2026-08-01T15:00:00Z",
      recorded_by: "identity-service",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        "high-risk identity decisions require separated data steward and source owner approvals",
      );
    }
  });

  it("validates reviewed merges without reusing a retired canonical ID", () => {
    const merge = IdentityMergeSchema.parse({
      ...operationBase,
      operation_kind: "merge",
      surviving_entity: entity(IDS.canonicalA),
      retired_entities: [entity(IDS.canonicalB)],
    });

    expect(merge.retired_entities).toHaveLength(1);

    const result = IdentityMergeSchema.safeParse({
      ...merge,
      retired_entities: [entity(IDS.canonicalA)],
    });
    expect(result.success).toBe(false);
  });

  it("requires split allocations to exactly partition the approved source snapshot", () => {
    const validSplit = {
      ...operationBase,
      operation_kind: "split",
      retired_entity: entity(IDS.canonicalA),
      source_crosswalk_snapshot_ids: [IDS.crosswalkA, IDS.crosswalkB],
      allocations: [
        {
          successor_entity: entity(IDS.canonicalB),
          source_crosswalk_ids: [IDS.crosswalkA],
        },
        {
          successor_entity: entity(IDS.canonicalC),
          source_crosswalk_ids: [IDS.crosswalkB],
        },
      ],
    } as const;

    expect(IdentitySplitSchema.parse(validSplit).allocations).toHaveLength(2);
    expect(
      IdentitySplitSchema.safeParse({
        ...validSplit,
        affected_crosswalk_ids: [IDS.crosswalkA, IDS.crosswalkC],
      }).success,
    ).toBe(false);

    const result = IdentitySplitSchema.safeParse({
      ...validSplit,
      allocations: [
        validSplit.allocations[0],
        {
          ...validSplit.allocations[1],
          source_crosswalk_ids: [IDS.crosswalkA],
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining([
          "a source crosswalk may be allocated to only one split successor",
          "split allocations must exactly partition the source crosswalk snapshot",
        ]),
      );
    }
  });

  it("models reversals as reviewed append-only crosswalk replacements", () => {
    const reversal = IdentityReversalSchema.parse({
      ...operationBase,
      operation_kind: "reversal",
      reverses_operation_id: IDS.priorOperation,
      reverses_operation_kind: "split",
      restored_entities: [entity(IDS.canonicalA)],
      retired_entities: [entity(IDS.canonicalB), entity(IDS.canonicalC)],
      crosswalk_replacements: [
        {
          supersedes_crosswalk_id: IDS.crosswalkA,
          replacement_crosswalk_id: IDS.replacementA,
        },
        {
          supersedes_crosswalk_id: IDS.crosswalkB,
          replacement_crosswalk_id: IDS.replacementB,
        },
      ],
    });

    expect(reversal.crosswalk_replacements).toHaveLength(2);
    expect(reversal.reverses_operation_id).not.toBe(reversal.operation_id);
  });
});

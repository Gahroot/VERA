import { describe, expect, it } from "vitest";
import {
  AnalysisInvalidationEventSchema,
  AnalysisPromotionSchema,
  evaluateAnalysisReuse,
  StoredAnalysisArtifactSchema,
} from "./analysis-artifact.js";

const ARTIFACT_ID = "11111111-1111-5111-8111-111111111111";
const QUERY_ID = "22222222-2222-5222-8222-222222222222";
const AUDIT_ID = "33333333-3333-5333-8333-333333333333";
const STORAGE_AUDIT_ID = "44444444-4444-5444-8444-444444444444";
const EVIDENCE_ID = "55555555-5555-5555-8555-555555555555";
const REVISION_ID = "66666666-6666-5666-8666-666666666666";
const EVENT_ID = "77777777-7777-5777-8777-777777777777";
const PROMOTION_ID = "88888888-8888-5888-8888-888888888888";
const PROMOTED_ID = "99999999-9999-5999-8999-999999999999";
const PLAN_HASH = "a".repeat(64);
const RESULT_HASH = "b".repeat(64);
const ARTIFACT_HASH = "c".repeat(64);
const CATALOG_HASH = "d".repeat(64);
const POLICY_HASH = "e".repeat(64);
const ENTITLEMENT_HASH = "f".repeat(64);
const SUBJECT_HASH = "1".repeat(64);
const CANDIDATE_HASH = "2".repeat(64);
const EVIDENCE_HASH = "3".repeat(64);
const EXECUTOR_HASH = "4".repeat(64);
const VALID_AT = "2026-08-01T00:00:00Z";
const KNOWN_AT = "2026-08-02T00:00:00Z";
const STORED_AT = "2026-08-03T12:00:00Z";
const EXPIRES_AT = "2026-08-04T12:00:00Z";

const normalizedPlan = {
  schema_version: "1.0",
  query_key: "portfolio.total_balance",
  parameters: [],
  nodes: [
    {
      kind: "scan",
      node_id: "loans",
      entity_type: "loan",
      fields: [
        {
          output_key: "balance",
          value_type: "decimal",
          field_ref: { key: "loan.balance", version: "1.0" },
        },
      ],
    },
  ],
  root_node_id: "loans",
} as const;

function queryResult(status: "complete" | "partial" = "complete") {
  return {
    schema_version: "1.0",
    query_id: QUERY_ID,
    requested_at: "2026-08-03T11:59:00Z",
    valid_at: VALID_AT,
    known_at: KNOWN_AT,
    status,
    normalized_plan: normalizedPlan,
    normalized_plan_hash: PLAN_HASH,
    result: {
      kind: "scalar",
      field: {
        output_key: "balance",
        label: "Total balance",
        value_type: "decimal",
        unit: "dollars",
        currency: "USD",
      },
      cell: {
        value: { kind: "decimal", value: "1250000.00", unit: "dollars", currency: "USD" },
        citation_evidence_ids: [EVIDENCE_ID],
      },
    },
    citations: [
      {
        evidence_id: EVIDENCE_ID,
        revision_id: REVISION_ID,
        evidence_sha256: EVIDENCE_HASH,
        locator: { kind: "json_pointer", pointer: "/balance" },
        quote: "1250000.00",
      },
    ],
    coverage: [],
    warnings:
      status === "partial" ? [{ code: "partial", message: "Partial", output_keys: [] }] : [],
    assumptions: [],
    pagination: null,
    result_hash: RESULT_HASH,
    audit_event_ids: [AUDIT_ID],
  } as const;
}

function storedArtifact(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "1.0",
    artifact_id: ARTIFACT_ID,
    stored_at: STORED_AT,
    artifact_content_sha256: ARTIFACT_HASH,
    result: queryResult(),
    reuse_coordinates: {
      normalized_plan_hash: PLAN_HASH,
      valid_at: VALID_AT,
      known_at: KNOWN_AT,
      catalog_snapshot_hash: CATALOG_HASH,
      policy_snapshot_hash: POLICY_HASH,
      executor_version: "2026.8.3",
    },
    entitlement_partition: {
      tenant_key: "vera",
      sharing_scope: "actor",
      entitlement_fingerprint: ENTITLEMENT_HASH,
      actor_subject_hash: SUBJECT_HASH,
      authorization_policy_version: "1.0",
    },
    provenance: {
      query_id: QUERY_ID,
      normalized_plan_hash: PLAN_HASH,
      result_hash: RESULT_HASH,
      evidence: [
        {
          evidence_id: EVIDENCE_ID,
          revision_id: REVISION_ID,
          evidence_sha256: EVIDENCE_HASH,
        },
      ],
      coverage: [],
      dependencies: [
        {
          kind: "executor",
          dependency_key: "query-service",
          version: "2026.8.3",
          content_sha256: EXECUTOR_HASH,
        },
      ],
      audit_event_ids: [AUDIT_ID],
    },
    reuse_policy: {
      mode: "exact_context",
      expires_at: EXPIRES_AT,
      delete_after: "2026-08-10T12:00:00Z",
      retention_class: "analysis.transient",
    },
    invalidation: null,
    storage_audit_event_id: STORAGE_AUDIT_ID,
    ...overrides,
  };
}

function reuseRequest(overrides: Record<string, unknown> = {}) {
  const artifact = storedArtifact();
  return {
    evaluated_at: "2026-08-03T18:00:00Z",
    coordinates: artifact.reuse_coordinates,
    entitlement_partition: artifact.entitlement_partition,
    ...overrides,
  };
}

function promotion(status: "pending" | "approved" | "rejected" = "approved") {
  const approvals =
    status === "approved"
      ? [
          {
            reviewer_subject: "data-steward@example.test",
            reviewer_role: "data_steward",
            reviewed_at: "2026-08-03T14:00:00Z",
            comment: "Evidence and dependencies reviewed.",
            audit_event_id: AUDIT_ID,
          },
          {
            reviewer_subject: "domain-owner@example.test",
            reviewer_role: "domain_owner",
            reviewed_at: "2026-08-03T15:00:00Z",
            comment: null,
            audit_event_id: STORAGE_AUDIT_ID,
          },
        ]
      : [];

  return {
    schema_version: "1.0",
    promotion_id: PROMOTION_ID,
    source_artifact_id: ARTIFACT_ID,
    source_artifact_content_sha256: ARTIFACT_HASH,
    source_result_hash: RESULT_HASH,
    target: {
      kind: "registered_analysis_candidate",
      target_key: "portfolio.total_balance",
      candidate_schema_version: "1.0",
      candidate_content_sha256: CANDIDATE_HASH,
    },
    rationale: "The reviewed query should become a registered deterministic analysis.",
    review: {
      status,
      requested_by: "analyst@example.test",
      requested_at: "2026-08-03T13:00:00Z",
      required_approvals: 2,
      required_reviewer_roles: ["data_steward", "domain_owner"],
      separation_of_duties: true,
      approvals,
      rejection_reason: status === "rejected" ? "The candidate is not stable." : null,
    },
    promoted_record:
      status === "approved"
        ? {
            record_id: PROMOTED_ID,
            version: "1.0",
            content_sha256: CANDIDATE_HASH,
            published_at: "2026-08-03T15:01:00Z",
            audit_event_id: EVENT_ID,
          }
        : null,
  };
}

describe("stored analysis artifact contracts", () => {
  it("stores a complete query result with exact coordinates, entitlement isolation, and provenance", () => {
    const parsed = StoredAnalysisArtifactSchema.parse(storedArtifact());

    expect(parsed.provenance.query_id).toBe(parsed.result.query_id);
    expect(parsed.provenance.evidence[0]?.revision_id).toBe(REVISION_ID);
    expect(parsed.entitlement_partition.sharing_scope).toBe("actor");
  });

  it("reuses only an unexpired, non-invalidated exact-context artifact", () => {
    expect(evaluateAnalysisReuse(storedArtifact(), reuseRequest())).toEqual({
      outcome: "reused",
      evaluated_at: "2026-08-03T18:00:00Z",
      artifact_id: ARTIFACT_ID,
      artifact_content_sha256: ARTIFACT_HASH,
      query_id: QUERY_ID,
      result_hash: RESULT_HASH,
    });

    const changedCoordinates = {
      ...storedArtifact().reuse_coordinates,
      catalog_snapshot_hash: "0".repeat(64),
    };
    expect(
      evaluateAnalysisReuse(storedArtifact(), reuseRequest({ coordinates: changedCoordinates })),
    ).toMatchObject({ outcome: "miss", reason: "coordinates_changed" });
  });

  it("returns a generic miss across entitlement partitions", () => {
    const foreignPartition = {
      ...storedArtifact().entitlement_partition,
      entitlement_fingerprint: "0".repeat(64),
    };

    expect(
      evaluateAnalysisReuse(
        storedArtifact({
          invalidation: {
            event_id: EVENT_ID,
            invalidated_at: "2026-08-03T13:00:00Z",
            reason: "entitlement_changed",
            audit_event_id: STORAGE_AUDIT_ID,
          },
        }),
        reuseRequest({ entitlement_partition: foreignPartition }),
      ),
    ).toEqual({
      outcome: "miss",
      evaluated_at: "2026-08-03T18:00:00Z",
      reason: "not_reusable",
    });
  });

  it("rejects stale provenance, non-complete reuse, and invalid actor partitions", () => {
    const artifact = storedArtifact();
    expect(
      StoredAnalysisArtifactSchema.safeParse({
        ...artifact,
        provenance: { ...artifact.provenance, result_hash: "0".repeat(64) },
      }).success,
    ).toBe(false);

    expect(
      StoredAnalysisArtifactSchema.safeParse({ ...artifact, result: queryResult("partial") })
        .success,
    ).toBe(false);

    expect(
      StoredAnalysisArtifactSchema.safeParse({
        ...artifact,
        entitlement_partition: { ...artifact.entitlement_partition, actor_subject_hash: null },
      }).success,
    ).toBe(false);
  });

  it("expires and invalidates artifacts independently", () => {
    expect(
      evaluateAnalysisReuse(
        storedArtifact(),
        reuseRequest({ evaluated_at: "2026-08-04T12:00:00Z" }),
      ),
    ).toMatchObject({ outcome: "miss", reason: "expired" });

    expect(
      evaluateAnalysisReuse(
        storedArtifact({
          invalidation: {
            event_id: EVENT_ID,
            invalidated_at: "2026-08-03T13:00:00Z",
            reason: "source_revision_changed",
            audit_event_id: STORAGE_AUDIT_ID,
          },
        }),
        reuseRequest(),
      ),
    ).toMatchObject({ outcome: "miss", reason: "invalidated" });
  });
});

describe("analysis invalidation contracts", () => {
  it("records changed dependency hashes and all affected artifacts", () => {
    const event = {
      schema_version: "1.0",
      event_id: EVENT_ID,
      invalidated_at: "2026-08-03T13:00:00Z",
      reason: "executor_withdrawn",
      dependency: {
        kind: "executor",
        dependency_key: "query-service",
        version: "2026.8.3",
        content_sha256: EXECUTOR_HASH,
      },
      previous_content_sha256: EXECUTOR_HASH,
      current_content_sha256: "5".repeat(64),
      affected_artifact_ids: [ARTIFACT_ID],
      recorded_by: "analysis-invalidator",
      audit_event_id: AUDIT_ID,
    };

    expect(AnalysisInvalidationEventSchema.parse(event).affected_artifact_ids).toEqual([
      ARTIFACT_ID,
    ]);
    expect(
      AnalysisInvalidationEventSchema.safeParse({
        ...event,
        current_content_sha256: EXECUTOR_HASH,
      }).success,
    ).toBe(false);
  });
});

describe("analysis promotion contracts", () => {
  it("requires reviewed candidate bytes before publishing a promoted record", () => {
    expect(AnalysisPromotionSchema.parse(promotion()).promoted_record?.record_id).toBe(PROMOTED_ID);

    const mismatched = promotion();
    if (mismatched.promoted_record !== null) {
      mismatched.promoted_record.content_sha256 = "0".repeat(64);
    }
    expect(AnalysisPromotionSchema.safeParse(mismatched).success).toBe(false);
  });

  it("prevents self-approval, incomplete approval, and publication while pending", () => {
    const selfApproved = promotion();
    const firstApproval = selfApproved.review.approvals[0];
    expect(firstApproval).toBeDefined();
    if (firstApproval !== undefined) {
      firstApproval.reviewer_subject = selfApproved.review.requested_by;
    }
    expect(AnalysisPromotionSchema.safeParse(selfApproved).success).toBe(false);

    const insufficient = promotion();
    insufficient.review.approvals.pop();
    expect(AnalysisPromotionSchema.safeParse(insufficient).success).toBe(false);

    expect(
      AnalysisPromotionSchema.safeParse({
        ...promotion("pending"),
        promoted_record: promotion().promoted_record,
      }).success,
    ).toBe(false);
    expect(AnalysisPromotionSchema.safeParse(promotion("rejected")).success).toBe(true);
  });
});

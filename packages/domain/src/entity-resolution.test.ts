import { describe, expect, it } from "vitest";
import {
  createEntityMatchCandidateKey,
  EntityCorrectionSchema,
  type EntityMatchCandidate,
  EntityMatchCandidateSchema,
  EntityMergeReversalSchema,
  EntityReviewerDecisionSchema,
} from "./entity-resolution.js";

const LEFT = {
  canonical_id: "10000000-0000-4000-8000-000000000001",
  entity_type: "property" as const,
};
const RIGHT = {
  canonical_id: "10000000-0000-4000-8000-000000000002",
  entity_type: "property" as const,
};
const EVIDENCE_ID = "20000000-0000-4000-8000-000000000001";
const REVIEWER_ID = "30000000-0000-4000-8000-000000000001";

function approvedReview() {
  return {
    status: "approved" as const,
    requested_by: "matcher-service",
    requested_at: "2026-08-01T00:00:00.000Z",
    required_approvals: 1,
    required_reviewer_roles: ["data_steward" as const],
    separation_of_duties: true,
    approvals: [
      {
        reviewer_subject: "steward@example.test",
        reviewer_role: "data_steward" as const,
        reviewed_at: "2026-08-02T00:00:00.000Z",
        comment: "Strong identifier and address evidence agree.",
      },
    ],
    rejection_reason: null,
  };
}

function candidate(overrides: Partial<EntityMatchCandidate> = {}): EntityMatchCandidate {
  return {
    candidate_id: "40000000-0000-4000-8000-000000000001",
    candidate_key: createEntityMatchCandidateKey(LEFT, RIGHT),
    left_entity: LEFT,
    right_entity: RIGHT,
    generation_method: "probabilistic_model",
    generator_key: "splink.property-v1",
    generator_version: "1.0.0",
    features: { normalized_name_similarity: 0.98, postal_code_exact: true },
    score: 0.97,
    proposed_action: "merge",
    decision: "approved",
    review: approvedReview(),
    evidence_revision_ids: [EVIDENCE_ID],
    security_labels: ["restricted.identity"],
    supersedes_candidate_id: null,
    recorded_at: "2026-08-02T00:01:00.000Z",
    recorded_by: "matcher-service",
    ...overrides,
  };
}

describe("entity resolution contracts", () => {
  it("uses one stable key for either ordering of a match pair", () => {
    expect(createEntityMatchCandidateKey(LEFT, RIGHT)).toBe(
      createEntityMatchCandidateKey(RIGHT, LEFT),
    );
    expect(EntityMatchCandidateSchema.parse(candidate())).toEqual(candidate());
  });

  it("requires probabilistic candidates to retain their score", () => {
    expect(() => EntityMatchCandidateSchema.parse(candidate({ score: null }))).toThrow(
      /require a score/u,
    );
  });

  it("keeps reviewer outcomes aligned with workflow status", () => {
    expect(() =>
      EntityReviewerDecisionSchema.parse({
        reviewer_decision_id: REVIEWER_ID,
        subject_kind: "match_candidate",
        subject_id: candidate().candidate_id,
        outcome: "approved",
        before_status: "pending",
        after_status: "pending",
        reviewer_subject: "steward@example.test",
        reviewer_role: "data_steward",
        reason: "Evidence supports the candidate.",
        evidence_seen_revision_ids: [EVIDENCE_ID],
        security_labels: ["restricted.identity"],
        decided_at: "2026-08-02T00:00:00.000Z",
        expires_at: null,
        supersedes_decision_id: null,
      }),
    ).toThrow(/after-status/u);
  });

  it("requires corrections to append a distinct replacement record", () => {
    expect(() =>
      EntityCorrectionSchema.parse({
        correction_id: "50000000-0000-4000-8000-000000000001",
        subject_kind: "match_candidate",
        supersedes_record_id: candidate().candidate_id,
        replacement_record_id: candidate().candidate_id,
        effective_date: "2026-08-02",
        reason: "The original candidate used an obsolete address.",
        evidence_revision_ids: [EVIDENCE_ID],
        security_labels: ["restricted.identity"],
        decision: "approved",
        review: approvedReview(),
        recorded_at: "2026-08-02T00:01:00.000Z",
        recorded_by: "steward@example.test",
      }),
    ).toThrow(/new replacement/u);
  });

  it("does not accept split reversals as merge reversals", () => {
    expect(() =>
      EntityMergeReversalSchema.parse({
        operation_id: "60000000-0000-4000-8000-000000000001",
        operation_kind: "reversal",
        reverses_operation_id: "60000000-0000-4000-8000-000000000002",
        reverses_operation_kind: "split",
        restored_entities: [LEFT],
        retired_entities: [RIGHT, { ...RIGHT, canonical_id: REVIEWER_ID }],
        crosswalk_replacements: [
          {
            supersedes_crosswalk_id: "70000000-0000-4000-8000-000000000001",
            replacement_crosswalk_id: "70000000-0000-4000-8000-000000000002",
          },
        ],
        effective_date: "2026-08-02",
        reason: "The prior split was incorrect.",
        evidence_revision_ids: [EVIDENCE_ID],
        affected_crosswalk_ids: ["70000000-0000-4000-8000-000000000001"],
        security_labels: ["restricted.identity"],
        decision: "approved",
        review: {
          ...approvedReview(),
          required_approvals: 2,
          required_reviewer_roles: ["data_steward", "source_owner"],
          approvals: [
            approvedReview().approvals[0],
            {
              reviewer_subject: "owner@example.test",
              reviewer_role: "source_owner",
              reviewed_at: "2026-08-02T00:00:00.000Z",
              comment: null,
            },
          ],
        },
        recorded_at: "2026-08-02T00:01:00.000Z",
        recorded_by: "steward@example.test",
      }),
    ).toThrow(/merge operation/u);
  });
});

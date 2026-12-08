import { APPROVED_LINK_SURVIVOR_FEATURE, REFERENCE_FEATURE_PREFIX } from "@vera/contracts";
import { describe, expect, it } from "vitest";
import {
  approvedLinkForDecision,
  approvedLinkReversal,
  EntityApprovedLinkSchema,
} from "./approved-entity-links.js";
import { createReferralMatchCandidate } from "./entity-match-candidate-generation.js";
import { EntityReviewerDecisionSchema } from "./entity-resolution.js";

const LOWER = "10000000-0000-4000-8000-000000000001";
const HIGHER = "10000000-0000-4000-8000-000000000002";
const RECORDED_AT = "2026-08-03T12:00:00.000Z";

const record = (canonicalId: string, revision: string) => ({
  entity: { canonical_id: canonicalId, entity_type: "property" as const },
  features: {},
  evidence_revision_ids: [`20000000-0000-4000-8000-00000000000${revision}`],
  security_labels: ["confidential"],
});

function referral(retired: string, surviving: string) {
  return createReferralMatchCandidate({
    retired: record(retired, "1"),
    surviving: record(surviving, "2"),
    generator_key: "property.name-referral",
    generator_version: "1.0.0",
    matched_features: { "postal-code": "00000" },
    reference_features: { retired: { name: "Ledger" }, surviving: { name: "Board" } },
    recorded_at: RECORDED_AT,
    recorded_by: "system:referral",
  });
}

function decisionOn(
  candidateId: string,
  outcome: "approved" | "rejected" | "needs_more_evidence",
  suffix = "1",
) {
  return EntityReviewerDecisionSchema.parse({
    reviewer_decision_id: `30000000-0000-4000-8000-00000000000${suffix}`,
    subject_kind: "match_candidate",
    subject_id: candidateId,
    outcome,
    before_status: "pending",
    after_status: outcome === "needs_more_evidence" ? "pending" : outcome,
    reviewer_subject: "steward@example.test",
    reviewer_role: "data_steward",
    reason: "Compared names and addresses",
    evidence_seen_revision_ids: ["20000000-0000-4000-8000-000000000001"],
    security_labels: ["confidential"],
    decided_at: "2026-08-04T12:00:00.000Z",
    expires_at: null,
    supersedes_decision_id: null,
  });
}

describe("referral candidates", () => {
  it.each([
    [LOWER, HIGHER, "left", "right"],
    [HIGHER, LOWER, "right", "left"],
  ])(
    "keeps reference values on the retired record's side (%s onto %s)",
    (retired, surviving, retiredSide, survivingSide) => {
      const candidate = referral(retired, surviving);
      expect(candidate.proposed_action).toBe("merge");
      expect(candidate.decision).toBe("proposed");
      expect(candidate.generation_method).toBe("governed_rule");
      expect(candidate.features[APPROVED_LINK_SURVIVOR_FEATURE]).toBe(surviving);
      expect(candidate.features[`${REFERENCE_FEATURE_PREFIX}name.${retiredSide}`]).toBe("Ledger");
      expect(candidate.features[`${REFERENCE_FEATURE_PREFIX}name.${survivingSide}`]).toBe("Board");
    },
  );
});

describe("approved links", () => {
  it("links the retired record onto the survivor only when a steward approves", () => {
    const candidate = referral(HIGHER, LOWER);
    const link = approvedLinkForDecision(candidate, decisionOn(candidate.candidate_id, "approved"));
    expect(link).toMatchObject({
      link_state: "linked",
      retired_entity_id: HIGHER,
      surviving_entity_id: LOWER,
      candidate_id: candidate.candidate_id,
      reverses_link_id: null,
      recorded_by: "steward@example.test",
      recorded_at: "2026-08-04T12:00:00.000Z",
    });
    for (const outcome of ["rejected", "needs_more_evidence"] as const) {
      expect(
        approvedLinkForDecision(candidate, decisionOn(candidate.candidate_id, outcome)),
      ).toBeNull();
    }
  });

  it("links nothing for a decision about another candidate or a proposal without a survivor", () => {
    const candidate = referral(HIGHER, LOWER);
    const other = referral(LOWER, HIGHER);
    expect(
      approvedLinkForDecision(candidate, decisionOn(other.candidate_id, "approved")),
    ).toBeNull();
    const { [APPROVED_LINK_SURVIVOR_FEATURE]: _survivor, ...features } = candidate.features;
    expect(
      approvedLinkForDecision(
        { ...candidate, features },
        decisionOn(candidate.candidate_id, "approved"),
      ),
    ).toBeNull();
  });

  it("reverses a link under a later decision, naming the link it undoes", () => {
    const candidate = referral(HIGHER, LOWER);
    const link = approvedLinkForDecision(candidate, decisionOn(candidate.candidate_id, "approved"));
    expect(link).not.toBeNull();
    if (link === null) return;
    const reversal = approvedLinkReversal(link, {
      ...decisionOn(candidate.candidate_id, "rejected", "2"),
      decided_at: "2026-08-05T12:00:00.000Z",
    });
    expect(reversal).toMatchObject({
      link_state: "reversed",
      reverses_link_id: link.link_id,
      retired_entity_id: HIGHER,
      surviving_entity_id: LOWER,
      recorded_at: "2026-08-05T12:00:00.000Z",
    });
    expect(reversal.link_id).not.toBe(link.link_id);
  });

  it("rejects a link onto itself and a reversal that names no link", () => {
    const base = {
      link_id: "40000000-0000-4000-8000-000000000001",
      link_state: "linked",
      retired_entity_id: LOWER,
      surviving_entity_id: LOWER,
      candidate_id: "40000000-0000-4000-8000-000000000002",
      reviewer_decision_id: "40000000-0000-4000-8000-000000000003",
      reverses_link_id: null,
      reason: "x",
      security_labels: [],
      recorded_at: RECORDED_AT,
      recorded_by: "steward",
    };
    expect(EntityApprovedLinkSchema.safeParse(base).success).toBe(false);
    expect(
      EntityApprovedLinkSchema.safeParse({
        ...base,
        surviving_entity_id: HIGHER,
        link_state: "reversed",
      }).success,
    ).toBe(false);
  });
});

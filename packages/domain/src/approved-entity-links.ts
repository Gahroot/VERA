import {
  APPROVED_LINK_SURVIVOR_FEATURE,
  InstantSchema,
  SecurityLabelsSchema,
  UuidSchema,
} from "@vera/contracts";
import { z } from "zod";
import type { EntityMatchCandidate, EntityReviewerDecision } from "./entity-resolution.js";
import { canonicalSha256, deterministicUuid } from "./semantic-key.js";

/**
 * A steward-approved identity link between two canonical records that share no source code. Reads
 * resolve `retired_entity_id` onto `surviving_entity_id` for one hop, from `recorded_at` on. A
 * reversal is a new record naming the link it undoes, so every earlier `known_at` reads unchanged.
 */
export const EntityApprovedLinkSchema = z
  .object({
    link_id: UuidSchema,
    link_state: z.enum(["linked", "reversed"]),
    retired_entity_id: UuidSchema,
    surviving_entity_id: UuidSchema,
    candidate_id: UuidSchema,
    reviewer_decision_id: UuidSchema,
    reverses_link_id: UuidSchema.nullable(),
    reason: z.string().trim().min(1).max(2_000),
    security_labels: SecurityLabelsSchema,
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict()
  .superRefine((link, context) => {
    if (link.retired_entity_id === link.surviving_entity_id) {
      context.addIssue({
        code: "custom",
        message: "a link joins two different records",
        path: ["surviving_entity_id"],
      });
    }
    if ((link.link_state === "reversed") !== (link.reverses_link_id !== null)) {
      context.addIssue({
        code: "custom",
        message: "only a reversal names the link it undoes",
        path: ["reverses_link_id"],
      });
    }
  });

export type EntityApprovedLink = z.infer<typeof EntityApprovedLinkSchema>;

/**
 * The link a steward's decision on a candidate publishes: only an approval of a merge proposal
 * that names its surviving record links anything. Every other decision links nothing.
 */
export function approvedLinkForDecision(
  candidate: EntityMatchCandidate,
  decision: EntityReviewerDecision,
): EntityApprovedLink | null {
  if (
    decision.outcome !== "approved" ||
    decision.subject_kind !== "match_candidate" ||
    decision.subject_id !== candidate.candidate_id ||
    candidate.proposed_action !== "merge"
  ) {
    return null;
  }
  const survivor = candidate.features[APPROVED_LINK_SURVIVOR_FEATURE];
  const sides = [candidate.left_entity.canonical_id, candidate.right_entity.canonical_id];
  if (typeof survivor !== "string" || !sides.includes(survivor)) return null;
  const retired = sides.find((id) => id !== survivor);
  if (retired === undefined) return null;
  return EntityApprovedLinkSchema.parse({
    link_id: deterministicUuid(`entity-approved-link:${decision.reviewer_decision_id}`),
    link_state: "linked",
    retired_entity_id: retired,
    surviving_entity_id: survivor,
    candidate_id: candidate.candidate_id,
    reviewer_decision_id: decision.reviewer_decision_id,
    reverses_link_id: null,
    reason: decision.reason,
    security_labels: [
      ...new Set([...candidate.security_labels, ...decision.security_labels]),
    ].sort(),
    recorded_at: decision.decided_at,
    recorded_by: decision.reviewer_subject,
  });
}

/** A reversal of `link`, recorded under a later decision by the same steward on its candidate. */
export function approvedLinkReversal(
  link: EntityApprovedLink,
  decision: EntityReviewerDecision,
): EntityApprovedLink {
  return EntityApprovedLinkSchema.parse({
    ...link,
    link_id: deterministicUuid(
      `entity-approved-link-reversal:${link.link_id}:${decision.reviewer_decision_id}`,
    ),
    link_state: "reversed",
    reviewer_decision_id: decision.reviewer_decision_id,
    reverses_link_id: link.link_id,
    reason: decision.reason,
    security_labels: [...new Set([...link.security_labels, ...decision.security_labels])].sort(),
    recorded_at: decision.decided_at,
    recorded_by: decision.reviewer_subject,
  });
}

/** Idempotency key for publishing a link record: the same link publishes once. */
export function approvedLinkIdempotencyKey(link: EntityApprovedLink): string {
  return canonicalSha256({ link_id: link.link_id });
}

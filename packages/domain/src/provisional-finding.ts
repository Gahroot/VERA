import type { FactAssertion, ProvisionalFindingVersion } from "@vera/contracts";
import { canonicalSha256 } from "./semantic-key.js";

/** Workflow-managed fields are excluded so an approved ledger assertion can match its reviewed finding. */
export function provisionalFindingCandidatePayload(
  assertion: FactAssertion,
): Omit<FactAssertion, "recorded_at" | "review_state"> {
  const { recorded_at: _recordedAt, review_state: _reviewState, ...candidate } = assertion;
  return candidate;
}

export function provisionalFindingCandidateSha256(assertion: FactAssertion): string {
  return canonicalSha256(provisionalFindingCandidatePayload(assertion));
}

export function provisionalFindingVersionSha256(
  finding: Omit<ProvisionalFindingVersion, "content_sha256">,
): string {
  return canonicalSha256(finding);
}

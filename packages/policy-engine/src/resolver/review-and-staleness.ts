import type { AuthorityPolicy, FactAssertion, ResolutionIssueCode } from "@vera/contracts";
import { ageSeconds } from "@vera/domain";

export type SourceRule = AuthorityPolicy["source_rules"][number];

export function reviewStateRank(review: FactAssertion["review_state"]): number {
  if (review === "approved") return 2;
  if (review === "verified") return 1;
  if (review === "unreviewed") return 0;
  return -1;
}

export function isReviewGateSatisfied(
  actual: FactAssertion["review_state"],
  required: SourceRule["review_required"],
): boolean {
  if (actual === "rejected") return false;
  if (required === "none") return true;
  if (required === "verified") return reviewStateRank(actual) >= 1;
  return reviewStateRank(actual) >= 2;
}

export function evaluateReviewAndStaleness(
  assertion: FactAssertion,
  rule: SourceRule,
  validAt: string,
): ResolutionIssueCode[] {
  const issues: ResolutionIssueCode[] = [];
  if (!isReviewGateSatisfied(assertion.review_state, rule.review_required)) {
    issues.push("REVIEW_REQUIRED");
  }
  if (
    rule.max_age_seconds !== null &&
    ageSeconds(assertion.observed_at, validAt) > rule.max_age_seconds
  ) {
    issues.push("STALE_ASSERTION");
  }
  return issues;
}

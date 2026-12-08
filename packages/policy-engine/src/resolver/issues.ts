import type { ResolutionIssueCode } from "@vera/contracts";

const ISSUE_ORDER: readonly ResolutionIssueCode[] = [
  "REQUIRED_COVERAGE_DENIED",
  "REQUIRED_COVERAGE_MISSING",
  "REQUIRED_COVERAGE_PARTIAL",
  "REQUIRED_COVERAGE_STALE",
  "VALUE_CONFLICT",
  "DEPENDENT_CARRIER",
  "POLICY_NOT_EFFECTIVE",
  "NO_APPROVED_AUTHORITY",
  "REVIEW_REQUIRED",
  "STALE_ASSERTION",
  "SEMANTIC_MISMATCH",
  "NOT_EFFECTIVE_AT_VALID_TIME",
  "NOT_KNOWN_AT_KNOWLEDGE_TIME",
  "SELECTED_ASSERTION_UNAUTHORIZED",
  "REQUIRED_EVIDENCE_UNAUTHORIZED",
];

export function orderResolutionIssues(
  issues: readonly ResolutionIssueCode[],
): ResolutionIssueCode[] {
  return [...new Set(issues)].sort(
    (left, right) => ISSUE_ORDER.indexOf(left) - ISSUE_ORDER.indexOf(right),
  );
}

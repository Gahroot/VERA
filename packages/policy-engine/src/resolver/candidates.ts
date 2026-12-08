import type { AuthorityPolicy, FactAssertion, ResolutionIssueCode } from "@vera/contracts";
import { isEffectiveAt, isKnownAt, parseInstant } from "@vera/domain";
import { orderResolutionIssues } from "./issues.js";
import {
  evaluateReviewAndStaleness,
  isReviewGateSatisfied,
  reviewStateRank,
  type SourceRule,
} from "./review-and-staleness.js";
import { semanticFamilyKey } from "./semantic-family.js";

export interface Candidate {
  readonly assertion: FactAssertion;
  readonly rule: SourceRule | undefined;
  readonly blockingReasons: readonly ResolutionIssueCode[];
  readonly advisoryReasons?: readonly ResolutionIssueCode[];
}

export function evaluateCandidates(input: {
  assertions: readonly FactAssertion[];
  policy: AuthorityPolicy;
  semanticFamily: string | undefined;
  validAt: string;
  knownAt: string;
}): Candidate[] {
  const rules = new Map(input.policy.source_rules.map((rule) => [rule.source_key, rule]));

  return input.assertions.map((assertion) => {
    const rule = rules.get(assertion.source_key);
    const blockingReasons: ResolutionIssueCode[] = [];
    const advisoryReasons: ResolutionIssueCode[] = [];

    if (
      assertion.context.predicate_key !== input.policy.predicate_key ||
      semanticFamilyKey(assertion) !== input.semanticFamily
    ) {
      blockingReasons.push("SEMANTIC_MISMATCH");
    }
    if (!isKnownAt(assertion.recorded_at, input.knownAt)) {
      blockingReasons.push("NOT_KNOWN_AT_KNOWLEDGE_TIME");
    }
    if (!isEffectiveAt(assertion.context.effective_interval, input.validAt)) {
      blockingReasons.push("NOT_EFFECTIVE_AT_VALID_TIME");
    }
    if (rule === undefined) {
      blockingReasons.push("NO_APPROVED_AUTHORITY");
    } else {
      const reviewAndStaleness = evaluateReviewAndStaleness(assertion, rule, input.validAt);
      for (const issue of reviewAndStaleness) {
        if (
          issue === "REVIEW_REQUIRED" &&
          input.policy.allow_provisional &&
          assertion.review_state !== "rejected" &&
          !isReviewGateSatisfied(assertion.review_state, rule.review_required)
        ) {
          advisoryReasons.push(issue);
        } else {
          blockingReasons.push(issue);
        }
      }
    }

    return {
      assertion,
      rule,
      blockingReasons: orderResolutionIssues(blockingReasons),
      advisoryReasons: orderResolutionIssues(advisoryReasons),
    };
  });
}

function compareCandidateOrder(left: Candidate, right: Candidate): number {
  const byRank =
    (left.rule?.rank ?? Number.MAX_SAFE_INTEGER) - (right.rule?.rank ?? Number.MAX_SAFE_INTEGER);
  if (byRank !== 0) return byRank;

  const byAmendment = right.assertion.amendment_priority - left.assertion.amendment_priority;
  if (byAmendment !== 0) return byAmendment;

  const byReview =
    reviewStateRank(right.assertion.review_state) - reviewStateRank(left.assertion.review_state);
  if (byReview !== 0) return byReview;

  const byRecorded =
    parseInstant(right.assertion.recorded_at).valueOf() -
    parseInstant(left.assertion.recorded_at).valueOf();
  return byRecorded === 0
    ? left.assertion.assertion_id.localeCompare(right.assertion.assertion_id)
    : byRecorded;
}

export function orderCandidates(candidates: readonly Candidate[]): Candidate[] {
  return [...candidates].sort(compareCandidateOrder);
}

export function selectEligibleCandidates(candidates: readonly Candidate[]): Candidate[] {
  return orderCandidates(candidates.filter((candidate) => candidate.blockingReasons.length === 0));
}

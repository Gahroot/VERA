import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  type CoverageSnapshot,
  CoverageSnapshotSchema,
  type FactAssertion,
  FactAssertionSchema,
  type FactResolution,
  type ResolutionIssueCode,
} from "@vera/contracts";
import { isKnownAt, parseInstant } from "@vera/domain";
import { evaluateCoverage } from "./coverage.js";
import { evaluateCandidates, selectEligibleCandidates } from "./resolver/candidates.js";
import { classifyCandidateConflicts } from "./resolver/conflicts.js";
import { orderResolutionIssues } from "./resolver/issues.js";
import { groupCandidateLineages, isIndependentlyCorroborated } from "./resolver/lineage.js";
import { buildFactResolution } from "./resolver/resolution.js";
import { selectSemanticFamily } from "./resolver/semantic-family.js";

export interface ResolveFactInput {
  assertions: readonly FactAssertion[];
  policy: AuthorityPolicy;
  coverage: readonly CoverageSnapshot[];
  validAt: string;
  knownAt: string;
  resolvedAt?: string;
  resolutionId?: string;
}

export function resolveFact(input: ResolveFactInput): FactResolution {
  const validAt = parseInstant(input.validAt);
  parseInstant(input.knownAt);

  const policy = AuthorityPolicySchema.parse(input.policy);
  const assertions = input.assertions
    .map((assertion) => FactAssertionSchema.parse(assertion))
    .filter((assertion) => isKnownAt(assertion.recorded_at, input.knownAt));
  const coverageSnapshots = input.coverage.map((snapshot) =>
    CoverageSnapshotSchema.parse(snapshot),
  );
  const policyIsEffective =
    (policy.effective_from === undefined ||
      parseInstant(policy.effective_from).valueOf() <= validAt.valueOf()) &&
    (policy.effective_to == null ||
      validAt.valueOf() < parseInstant(policy.effective_to).valueOf());

  const semanticFamily = selectSemanticFamily(assertions, policy);
  const candidates = evaluateCandidates({
    assertions,
    policy,
    semanticFamily,
    validAt: input.validAt,
    knownAt: input.knownAt,
  });
  const eligibleCandidates = groupCandidateLineages(selectEligibleCandidates(candidates));

  const coverage = evaluateCoverage({
    policy,
    snapshots: coverageSnapshots,
    knownAt: input.knownAt,
  });
  const failsClosedForCoverage =
    policy.fail_closed_on_required_coverage && coverage.issues.length > 0;
  const rankedCandidate =
    failsClosedForCoverage || !policyIsEffective
      ? undefined
      : policy.allow_provisional
        ? eligibleCandidates[0]
        : eligibleCandidates.find((candidate) => candidate.candidate.rule?.role === "authority");
  const conflictClassification =
    rankedCandidate === undefined
      ? undefined
      : classifyCandidateConflicts(rankedCandidate, eligibleCandidates, policy.comparison);
  const abstainsForConflict =
    conflictClassification?.hasConflict === true && policy.conflict_behavior === "abstain";
  const selectedCandidate = abstainsForConflict ? undefined : rankedCandidate;
  const failsClosedForFreshness =
    !policy.fixture_only &&
    rankedCandidate === undefined &&
    candidates.some((candidate) => candidate.blockingReasons.includes("STALE_ASSERTION"));

  let status: FactResolution["status"] =
    failsClosedForCoverage || failsClosedForFreshness || !policyIsEffective
      ? "unavailable"
      : "unresolved";
  if (selectedCandidate !== undefined && conflictClassification !== undefined) {
    if (conflictClassification.hasConflict) {
      status = "conflicted";
    } else if ((selectedCandidate.candidate.advisoryReasons ?? []).includes("REVIEW_REQUIRED")) {
      status = "provisional";
    } else if (
      isIndependentlyCorroborated(
        selectedCandidate,
        eligibleCandidates,
        policy.comparison,
        policy.lineage_independence,
      )
    ) {
      status = "corroborated";
    } else {
      status = selectedCandidate.candidate.rule?.role === "authority" ? "verified" : "provisional";
    }
  }

  const issues: ResolutionIssueCode[] = orderResolutionIssues([
    ...coverage.issues,
    ...(!policyIsEffective ? (["POLICY_NOT_EFFECTIVE"] as const) : []),
    ...(rankedCandidate === undefined && !failsClosedForCoverage && policyIsEffective
      ? (["NO_APPROVED_AUTHORITY"] as const)
      : []),
    ...candidates.flatMap((candidate) => candidate.blockingReasons),
    ...candidates.flatMap((candidate) => candidate.advisoryReasons ?? []),
    ...(eligibleCandidates.some((candidate) => candidate.annotations.includes("DEPENDENT_CARRIER"))
      ? (["DEPENDENT_CARRIER"] as const)
      : []),
    ...(conflictClassification?.hasConflict ? (["VALUE_CONFLICT"] as const) : []),
  ]);

  return buildFactResolution({
    assertions,
    policy,
    candidates,
    eligibleCandidates,
    selectedCandidate,
    conflictClassification,
    coverage: coverage.snapshots,
    memberCoverageReasons: failsClosedForCoverage ? coverage.issues : [],
    issues,
    status,
    validAt: input.validAt,
    knownAt: input.knownAt,
    resolvedAt: input.resolvedAt,
    resolutionId: input.resolutionId,
  });
}

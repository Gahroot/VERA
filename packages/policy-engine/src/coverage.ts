import {
  CoverageSnapshotSchema,
  type AuthorityPolicy,
  type CoverageSnapshot,
  type ResolutionIssueCode,
} from "@vera/contracts";
import { deterministicUuid, parseInstant } from "@vera/domain";

const STATE_ISSUE: Partial<Record<CoverageSnapshot["state"], ResolutionIssueCode>> = {
  missing: "REQUIRED_COVERAGE_MISSING",
  partial: "REQUIRED_COVERAGE_PARTIAL",
  stale: "REQUIRED_COVERAGE_STALE",
  denied: "REQUIRED_COVERAGE_DENIED",
};

export interface CoverageEvaluation {
  snapshots: CoverageSnapshot[];
  issues: ResolutionIssueCode[];
}

function latestKnownSnapshot(
  snapshots: readonly CoverageSnapshot[],
  sourceKey: string,
  scopeKey: string,
  knownAt: string,
): CoverageSnapshot | undefined {
  const knowledgeTime = parseInstant(knownAt).valueOf();
  return snapshots
    .filter(
      (snapshot) =>
        snapshot.source_key === sourceKey &&
        snapshot.scope_key === scopeKey &&
        parseInstant(snapshot.captured_at).valueOf() <= knowledgeTime,
    )
    .sort((left, right) => {
      const byTime =
        parseInstant(right.captured_at).valueOf() - parseInstant(left.captured_at).valueOf();
      return byTime === 0 ? right.coverage_id.localeCompare(left.coverage_id) : byTime;
    })[0];
}

function missingSnapshot(sourceKey: string, scopeKey: string, knownAt: string): CoverageSnapshot {
  return CoverageSnapshotSchema.parse({
    coverage_id: deterministicUuid(`missing-coverage:${sourceKey}:${scopeKey}:${knownAt}`),
    source_key: sourceKey,
    scope_key: scopeKey,
    state: "missing",
    expected_count: null,
    observed_count: 0,
    captured_at: knownAt,
    complete_through: null,
    reason_code: "required_coverage_missing",
    security_labels: [],
  });
}

export function evaluateCoverage(input: {
  policy: AuthorityPolicy;
  snapshots: readonly CoverageSnapshot[];
  knownAt: string;
}): CoverageEvaluation {
  const snapshots = input.snapshots.map((snapshot) => CoverageSnapshotSchema.parse(snapshot));
  const selected: CoverageSnapshot[] = [];
  const issues: ResolutionIssueCode[] = [];
  const knownAtMillis = parseInstant(input.knownAt).valueOf();

  for (const requirement of input.policy.coverage_requirements) {
    let snapshot = latestKnownSnapshot(
      snapshots,
      requirement.source_key,
      requirement.scope_key,
      input.knownAt,
    );
    snapshot ??= missingSnapshot(requirement.source_key, requirement.scope_key, input.knownAt);

    if (
      snapshot.state === "complete" &&
      requirement.max_age_seconds !== null &&
      knownAtMillis - parseInstant(snapshot.complete_through ?? snapshot.captured_at).valueOf() >
        requirement.max_age_seconds * 1_000
    ) {
      snapshot = CoverageSnapshotSchema.parse({
        ...snapshot,
        state: "stale",
        reason_code: "required_coverage_stale",
      });
    }
    selected.push(snapshot);
    const issue = STATE_ISSUE[snapshot.state];
    if (requirement.required && issue !== undefined && !issues.includes(issue)) issues.push(issue);
  }

  return { snapshots: selected, issues };
}

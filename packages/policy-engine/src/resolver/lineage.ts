import type { AuthorityPolicy, ResolutionIssueCode } from "@vera/contracts";
import { compareTypedValues } from "../comparison.js";
import type { Candidate } from "./candidates.js";

export interface LineageCandidate {
  readonly candidate: Candidate;
  readonly lineageGroup: number;
  readonly annotations: readonly ResolutionIssueCode[];
}

export function groupCandidateLineages(candidates: readonly Candidate[]): LineageCandidate[] {
  const parents = candidates.map((_, index) => index);

  const find = (index: number): number => {
    const parent = parents[index] ?? index;
    if (parent === index) return index;
    const root = find(parent);
    parents[index] = root;
    return root;
  };

  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };

  for (let left = 0; left < candidates.length; left += 1) {
    for (let right = left + 1; right < candidates.length; right += 1) {
      const leftRoots = candidates[left]?.assertion.lineage.lineage_roots ?? [];
      const rightRoots = new Set(candidates[right]?.assertion.lineage.lineage_roots ?? []);
      if (leftRoots.some((root) => rightRoots.has(root))) union(left, right);
    }
  }

  const normalizedGroups = new Map<number, number>();
  const lineageGroups = candidates.map((_, index) => {
    const root = find(index);
    if (!normalizedGroups.has(root)) normalizedGroups.set(root, normalizedGroups.size);
    return normalizedGroups.get(root) ?? index;
  });
  const groupSizes = new Map<number, number>();
  for (const lineageGroup of lineageGroups) {
    groupSizes.set(lineageGroup, (groupSizes.get(lineageGroup) ?? 0) + 1);
  }

  return candidates.map((candidate, index) => {
    const lineageGroup = lineageGroups[index] ?? index;
    const dependentCarrier =
      candidate.rule?.role === "carrier" && (groupSizes.get(lineageGroup) ?? 0) > 1;
    return {
      candidate,
      lineageGroup,
      annotations: dependentCarrier ? ["DEPENDENT_CARRIER"] : [],
    };
  });
}

export function isIndependentlyCorroborated(
  selectedCandidate: LineageCandidate,
  candidates: readonly LineageCandidate[],
  comparison: AuthorityPolicy["comparison"],
  requirement?: AuthorityPolicy["lineage_independence"],
): boolean {
  const agreeingCandidates = candidates.filter((candidate) =>
    compareTypedValues(
      selectedCandidate.candidate.assertion.value,
      candidate.candidate.assertion.value,
      comparison,
    ),
  );
  const minimumIndependentGroups = requirement?.minimum_independent_groups ?? 2;
  const independentGroups = new Set(agreeingCandidates.map((candidate) => candidate.lineageGroup));
  if (independentGroups.size < minimumIndependentGroups) return false;
  if (requirement?.require_distinct_producer_sources !== true) return true;

  const producerSources = new Set(
    agreeingCandidates.map(
      (candidate) => candidate.candidate.assertion.lineage.producer_source_key,
    ),
  );
  return producerSources.size >= minimumIndependentGroups;
}

import type { AuthorityPolicy, ResolutionMember } from "@vera/contracts";
import { compareTypedValues } from "../comparison.js";
import type { LineageCandidate } from "./lineage.js";

type EligibleDisposition = Exclude<ResolutionMember["disposition"], "excluded">;

export interface ClassifiedCandidate {
  readonly candidate: LineageCandidate;
  readonly disposition: EligibleDisposition;
}

export interface ConflictClassification {
  readonly candidates: readonly ClassifiedCandidate[];
  readonly hasConflict: boolean;
}

export function classifyCandidateConflicts(
  selectedCandidate: LineageCandidate,
  candidates: readonly LineageCandidate[],
  comparison: AuthorityPolicy["comparison"],
): ConflictClassification {
  const classified = candidates.map((candidate): ClassifiedCandidate => {
    if (candidate === selectedCandidate) return { candidate, disposition: "selected" };
    return {
      candidate,
      disposition: compareTypedValues(
        selectedCandidate.candidate.assertion.value,
        candidate.candidate.assertion.value,
        comparison,
      )
        ? "supporting"
        : "conflicting",
    };
  });

  return {
    candidates: classified,
    hasConflict: classified.some(
      ({ candidate, disposition }) =>
        disposition === "conflicting" && candidate.lineageGroup !== selectedCandidate.lineageGroup,
    ),
  };
}

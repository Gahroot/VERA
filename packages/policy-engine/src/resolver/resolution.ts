import {
  type AuthorityPolicy,
  type CoverageSnapshot,
  type FactAssertion,
  type FactResolution,
  FactResolutionSchema,
  type ResolutionIssueCode,
  type ResolutionMember,
} from "@vera/contracts";
import { canonicalSha256, deterministicUuid } from "@vera/domain";
import { type Candidate, orderCandidates } from "./candidates.js";
import type { ConflictClassification } from "./conflicts.js";
import { orderResolutionIssues } from "./issues.js";
import type { LineageCandidate } from "./lineage.js";

export interface BuildFactResolutionInput {
  readonly assertions: readonly FactAssertion[];
  readonly policy: AuthorityPolicy;
  readonly candidates: readonly Candidate[];
  readonly eligibleCandidates: readonly LineageCandidate[];
  readonly selectedCandidate: LineageCandidate | undefined;
  readonly conflictClassification: ConflictClassification | undefined;
  readonly coverage: readonly CoverageSnapshot[];
  readonly memberCoverageReasons: readonly ResolutionIssueCode[];
  readonly issues: readonly ResolutionIssueCode[];
  readonly status: FactResolution["status"];
  readonly validAt: string;
  readonly knownAt: string;
  readonly resolvedAt: string | undefined;
  readonly resolutionId: string | undefined;
}

function buildMembers(input: BuildFactResolutionInput): ResolutionMember[] {
  const lineageByCandidate = new Map(
    input.eligibleCandidates.map((candidate) => [candidate.candidate, candidate]),
  );
  const dispositionByCandidate = new Map(
    input.conflictClassification?.candidates.map((candidate) => [
      candidate.candidate.candidate,
      input.selectedCandidate === undefined && candidate.disposition === "selected"
        ? ("excluded" as const)
        : candidate.disposition,
    ]) ?? [],
  );

  return orderCandidates(input.candidates).map((candidate) => ({
    assertion_id: candidate.assertion.assertion_id,
    source_key: candidate.assertion.source_key,
    lineage_roots: candidate.assertion.lineage.lineage_roots,
    value: candidate.assertion.value,
    disposition: dispositionByCandidate.get(candidate) ?? "excluded",
    reasons: orderResolutionIssues([
      ...candidate.blockingReasons,
      ...(candidate.advisoryReasons ?? []),
      ...(lineageByCandidate.get(candidate)?.annotations ?? []),
      ...input.memberCoverageReasons,
    ]),
    evidence_ids: candidate.assertion.evidence_ids,
    security_labels: candidate.assertion.security_labels,
  }));
}

export function buildFactResolution(input: BuildFactResolutionInput): FactResolution {
  const semanticKey =
    input.selectedCandidate?.candidate.assertion.semantic_key ??
    input.eligibleCandidates[0]?.candidate.assertion.semantic_key ??
    input.assertions.find(
      (assertion) => assertion.context.predicate_key === input.policy.predicate_key,
    )?.semantic_key ??
    canonicalSha256({
      policy: input.policy.policy_key,
      valid_at: input.validAt,
      known_at: input.knownAt,
    });
  const resolutionId =
    input.resolutionId ??
    deterministicUuid(
      `resolution:${canonicalSha256({
        semantic_key: semanticKey,
        valid_at: input.validAt,
        known_at: input.knownAt,
        policy: input.policy.content_sha256,
        assertions: input.assertions.map((assertion) => assertion.assertion_id).sort(),
        coverage: input.coverage.map((snapshot) => snapshot.coverage_id).sort(),
      })}`,
    );

  return FactResolutionSchema.parse({
    resolution_id: resolutionId,
    semantic_key: semanticKey,
    valid_at: input.validAt,
    known_at: input.knownAt,
    status: input.status,
    policy_key: input.policy.policy_key,
    policy_version: input.policy.version,
    policy_content_sha256: input.policy.content_sha256,
    selected:
      input.selectedCandidate === undefined
        ? null
        : {
            assertion_id: input.selectedCandidate.candidate.assertion.assertion_id,
            value: input.selectedCandidate.candidate.assertion.value,
            evidence_ids: input.selectedCandidate.candidate.assertion.evidence_ids,
            security_labels: input.selectedCandidate.candidate.assertion.security_labels,
          },
    members: buildMembers(input),
    issues: orderResolutionIssues(input.issues),
    coverage: input.coverage,
    resolved_at: input.resolvedAt ?? input.knownAt,
  });
}

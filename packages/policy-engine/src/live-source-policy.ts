import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  type LiveSourceFinding,
  type LiveSourceFindingCode,
  type LiveSourceReconciliationReport,
  LiveSourceReconciliationReportSchema,
} from "@vera/contracts";
import { deepFreeze } from "@vera/domain";

export type LiveSourcePolicyDisposition = "block" | "review" | "observe";
export type LiveSourcePolicyStatus = "blocked" | "review_required" | "clear";

export interface LiveSourcePolicyFinding {
  readonly finding_key: string;
  readonly code: LiveSourceFindingCode;
  readonly disposition: LiveSourcePolicyDisposition;
  readonly reason_code: string;
  readonly source_keys: readonly string[];
  readonly observation_ids: readonly string[];
  readonly assertion_ids: readonly string[];
}

export interface LiveSourcePolicyAssessment {
  readonly assessed_at: string;
  readonly policy_key: string;
  readonly policy_version: string;
  readonly status: LiveSourcePolicyStatus;
  readonly blocking_count: number;
  readonly review_count: number;
  readonly observation_count: number;
  readonly findings: readonly LiveSourcePolicyFinding[];
}

export interface AssessLiveSourceReconciliationInput {
  readonly report: LiveSourceReconciliationReport;
  readonly policy: AuthorityPolicy;
}

function mappingDisposition(
  finding: LiveSourceFinding,
  policy: AuthorityPolicy,
): Pick<LiveSourcePolicyFinding, "disposition" | "reason_code"> {
  const sourceRules = new Map(policy.source_rules.map((rule) => [rule.source_key, rule]));
  const governedRules = finding.source_keys.flatMap((sourceKey) => {
    const rule = sourceRules.get(sourceKey);
    return rule === undefined ? [] : [rule];
  });
  const hasUnknownSource = governedRules.length !== finding.source_keys.length;

  switch (finding.code) {
    case "VALUE_CONFLICT":
      return policy.conflict_behavior === "abstain"
        ? { disposition: "block", reason_code: "policy_abstains_on_value_conflict" }
        : { disposition: "review", reason_code: "policy_selects_and_flags_value_conflict" };
    case "SEMANTIC_MISMATCH":
      return { disposition: "block", reason_code: "semantic_coordinates_not_comparable" };
    case "STALE_COPY":
      return { disposition: "block", reason_code: "copied_value_lags_live_producer" };
    case "DEPENDENT_LINEAGE":
      return { disposition: "review", reason_code: "lineage_cannot_independently_corroborate" };
    case "TEMPORAL_DIFFERENCE":
      return { disposition: "observe", reason_code: "different_time_coordinates_not_a_conflict" };
    case "UNRESOLVED_SOURCE_MAPPING": {
      const requiredSourceKeys = new Set(
        policy.coverage_requirements
          .filter((requirement) => requirement.required)
          .map((requirement) => requirement.source_key),
      );
      const blocks =
        hasUnknownSource ||
        finding.source_keys.some((sourceKey) => requiredSourceKeys.has(sourceKey)) ||
        governedRules.some((rule) => rule.role === "authority");
      return blocks
        ? { disposition: "block", reason_code: "required_source_mapping_unresolved" }
        : { disposition: "review", reason_code: "non_authority_source_mapping_unresolved" };
    }
  }
}

/** Applies authority, coverage, and conflict behavior without exposing source values. */
export function assessLiveSourceReconciliation(
  input: AssessLiveSourceReconciliationInput,
): LiveSourcePolicyAssessment {
  const report = LiveSourceReconciliationReportSchema.parse(input.report);
  const policy = AuthorityPolicySchema.parse(input.policy);
  const findings: LiveSourcePolicyFinding[] = report.findings.map((finding) => ({
    finding_key: finding.finding_key,
    code: finding.code,
    ...mappingDisposition(finding, policy),
    source_keys: finding.source_keys,
    observation_ids: finding.observation_ids,
    assertion_ids: finding.assertion_ids,
  }));
  const blockingCount = findings.filter((finding) => finding.disposition === "block").length;
  const reviewCount = findings.filter((finding) => finding.disposition === "review").length;

  return deepFreeze({
    assessed_at: report.assessed_at,
    policy_key: policy.policy_key,
    policy_version: policy.version,
    status: blockingCount > 0 ? "blocked" : reviewCount > 0 ? "review_required" : "clear",
    blocking_count: blockingCount,
    review_count: reviewCount,
    observation_count: findings.filter((finding) => finding.disposition === "observe").length,
    findings,
  });
}

export class LiveSourcePolicyService {
  assess(input: AssessLiveSourceReconciliationInput): LiveSourcePolicyAssessment {
    return assessLiveSourceReconciliation(input);
  }
}

import type {
  AuthorityPolicy,
  LiveSourceFindingCode,
  LiveSourceReconciliationReport,
} from "@vera/contracts";
import { describe, expect, it } from "vitest";
import { assessLiveSourceReconciliation, LiveSourcePolicyService } from "./live-source-policy.js";

const policy: AuthorityPolicy = {
  policy_key: "vera.loan-maturity",
  version: "1.0.0",
  content_sha256: "a".repeat(64),
  fixture_only: false,
  predicate_key: "loan.maturity_date",
  ownership_ref: { key: "vera.loan-data-ownership", version: "1.0.0" },
  effective_from: "2026-08-03T00:00:00Z",
  effective_to: null,
  source_rules: [
    {
      source_key: "yardi",
      rank: 1,
      role: "authority",
      review_required: "none",
      max_age_seconds: 86_400,
    },
    {
      source_key: "power-bi",
      rank: 2,
      role: "carrier",
      review_required: "none",
      max_age_seconds: 86_400,
    },
  ],
  comparison: { mode: "exact", absolute_tolerance: null, relative_bps: null },
  lineage_independence: {
    minimum_independent_groups: 2,
    require_distinct_producer_sources: true,
  },
  conflict_behavior: "select_and_flag",
  coverage_requirements: [
    {
      source_key: "yardi",
      scope_key: "yardi.loans",
      required: true,
      max_age_seconds: 86_400,
    },
  ],
  fail_closed_on_required_coverage: true,
  allow_provisional: true,
};

function report(codes: readonly LiveSourceFindingCode[]): LiveSourceReconciliationReport {
  return {
    assessed_at: "2026-08-03T02:00:00Z",
    observation_count: 2,
    source_count: 2,
    findings: codes.map((code, index) => ({
      finding_key: (index + 1).toString(16).padStart(64, "0"),
      code,
      source_keys: code === "UNRESOLVED_SOURCE_MAPPING" ? ["yardi"] : ["power-bi", "yardi"],
      observation_ids: [`10000000-0000-4000-8000-${(index + 1).toString().padStart(12, "0")}`],
      assertion_ids:
        code === "UNRESOLVED_SOURCE_MAPPING"
          ? []
          : [`20000000-0000-4000-8000-${(index + 1).toString().padStart(12, "0")}`],
      reason_code: "detected_by_live_reconciliation",
    })),
  };
}

describe("live source policy assessment", () => {
  it("blocks unsafe findings while preserving review and temporal observations", () => {
    const assessment = assessLiveSourceReconciliation({
      policy,
      report: report([
        "VALUE_CONFLICT",
        "DEPENDENT_LINEAGE",
        "TEMPORAL_DIFFERENCE",
        "UNRESOLVED_SOURCE_MAPPING",
      ]),
    });

    expect(assessment.status).toBe("blocked");
    expect(assessment.blocking_count).toBe(1);
    expect(assessment.review_count).toBe(2);
    expect(assessment.observation_count).toBe(1);
    expect(
      assessment.findings.find((finding) => finding.code === "TEMPORAL_DIFFERENCE")?.disposition,
    ).toBe("observe");
    expect(
      assessment.findings.find((finding) => finding.code === "UNRESOLVED_SOURCE_MAPPING")
        ?.reason_code,
    ).toBe("required_source_mapping_unresolved");
    expect(Object.isFrozen(assessment)).toBe(true);
  });

  it("honors abstention conflict policy through the service API", () => {
    const assessment = new LiveSourcePolicyService().assess({
      policy: { ...policy, conflict_behavior: "abstain" },
      report: report(["VALUE_CONFLICT"]),
    });
    expect(assessment.status).toBe("blocked");
    expect(assessment.findings[0]).toMatchObject({
      disposition: "block",
      reason_code: "policy_abstains_on_value_conflict",
    });
  });

  it("fails closed for mappings from sources absent from the policy", () => {
    const unresolved = report(["UNRESOLVED_SOURCE_MAPPING"]);
    const finding = unresolved.findings[0];
    if (finding === undefined) throw new Error("test finding is missing");
    const assessment = assessLiveSourceReconciliation({
      policy,
      report: {
        ...unresolved,
        findings: [{ ...finding, source_keys: ["unknown-live-source"] }],
      },
    });
    expect(assessment.findings[0]?.disposition).toBe("block");
  });
});

import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  type CoverageSnapshot,
  type FactAssertion,
} from "@vera/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import { resolveFact } from "./resolver.js";

const VALID_AT = "2026-07-01T00:00:00Z";
const KNOWN_AT = "2026-07-02T00:00:00Z";
const MATURITY_ASSERTION_IDS = new Set([
  "b1111111-1111-5111-8111-111111111111",
  "b1111112-1111-5111-8111-111111111112",
  "b2222222-2222-5222-8222-222222222222",
  "b3333333-3333-5333-8333-333333333333",
]);

let assertions: FactAssertion[];
let coverage: CoverageSnapshot[];
let fixturePolicy: AuthorityPolicy;

beforeAll(async () => {
  const fixture = await loadGoldenFixtureData({ knownAt: KNOWN_AT });
  assertions = fixture.assertions.filter(({ assertion_id }) =>
    MATURITY_ASSERTION_IDS.has(assertion_id),
  );
  coverage = fixture.coverage;
  const policy = fixture.policies.find(
    (candidate) => candidate.policy_key === "fixture.loan-maturity",
  );
  if (policy === undefined) throw new Error("golden maturity policy is missing");
  fixturePolicy = policy;
});

function productionPolicy(overrides: Partial<AuthorityPolicy> = {}): AuthorityPolicy {
  return AuthorityPolicySchema.parse({
    ...fixturePolicy,
    policy_key: "vera.loan-maturity",
    content_sha256: "a".repeat(64),
    fixture_only: false,
    ownership_ref: { key: "vera.loan-data-ownership", version: "1.0.0" },
    effective_from: "2026-01-01T00:00:00Z",
    effective_to: null,
    lineage_independence: {
      minimum_independent_groups: 2,
      require_distinct_producer_sources: true,
    },
    conflict_behavior: "select_and_flag",
    ...overrides,
  });
}

function maturityAssertions(): FactAssertion[] {
  return assertions.filter((assertion) => assertion.context.predicate_key === "loan.maturity_date");
}

describe("production authority policy", () => {
  it("requires effective dates, versioned ownership, freshness, lineage, conflicts, and coverage", () => {
    expect(() =>
      AuthorityPolicySchema.parse({
        ...fixturePolicy,
        fixture_only: false,
        source_rules: fixturePolicy.source_rules.map((rule) => ({
          ...rule,
          max_age_seconds: null,
        })),
        coverage_requirements: [],
      }),
    ).toThrow();
    expect(productionPolicy()).toMatchObject({
      fixture_only: false,
      ownership_ref: { key: "vera.loan-data-ownership", version: "1.0.0" },
      conflict_behavior: "select_and_flag",
    });
  });

  it("releases an unmet review gate only as provisional when policy allows it", () => {
    const changed = maturityAssertions().map((assertion) =>
      assertion.source_key === "m365"
        ? { ...assertion, review_state: "unreviewed" as const }
        : assertion,
    );
    const result = resolveFact({
      assertions: changed,
      policy: productionPolicy(),
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });

    expect(result.status).toBe("conflicted");
    expect(result.selected?.assertion_id).toBe(
      changed.find((assertion) => assertion.source_key === "m365")?.assertion_id,
    );
    expect(result.issues).toContain("REVIEW_REQUIRED");
    expect(result.members.find((member) => member.source_key === "m365")?.reasons).toContain(
      "REVIEW_REQUIRED",
    );

    const agreement = changed.map((assertion) =>
      assertion.source_key === "m365"
        ? {
            ...assertion,
            value:
              changed.find((candidate) => candidate.source_key === "yardi")?.value ??
              assertion.value,
          }
        : assertion,
    );
    expect(
      resolveFact({
        assertions: agreement,
        policy: productionPolicy(),
        coverage,
        validAt: VALID_AT,
        knownAt: KNOWN_AT,
      }).status,
    ).toBe("provisional");
  });

  it("fails closed outside the policy effective interval", () => {
    const result = resolveFact({
      assertions: maturityAssertions(),
      policy: productionPolicy({ effective_from: "2026-08-01T00:00:00Z" }),
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });

    expect(result.status).toBe("unavailable");
    expect(result.selected).toBeNull();
    expect(result.issues).toContain("POLICY_NOT_EFFECTIVE");
  });

  it("abstains on a material conflict when the policy requires it", () => {
    const result = resolveFact({
      assertions: maturityAssertions(),
      policy: productionPolicy({ conflict_behavior: "abstain" }),
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });

    expect(result.status).toBe("unresolved");
    expect(result.selected).toBeNull();
    expect(result.issues).toContain("VALUE_CONFLICT");
  });

  it("does not treat copies from one producer as independent corroboration or conflict", () => {
    const yardi = maturityAssertions().find((assertion) => assertion.source_key === "yardi");
    const powerBi = maturityAssertions().find((assertion) => assertion.source_key === "power-bi");
    if (yardi === undefined || powerBi === undefined) {
      throw new Error("golden Yardi and Power BI assertions are missing");
    }
    const copiedWithIndependentRoot = {
      ...powerBi,
      value: yardi.value,
      lineage: { ...powerBi.lineage, lineage_roots: ["copy:separate-object"] },
    };
    const agreement = resolveFact({
      assertions: [yardi, copiedWithIndependentRoot],
      policy: productionPolicy(),
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(agreement.status).toBe("verified");

    const independentCorroborator = {
      ...copiedWithIndependentRoot,
      lineage: {
        ...copiedWithIndependentRoot.lineage,
        producer_source_key: "power-bi",
      },
    };
    const corroboratingPolicy = productionPolicy({
      allow_provisional: false,
      source_rules: fixturePolicy.source_rules.map((rule) =>
        rule.source_key === "power-bi" ? { ...rule, role: "corroborating" as const } : rule,
      ),
    });
    expect(
      resolveFact({
        assertions: [yardi, independentCorroborator],
        policy: corroboratingPolicy,
        coverage,
        validAt: VALID_AT,
        knownAt: KNOWN_AT,
      }).status,
    ).toBe("corroborated");

    const changedCopy = {
      ...powerBi,
      value: { kind: "date" as const, value: "2035-01-01" },
    };
    const disagreement = resolveFact({
      assertions: [yardi, changedCopy],
      policy: productionPolicy(),
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(disagreement.status).toBe("verified");
    expect(disagreement.issues).not.toContain("VALUE_CONFLICT");
    expect(disagreement.issues).toContain("DEPENDENT_CARRIER");
  });
});

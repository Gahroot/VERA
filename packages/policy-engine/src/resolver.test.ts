import {
  type CoverageSnapshot,
  CoverageSnapshotSchema,
  type FactAssertion,
} from "@vera/contracts";
import { canonicalSha256 } from "@vera/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import legacyCoverage from "./fixtures/legacy-resolution-coverage.json";
import { resolveFact } from "./resolver.js";

const VALID_AT = "2026-07-01T00:00:00Z";
const KNOWN_AT = "2026-07-02T00:00:00Z";
const LEGACY_ASSERTION_IDS = new Set([
  "b1111111-1111-5111-8111-111111111111",
  "b1111112-1111-5111-8111-111111111112",
  "b2222222-2222-5222-8222-222222222222",
  "b3333333-3333-5333-8333-333333333333",
  "b4444444-4444-5444-8444-444444444444",
  "b4444445-4444-5444-8444-444444444445",
]);

let assertions: FactAssertion[];
let coverage: CoverageSnapshot[];
let policy: Awaited<ReturnType<typeof loadGoldenFixtureData>>["policies"][number];

beforeAll(async () => {
  const fixture = await loadGoldenFixtureData({ knownAt: KNOWN_AT });
  assertions = fixture.assertions.filter(({ assertion_id }) =>
    LEGACY_ASSERTION_IDS.has(assertion_id),
  );
  // Freeze the coverage input used by the original golden hashes (commit 47437e8).
  coverage = legacyCoverage.map((value) => CoverageSnapshotSchema.parse(value));
  const maturityPolicy = fixture.policies.find(
    (candidate) => candidate.policy_key === "fixture.loan-maturity",
  );
  if (maturityPolicy === undefined) throw new Error("golden maturity policy is missing");
  policy = maturityPolicy;
});

function maturityAssertions(): FactAssertion[] {
  return assertions.filter((assertion) => assertion.context.predicate_key === "loan.maturity_date");
}

describe("deterministic policy resolution", () => {
  it("selects the reviewed amendment and retains the material conflict", () => {
    const result = resolveFact({
      assertions,
      policy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.status).toBe("conflicted");
    expect(result.selected?.value).toEqual({ kind: "date", value: "2029-06-30" });
    expect(result.issues).toContain("VALUE_CONFLICT");
    expect(result.members).toHaveLength(assertions.length);
    expect(canonicalSha256(result)).toBe(
      "8b9effbcc54b7b234c9e5694a0253b027c739103d30838636495d99b4912f9c9",
    );
  });

  it("reconstructs the pre-amendment valid-time answer", () => {
    const result = resolveFact({
      assertions,
      policy,
      coverage,
      validAt: "2026-05-01T00:00:00Z",
      knownAt: KNOWN_AT,
    });
    expect(result.selected?.value).toEqual({ kind: "date", value: "2028-06-30" });
    expect(result.members.find((member) => member.source_key === "m365")?.reasons).toContain(
      "NOT_EFFECTIVE_AT_VALID_TIME",
    );
    expect(canonicalSha256(result)).toBe(
      "77fb1a396fdbd99120e728ff8fa726883586f82e4af27fc39ee345568b91123f",
    );
  });

  it("does not count a derived Power BI carrier as independent corroboration", () => {
    const result = resolveFact({
      assertions: maturityAssertions().filter((assertion) => assertion.source_key !== "m365"),
      policy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.status).toBe("verified");
    expect(result.issues).toContain("DEPENDENT_CARRIER");
    expect(new Set(result.members.flatMap((member) => member.lineage_roots))).toContain(
      "yardi:loan:LN-1001",
    );
    expect(canonicalSha256(result)).toBe(
      "553d29f035693526483daf8ca493b9a73aa16e62b3a4dc6ce1c0d10832734e84",
    );
  });

  it("corroborates exact agreement only across independent lineage roots", () => {
    const yardi = maturityAssertions().find((assertion) => assertion.source_key === "yardi");
    const m365 = maturityAssertions().find((assertion) => assertion.source_key === "m365");
    if (yardi === undefined || m365 === undefined) throw new Error("golden assertions are missing");
    const independentAgreement: FactAssertion = {
      ...m365,
      value: yardi.value,
      original_lexical_value: yardi.original_lexical_value,
      lineage: { ...m365.lineage, lineage_roots: ["lineage:independent:legal"] },
    };
    const result = resolveFact({
      assertions: [yardi, independentAgreement],
      policy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.status).toBe("corroborated");
    expect(result.issues).not.toContain("VALUE_CONFLICT");
    expect(canonicalSha256(result)).toBe(
      "f448b3f9867db89190beca51ced5eb90d24220f791c2a91cf4a0168259844ded",
    );
  });

  it.each([
    [
      "partial",
      "REQUIRED_COVERAGE_PARTIAL",
      "79964576e5f1d4b2f417fb20afabb8a2b6a25a4d12e4eb8c09c49049140b5a97",
    ],
    [
      "denied",
      "REQUIRED_COVERAGE_DENIED",
      "ffe3b133251a3b2683736e063f6cbebca7506503d2b96d8e7d9ca565cae9e674",
    ],
  ] as const)("fails closed for %s required coverage", (state, issue, expectedHash) => {
    const changed = coverage.map((snapshot) =>
      snapshot.source_key === "m365" ? { ...snapshot, state } : snapshot,
    );
    const result = resolveFact({
      assertions,
      policy,
      coverage: changed,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.status).toBe("unavailable");
    expect(result.selected).toBeNull();
    expect(result.issues).toContain(issue);
    expect(canonicalSha256(result)).toBe(expectedHash);
  });

  it("fails closed for missing and stale required coverage", () => {
    const missing = resolveFact({
      assertions,
      policy,
      coverage: coverage.filter((snapshot) => snapshot.source_key !== "m365"),
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(missing.status).toBe("unavailable");
    expect(missing.issues).toContain("REQUIRED_COVERAGE_MISSING");
    expect(canonicalSha256(missing)).toBe(
      "797ba6f2c3d6d32c4fa5480507eeb75c04e4fc4a7335666956cc459cb30fb63b",
    );

    const staleCoverage = coverage.map((snapshot) =>
      snapshot.source_key === "m365"
        ? { ...snapshot, complete_through: "2025-01-01T00:00:00Z" }
        : snapshot,
    );
    const stale = resolveFact({
      assertions,
      policy,
      coverage: staleCoverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(stale.status).toBe("unavailable");
    expect(stale.issues).toContain("REQUIRED_COVERAGE_STALE");
    expect(canonicalSha256(stale)).toBe(
      "8eadc15442d510b77641bfaa0774a9a39df1d26b23cecbf7640defa43c12f2db",
    );
  });

  it("abstains when no policy-approved authority exists", () => {
    const mondayOnly = assertions.filter((assertion) => assertion.source_key === "monday");
    const result = resolveFact({
      assertions: mondayOnly,
      policy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.status).toBe("unresolved");
    expect(result.selected).toBeNull();
    expect(result.issues).toContain("NO_APPROVED_AUTHORITY");
    expect(canonicalSha256(result)).toBe(
      "1e075520b0f2f8c50f2a1fa26403e1151af5c1a636beafce98189c96f8320511",
    );
  });

  it("releases no value at all when the policy abstains on a value conflict", () => {
    // The same inputs that produce a flagged winner above, under a policy that abstains instead.
    const abstaining = { ...policy, conflict_behavior: "abstain" as const };
    const flagged = resolveFact({
      assertions,
      policy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    const result = resolveFact({
      assertions,
      policy: abstaining,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });

    // The flagged run genuinely had a winner and a loser, so abstaining has something to withhold.
    expect(flagged.status).toBe("conflicted");
    expect(flagged.selected?.value).toEqual({ kind: "date", value: "2029-06-30" });

    expect(result.status).not.toBe("conflicted");
    expect(result.selected).toBeNull();
    expect(result.issues).toContain("VALUE_CONFLICT");

    // Abstaining withholds the answer, not the audit trail: members keep their values so the
    // conflict stays inspectable. What must not survive is any winner. No member may be marked
    // selected, and the value the flagged run chose must not be recoverable as a selection.
    expect(result.members.map((member) => member.disposition)).not.toContain("selected");
    expect(
      result.members.filter((member) => member.disposition === "conflicting").length,
      "the conflict itself must remain visible",
    ).toBeGreaterThan(1);
  });

  it("retains review, freshness, and semantic exclusions for known assertions", () => {
    const changed = assertions.map((assertion) =>
      assertion.source_key === "m365"
        ? { ...assertion, review_state: "unreviewed" as const }
        : assertion,
    );
    const stalePolicy = {
      ...policy,
      source_rules: policy.source_rules.map((rule) =>
        rule.source_key === "yardi" ? { ...rule, max_age_seconds: 1 } : rule,
      ),
    };
    const result = resolveFact({
      assertions: changed,
      policy: stalePolicy,
      coverage,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });
    expect(result.issues).toEqual(
      expect.arrayContaining(["REVIEW_REQUIRED", "STALE_ASSERTION", "SEMANTIC_MISMATCH"]),
    );
    expect(canonicalSha256(result)).toBe(
      "7976da8dad381ff5445aa20e16dc767a34b6f97145e888b5348cb01cc665d8bb",
    );
  });
});

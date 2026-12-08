import { readFile } from "node:fs/promises";
import type { CoverageSnapshot, FactAssertion, ResolutionIssueCode } from "@vera/contracts";
import { canonicalSha256 } from "@vera/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import { resolveFact } from "./resolver.js";

const ASSERTION_IDS = new Set([
  "b1111111-1111-5111-8111-111111111111",
  "b2222222-2222-5222-8222-222222222222",
  "b3333333-3333-5333-8333-333333333333",
]);

type Scenario = {
  name: string;
  valid_at: string;
  known_at: string;
  assertion_mode: "all" | "without-m365" | "with-correction";
  coverage_mode: "complete" | "stale" | "partial" | "denied";
  expected_status: string;
  expected_assertion_id: string | null;
  expected_citation_ids: string[];
  expected_issue: ResolutionIssueCode;
};

let scenarios: Scenario[];
let assertions: FactAssertion[];
let assertionsWithCorrection: FactAssertion[];
let coverage: CoverageSnapshot[];
let policy: Awaited<ReturnType<typeof loadGoldenFixtureData>>["policies"][number];

beforeAll(async () => {
  scenarios = JSON.parse(
    await readFile(
      new URL("./fixtures/historical-answer-reproduction.json", import.meta.url),
      "utf8",
    ),
  ) as Scenario[];
  const fixture = await loadGoldenFixtureData({ knownAt: "2026-07-02T00:00:00Z" });
  assertions = fixture.assertions.filter(({ assertion_id }) => ASSERTION_IDS.has(assertion_id));
  const amendment = assertions.find(({ source_key }) => source_key === "m365");
  if (amendment === undefined) throw new Error("golden amendment assertion is missing");
  assertionsWithCorrection = [
    ...assertions,
    {
      ...amendment,
      assertion_id: "b3333334-3333-5333-8333-333333333334",
      value: { kind: "date", value: "2030-06-30" },
      original_lexical_value: "2030-06-30",
      evidence_ids: ["e3333334-3333-5333-8333-333333333334"],
      recorded_at: "2026-08-03T14:05:00Z",
      observed_at: "2026-08-03T14:00:00Z",
      amendment_priority: 200,
    },
  ];
  coverage = fixture.coverage;
  const maturityPolicy = fixture.policies.find(
    (candidate) => candidate.policy_key === "fixture.loan-maturity",
  );
  if (maturityPolicy === undefined) throw new Error("golden maturity policy is missing");
  policy = maturityPolicy;
});

function scenarioCoverage(mode: Scenario["coverage_mode"]): CoverageSnapshot[] {
  return coverage.map((snapshot) => {
    if (snapshot.source_key !== "m365" || mode === "complete") return snapshot;
    if (mode === "stale") return { ...snapshot, complete_through: "2025-01-01T00:00:00Z" };
    return { ...snapshot, state: mode };
  });
}

function reproduce(scenario: Scenario) {
  const result = resolveFact({
    assertions:
      scenario.assertion_mode === "without-m365"
        ? assertions.filter(({ source_key }) => source_key !== "m365")
        : scenario.assertion_mode === "with-correction"
          ? assertionsWithCorrection
          : assertions,
    policy,
    coverage: scenarioCoverage(scenario.coverage_mode),
    validAt: scenario.valid_at,
    knownAt: scenario.known_at,
  });
  return {
    status: result.status,
    selected_assertion_id: result.selected?.assertion_id ?? null,
    selected_value: result.selected?.value ?? null,
    citation_ids: result.selected?.evidence_ids ?? [],
    issues: result.issues,
  };
}

describe("historical answer reproduction fixtures", () => {
  it("reproduces identical selected facts and citation ids for every pinned scenario", () => {
    for (const scenario of scenarios) {
      const first = reproduce(scenario);
      const retry = reproduce(scenario);

      expect(retry, scenario.name).toEqual(first);
      expect(canonicalSha256(retry), scenario.name).toBe(canonicalSha256(first));
      expect(first, scenario.name).toMatchObject({
        status: scenario.expected_status,
        selected_assertion_id: scenario.expected_assertion_id,
        citation_ids: scenario.expected_citation_ids,
      });
      expect(first.issues, scenario.name).toContain(scenario.expected_issue);
    }
  });

  it("changes only the contractually selected answer when either temporal axis changes", () => {
    const beforeKnownAt = scenarios.find(({ name }) => name === "correction before known_at");
    const afterKnownAt = scenarios.find(({ name }) => name === "correction after known_at");
    const beforeValidAt = scenarios.find(({ name }) => name === "valid-time before amendment");
    const afterValidAt = scenarios.find(({ name }) => name === "material conflict");
    if (
      beforeKnownAt === undefined ||
      afterKnownAt === undefined ||
      beforeValidAt === undefined ||
      afterValidAt === undefined
    ) {
      throw new Error("temporal reproduction fixture pair is missing");
    }

    expect(beforeKnownAt.valid_at).toBe(afterKnownAt.valid_at);
    expect(canonicalSha256(reproduce(beforeKnownAt))).not.toBe(
      canonicalSha256(reproduce(afterKnownAt)),
    );
    expect(beforeValidAt.known_at).toBe(afterValidAt.known_at);
    expect(canonicalSha256(reproduce(beforeValidAt))).not.toBe(
      canonicalSha256(reproduce(afterValidAt)),
    );
  });
});

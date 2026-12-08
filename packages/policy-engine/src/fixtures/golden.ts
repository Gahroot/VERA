import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  type CoverageSnapshot,
  CoverageSnapshotSchema,
  type FactAssertion,
  FactAssertionSchema,
} from "@vera/contracts";
import golden from "./golden-fixture.json";

/**
 * A frozen, synthetic snapshot of the loan-maturity golden fixture: the maturity assertions,
 * the fixture-only authority policy, and source coverage at the two knowledge boundaries the
 * tests use. Everything here is fictional test data.
 */
export interface GoldenFixtureData {
  assertions: FactAssertion[];
  coverage: CoverageSnapshot[];
  policies: AuthorityPolicy[];
}

export async function loadGoldenFixtureData(
  options: { knownAt?: string } = {},
): Promise<GoldenFixtureData> {
  const coverageByKnownAt = golden.coverage_by_known_at as Record<string, unknown[]>;
  const coverage = coverageByKnownAt[options.knownAt ?? "unbounded"];
  if (coverage === undefined) {
    throw new Error(`No frozen golden coverage for known time ${options.knownAt ?? "unbounded"}`);
  }
  return {
    assertions: golden.assertions.map((value) => FactAssertionSchema.parse(value)),
    coverage: coverage.map((value) => CoverageSnapshotSchema.parse(value)),
    policies: golden.policies.map((value) => AuthorityPolicySchema.parse(value)),
  };
}

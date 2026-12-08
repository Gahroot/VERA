import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  type CoverageSnapshot,
  type FactAssertion,
} from "@vera/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import {
  CHOICE_LABEL_MAX_AGE_SECONDS,
  choiceLabelPolicy,
  STANDING_LABEL_MAX_AGE_SECONDS,
} from "./choice-label-policy.js";
import { resolveFact } from "./resolver.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const VALID_AT = "2026-07-01T00:00:00Z";
const KNOWN_AT = "2026-07-02T00:00:00Z";

let yardi: FactAssertion;
let coverage: CoverageSnapshot[];
let fixturePolicy: AuthorityPolicy;

beforeAll(async () => {
  const fixture = await loadGoldenFixtureData({ knownAt: KNOWN_AT });
  const policy = fixture.policies.find(
    (candidate) => candidate.policy_key === "fixture.loan-maturity",
  );
  const assertion = fixture.assertions.find(
    (candidate) =>
      candidate.context.predicate_key === "loan.maturity_date" && candidate.source_key === "yardi",
  );
  if (policy === undefined || assertion === undefined) {
    throw new Error("golden maturity policy or Yardi assertion is missing");
  }
  fixturePolicy = policy;
  yardi = assertion;
  coverage = fixture.coverage;
});

/** A production policy: one-day freshness and fail-closed required coverage. */
function strictPolicy(overrides: Partial<AuthorityPolicy> = {}): AuthorityPolicy {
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
    fail_closed_on_required_coverage: true,
    source_rules: fixturePolicy.source_rules.map((rule) => ({ ...rule, max_age_seconds: 86_400 })),
    ...overrides,
  });
}

/** The golden Yardi assertion, observed and recorded `days` before the question's valid time. */
function observedDaysAgo(days: number): FactAssertion {
  const at = new Date(Date.parse(VALID_AT) - days * DAY_MS).toISOString();
  return { ...yardi, observed_at: at, recorded_at: at };
}

/** Every required scope reads as last captured long before the question. */
function staleCoverage(): CoverageSnapshot[] {
  return coverage.map((snapshot) => ({ ...snapshot, state: "partial", complete_through: null }));
}

const resolve = (policy: AuthorityPolicy, assertion: FactAssertion, snapshots = coverage) =>
  resolveFact({
    assertions: [assertion],
    policy,
    coverage: snapshots,
    validAt: VALID_AT,
    knownAt: KNOWN_AT,
  });

describe("choiceLabelPolicy", () => {
  it("labels with a value a few weeks old that an answer must withhold", () => {
    const assertion = observedDaysAgo(14);

    expect(resolve(strictPolicy(), assertion).status).toBe("unavailable");
    const label = resolve(choiceLabelPolicy(strictPolicy()), assertion);
    expect(label.status).toBe("verified");
    expect(label.selected?.value).toEqual(yardi.value);
  });

  it("still withholds a value older than the label limit", () => {
    const tooOld = observedDaysAgo(CHOICE_LABEL_MAX_AGE_SECONDS / 86_400 + 1);

    const label = resolve(choiceLabelPolicy(strictPolicy()), tooOld);

    expect(label.status).toBe("unavailable");
    expect(label.selected).toBeNull();
    expect(label.issues).toContain("STALE_ASSERTION");
  });

  it("does not let incomplete coverage suppress a label, but keeps the issue visible", () => {
    const fresh = observedDaysAgo(0);

    expect(resolve(strictPolicy(), fresh, staleCoverage()).status).toBe("unavailable");
    const label = resolve(choiceLabelPolicy(strictPolicy()), fresh, staleCoverage());
    expect(label.selected?.assertion_id).toBe(yardi.assertion_id);
    expect(label.issues.some((issue) => issue.startsWith("REQUIRED_COVERAGE_"))).toBe(true);
  });

  it("keeps the review gate: an unreviewed value is never verified", () => {
    const unreviewed = { ...observedDaysAgo(2), review_state: "unreviewed" as const };
    const reviewed = strictPolicy({
      allow_provisional: false,
      source_rules: fixturePolicy.source_rules.map((rule) => ({
        ...rule,
        max_age_seconds: 86_400,
        review_required: "approved" as const,
      })),
    });

    const label = resolve(choiceLabelPolicy(reviewed), unreviewed);

    expect(label.status).not.toBe("verified");
    expect(label.selected).toBeNull();
  });

  it("keeps a stricter-than-label freshness limit and an unlimited one as they are", () => {
    const policy = strictPolicy({
      source_rules: fixturePolicy.source_rules.map((rule, index) => ({
        ...rule,
        max_age_seconds: index === 0 ? CHOICE_LABEL_MAX_AGE_SECONDS * 2 : 86_400,
      })),
    });

    const relaxed = choiceLabelPolicy(policy);

    expect(relaxed.source_rules.map((rule) => rule.max_age_seconds)).toEqual(
      policy.source_rules.map((_, index) =>
        index === 0 ? CHOICE_LABEL_MAX_AGE_SECONDS * 2 : CHOICE_LABEL_MAX_AGE_SECONDS,
      ),
    );
    expect(
      choiceLabelPolicy({
        ...fixturePolicy,
        source_rules: fixturePolicy.source_rules.map((rule) => ({
          ...rule,
          max_age_seconds: null,
        })),
      }).source_rules.every((rule) => rule.max_age_seconds === null),
    ).toBe(true);
    // Everything else is the ledger's policy, unchanged.
    expect({ ...relaxed, source_rules: [], fail_closed_on_required_coverage: true }).toEqual({
      ...policy,
      source_rules: [],
    });
  });

  it("drops every freshness limit for a standing read, and only the freshness limit", () => {
    const ancient = observedDaysAgo(200);

    expect(resolve(choiceLabelPolicy(strictPolicy()), ancient).selected).toBeNull();
    const standing = choiceLabelPolicy(strictPolicy(), { ageLimit: false });
    expect(
      standing.source_rules.every(
        (rule) => rule.max_age_seconds === STANDING_LABEL_MAX_AGE_SECONDS,
      ),
    ).toBe(true);
    expect(resolve(standing, ancient).selected?.assertion_id).toBe(ancient.assertion_id);
    expect({ ...standing, source_rules: [] }).toEqual({
      ...choiceLabelPolicy(strictPolicy()),
      source_rules: [],
    });
  });
});

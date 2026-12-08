import type {
  AuthorityPolicy,
  CoverageSnapshot,
  FactAssertion,
  ResolutionIssueCode,
} from "@vera/contracts";
import { CoverageSnapshotSchema } from "@vera/contracts";
import { canonicalSha256 } from "@vera/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import { evaluateCoverage } from "./coverage.js";
import legacyCoverage from "./fixtures/legacy-resolution-coverage.json";
import {
  type Candidate,
  evaluateCandidates,
  orderCandidates,
  selectEligibleCandidates,
} from "./resolver/candidates.js";
import { classifyCandidateConflicts } from "./resolver/conflicts.js";
import { orderResolutionIssues } from "./resolver/issues.js";
import { groupCandidateLineages, isIndependentlyCorroborated } from "./resolver/lineage.js";
import { buildFactResolution } from "./resolver/resolution.js";
import {
  evaluateReviewAndStaleness,
  reviewStateRank,
  type SourceRule,
} from "./resolver/review-and-staleness.js";
import { selectSemanticFamily, semanticFamilyKey } from "./resolver/semantic-family.js";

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
let policy: AuthorityPolicy;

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
  return assertions.filter((assertion) => assertion.context.predicate_key === policy.predicate_key);
}

function maturityAssertion(sourceKey: string): FactAssertion {
  const assertion = maturityAssertions().find((candidate) => candidate.source_key === sourceKey);
  if (assertion === undefined) throw new Error(`golden ${sourceKey} assertion is missing`);
  return assertion;
}

function sourceRule(sourceKey: string): SourceRule {
  const rule = policy.source_rules.find((candidate) => candidate.source_key === sourceKey);
  if (rule === undefined) throw new Error(`golden ${sourceKey} rule is missing`);
  return rule;
}

function evaluatedCandidates(
  candidateAssertions: readonly FactAssertion[] = assertions,
): Candidate[] {
  return evaluateCandidates({
    assertions: candidateAssertions,
    policy,
    semanticFamily: selectSemanticFamily(candidateAssertions, policy),
    validAt: VALID_AT,
    knownAt: KNOWN_AT,
  });
}

describe("semantic-family selection boundary", () => {
  it("ignores effective intervals and chooses by rank, count, then lexical key", () => {
    const m365 = maturityAssertion("m365");
    const yardi = maturityAssertion("yardi");
    expect(semanticFamilyKey(m365)).toBe(semanticFamilyKey(yardi));
    expect(m365.semantic_key).not.toBe(yardi.semantic_key);

    const forecast: FactAssertion = {
      ...yardi,
      context: { ...yardi.context, scenario: "forecast" },
    };
    expect(selectSemanticFamily([forecast, forecast, m365], policy)).toBe(semanticFamilyKey(m365));

    const alpha: FactAssertion = {
      ...yardi,
      context: { ...yardi.context, scenario: "alpha" },
    };
    const omega: FactAssertion = {
      ...yardi,
      context: { ...yardi.context, scenario: "omega" },
    };
    const lexicalWinner = [semanticFamilyKey(alpha), semanticFamilyKey(omega)].sort((left, right) =>
      left.localeCompare(right),
    )[0];
    expect(selectSemanticFamily([omega, alpha], policy)).toBe(lexicalWinner);
  });
});

describe("review and staleness boundary", () => {
  it("preserves review ranking and treats age equal to the limit as fresh", () => {
    expect(
      ["rejected", "unreviewed", "verified", "approved"].map((state) =>
        reviewStateRank(state as FactAssertion["review_state"]),
      ),
    ).toEqual([-1, 0, 1, 2]);

    const m365 = maturityAssertion("m365");
    expect(
      evaluateReviewAndStaleness(
        { ...m365, review_state: "unreviewed" },
        sourceRule("m365"),
        m365.observed_at,
      ),
    ).toEqual(["REVIEW_REQUIRED"]);
    expect(
      evaluateReviewAndStaleness(
        { ...m365, review_state: "approved" },
        sourceRule("m365"),
        m365.observed_at,
      ),
    ).toEqual([]);

    const yardi = maturityAssertion("yardi");
    const tenSecondRule = { ...sourceRule("yardi"), max_age_seconds: 10 };
    expect(evaluateReviewAndStaleness(yardi, tenSecondRule, "2026-05-10T12:00:10Z")).toEqual([]);
    expect(evaluateReviewAndStaleness(yardi, tenSecondRule, "2026-05-10T12:00:11Z")).toEqual([
      "STALE_ASSERTION",
    ]);
    expect(
      evaluateReviewAndStaleness(
        { ...yardi, review_state: "rejected" },
        sourceRule("yardi"),
        yardi.observed_at,
      ),
    ).toEqual(["REVIEW_REQUIRED"]);
  });
});

describe("candidate eligibility and order boundary", () => {
  it("collects and orders every blocking reason without short-circuiting", () => {
    const yardi = maturityAssertion("yardi");
    const excluded: FactAssertion = {
      ...yardi,
      source_key: "unknown-source",
      recorded_at: "2026-07-03T00:00:00Z",
      context: {
        ...yardi.context,
        scenario: "forecast",
        effective_interval: {
          ...yardi.context.effective_interval,
          end: "2026-06-01T00:00:00Z",
        },
      },
    };
    const [candidate] = evaluateCandidates({
      assertions: [excluded],
      policy,
      semanticFamily: semanticFamilyKey(yardi),
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
    });

    expect(candidate?.blockingReasons).toEqual([
      "NO_APPROVED_AUTHORITY",
      "SEMANTIC_MISMATCH",
      "NOT_EFFECTIVE_AT_VALID_TIME",
      "NOT_KNOWN_AT_KNOWLEDGE_TIME",
    ]);
  });

  it("orders by rank, amendment, review, recorded time, and assertion id", () => {
    const yardi = maturityAssertion("yardi");
    const rule = sourceRule("yardi");
    const makeCandidate = (input: {
      id: string;
      amendment: number;
      review: FactAssertion["review_state"];
      recordedAt: string;
    }): Candidate => ({
      assertion: {
        ...yardi,
        assertion_id: input.id,
        amendment_priority: input.amendment,
        review_state: input.review,
        recorded_at: input.recordedAt,
      },
      rule,
      blockingReasons: [],
    });
    const highAmendment = makeCandidate({
      id: "a0000005-0000-5000-8000-000000000005",
      amendment: 2,
      review: "unreviewed",
      recordedAt: "2026-05-11T00:00:00Z",
    });
    const approved = makeCandidate({
      id: "a0000004-0000-5000-8000-000000000004",
      amendment: 1,
      review: "approved",
      recordedAt: "2026-05-11T00:00:00Z",
    });
    const verifiedNewest = makeCandidate({
      id: "a0000003-0000-5000-8000-000000000003",
      amendment: 1,
      review: "verified",
      recordedAt: "2026-05-13T00:00:00Z",
    });
    const verifiedLexicalFirst = makeCandidate({
      id: "a0000001-0000-5000-8000-000000000001",
      amendment: 1,
      review: "verified",
      recordedAt: "2026-05-12T00:00:00Z",
    });
    const verifiedLexicalLast = makeCandidate({
      id: "a0000002-0000-5000-8000-000000000002",
      amendment: 1,
      review: "verified",
      recordedAt: "2026-05-12T00:00:00Z",
    });
    const input = [
      verifiedLexicalLast,
      verifiedNewest,
      highAmendment,
      verifiedLexicalFirst,
      approved,
    ];
    const originalOrder = input.map((candidate) => candidate.assertion.assertion_id);

    expect(orderCandidates(input).map((candidate) => candidate.assertion.assertion_id)).toEqual([
      highAmendment.assertion.assertion_id,
      approved.assertion.assertion_id,
      verifiedNewest.assertion.assertion_id,
      verifiedLexicalFirst.assertion.assertion_id,
      verifiedLexicalLast.assertion.assertion_id,
    ]);
    expect(input.map((candidate) => candidate.assertion.assertion_id)).toEqual(originalOrder);

    const blockedHighAmendment: Candidate = {
      ...highAmendment,
      blockingReasons: ["REVIEW_REQUIRED"],
    };
    expect(
      selectEligibleCandidates([verifiedLexicalLast, blockedHighAmendment, approved]).map(
        (candidate) => candidate.assertion.assertion_id,
      ),
    ).toEqual([approved.assertion.assertion_id, verifiedLexicalLast.assertion.assertion_id]);
  });
});

describe("lineage grouping and corroboration boundary", () => {
  it("groups shared roots, annotates dependent carriers, and requires independent agreement", () => {
    const eligible = selectEligibleCandidates(evaluatedCandidates(maturityAssertions()));
    const grouped = groupCandidateLineages(eligible);

    expect(
      grouped.map((candidate) => ({
        source: candidate.candidate.assertion.source_key,
        group: candidate.lineageGroup,
        annotations: candidate.annotations,
      })),
    ).toEqual([
      { source: "m365", group: 0, annotations: [] },
      { source: "yardi", group: 1, annotations: [] },
      { source: "power-bi", group: 1, annotations: ["DEPENDENT_CARRIER"] },
    ]);

    const yardi = grouped.find((candidate) => candidate.candidate.assertion.source_key === "yardi");
    if (yardi === undefined) throw new Error("eligible yardi candidate is missing");
    expect(isIndependentlyCorroborated(yardi, grouped, policy.comparison)).toBe(false);

    const independent = groupCandidateLineages(
      eligible.map((candidate) =>
        candidate.assertion.source_key === "power-bi"
          ? {
              ...candidate,
              assertion: {
                ...candidate.assertion,
                lineage: {
                  ...candidate.assertion.lineage,
                  lineage_roots: ["lineage:independent:carrier"],
                },
              },
            }
          : candidate,
      ),
    );
    const independentYardi = independent.find(
      (candidate) => candidate.candidate.assertion.source_key === "yardi",
    );
    if (independentYardi === undefined) throw new Error("independent yardi candidate is missing");
    expect(isIndependentlyCorroborated(independentYardi, independent, policy.comparison)).toBe(
      true,
    );
  });

  it.each([
    { copyKind: "carried", transformerKeys: [] },
    {
      copyKind: "transformed",
      transformerKeys: ["power-bi.power-query", "power-bi.dax"],
    },
  ])(
    "does not count a $copyKind copy as independent and preserves its complete chain",
    ({ transformerKeys }) => {
      const yardi = maturityAssertion("yardi");
      const powerBi = maturityAssertion("power-bi");
      const copiedLineage = {
        producer_source_key: yardi.source_key,
        carrier_source_key: powerBi.source_key,
        transformer_keys: transformerKeys,
        lineage_roots: [`copy:${transformerKeys.length === 0 ? "carried" : "transformed"}`],
      };
      const grouped = groupCandidateLineages(
        selectEligibleCandidates(
          evaluatedCandidates([
            yardi,
            {
              ...powerBi,
              value: yardi.value,
              original_lexical_value: yardi.original_lexical_value,
              lineage: copiedLineage,
            },
          ]),
        ),
      );
      const selected = grouped.find(
        (candidate) => candidate.candidate.assertion.source_key === yardi.source_key,
      );
      const copy = grouped.find(
        (candidate) => candidate.candidate.assertion.source_key === powerBi.source_key,
      );
      if (selected === undefined || copy === undefined) {
        throw new Error("producer and copied candidates must remain eligible");
      }

      expect(new Set(grouped.map((candidate) => candidate.lineageGroup)).size).toBe(2);
      expect(
        isIndependentlyCorroborated(selected, grouped, policy.comparison, {
          minimum_independent_groups: 2,
          require_distinct_producer_sources: true,
        }),
      ).toBe(false);
      expect(copy.candidate.assertion.lineage).toEqual(copiedLineage);
    },
  );

  it("connects lineage groups transitively without mutating candidates", () => {
    const eligible = selectEligibleCandidates(evaluatedCandidates(maturityAssertions()));
    const roots = [["root:a"], ["root:a", "root:b"], ["root:b"]];
    const connected = eligible.map((candidate, index) => ({
      ...candidate,
      assertion: {
        ...candidate.assertion,
        lineage: {
          ...candidate.assertion.lineage,
          lineage_roots: roots[index] ?? candidate.assertion.lineage.lineage_roots,
        },
      },
    }));

    expect(groupCandidateLineages(connected).map((candidate) => candidate.lineageGroup)).toEqual([
      0, 0, 0,
    ]);
    expect(connected.map((candidate) => candidate.assertion.lineage.lineage_roots)).toEqual(roots);
  });
});

describe("conflict classification boundary", () => {
  it("classifies all eligible candidates relative to the selected value", () => {
    const grouped = groupCandidateLineages(
      selectEligibleCandidates(evaluatedCandidates(maturityAssertions())),
    );
    const selected = grouped[0];
    if (selected === undefined) throw new Error("selected candidate is missing");

    const conflict = classifyCandidateConflicts(selected, grouped, policy.comparison);
    expect(conflict.hasConflict).toBe(true);
    expect(
      conflict.candidates.map((candidate) => [
        candidate.candidate.candidate.assertion.source_key,
        candidate.disposition,
      ]),
    ).toEqual([
      ["m365", "selected"],
      ["yardi", "conflicting"],
      ["power-bi", "conflicting"],
    ]);

    const agreement = grouped.map((candidate) => ({
      ...candidate,
      candidate: {
        ...candidate.candidate,
        assertion: {
          ...candidate.candidate.assertion,
          value: selected.candidate.assertion.value,
        },
      },
    }));
    const agreementSelected = agreement[0];
    if (agreementSelected === undefined) throw new Error("agreement candidate is missing");
    const noConflict = classifyCandidateConflicts(agreementSelected, agreement, policy.comparison);
    expect(noConflict.hasConflict).toBe(false);
    expect(noConflict.candidates.map((candidate) => candidate.disposition)).toEqual([
      "selected",
      "supporting",
      "supporting",
    ]);
  });
});

describe("issue ordering boundary", () => {
  it("deduplicates every issue in the established resolver order", () => {
    const unordered: ResolutionIssueCode[] = [
      "REVIEW_REQUIRED",
      "VALUE_CONFLICT",
      "REQUIRED_EVIDENCE_UNAUTHORIZED",
      "REQUIRED_COVERAGE_STALE",
      "NO_APPROVED_AUTHORITY",
      "REQUIRED_COVERAGE_DENIED",
      "SELECTED_ASSERTION_UNAUTHORIZED",
      "NOT_KNOWN_AT_KNOWLEDGE_TIME",
      "DEPENDENT_CARRIER",
      "STALE_ASSERTION",
      "REQUIRED_COVERAGE_MISSING",
      "SEMANTIC_MISMATCH",
      "NOT_EFFECTIVE_AT_VALID_TIME",
      "REQUIRED_COVERAGE_PARTIAL",
      "VALUE_CONFLICT",
    ];

    expect(orderResolutionIssues(unordered)).toEqual([
      "REQUIRED_COVERAGE_DENIED",
      "REQUIRED_COVERAGE_MISSING",
      "REQUIRED_COVERAGE_PARTIAL",
      "REQUIRED_COVERAGE_STALE",
      "VALUE_CONFLICT",
      "DEPENDENT_CARRIER",
      "NO_APPROVED_AUTHORITY",
      "REVIEW_REQUIRED",
      "STALE_ASSERTION",
      "SEMANTIC_MISMATCH",
      "NOT_EFFECTIVE_AT_VALID_TIME",
      "NOT_KNOWN_AT_KNOWLEDGE_TIME",
      "SELECTED_ASSERTION_UNAUTHORIZED",
      "REQUIRED_EVIDENCE_UNAUTHORIZED",
    ]);
  });
});

describe("final resolution construction boundary", () => {
  it("preserves deterministic identity, member order, and fail-closed member projection", () => {
    const candidates = evaluatedCandidates();
    const eligibleCandidates = groupCandidateLineages(selectEligibleCandidates(candidates));
    const selectedCandidate = eligibleCandidates[0];
    if (selectedCandidate === undefined) throw new Error("selected candidate is missing");
    const conflictClassification = classifyCandidateConflicts(
      selectedCandidate,
      eligibleCandidates,
      policy.comparison,
    );
    const evaluatedCoverage = evaluateCoverage({ policy, snapshots: coverage, knownAt: KNOWN_AT });
    const originalCandidateOrder = candidates.map((candidate) => candidate.assertion.assertion_id);
    const baseInput = {
      assertions,
      policy,
      candidates,
      eligibleCandidates,
      selectedCandidate,
      conflictClassification,
      coverage: evaluatedCoverage.snapshots,
      memberCoverageReasons: [],
      issues: [
        "VALUE_CONFLICT",
        "DEPENDENT_CARRIER",
        "NO_APPROVED_AUTHORITY",
        "SEMANTIC_MISMATCH",
      ] as const,
      status: "conflicted" as const,
      validAt: VALID_AT,
      knownAt: KNOWN_AT,
      resolvedAt: undefined,
      resolutionId: undefined,
    };

    const result = buildFactResolution(baseInput);
    expect(result.resolution_id).toBe("e70782de-dbf4-5be3-a18b-d9e557467247");
    expect(result.members.map((member) => member.source_key)).toEqual([
      "m365",
      "yardi",
      "yardi",
      "power-bi",
      "monday",
      "monday",
    ]);
    expect(canonicalSha256(result)).toBe(
      "8b9effbcc54b7b234c9e5694a0253b027c739103d30838636495d99b4912f9c9",
    );
    expect(candidates.map((candidate) => candidate.assertion.assertion_id)).toEqual(
      originalCandidateOrder,
    );

    const unavailable = buildFactResolution({
      ...baseInput,
      selectedCandidate: undefined,
      conflictClassification: undefined,
      memberCoverageReasons: ["REQUIRED_COVERAGE_DENIED"],
      issues: ["REQUIRED_COVERAGE_DENIED"],
      status: "unavailable",
    });
    expect(new Set(unavailable.members.map((member) => member.disposition))).toEqual(
      new Set(["excluded"]),
    );
    expect(
      unavailable.members.every((member) => member.reasons[0] === "REQUIRED_COVERAGE_DENIED"),
    ).toBe(true);
  });
});

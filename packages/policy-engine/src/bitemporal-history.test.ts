import { type AuthorityPolicy, type FactAssertion, FactAssertionSchema } from "@vera/contracts";
import { canonicalSha256 } from "@vera/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadGoldenFixtureData } from "./fixtures/golden.js";
import { resolveFact } from "./resolver.js";

const YARDI_ASSERTION_ID = "b1111111-1111-5111-8111-111111111111";
const AMENDMENT_ASSERTION_ID = "b3333333-3333-5333-8333-333333333333";
const CORRECTION_ASSERTION_ID = "60000000-0000-4000-8000-000000000001";
const CORRECTION_REVISION_ID = "60000000-0000-4000-8000-000000000002";
const CORRECTION_EVIDENCE_ID = "60000000-0000-4000-8000-000000000003";

let history: FactAssertion[];
let policy: AuthorityPolicy;

beforeAll(async () => {
  const fixture = await loadGoldenFixtureData();
  const yardi = fixture.assertions.find(
    (assertion) => assertion.assertion_id === YARDI_ASSERTION_ID,
  );
  const amendment = fixture.assertions.find(
    (assertion) => assertion.assertion_id === AMENDMENT_ASSERTION_ID,
  );
  const maturityPolicy = fixture.policies.find(
    (candidate) => candidate.policy_key === "fixture.loan-maturity",
  );
  if (yardi === undefined || amendment === undefined || maturityPolicy === undefined) {
    throw new Error("golden maturity history is incomplete");
  }

  const lateCorrection = FactAssertionSchema.parse({
    ...amendment,
    assertion_id: CORRECTION_ASSERTION_ID,
    value: { kind: "date", value: "2030-06-30" },
    original_lexical_value: "2030-06-30",
    source_revision_id: CORRECTION_REVISION_ID,
    evidence_ids: [CORRECTION_EVIDENCE_ID],
    observed_at: "2026-08-03T09:00:00Z",
    recorded_at: "2026-08-03T09:05:00Z",
    amendment_priority: 200,
  });

  history = [yardi, amendment, lateCorrection];
  policy = {
    ...maturityPolicy,
    coverage_requirements: [],
    fail_closed_on_required_coverage: false,
  };
});

function resolve(historyAtRead: readonly FactAssertion[], validAt: string, knownAt: string) {
  return resolveFact({
    assertions: historyAtRead,
    policy,
    coverage: [],
    validAt,
    knownAt,
  });
}

function selectedSourceRevision(
  result: ReturnType<typeof resolve>,
  assertions: readonly FactAssertion[],
): string | undefined {
  return assertions.find((assertion) => assertion.assertion_id === result.selected?.assertion_id)
    ?.source_revision_id;
}

describe("bitemporal amendment history", () => {
  it("varies valid_at independently across the effective amendment boundary", () => {
    const beforeAmendment = resolve(history, "2026-05-01T00:00:00Z", "2026-08-04T00:00:00Z");
    const afterAmendment = resolve(history, "2026-07-01T00:00:00Z", "2026-08-04T00:00:00Z");

    expect(beforeAmendment.selected?.assertion_id).toBe(YARDI_ASSERTION_ID);
    expect(beforeAmendment.selected?.value).toEqual({ kind: "date", value: "2028-06-30" });
    expect(afterAmendment.selected?.assertion_id).toBe(CORRECTION_ASSERTION_ID);
    expect(afterAmendment.selected?.value).toEqual({ kind: "date", value: "2030-06-30" });
  });

  it("varies known_at independently for amendments, late ingestion, and corrections", () => {
    const beforeLateAmendment = resolve(history, "2026-07-01T00:00:00Z", "2026-05-31T23:59:59Z");
    const afterLateAmendment = resolve(history, "2026-07-01T00:00:00Z", "2026-07-31T23:59:59Z");
    const afterCorrection = resolve(history, "2026-07-01T00:00:00Z", "2026-08-04T00:00:00Z");

    expect(beforeLateAmendment.selected?.assertion_id).toBe(YARDI_ASSERTION_ID);
    expect(beforeLateAmendment.members.map((member) => member.assertion_id)).not.toContain(
      AMENDMENT_ASSERTION_ID,
    );
    expect(afterLateAmendment.selected?.assertion_id).toBe(AMENDMENT_ASSERTION_ID);
    expect(afterLateAmendment.members.map((member) => member.assertion_id)).not.toContain(
      CORRECTION_ASSERTION_ID,
    );
    expect(afterCorrection.selected?.assertion_id).toBe(CORRECTION_ASSERTION_ID);
    expect(selectedSourceRevision(afterLateAmendment, history)).toBe(
      "a3333333-3333-5333-8333-333333333333",
    );
    expect(selectedSourceRevision(afterCorrection, history)).toBe(CORRECTION_REVISION_ID);
  });

  it("reproduces a historical answer after a later source revision is ingested", () => {
    const validAt = "2026-07-01T00:00:00Z";
    const knownAt = "2026-07-31T23:59:59Z";
    const beforeCorrectionWasIngested = resolve(history.slice(0, 2), validAt, knownAt);
    const afterCorrectionWasIngested = resolve(history, validAt, knownAt);

    expect(afterCorrectionWasIngested).toEqual(beforeCorrectionWasIngested);
    expect(canonicalSha256(afterCorrectionWasIngested)).toBe(
      canonicalSha256(beforeCorrectionWasIngested),
    );
    expect(afterCorrectionWasIngested.members.map((member) => member.assertion_id)).not.toContain(
      CORRECTION_ASSERTION_ID,
    );
    expect(afterCorrectionWasIngested.issues).not.toContain("NOT_KNOWN_AT_KNOWLEDGE_TIME");
  });
});

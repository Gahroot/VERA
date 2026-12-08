import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createReferenceLinkAssertion,
  createReferenceLinkDecision,
  normalizeReferenceCode,
  parseReferenceCodeList,
  REFERENCE_LINK_REVIEW_PRIORITY,
  ReferenceLinkCatalogSchema,
  type ReferenceLinkRuleDefinition,
  ReferenceLinkRuleSchema,
  referenceLinkReviewState,
  resolveReferenceCodeList,
} from "./reference-links.js";
import { validateRelationshipAssertion } from "./relationship-assertions.js";
import { linkedReadFollowsReviewState } from "./relationship-paths.js";

const rule: ReferenceLinkRuleDefinition = {
  rule_key: "project.property-by-name",
  rule_version: "1.0.0",
  description: "A project named after its property belongs to it.",
  evidence: "test",
  match: "name",
  reference: { entity_type: "project", source_key: "monday", predicate_key: "project.name" },
  target: { entity_type: "property", predicate_keys: ["property.name"] },
  link: { predicate_key: "belongs-to", predicate_version: "1.0.0", reference_is: "subject" },
  max_targets_per_record: 3,
};
const match = {
  reference_entity_id: "00000000-0000-4000-8000-000000000001",
  target_entity_id: "00000000-0000-4000-8000-000000000002",
  source_revision_id: "00000000-0000-4000-8000-000000000003",
  source_key: "monday",
  lineage_roots: ["monday"],
  evidence_ids: ["00000000-0000-4000-8000-000000000004"],
  effective_start: "2026-09-01T00:00:00.000Z",
  observed_at: "2026-09-01T00:00:00.000Z",
  security_labels: ["confidential"],
};
const recordedAt = "2026-09-30T00:00:00.000Z";

describe("reference links", () => {
  it("publishes an exact code match verified and a name match as an unfollowed suggestion", () => {
    expect(referenceLinkReviewState("exact_code")).toBe("verified");
    expect(referenceLinkReviewState("name")).toBe("unreviewed");
    expect(linkedReadFollowsReviewState(referenceLinkReviewState("name"))).toBe(false);

    const suggestion = createReferenceLinkAssertion({ rule, match, recordedAt });
    expect(suggestion.review_state).toBe("unreviewed");
    expect(suggestion.subject).toMatchObject({ entity_id: match.reference_entity_id });
    expect(suggestion.object).toMatchObject({ entity_id: match.target_entity_id });
    expect(() => validateRelationshipAssertion(suggestion)).not.toThrow();
    const code = createReferenceLinkAssertion({
      rule: { ...rule, match: "exact_code" },
      match,
      recordedAt,
    });
    expect(code.review_state).toBe("verified");
  });

  it("proposes the identical assertion when re-run over the same revision", () => {
    const first = createReferenceLinkAssertion({ rule, match, recordedAt });
    const again = createReferenceLinkAssertion({ rule, match, recordedAt: "2026-10-01T00:00:00Z" });

    expect(again.assertion_id).toBe(first.assertion_id);
    expect(again.relationship_key).toBe(first.relationship_key);
  });

  it.each(["approved", "rejected"] as const)(
    "records a %s decision as an outranking amendment of the same relationship",
    (decision) => {
      const suggestion = createReferenceLinkAssertion({ rule, match, recordedAt });
      const decided = createReferenceLinkDecision({
        suggestion,
        decision,
        decidedBy: "steward@example.test",
        decidedAt: "2026-10-01T00:00:00.000Z",
      });

      expect(decided.review_state).toBe(decision);
      expect(decided.relationship_key).toBe(suggestion.relationship_key);
      expect(decided.supersedes_assertion_id).toBe(suggestion.assertion_id);
      expect(decided.amendment_priority).toBe(REFERENCE_LINK_REVIEW_PRIORITY);
      expect(decided.assertion_id).not.toBe(suggestion.assertion_id);
      expect(linkedReadFollowsReviewState(decided.review_state)).toBe(decision === "approved");
    },
  );

  it("refuses to decide anything but an unreviewed suggestion", () => {
    const verified = createReferenceLinkAssertion({
      rule: { ...rule, match: "exact_code" },
      match,
      recordedAt,
    });

    expect(() =>
      createReferenceLinkDecision({
        suggestion: verified,
        decision: "rejected",
        decidedBy: "steward@example.test",
        decidedAt: recordedAt,
      }),
    ).toThrow();
  });

  it("parses the checked-in rule catalog, whose links fit their predicate signatures", () => {
    const catalog = ReferenceLinkCatalogSchema.parse(
      JSON.parse(readFileSync(new URL("./fixtures/reference-link-rules.v1.json", import.meta.url), "utf8")),
    );

    for (const catalogRule of catalog.rules) {
      const assertion = createReferenceLinkAssertion({ rule: catalogRule, match, recordedAt });
      expect(() => validateRelationshipAssertion(assertion)).not.toThrow();
    }
  });
});

describe("stated Yardi code on a Monday loan", () => {
  it("links exactly by code to one Yardi property as a verified secures edge", () => {
    const catalog = ReferenceLinkCatalogSchema.parse(
      JSON.parse(readFileSync(new URL("./fixtures/reference-link-rules.v1.json", import.meta.url), "utf8")),
    );
    const rule = catalog.rules.find(
      (candidate) => candidate.rule_key === "loan.collateral-by-stated-yardi-code",
    );
    expect(rule).toMatchObject({
      match: "exact_code",
      reference: {
        entity_type: "loan",
        source_key: "monday",
        predicate_key: "loan.property-yardi-code",
      },
      target: {
        entity_type: "property",
        predicate_keys: ["property.yardi_code"],
        source_key: "yardi",
      },
      link: { predicate_key: "secures", reference_is: "object" },
      max_targets_per_record: 1,
    });
    expect(rule?.code_list).toBeUndefined();
    expect(referenceLinkReviewState("exact_code")).toBe("verified");
  });
});

describe("code lists in a name", () => {
  const catalog = ReferenceLinkCatalogSchema.parse(
    JSON.parse(readFileSync(new URL("./fixtures/reference-link-rules.v1.json", import.meta.url), "utf8")),
  );
  const codeRule = catalog.rules.find(
    (candidate) => candidate.rule_key === "loan.collateral-codes-in-yardi-loan-name",
  );
  if (codeRule?.code_list === undefined) throw new Error("missing code-list rule");
  const codeList = codeRule.code_list;
  const NORTH = "00000000-0000-4000-8000-0000000000a1";
  const SOUTH = "00000000-0000-4000-8000-0000000000a2";
  const TWIN = "00000000-0000-4000-8000-0000000000a3";
  // The ledger's codes, as the repository indexes them: normalized code to canonical properties.
  const ledger = new Map<string, readonly string[]>([
    ["zz100nb", [NORTH]],
    ["zz200sb", [SOUTH]],
    ["zzshared", [NORTH, TWIN]],
  ]);
  const resolve = (value: string, targetsByCode = ledger) =>
    resolveReferenceCodeList({
      value,
      codeList,
      maxTargets: codeRule.max_targets_per_record,
      targetsByCode,
    });

  it("links every coded property when each code names exactly one", () => {
    expect(resolve("100 & 200 Example Rd (zz100nb & zz200sb)")).toEqual({
      status: "matched",
      codes: ["zz100nb", "zz200sb"],
      targets: [
        { code: "zz100nb", target_entity_id: NORTH },
        { code: "zz200sb", target_entity_id: SOUTH },
      ],
    });
    expect(referenceLinkReviewState(codeRule.match)).toBe("verified");
  });

  it("publishes nothing when one code names no property", () => {
    expect(resolve("Example Rd (zz100nb & zz999xx)")).toEqual({
      status: "unmatched",
      codes: ["zz100nb", "zz999xx"],
      unmatched_codes: ["zz999xx"],
    });
  });

  it("publishes nothing when the coded property is missing from the ledger", () => {
    // The property is known elsewhere (a board record), but no ledger record carries the code.
    const withoutSouth = new Map([...ledger].filter(([code]) => code !== "zz200sb"));

    expect(resolve("Example Rd (zz100nb & zz200sb)", withoutSouth)).toMatchObject({
      status: "unmatched",
      unmatched_codes: ["zz200sb"],
    });
  });

  it("publishes nothing when a code names two properties", () => {
    expect(resolve("Example Rd (zz200sb & zzshared)")).toEqual({
      status: "over_cap",
      codes: ["zz200sb", "zzshared"],
      ambiguous_codes: ["zzshared"],
      target_count: 3,
    });
  });

  it.each([
    "Example Line of Credit",
    "Example Line of Credit (Tranche A)",
    "Example (zz100nb) and (zz200sb)",
    "Example ()",
    "Example (zz100nb",
  ])("skips %j, which has no single code list", (value) => {
    expect(resolve(value)).toEqual({ status: "skipped" });
  });

  it("matches quoted and differently cased codes", () => {
    expect(parseReferenceCodeList(`Example ( "ZZ100NB" ,  'Zz200Sb' )`, codeList)).toEqual([
      "zz100nb",
      "zz200sb",
    ]);
    expect(resolve(`Example ("ZZ100NB" & zz200SB)`)).toMatchObject({ status: "matched" });
    expect(normalizeReferenceCode(' "PB100" ')).toBe("pb100");
  });

  it("proposes identical assertion ids when re-run", () => {
    const run = (at: string) => {
      const resolution = resolve("100 & 200 Example Rd (zz100nb & zz200sb)");
      if (resolution.status !== "matched") throw new Error("expected a match");
      return resolution.targets.map(
        (target) =>
          createReferenceLinkAssertion({
            rule: codeRule,
            match: { ...match, target_entity_id: target.target_entity_id },
            recordedAt: at,
          }).assertion_id,
      );
    };

    const first = run(recordedAt);
    expect(run("2026-10-20T00:00:00.000Z")).toEqual(first);
    expect(new Set(first).size).toBe(2);
  });

  it("links the loan as the secured object of each property", () => {
    const assertion = createReferenceLinkAssertion({ rule: codeRule, match, recordedAt });

    expect(assertion).toMatchObject({
      predicate_key: "secures",
      subject: { entity_type: "property", entity_id: match.target_entity_id },
      object: { entity_type: "loan", entity_id: match.reference_entity_id },
      review_state: "verified",
    });
  });

  it("requires a code list exactly on code-list rules", () => {
    expect(ReferenceLinkRuleSchema.safeParse({ ...codeRule, code_list: undefined }).success).toBe(
      false,
    );
    expect(ReferenceLinkRuleSchema.safeParse({ ...rule, code_list: codeList }).success).toBe(false);
    expect(
      ReferenceLinkRuleSchema.safeParse({
        ...codeRule,
        code_list: { ...codeList, code_pattern: "(" },
      }).success,
    ).toBe(false);
  });
});

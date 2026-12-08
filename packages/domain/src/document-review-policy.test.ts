import { describe, expect, it } from "vitest";
import {
  DOCUMENT_REVIEW_FACT_DEFINITIONS,
  documentReviewAuthorityPolicies,
} from "./document-review-policy.js";
import { canonicalSha256 } from "./semantic-key.js";

const configuration = {
  sourceKey: "m365",
  version: "1.0.0",
  ownershipRef: { key: "synthetic.document-owner", version: "1.0.0" },
  effectiveFrom: "2026-01-01T00:00:00.000Z",
  effectiveTo: null,
  maxAgeSeconds: 86400,
  coverageScopes: ["m365.synthetic.document-review"],
};

describe("reviewed document catalog", () => {
  it("registers only the approved three fields, with dates typed as dates", () => {
    expect(
      DOCUMENT_REVIEW_FACT_DEFINITIONS.map(({ predicate_key, value_type }) => [
        predicate_key,
        value_type,
      ]),
    ).toEqual([
      ["document.class", "text"],
      ["document.effective-date", "date"],
      ["document.execution-status", "text"],
    ]);
    for (const definition of DOCUMENT_REVIEW_FACT_DEFINITIONS) {
      expect(definition.review_rule).toBe("approved");
      expect(definition.evidence_required).toBe(true);
      expect(definition.entity_type).toBe("document");
    }
  });

  it("binds exact, non-provisional resolution to approved source evidence", () => {
    const policies = documentReviewAuthorityPolicies(configuration);
    expect(policies).toHaveLength(3);
    for (const { content_sha256, ...policy } of policies) {
      expect(content_sha256).toBe(canonicalSha256(policy));
      expect(policy.source_rules).toEqual([
        {
          source_key: "m365",
          rank: 1,
          role: "authority",
          review_required: "approved",
          max_age_seconds: 86400,
        },
      ]);
      expect(policy.conflict_behavior).toBe("abstain");
      expect(policy.allow_provisional).toBe(false);
      expect(policy.ownership_ref).toEqual(configuration.ownershipRef);
      expect(policy.effective_from).toBe(configuration.effectiveFrom);
      expect(policy.effective_to).toBeNull();
      expect(policy.coverage_requirements).toEqual([
        {
          source_key: "m365",
          scope_key: configuration.coverageScopes[0],
          required: true,
          max_age_seconds: 86400,
        },
      ]);
      expect(policy.fail_closed_on_required_coverage).toBe(true);
    }
    expect(documentReviewAuthorityPolicies(configuration)).toEqual(policies);
    expect(
      documentReviewAuthorityPolicies({ ...configuration, sourceKey: "another-source" }),
    ).not.toEqual(policies);
    expect(() =>
      documentReviewAuthorityPolicies({ ...configuration, sourceKey: "unapproved source" }),
    ).toThrow();
    expect(() =>
      documentReviewAuthorityPolicies({ ...configuration, coverageScopes: [] }),
    ).toThrow();
    expect(() => documentReviewAuthorityPolicies({ ...configuration, maxAgeSeconds: 0 })).toThrow();
    expect(() =>
      documentReviewAuthorityPolicies({
        ...configuration,
        effectiveTo: configuration.effectiveFrom,
      }),
    ).toThrow();
  });
});

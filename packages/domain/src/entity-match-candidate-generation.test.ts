import { describe, expect, it, vi } from "vitest";
import {
  type DeterministicEntityMatchRule,
  type EntityMatchSourceRecord,
  generateEntityMatchCandidates,
} from "./entity-match-candidate-generation.js";

const PROPERTY_ONE = {
  canonical_id: "10000000-0000-4000-8000-000000000001",
  entity_type: "property" as const,
};
const PROPERTY_TWO = {
  canonical_id: "10000000-0000-4000-8000-000000000002",
  entity_type: "property" as const,
};
const PROPERTY_THREE = {
  canonical_id: "10000000-0000-4000-8000-000000000003",
  entity_type: "property" as const,
};
const PERSON = {
  canonical_id: "10000000-0000-4000-8000-000000000004",
  entity_type: "person" as const,
};
const RECORDED_AT = "2026-08-03T12:00:00.000Z";

function source(
  entity: EntityMatchSourceRecord["entity"],
  features: EntityMatchSourceRecord["features"],
  evidenceSuffix: string,
  securityLabels: string[] = [],
): EntityMatchSourceRecord {
  return {
    entity,
    features,
    evidence_revision_ids: [`20000000-0000-4000-8000-${evidenceSuffix}`],
    security_labels: securityLabels,
  };
}

const EXACT_IDENTIFIER_RULE: DeterministicEntityMatchRule = {
  generator_key: "property.source-identifier",
  generator_version: "1.0.0",
  generation_method: "exact_identifier",
  match_feature_keys: ["source_property_id"],
};

function generate(
  records: readonly EntityMatchSourceRecord[],
  deterministicRules: readonly DeterministicEntityMatchRule[] = [EXACT_IDENTIFIER_RULE],
) {
  return generateEntityMatchCandidates({
    records,
    deterministic_rules: deterministicRules,
    recorded_at: RECORDED_AT,
    recorded_by: "entity-matcher",
  });
}

describe("entity match candidate generation", () => {
  it("generates the same deterministic review proposal regardless of input order", () => {
    const records = [
      source(
        PROPERTY_ONE,
        { source_property_id: "yardi:100", ignored_name: "One Main" },
        "000000000001",
        ["restricted.identity"],
      ),
      source(
        PROPERTY_TWO,
        { source_property_id: "yardi:100", ignored_name: "1 Main Street" },
        "000000000002",
        ["internal", "restricted.identity"],
      ),
      source(PROPERTY_THREE, { source_property_id: "yardi:300" }, "000000000003"),
    ];

    const forward = generate(records);
    const reversed = generate([...records].reverse());

    expect(forward).toEqual(reversed);
    expect(forward).toHaveLength(1);
    expect(forward[0]).toMatchObject({
      left_entity: PROPERTY_ONE,
      right_entity: PROPERTY_TWO,
      generation_method: "exact_identifier",
      generator_key: "property.source-identifier",
      features: { source_property_id: "yardi:100" },
      score: 1,
      proposed_action: "merge",
      decision: "proposed",
      review: {
        status: "pending",
        required_reviewer_roles: ["data_steward"],
        approvals: [],
      },
      evidence_revision_ids: [
        "20000000-0000-4000-8000-000000000001",
        "20000000-0000-4000-8000-000000000002",
      ],
      security_labels: ["internal", "restricted.identity"],
    });
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward[0]?.features)).toBe(true);
  });

  it("uses the strongest matching deterministic rule and retains its governed features", () => {
    const governedRule: DeterministicEntityMatchRule = {
      generator_key: "property.address-and-postal",
      generator_version: "2.0.0",
      generation_method: "governed_rule",
      match_feature_keys: ["normalized_address", "postal_code"],
    };
    const records = [
      source(
        PROPERTY_ONE,
        {
          normalized_address: "1 main st",
          postal_code: "02110",
          source_property_id: "yardi:100",
        },
        "000000000001",
      ),
      source(
        PROPERTY_TWO,
        {
          normalized_address: "1 main st",
          postal_code: "02110",
          source_property_id: "yardi:100",
        },
        "000000000002",
      ),
    ];

    const [candidate] = generate(records, [governedRule, EXACT_IDENTIFIER_RULE]);

    expect(candidate).toMatchObject({
      generation_method: "exact_identifier",
      generator_key: "property.source-identifier",
      features: { source_property_id: "yardi:100" },
      score: 1,
      proposed_action: "merge",
      decision: "proposed",
    });
  });

  it("blocks a candidate when strong identifiers conflict", () => {
    const rule: DeterministicEntityMatchRule = {
      generator_key: "property.address-review",
      generator_version: "1.0.0",
      generation_method: "governed_rule",
      match_feature_keys: ["normalized_address"],
      conflicting_feature_keys: ["yardi_code"],
    };
    const [candidate] = generate(
      [
        source(
          PROPERTY_ONE,
          { normalized_address: "1 main st", yardi_code: "A-100" },
          "000000000001",
        ),
        source(
          PROPERTY_TWO,
          { normalized_address: "1 main st", yardi_code: "B-200" },
          "000000000002",
        ),
      ],
      [rule],
    );

    expect(candidate).toMatchObject({
      proposed_action: "keep_separate",
      features: {
        "identity.conflict.blocked": true,
        "yardi_code.left": "A-100",
        "yardi_code.right": "B-200",
      },
    });
  });

  it("does not match missing, null, or differently typed deterministic features", () => {
    const records = [
      source(PROPERTY_ONE, { source_property_id: null }, "000000000001"),
      source(PROPERTY_TWO, { source_property_id: null }, "000000000002"),
      source(PROPERTY_THREE, {}, "000000000003"),
      source(PERSON, { source_property_id: "yardi:100" }, "000000000004"),
    ];

    expect(generate(records)).toEqual([]);
  });

  it("optionally scores blocked unresolved pairs and stores the model features", () => {
    const records = [
      source(PROPERTY_ONE, { postal_code: "02110", normalized_name: "one main" }, "000000000001"),
      source(PROPERTY_TWO, { postal_code: "02110", normalized_name: "1 main" }, "000000000002"),
      source(PROPERTY_THREE, { postal_code: "99999", normalized_name: "other" }, "000000000003"),
    ];
    const scorePair = vi.fn(() => ({
      score: 0.94,
      features: {
        name_jaro_winkler: 0.91,
        postal_code_exact: true,
      },
    }));

    const candidates = generateEntityMatchCandidates({
      records,
      deterministic_rules: [],
      probabilistic_generator: {
        generator_key: "property-linkage-model",
        generator_version: "3.1.0",
        blocking_feature_keys: ["postal_code"],
        minimum_score: 0.9,
        score_pair: scorePair,
      },
      recorded_at: RECORDED_AT,
      recorded_by: "entity-matcher",
    });

    expect(scorePair).toHaveBeenCalledTimes(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      left_entity: PROPERTY_ONE,
      right_entity: PROPERTY_TWO,
      generation_method: "probabilistic_model",
      score: 0.94,
      features: {
        name_jaro_winkler: 0.91,
        postal_code_exact: true,
      },
      proposed_action: "review",
      decision: "proposed",
    });
  });

  it("does not publish model scores below the governed threshold", () => {
    const records = [
      source(PROPERTY_ONE, { postal_code: "02110" }, "000000000001"),
      source(PROPERTY_TWO, { postal_code: "02110" }, "000000000002"),
    ];

    const candidates = generateEntityMatchCandidates({
      records,
      probabilistic_generator: {
        generator_key: "property-linkage-model",
        generator_version: "3.1.0",
        blocking_feature_keys: ["postal_code"],
        minimum_score: 0.9,
        score_pair: () => ({ score: 0.89, features: { postal_code_exact: true } }),
      },
      recorded_at: RECORDED_AT,
      recorded_by: "entity-matcher",
    });

    expect(candidates).toEqual([]);
  });

  it("does not invoke a model for pairs already selected by a deterministic rule", () => {
    const records = [
      source(
        PROPERTY_ONE,
        { source_property_id: "yardi:100", postal_code: "02110" },
        "000000000001",
      ),
      source(
        PROPERTY_TWO,
        { source_property_id: "yardi:100", postal_code: "02110" },
        "000000000002",
      ),
    ];
    const scorePair = vi.fn(() => ({ score: 1, features: { postal_code_exact: true } }));

    const candidates = generateEntityMatchCandidates({
      records,
      deterministic_rules: [EXACT_IDENTIFIER_RULE],
      probabilistic_generator: {
        generator_key: "property-linkage-model",
        generator_version: "3.1.0",
        blocking_feature_keys: ["postal_code"],
        minimum_score: 0,
        score_pair: scorePair,
      },
      recorded_at: RECORDED_AT,
      recorded_by: "entity-matcher",
    });

    expect(scorePair).not.toHaveBeenCalled();
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.generation_method).toBe("exact_identifier");
  });

  it("rejects duplicate canonical entity source records", () => {
    const duplicate = source(PROPERTY_ONE, { source_property_id: "yardi:100" }, "000000000001");

    expect(() => generate([duplicate, duplicate])).toThrow(/unique canonical entity IDs/u);
  });
});

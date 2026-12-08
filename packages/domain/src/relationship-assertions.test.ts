import { describe, expect, it } from "vitest";
import {
  createRelationshipKey,
  type RelationshipAssertion,
  RelationshipAssertionSchema,
} from "./relationship-assertions.js";

const SUBJECT = {
  kind: "entity" as const,
  entity_id: "10000000-0000-4000-8000-000000000001",
  entity_type: "legal_entity" as const,
};
const OBJECT = {
  kind: "entity" as const,
  entity_id: "10000000-0000-4000-8000-000000000002",
  entity_type: "property" as const,
};

function assertion(overrides: Partial<RelationshipAssertion> = {}): RelationshipAssertion {
  return {
    assertion_id: "20000000-0000-4000-8000-000000000001",
    relationship_key: createRelationshipKey(SUBJECT, "owns", OBJECT),
    subject: SUBJECT,
    predicate_key: "owns",
    predicate_version: "1.0.0",
    object: OBJECT,
    assertion_state: "asserted",
    effective_interval: {
      start: "2026-01-01T00:00:00.000Z",
      end: null,
    },
    source_revision_id: "30000000-0000-4000-8000-000000000001",
    source_key: "fixture.relationships",
    evidence_ids: ["40000000-0000-4000-8000-000000000001"],
    lineage: {
      producer_source_key: "fixture.relationships",
      carrier_source_key: "fixture.relationships",
      transformer_keys: [],
      lineage_roots: ["fixture:relationship-1"],
    },
    observed_at: "2026-02-01T00:00:00.000Z",
    recorded_at: "2026-02-01T00:01:00.000Z",
    extraction_version: "1.0.0",
    normalization_version: "1.0.0",
    review_state: "verified",
    security_labels: ["restricted.relationships"],
    amendment_priority: 0,
    supersedes_assertion_id: null,
    ...overrides,
  };
}

describe("relationship assertion contract", () => {
  it("accepts a canonical, effective-dated and evidenced relationship", () => {
    expect(RelationshipAssertionSchema.parse(assertion())).toEqual(assertion());
  });

  it("rejects a key that does not identify the endpoints and predicate", () => {
    expect(() =>
      RelationshipAssertionSchema.parse(assertion({ relationship_key: "a".repeat(64) })),
    ).toThrow(/relationship key/u);
  });

  it("rejects endpoint types forbidden by the governed predicate", () => {
    const object = { ...OBJECT, entity_type: "loan" as const };
    expect(() =>
      RelationshipAssertionSchema.parse(
        assertion({
          object,
          relationship_key: createRelationshipKey(SUBJECT, "owns", object),
        }),
      ),
    ).toThrow(/endpoint types/u);
  });

  it("requires retractions to append a superseding history row", () => {
    expect(() =>
      RelationshipAssertionSchema.parse(assertion({ assertion_state: "retracted" })),
    ).toThrow(/retraction/u);
  });
});

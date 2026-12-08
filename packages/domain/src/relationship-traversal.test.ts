import type { EntityProfile } from "@vera/contracts";
import { describe, expect, it } from "vitest";
import { createRelationshipKey, type RelationshipAssertion } from "./relationship-assertions.js";
import {
  MAX_RELATIONSHIP_TRAVERSAL_DEPTH,
  projectAuthorizedRelationshipEdge,
  RelationshipTraversalRequestSchema,
  resolveEffectiveRelationshipAssertions,
} from "./relationship-traversal.js";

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
    effective_interval: { start: "2026-01-01T00:00:00.000Z", end: null },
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
    security_labels: ["relationship.read"],
    amendment_priority: 0,
    supersedes_assertion_id: null,
    ...overrides,
  };
}

function entity(
  entityId: string,
  entityType: EntityProfile["entity_type"],
  securityLabels: string[] = [],
): EntityProfile {
  return {
    entity_id: entityId,
    entity_type: entityType,
    display_name: entityId,
    external_identifiers: {},
    security_labels: securityLabels,
    property_attribution: { status: "unavailable" },
  };
}

describe("relationship traversal policy", () => {
  it("bounds depth and rejects non-entity lineage predicates", () => {
    expect(
      RelationshipTraversalRequestSchema.parse({
        root_entity_id: SUBJECT.entity_id,
        valid_at: "2026-03-01T00:00:00.000Z",
        known_at: "2026-03-01T00:00:00.000Z",
      }).max_depth,
    ).toBe(1);
    expect(() =>
      RelationshipTraversalRequestSchema.parse({
        root_entity_id: SUBJECT.entity_id,
        predicate_keys: ["sourced-from"],
        valid_at: "2026-03-01T00:00:00.000Z",
        known_at: "2026-03-01T00:00:00.000Z",
        max_depth: MAX_RELATIONSHIP_TRAVERSAL_DEPTH + 1,
      }),
    ).toThrow();
  });

  it("resolves globally before authorization and never falls back to an older assertion", () => {
    const older = assertion();
    const selected = assertion({
      assertion_id: "20000000-0000-4000-8000-000000000002",
      recorded_at: "2026-02-02T00:01:00.000Z",
      security_labels: ["relationship.hidden"],
    });
    const [winner] = resolveEffectiveRelationshipAssertions([older, selected]);
    expect(winner?.assertion_id).toBe(selected.assertion_id);
    if (winner === undefined) throw new Error("expected a selected relationship assertion");

    expect(
      projectAuthorizedRelationshipEdge(
        {
          assertion: winner,
          sourceEntity: entity(SUBJECT.entity_id, SUBJECT.entity_type),
          targetEntity: entity(OBJECT.entity_id, OBJECT.entity_type),
          evidenceSecurityLabels: [[]],
          direction: "outbound",
          depth: 1,
        },
        ["relationship.read"],
      ),
    ).toBeNull();
  });

  it("requires authorization for endpoints, assertion, and every evidence item", () => {
    const projected = projectAuthorizedRelationshipEdge(
      {
        assertion: assertion(),
        sourceEntity: entity(SUBJECT.entity_id, SUBJECT.entity_type, ["entity.source"]),
        targetEntity: entity(OBJECT.entity_id, OBJECT.entity_type, ["entity.target"]),
        evidenceSecurityLabels: [["evidence.read"]],
        direction: "outbound",
        depth: 1,
      },
      ["relationship.read", "entity.source", "entity.target", "evidence.read"],
    );

    expect(projected).toMatchObject({
      source_entity: { entity_id: SUBJECT.entity_id },
      target_entity: { entity_id: OBJECT.entity_id },
      provenance: {
        assertion_id: "20000000-0000-4000-8000-000000000001",
        evidence_ids: ["40000000-0000-4000-8000-000000000001"],
      },
    });
    expect(projected).not.toHaveProperty("source_entity.security_labels");
    expect(projected).not.toHaveProperty("source_entity.property_attribution");
    expect(projected).not.toHaveProperty("target_entity.property_attribution");
  });
});

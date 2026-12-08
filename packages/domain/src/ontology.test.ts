import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DOMAIN_ENTITY_TYPES,
  DOMAIN_ONTOLOGY,
  DOMAIN_ONTOLOGY_VERSION,
  DomainOntologySchema,
  getDomainEntityDefinition,
  getDomainRelationships,
} from "./ontology.js";

describe("domain ontology", () => {
  it("publishes one versioned definition for every supported entity type", () => {
    expect(DOMAIN_ONTOLOGY.version).toBe(DOMAIN_ONTOLOGY_VERSION);
    expect(DOMAIN_ONTOLOGY.entities.map((entity) => entity.entity_type)).toEqual(
      DOMAIN_ENTITY_TYPES,
    );
    expect(
      DOMAIN_ONTOLOGY.entities.every((entity) => entity.version === DOMAIN_ONTOLOGY_VERSION),
    ).toBe(true);
  });

  it("is deeply immutable", () => {
    expect(Object.isFrozen(DOMAIN_ONTOLOGY)).toBe(true);
    expect(Object.isFrozen(DOMAIN_ONTOLOGY.entities)).toBe(true);
    expect(Object.isFrozen(DOMAIN_ONTOLOGY.relationships[0])).toBe(true);
  });

  it("looks up definitions and relationships through validated entity types", () => {
    expect(getDomainEntityDefinition("loan").kind).toBe("agreement");
    expect(getDomainRelationships("covenant").map((item) => item.relationship_key)).toContain(
      "loan.governed_by_covenant",
    );
    expect(() => getDomainEntityDefinition("building")).toThrow(z.ZodError);
  });

  it("models a loan draw as a loan-scoped advance of proceeds", () => {
    const draw = getDomainEntityDefinition("loan-draw");
    expect(draw.kind).toBe("transaction");
    expect(draw.fact_namespace).toBe("loan-draw");
    expect(draw.identity_guidance).toMatch(/draw number scoped to its loan/u);
    const [funding] = getDomainRelationships("loan-draw");
    expect(funding).toMatchObject({
      relationship_key: "loan.funded_by_draw",
      source_type: "loan",
      target_types: ["loan-draw"],
      sources_per_target: { minimum: 0, maximum: "one" },
    });
    expect(getDomainRelationships("loan").map((item) => item.relationship_key)).toContain(
      "loan.funded_by_draw",
    );
  });

  it("rejects duplicate or incomplete entity registries", () => {
    const candidate = structuredClone(DOMAIN_ONTOLOGY);
    const [firstEntity] = candidate.entities;
    if (firstEntity === undefined) throw new Error("fixture must contain an entity");
    candidate.entities[1] = firstEntity;

    const result = DomainOntologySchema.safeParse(candidate);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining([
          "entity types must be unique",
          "missing entity definition for person",
        ]),
      );
    }
  });

  it("rejects mixed contract versions", () => {
    const candidate = structuredClone(DOMAIN_ONTOLOGY);
    const [firstRelationship] = candidate.relationships;
    if (firstRelationship === undefined) throw new Error("fixture must contain a relationship");
    firstRelationship.version = "2.0.0";

    const result = DomainOntologySchema.safeParse(candidate);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(
        "relationship definition version must equal ontology version",
      );
    }
  });
});

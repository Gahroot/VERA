import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DomainEntityType } from "./ontology.js";
import { DOMAIN_ENTITY_TYPES } from "./ontology.js";
import {
  getRelationshipPredicateDefinition,
  PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS,
  RELATIONSHIP_PREDICATE_CATALOG,
  RELATIONSHIP_PREDICATE_KEYS,
  RELATIONSHIP_PREDICATE_VERSION,
  RelationshipPredicateCatalogSchema,
  relationshipPredicateAllowsEndpoints,
} from "./relationship-predicates.js";

const entity = (entityType: DomainEntityType) => ({
  kind: "entity" as const,
  entity_type: entityType,
});

describe("relationship predicate contracts", () => {
  it("adds evidenced account containment only at version 1.2.0", () => {
    for (const version of ["1.0.0", "1.1.0"]) {
      expect(
        relationshipPredicateAllowsEndpoints(
          "belongs-to",
          entity("account"),
          entity("account"),
          version,
        ),
      ).toBe(false);
    }
    expect(
      relationshipPredicateAllowsEndpoints(
        "belongs-to",
        entity("account"),
        entity("account"),
        "1.2.0",
      ),
    ).toBe(true);
    expect(
      relationshipPredicateAllowsEndpoints(
        "belongs-to",
        entity("account"),
        entity("property"),
        "1.2.0",
      ),
    ).toBe(false);
    const old = getRelationshipPredicateDefinition("belongs-to", "1.1.0");
    const current = getRelationshipPredicateDefinition("belongs-to", "1.2.0");
    expect(current.signatures).toHaveLength(old.signatures.length + 1);
    expect(current.signatures.slice(0, old.signatures.length)).toEqual(old.signatures);
    expect({
      ...current,
      version: old.version,
      status: old.status,
      signatures: old.signatures,
    }).toEqual(old);
  });
  it("publishes every required predicate once at one contract version", () => {
    expect(RELATIONSHIP_PREDICATE_CATALOG.version).toBe(RELATIONSHIP_PREDICATE_VERSION);
    expect(
      RELATIONSHIP_PREDICATE_CATALOG.predicates.map((predicate) => predicate.predicate_key),
    ).toEqual(RELATIONSHIP_PREDICATE_KEYS);
    expect(
      RELATIONSHIP_PREDICATE_CATALOG.predicates.every(
        (predicate) => predicate.version === RELATIONSHIP_PREDICATE_VERSION,
      ),
    ).toBe(true);
  });

  it("publishes a new version additively and keeps superseded versions resolvable", () => {
    const superseded = PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS["1.0.0"];
    if (superseded === undefined) throw new Error("superseded catalog must stay published");
    expect(superseded.status).toBe("superseded");
    expect(RELATIONSHIP_PREDICATE_CATALOG.status).toBe("active");

    // The new version only adds; every predicate the old version published survives unchanged
    // apart from its lifecycle fields, so recorded assertions keep their meaning.
    for (const old of superseded.predicates) {
      const current = getRelationshipPredicateDefinition(old.predicate_key, "1.1.0");
      expect({ ...old, version: "", status: "" }).toEqual({ ...current, version: "", status: "" });
      expect(getRelationshipPredicateDefinition(old.predicate_key, "1.0.0")).toEqual(old);
    }
    expect(superseded.predicates.map((predicate) => predicate.predicate_key)).not.toContain(
      "canonical-identity",
    );
    expect(() => getRelationshipPredicateDefinition("canonical-identity", "1.0.0")).toThrow(
      RangeError,
    );
  });

  it("holds a superseded catalog document immutable", () => {
    const superseded = PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS["1.0.0"];
    if (superseded === undefined) throw new Error("superseded catalog must stay published");

    // Dropping a predicate from an already published version rewrites history.
    expect(() =>
      RelationshipPredicateCatalogSchema.parse({
        ...superseded,
        predicates: superseded.predicates.slice(1),
      }),
    ).toThrow(/missing relationship predicate/);

    // Backdating a newer predicate into an older version does too.
    const smuggled = RELATIONSHIP_PREDICATE_CATALOG.predicates.find(
      (predicate) => predicate.predicate_key === "canonical-identity",
    );
    expect(() =>
      RelationshipPredicateCatalogSchema.parse({
        ...superseded,
        predicates: [...superseded.predicates, { ...smuggled, version: "1.0.0" }],
      }),
    ).toThrow(/not published at version 1.0.0/);

    // An unpublished version is not a governed catalog at all.
    expect(() =>
      RelationshipPredicateCatalogSchema.parse({ ...superseded, version: "9.9.9" }),
    ).toThrow();
  });

  it("models canonical-identity as an evidenced same-type identity edge only", () => {
    const definition = getRelationshipPredicateDefinition("canonical-identity");
    expect(definition.evidence_required).toBe(true);
    expect(definition.inference).toEqual({ symmetric: false, transitive: false });

    // Only the governed types carry the edge, and identity never crosses entity kinds.
    const governed: readonly string[] = ["property", "tenant"];
    for (const entityType of DOMAIN_ENTITY_TYPES) {
      expect({
        entityType,
        allowed: relationshipPredicateAllowsEndpoints(
          "canonical-identity",
          entity(entityType),
          entity(entityType),
        ),
      }).toEqual({ entityType, allowed: governed.includes(entityType) });
    }
    expect(
      relationshipPredicateAllowsEndpoints(
        "canonical-identity",
        entity("property"),
        entity("tenant"),
      ),
    ).toBe(false);
    // Tenant identity arrived in 1.3.0; the already published 1.2.0 keeps its property-only rule.
    expect(
      relationshipPredicateAllowsEndpoints(
        "canonical-identity",
        entity("tenant"),
        entity("tenant"),
        "1.2.0",
      ),
    ).toBe(false);
    expect(
      relationshipPredicateAllowsEndpoints("canonical-identity", entity("property"), {
        kind: "source_revision",
      }),
    ).toBe(false);
  });

  it("validates endpoint signatures without inferring nearby relationships", () => {
    expect(
      relationshipPredicateAllowsEndpoints("secures", entity("property"), entity("loan")),
    ).toBe(true);
    expect(
      relationshipPredicateAllowsEndpoints("secures", entity("legal_entity"), entity("loan")),
    ).toBe(false);
    expect(
      relationshipPredicateAllowsEndpoints("occupies", entity("tenant"), entity("suite")),
    ).toBe(true);
    expect(relationshipPredicateAllowsEndpoints("leases", entity("tenant"), entity("lease"))).toBe(
      false,
    );
  });

  it("adds loan-draw funding of a loan only at version 1.4.0", () => {
    const definition = getRelationshipPredicateDefinition("funds", "1.4.0");
    expect(definition.version).toBe("1.4.0");
    expect(definition.evidence_required).toBe(true);
    expect(definition.inference).toEqual({ symmetric: false, transitive: false });
    expect(relationshipPredicateAllowsEndpoints("funds", entity("loan-draw"), entity("loan"))).toBe(
      true,
    );
    // Direction matters, and a draw never funds a neighbouring financing record.
    expect(relationshipPredicateAllowsEndpoints("funds", entity("loan"), entity("loan-draw"))).toBe(
      false,
    );
    expect(relationshipPredicateAllowsEndpoints("funds", entity("loan-draw"), entity("deal"))).toBe(
      false,
    );
    expect(() => getRelationshipPredicateDefinition("funds", "1.3.0")).toThrow(RangeError);

    // Earlier versions keep the lineage domain they shipped with; loan draws join it at 1.4.0.
    const lineage = { kind: "source_revision" as const };
    expect(
      relationshipPredicateAllowsEndpoints("sourced-from", entity("loan-draw"), lineage, "1.3.0"),
    ).toBe(false);
    expect(
      relationshipPredicateAllowsEndpoints("sourced-from", entity("loan-draw"), lineage, "1.4.0"),
    ).toBe(true);

    // Every predicate 1.3.0 published survives unchanged apart from lifecycle and lineage domain.
    const previous = PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS["1.3.0"];
    if (previous === undefined) throw new Error("1.3.0 must stay published");
    for (const old of previous.predicates) {
      const current = getRelationshipPredicateDefinition(old.predicate_key, "1.4.0");
      if (old.predicate_key === "sourced-from") {
        const lineageTypes = (definition: typeof old) => {
          const subject = definition.signatures[0]?.subject;
          return subject?.kind === "entity" ? subject.entity_types : [];
        };
        expect(lineageTypes(current)).toEqual(
          DOMAIN_ENTITY_TYPES.filter(
            (type) => type === "loan-draw" || lineageTypes(old).includes(type),
          ),
        );
        expect(lineageTypes(old)).not.toContain("loan-draw");
        continue;
      }
      expect({ ...old, version: "", status: "" }).toEqual({ ...current, version: "", status: "" });
    }
  });

  it("adds construction-detail containment of a project in an account only at version 1.5.0", () => {
    expect(
      relationshipPredicateAllowsEndpoints("belongs-to", entity("project"), entity("account")),
    ).toBe(true);
    expect(
      relationshipPredicateAllowsEndpoints(
        "belongs-to",
        entity("project"),
        entity("account"),
        "1.4.0",
      ),
    ).toBe(false);
    // Direction matters: an account never belongs to a construction record.
    expect(
      relationshipPredicateAllowsEndpoints("belongs-to", entity("account"), entity("project")),
    ).toBe(false);

    // 1.5.0 only widens belongs-to; every other 1.4.0 predicate survives unchanged.
    const previous = PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS["1.4.0"];
    if (previous === undefined) throw new Error("1.4.0 must stay published");
    for (const old of previous.predicates) {
      if (old.predicate_key === "belongs-to") continue;
      const current = getRelationshipPredicateDefinition(old.predicate_key, "1.5.0");
      expect({ ...old, version: "", status: "" }).toEqual({ ...current, version: "", status: "" });
    }
  });

  it("models sourced-from as entity lineage to an immutable source revision", () => {
    expect(
      relationshipPredicateAllowsEndpoints("sourced-from", entity("document"), {
        kind: "source_revision",
      }),
    ).toBe(true);
    expect(
      relationshipPredicateAllowsEndpoints("sourced-from", entity("document"), entity("document")),
    ).toBe(false);
  });

  it("returns deeply immutable definitions through validated lookups", () => {
    const definition = getRelationshipPredicateDefinition("belongs-to");
    expect(Object.isFrozen(RELATIONSHIP_PREDICATE_CATALOG)).toBe(true);
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.signatures)).toBe(true);
    expect(() => getRelationshipPredicateDefinition("contains")).toThrow(z.ZodError);
  });

  it("rejects duplicate signatures and mixed contract versions", () => {
    const duplicateSignature = structuredClone(RELATIONSHIP_PREDICATE_CATALOG);
    const [firstPredicate] = duplicateSignature.predicates;
    if (firstPredicate === undefined) throw new Error("fixture must contain a predicate");
    const [firstSignature] = firstPredicate.signatures;
    if (firstSignature === undefined) throw new Error("fixture must contain a signature");
    firstPredicate.signatures.push(firstSignature);

    const duplicateResult = RelationshipPredicateCatalogSchema.safeParse(duplicateSignature);
    expect(duplicateResult.success).toBe(false);
    if (!duplicateResult.success) {
      expect(duplicateResult.error.issues.map((issue) => issue.message)).toContain(
        "predicate signatures must be unique",
      );
    }

    const mixedVersion = structuredClone(RELATIONSHIP_PREDICATE_CATALOG);
    const [versionedPredicate] = mixedVersion.predicates;
    if (versionedPredicate === undefined) throw new Error("fixture must contain a predicate");
    versionedPredicate.version = "2.0.0";
    const versionResult = RelationshipPredicateCatalogSchema.safeParse(mixedVersion);
    expect(versionResult.success).toBe(false);
    if (!versionResult.success) {
      expect(versionResult.error.issues.map((issue) => issue.message)).toContain(
        "predicate version must equal catalog version",
      );
    }
  });
});

import { describe, expect, it } from "vitest";
import {
  LINKED_HOP_KEYS,
  LINKED_HOPS,
  LINKED_RECORDS_MAX_HOPS,
  LinkedHopKeySchema,
  linkedReadFollowsReviewState,
  MONDAY_PERSON_ROLES,
  MondayPersonRoleSchema,
  mondayPersonRoleTransformerKey,
  personRoleHopKeys,
  validateHopChain,
} from "./relationship-paths.js";
import { relationshipPredicateAllowsEndpoints } from "./relationship-predicates.js";

describe("relationship map", () => {
  it.each(LINKED_HOP_KEYS)("%s joins types its predicate signature allows", (hopKey) => {
    const hop = LINKED_HOPS[hopKey];
    if (hop === undefined) throw new Error(`missing hop ${hopKey}`);
    const from = { kind: "entity" as const, entity_type: hop.from_entity_type };
    const to = { kind: "entity" as const, entity_type: hop.to_entity_type };
    const [subject, object] = hop.direction === "forward" ? [from, to] : [to, from];

    expect(relationshipPredicateAllowsEndpoints(hop.predicate_key, subject, object)).toBe(true);
    expect(hop.hop_key.startsWith(`${hop.from_entity_type}.`)).toBe(true);
    expect(hop.snapshot === "bitemporal").toBe(hop.snapshot_anchor === null);
  });

  it("pairs every hop with its reverse over the same predicate and snapshot rule", () => {
    for (const hop of Object.values(LINKED_HOPS)) {
      const reverse = Object.values(LINKED_HOPS).filter(
        (candidate) =>
          candidate.predicate_key === hop.predicate_key &&
          candidate.from_entity_type === hop.to_entity_type &&
          candidate.to_entity_type === hop.from_entity_type &&
          candidate.direction !== hop.direction &&
          candidate.role_transformer_key === hop.role_transformer_key,
      );

      expect(reverse).toHaveLength(1);
      expect(reverse[0]?.snapshot).toBe(hop.snapshot);
      expect(reverse[0]?.snapshot_anchor).toBe(hop.snapshot_anchor);
    }
  });

  it("rejects an unknown hop key at the schema", () => {
    expect(LinkedHopKeySchema.safeParse("loan.collateral_property").success).toBe(true);
    expect(LinkedHopKeySchema.safeParse("loan.anything").success).toBe(false);
  });

  it("reaches a property's loan documents through the documents predicate", () => {
    const result = validateHopChain(["property.loan", "loan.document"]);

    expect(result.ok && result.hops.map((hop) => hop.predicate_key)).toEqual([
      "secures",
      "documents",
    ]);
    expect(LINKED_HOPS["loan.document"]).toMatchObject({
      direction: "inverse",
      from_entity_type: "loan",
      to_entity_type: "document",
      snapshot_anchor: "object",
    });
  });
});

describe("person role hops", () => {
  it.each(MONDAY_PERSON_ROLES)("%s walks only its own Monday people column", (role) => {
    const keys = personRoleHopKeys(role);
    const forward = LINKED_HOPS[keys.person_to_property];
    const inverse = LINKED_HOPS[keys.property_to_person];

    expect(forward?.role_transformer_key).toBe(`monday.person-role.${role}`);
    expect(inverse?.role_transformer_key).toBe(mondayPersonRoleTransformerKey(role));
    expect(forward).toMatchObject({
      from_entity_type: "person",
      to_entity_type: "property",
      predicate_key: "manages",
      direction: "forward",
      snapshot: "latest_source_revision",
      snapshot_anchor: "object",
    });
    expect(inverse?.direction).toBe("inverse");
  });

  it("keeps the generic manager hop unqualified", () => {
    expect(LINKED_HOPS["person.managed_property"]?.role_transformer_key).toBeNull();
    expect(LINKED_HOPS["property.manager"]?.role_transformer_key).toBeNull();
  });

  it("parses only known roles", () => {
    expect(MondayPersonRoleSchema.safeParse("asset_manager").success).toBe(true);
    expect(MondayPersonRoleSchema.safeParse("janitor").success).toBe(false);
  });
});

describe("validateHopChain", () => {
  it("accepts a chain whose hops join end to end", () => {
    const result = validateHopChain(["loan.collateral_property", "property.tenant"]);

    expect(result.ok).toBe(true);
    expect(result.ok && result.hops.map((hop) => hop.to_entity_type)).toEqual([
      "property",
      "tenant",
    ]);
  });

  it.each([
    [[], { code: "HOP_CHAIN_EMPTY" }],
    [
      ["loan.collateral_property", "property.lease", "lease.tenant", "tenant.property"],
      { code: "HOP_CHAIN_TOO_LONG", max_hops: LINKED_RECORDS_MAX_HOPS },
    ],
    [
      ["loan.collateral_property", "loan.nothing"],
      { code: "HOP_UNKNOWN", position: 1, hop_key: "loan.nothing" },
    ],
    [
      ["loan.collateral_property", "tenant.lease"],
      {
        code: "HOP_TYPE_MISMATCH",
        position: 1,
        expected_entity_type: "property",
        actual_entity_type: "tenant",
      },
    ],
    [["__proto__"], { code: "HOP_UNKNOWN", position: 0, hop_key: "__proto__" }],
  ])("rejects %j", (chain, error) => {
    expect(validateHopChain(chain)).toEqual({ ok: false, error });
  });
});

describe("linked read review states", () => {
  it.each([
    ["verified", true],
    ["approved", true],
    ["unreviewed", false],
    ["rejected", false],
  ])("%s followed: %s", (state, followed) => {
    expect(linkedReadFollowsReviewState(state)).toBe(followed);
  });
});

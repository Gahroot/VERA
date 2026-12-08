import type { SemanticFactContext } from "@vera/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonicalJson, canonicalSha256, createSemanticFactKey } from "./semantic-key.js";

const PROPERTY_OPTIONS = { numRuns: 200, seed: 2_026_080_503 } as const;

function reverseObjectInsertionOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectInsertionOrder);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, member]) => [key, reverseObjectInsertionOrder(member)]),
  );
}

function context(dimensions: Readonly<Record<string, string>>): SemanticFactContext {
  return {
    entity_id: "22222222-2222-5222-8222-222222222222",
    entity_type: "property",
    predicate_key: "property.net_operating_income",
    fact_definition_version: "1.0.0",
    scenario: "actual",
    grain: "property",
    dimensions,
    period: { kind: "as_of", date: "2026-08-05" },
    effective_interval: { start: "2026-08-05T00:00:00.000Z", end: null },
    unit: "currency",
    currency: "USD",
    metric_definition_version: "3.2.1",
  };
}

const dimensionsArbitrary = fc
  .uniqueArray(
    fc.tuple(fc.integer({ min: 0, max: 1_000_000 }), fc.string({ minLength: 1, maxLength: 24 })),
    { minLength: 1, maxLength: 20, selector: ([key]) => key },
  )
  .map((entries) => entries.map(([key, value]) => [`dimension_${key}`, value] as const));

describe("semantic hash properties", () => {
  it("canonicalizes recursively regardless of object insertion order", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const reordered = reverseObjectInsertionOrder(value);
        expect(canonicalJson(reordered)).toBe(canonicalJson(value));
        expect(canonicalSha256(reordered)).toBe(canonicalSha256(value));
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("keeps semantic fact keys stable across dimension insertion order", () => {
    fc.assert(
      fc.property(dimensionsArbitrary, (entries) => {
        const forward = Object.fromEntries(entries);
        const reversed = Object.fromEntries([...entries].reverse());
        const forwardKey = createSemanticFactKey(context(forward));

        expect(createSemanticFactKey(context(reversed))).toBe(forwardKey);
        expect(forwardKey).toMatch(/^[a-f0-9]{64}$/u);
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("changes the semantic key when any generated dimension value changes", () => {
    fc.assert(
      fc.property(dimensionsArbitrary, (entries) => {
        const dimensions = Object.fromEntries(entries);
        const [changedKey] = entries[0] ?? [];
        if (changedKey === undefined) throw new Error("property requires a dimension");
        const changed = { ...dimensions, [changedKey]: `${dimensions[changedKey]}!` };

        expect(createSemanticFactKey(context(changed))).not.toBe(
          createSemanticFactKey(context(dimensions)),
        );
      }),
      PROPERTY_OPTIONS,
    );
  });
});

import type { SemanticFactContext } from "@vera/contracts";
import { describe, expect, it } from "vitest";
import { canonicalJson, canonicalSha256, createSemanticFactKey } from "./semantic-key.js";

const base: SemanticFactContext = {
  entity_id: "22222222-2222-5222-8222-222222222222",
  entity_type: "loan",
  predicate_key: "loan.balance",
  fact_definition_version: "1.0.0",
  scenario: "actual",
  grain: "loan",
  dimensions: { second: "b", first: "a" },
  period: { kind: "as_of", date: "2026-06-01" },
  effective_interval: { start: "2026-06-01T00:00:00Z", end: null },
  unit: "USD",
  currency: "USD",
  metric_definition_version: "1.0.0",
};

describe("canonical semantic identities", () => {
  it("is independent of dimension insertion order", () => {
    const reversed = { ...base, dimensions: { first: "a", second: "b" } };
    expect(createSemanticFactKey(base)).toBe(createSemanticFactKey(reversed));
  });

  it.each([
    ["scenario", { scenario: "underwriting" }],
    ["grain", { grain: "property" }],
    ["unit", { unit: "cents" }],
    ["period", { period: { kind: "as_of", date: "2026-06-02" } }],
    ["definition", { fact_definition_version: "2.0.0" }],
    ["metric", { metric_definition_version: "2.0.0" }],
  ] as const)("changes when %s changes", (_label, change) => {
    expect(createSemanticFactKey({ ...base, ...change } as SemanticFactContext)).not.toBe(
      createSemanticFactKey(base),
    );
  });

  it("produces stable canonical hashes", () => {
    expect(canonicalJson({ z: 1, a: [true, null] })).toBe('{"a":[true,null],"z":1}');
    expect(canonicalSha256({ z: 1, a: [true, null] })).toBe(
      canonicalSha256({ a: [true, null], z: 1 }),
    );
  });
});

import { readFile } from "node:fs/promises";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  RuleApprovalStateSchema,
  type RuleCatalog,
  RuleCatalogSchema,
  type RuleCatalogV1,
} from "./rule-catalog.js";

async function validCatalog(): Promise<RuleCatalog> {
  const document = JSON.parse(await readFile(new URL("./fixtures/rule-catalog.v1.json", import.meta.url), "utf8")) as unknown;
  return RuleCatalogSchema.parse(document);
}

describe("RuleCatalogSchema", () => {
  it("validates versioned rules, logic, governance, and citations", async () => {
    const catalog = await validCatalog();

    expect(catalog.schema_version).toBe("1.0");
    expect(catalog.conditions[0]?.root.kind).toBe("all");
    expect(catalog.rules[0]?.approval.state).toBe("approved");
    expectTypeOf(catalog).toEqualTypeOf<RuleCatalogV1>();
  });

  it("allows multiple versions while requiring exact version-pinned references", async () => {
    const catalog = await validCatalog();
    const input = catalog.required_inputs[0];
    if (input === undefined) throw new Error("catalog fixture must contain an input");
    catalog.required_inputs.push({
      ...structuredClone(input),
      metadata: {
        ...structuredClone(input.metadata),
        version: "2.0.0",
        supersedes_version: "1.0.0",
      },
    });

    const rule = catalog.rules[0];
    if (rule === undefined) throw new Error("catalog fixture must contain a rule");
    catalog.rules.push({
      ...structuredClone(rule),
      metadata: {
        ...structuredClone(rule.metadata),
        version: "2.0.0",
        supersedes_version: "1.0.0",
      },
    });

    const parsed = RuleCatalogSchema.parse(catalog);
    expect(parsed.required_inputs).toHaveLength(5);
    expect(
      parsed.rules
        .filter((candidate) => candidate.rule_key === rule.rule_key)
        .map((candidate) => candidate.metadata.version),
    ).toEqual(["1.0.0", "2.0.0"]);

    const threshold = catalog.thresholds[0];
    if (threshold === undefined) throw new Error("catalog fixture must contain a threshold");
    threshold.input_ref.version = "9.9.9";
    expect(() => RuleCatalogSchema.parse(catalog)).toThrow(
      "threshold input must reference an exact catalog definition version",
    );
  });

  it("requires rules to declare inputs used transitively by conditions and exceptions", async () => {
    const catalog = await validCatalog();
    const rule = catalog.rules[0];
    if (rule === undefined) throw new Error("catalog fixture must contain a rule");
    rule.required_input_refs = rule.required_input_refs.filter(
      (reference) => reference.key !== "loan.extension_exercised",
    );

    expect(() => RuleCatalogSchema.parse(catalog)).toThrow(
      "rule required_input_refs must include every input used by its conditions",
    );
  });

  it("enforces threshold, comparison, and date-operation value types", async () => {
    const thresholdCatalog = await validCatalog();
    const thresholdInput = thresholdCatalog.required_inputs[0];
    if (thresholdInput === undefined) throw new Error("catalog fixture must contain an input");
    thresholdInput.value_type = "text";
    expect(() => RuleCatalogSchema.parse(thresholdCatalog)).toThrow(
      "threshold inputs must be decimal or integer",
    );

    const comparisonCatalog = await validCatalog();
    const comparison = comparisonCatalog.conditions[1]?.root;
    if (comparison?.kind !== "comparison") {
      throw new Error("catalog fixture must contain a comparison condition");
    }
    comparison.value = { kind: "date", value: "2026-08-03" };
    expect(() => RuleCatalogSchema.parse(comparisonCatalog)).toThrow(
      "comparison value kind must match its input value type",
    );

    const dateCatalog = await validCatalog();
    const root = dateCatalog.conditions[0]?.root;
    const dateCondition = root?.kind === "all" ? root.conditions[1] : undefined;
    if (dateCondition?.kind !== "date_operation") {
      throw new Error("catalog fixture must contain a date-operation condition");
    }
    dateCondition.value = { kind: "date", value: "2026-08-03" };
    expect(() => RuleCatalogSchema.parse(dateCatalog)).toThrow(
      "date operation comparison value must match the operation output",
    );
  });

  it("makes draft, review, and decided approval states structurally complete", () => {
    expect(
      RuleApprovalStateSchema.safeParse({
        state: "draft",
        submitted_by: null,
        submitted_at: null,
        decision_by: null,
        decision_at: null,
        decision_note: null,
      }).success,
    ).toBe(true);
    expect(
      RuleApprovalStateSchema.safeParse({
        state: "in_review",
        submitted_by: "role.loan-data-steward",
        submitted_at: "2026-08-03T14:00:00Z",
        decision_by: null,
        decision_at: null,
        decision_note: null,
      }).success,
    ).toBe(true);
    expect(
      RuleApprovalStateSchema.safeParse({
        state: "approved",
        submitted_by: "role.loan-data-steward",
        submitted_at: "2026-08-03T14:00:00Z",
        decision_by: null,
        decision_at: null,
        decision_note: null,
      }).success,
    ).toBe(false);
  });

  it("requires approval decisions to come from a governed approver", async () => {
    const catalog = await validCatalog();
    const rule = catalog.rules[0];
    if (rule?.approval.state !== "approved") {
      throw new Error("catalog fixture must contain an approved rule");
    }
    rule.approval.decision_by = "role.unapproved-reviewer";

    expect(() => RuleCatalogSchema.parse(catalog)).toThrow(
      "approval decision_by must be listed by the referenced ownership",
    );
  });

  it("makes approval states complete and rejects undeclared executable data", async () => {
    const catalog = await validCatalog();
    const rule = catalog.rules[0];
    if (rule === undefined) throw new Error("catalog fixture must contain a rule");
    rule.approval.decision_at = "2026-08-03T13:00:00Z";
    expect(() => RuleCatalogSchema.parse(catalog)).toThrow(
      "decision_at must not precede submitted_at",
    );

    const catalogWithExecutable = { ...(await validCatalog()), executable: "return true" };
    expect(() => RuleCatalogSchema.parse(catalogWithExecutable)).toThrow();
  });
});

import { readFile } from "node:fs/promises";
import type { RuleCatalog, TypedValue } from "@vera/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { compareNumericStrings, executeDateOperation, RuleEngine } from "./index.js";

const ruleRef = { key: "loan.flag_material_near_term_maturity", version: "1.0.0" } as const;

function inputs(overrides: Record<string, TypedValue | null> = {}) {
  return {
    "loan.current_balance": {
      kind: "decimal",
      value: "1500000.00",
      unit: null,
      currency: "USD",
    } as const,
    "loan.maturity_date": { kind: "date", value: "2026-12-31" } as const,
    "query.as_of_date": { kind: "date", value: "2026-08-03" } as const,
    "loan.extension_exercised": { kind: "boolean", value: false } as const,
    ...overrides,
  };
}

describe("RuleEngine", () => {
  let engine: RuleEngine;
  let advancedEngine: RuleEngine;

  beforeAll(async () => {
    const catalog = JSON.parse(
      await readFile(new URL("./fixtures/rule-catalog.v1.json", import.meta.url), "utf8"),
    ) as RuleCatalog;
    engine = new RuleEngine(catalog);

    const advancedCatalog = structuredClone(catalog);
    const metadata = {
      version: "1.0.0",
      effective_from: "2026-08-03",
      effective_to: null,
      supersedes_version: null,
    } as const;
    advancedCatalog.thresholds.push({
      threshold_key: "loan.mid_market_balance",
      metadata,
      label: "Mid-market balance",
      description: "Balance is strictly between one and two million dollars.",
      input_ref: { key: "loan.current_balance", version: "1.0.0" },
      test: {
        kind: "range",
        operator: "between_exclusive",
        lower: { kind: "decimal", value: "1000000", unit: null, currency: "USD" },
        upper: { kind: "decimal", value: "2000000", unit: null, currency: "USD" },
      },
    });
    advancedCatalog.date_operations.push({
      date_operation_key: "loan.one_month_after_maturity",
      metadata,
      label: "One month after maturity",
      description: "Adds one clipped calendar month to maturity.",
      operation: {
        kind: "offset",
        input_ref: { key: "loan.maturity_date", version: "1.0.0" },
        direction: "add",
        amount: 1,
        unit: "month",
      },
    });
    advancedCatalog.conditions.push({
      condition_key: "loan.advanced_condition",
      metadata,
      label: "Advanced condition",
      description: "Exercises range, any, not, comparison, and date operation nodes.",
      root: {
        kind: "all",
        conditions: [
          {
            kind: "threshold",
            threshold_ref: { key: "loan.mid_market_balance", version: "1.0.0" },
          },
          {
            kind: "any",
            conditions: [
              {
                kind: "not",
                condition: {
                  kind: "comparison",
                  input_ref: { key: "loan.extension_exercised", version: "1.0.0" },
                  operator: "equal",
                  value: { kind: "boolean", value: true },
                },
              },
              {
                kind: "date_operation",
                date_operation_ref: {
                  key: "loan.one_month_after_maturity",
                  version: "1.0.0",
                },
                operator: "equal",
                value: { kind: "date", value: "2027-01-31" },
              },
            ],
          },
        ],
      },
    });
    advancedCatalog.exceptions.push({
      exception_key: "loan.override_exercised_extension",
      metadata,
      label: "Override exercised extension",
      description: "Replaces the outcome for an exercised extension.",
      priority: 200,
      condition_ref: { key: "loan.extension_already_exercised", version: "1.0.0" },
      resolution: {
        kind: "override",
        outcome: {
          outcome_key: "loan.extension_review",
          label: "Extension review required",
          severity: "warning",
        },
      },
      citation_refs: [{ key: "policy.debt_extension_treatment", version: "1.0.0" }],
    });
    const baseRule = advancedCatalog.rules[0];
    if (baseRule === undefined) throw new Error("golden rule catalog has no base rule");
    advancedCatalog.rules.push({
      ...structuredClone(baseRule),
      rule_key: "loan.advanced_rule",
      metadata,
      label: "Advanced rule",
      description: "Exercises every executable rule node.",
      condition_ref: { key: "loan.advanced_condition", version: "1.0.0" },
      exception_refs: [{ key: "loan.override_exercised_extension", version: "1.0.0" }],
      outcome: {
        outcome_key: "loan.advanced_match",
        label: "Advanced match",
        severity: "critical",
      },
    });
    advancedEngine = new RuleEngine(advancedCatalog);
  });

  it("triggers an approved exact rule version with a deterministic trace", () => {
    const first = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-03",
      inputs: inputs(),
    });
    const second = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-03",
      inputs: inputs(),
    });

    expect(first.status).toBe("triggered");
    expect(first.outcome?.outcome_key).toBe("loan.near_term_maturity");
    expect(first.applied_exception_ref).toBeNull();
    expect(first.trace).toEqual(second.trace);
    expect(first.trace.children.map((child) => child.kind)).toEqual([
      "required_inputs",
      "condition",
      "exceptions",
    ]);
  });

  it("applies the highest-priority matching exclusion", () => {
    const result = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-03",
      inputs: inputs({
        "loan.extension_exercised": { kind: "boolean", value: true },
      }),
    });

    expect(result.status).toBe("excluded");
    expect(result.outcome).toBeNull();
    expect(result.applied_exception_ref).toEqual({
      key: "loan.exclude_exercised_extension",
      version: "1.0.0",
    });
  });

  it("returns not_triggered when boolean logic is false", () => {
    const result = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-03",
      inputs: inputs({
        "loan.current_balance": {
          kind: "decimal",
          value: "999999.99",
          unit: null,
          currency: "USD",
        },
      }),
    });

    expect(result.status).toBe("not_triggered");
    expect(result.trace.code).toBe("rule_condition_false");
  });

  it.each([
    ["loan.current_balance", "unavailable"],
    ["query.as_of_date", "error"],
  ] as const)("applies missing behavior for %s", (key, status) => {
    const result = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-03",
      inputs: inputs({ [key]: null }),
    });

    expect(result.status).toBe(status);
    expect(result.trace.code).toBe("rule_input_blocked");
  });

  it("executes range, any, not, date, and outcome-override definitions", () => {
    const standard = advancedEngine.evaluateRule({
      rule_ref: { key: "loan.advanced_rule", version: "1.0.0" },
      effective_on: "2026-08-03",
      inputs: inputs(),
    });
    const overridden = advancedEngine.evaluateRule({
      rule_ref: { key: "loan.advanced_rule", version: "1.0.0" },
      effective_on: "2026-08-03",
      inputs: inputs({
        "loan.extension_exercised": { kind: "boolean", value: true },
      }),
    });
    const traceKinds = (node: typeof standard.trace): string[] => [
      node.kind,
      ...node.children.flatMap(traceKinds),
    ];

    expect(standard.status).toBe("triggered");
    expect(traceKinds(standard.trace)).toEqual(
      expect.arrayContaining(["threshold", "any", "not", "comparison", "date_operation"]),
    );
    expect(overridden.status).toBe("triggered");
    expect(overridden.outcome?.outcome_key).toBe("loan.extension_review");
    expect(overridden.applied_exception_ref?.key).toBe("loan.override_exercised_extension");
  });

  it("does not execute a rule version outside its effective dates", () => {
    const result = engine.evaluateRule({
      rule_ref: ruleRef,
      effective_on: "2026-08-02",
      inputs: inputs(),
    });

    expect(result.status).toBe("not_applicable");
    expect(result.trace.code).toBe("rule_version_not_effective");
  });

  it("reports unknown exact versions instead of falling back", () => {
    const result = engine.evaluateRule({
      rule_ref: { ...ruleRef, version: "2.0.0" },
      effective_on: "2026-08-03",
      inputs: inputs(),
    });

    expect(result.status).toBe("error");
    expect(result.trace.code).toBe("rule_version_not_found");
  });
});

describe("deterministic primitives", () => {
  it("compares decimal strings without binary floating point", () => {
    expect(compareNumericStrings("9007199254740993.000", "9007199254740992.9999")).toBe(1);
    expect(compareNumericStrings("1.0", "1.000")).toBe(0);
  });

  it("clips month offsets and computes exact calendar differences", () => {
    const offset = executeDateOperation(
      {
        kind: "offset",
        input_ref: { key: "date", version: "1.0.0" },
        direction: "add",
        amount: 1,
        unit: "month",
      },
      () => ({ kind: "date", value: "2024-01-31" }),
    );
    const boundary = executeDateOperation(
      {
        kind: "boundary",
        input_ref: { key: "date", version: "1.0.0" },
        boundary: "end_of_quarter",
      },
      () => ({ kind: "date", value: "2024-02-10" }),
    );
    const difference = executeDateOperation(
      {
        kind: "difference",
        from_input_ref: { key: "from", version: "1.0.0" },
        to_input_ref: { key: "to", version: "1.0.0" },
        unit: "day",
        rounding: "exact",
      },
      (reference) =>
        reference.key === "from"
          ? { kind: "date", value: "2024-02-28" }
          : { kind: "date", value: "2024-03-01" },
    );

    expect(offset).toEqual({ ok: true, value: { kind: "date", value: "2024-02-29" } });
    expect(boundary).toEqual({ ok: true, value: { kind: "date", value: "2024-03-31" } });
    expect(difference).toEqual({
      ok: true,
      value: { kind: "integer", value: "2", unit: "day" },
    });
  });
});

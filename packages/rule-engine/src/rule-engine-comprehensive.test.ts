import { readFile } from "node:fs/promises";
import type {
  DateOperationDefinition,
  RuleCatalog,
  RuleCatalogReference,
  ThresholdDefinition,
  TypedValue,
} from "@vera/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import {
  executeDateOperation,
  type ExplanationTrace,
  type RuleInput,
  type RuleInputMap,
  RuleEngine,
} from "./index.js";

const RULE_REF = {
  key: "loan.flag_material_near_term_maturity",
  version: "1.0.0",
} as const;
const EFFECTIVE_ON = "2026-08-03";

const decimal = (value: string): TypedValue => ({
  kind: "decimal",
  value,
  unit: null,
  currency: "USD",
});

function validInputs(overrides: Record<string, RuleInput | undefined> = {}): RuleInputMap {
  return {
    "loan.current_balance": decimal("1500000.00"),
    "loan.maturity_date": { kind: "date", value: "2026-12-31" },
    "query.as_of_date": { kind: "date", value: EFFECTIVE_ON },
    "loan.extension_exercised": { kind: "boolean", value: false },
    ...overrides,
  };
}

function metadata(version = "1.0.0") {
  return {
    version,
    effective_from: EFFECTIVE_ON,
    effective_to: null,
    supersedes_version: null,
  } as const;
}

function traceNodes(root: ExplanationTrace): readonly ExplanationTrace[] {
  return [root, ...root.children.flatMap(traceNodes)];
}

function findByKey<T extends { metadata: { version: string } }>(
  definitions: readonly T[],
  keyOf: (definition: T) => string,
  key: string,
  version = "1.0.0",
): T {
  const definition = definitions.find(
    (candidate) => keyOf(candidate) === key && candidate.metadata.version === version,
  );
  if (definition === undefined) throw new Error(`missing test definition ${key}@${version}`);
  return definition;
}

describe("RuleEngine comprehensive behavior", () => {
  let goldenCatalog: RuleCatalog;

  beforeAll(async () => {
    goldenCatalog = JSON.parse(
      await readFile(new URL("./fixtures/rule-catalog.v1.json", import.meta.url), "utf8"),
    ) as RuleCatalog;
  });

  function catalog(): RuleCatalog {
    return structuredClone(goldenCatalog);
  }

  function evaluate(
    candidate: RuleCatalog,
    overrides: Record<string, RuleInput | undefined> = {},
    options: { effectiveOn?: string; ruleRef?: RuleCatalogReference } = {},
  ) {
    return new RuleEngine(candidate).evaluateRule({
      rule_ref: options.ruleRef ?? RULE_REF,
      effective_on: options.effectiveOn ?? EFFECTIVE_ON,
      inputs: validInputs(overrides),
    });
  }

  function withThreshold(test: ThresholdDefinition["test"]): RuleCatalog {
    const candidate = catalog();
    findByKey(
      candidate.thresholds,
      (definition) => definition.threshold_key,
      "loan.material_balance",
    ).test = test;
    return candidate;
  }

  describe("nested logic", () => {
    function nestedCatalog(): RuleCatalog {
      const candidate = catalog();
      findByKey(
        candidate.conditions,
        (definition) => definition.condition_key,
        "loan.material_maturity_within_180_days",
      ).root = {
        kind: "all",
        conditions: [
          {
            kind: "any",
            conditions: [
              {
                kind: "comparison",
                input_ref: { key: "loan.extension_exercised", version: "1.0.0" },
                operator: "equal",
                value: { kind: "boolean", value: true },
              },
              {
                kind: "all",
                conditions: [
                  {
                    kind: "threshold",
                    threshold_ref: { key: "loan.material_balance", version: "1.0.0" },
                  },
                  {
                    kind: "not",
                    condition: {
                      kind: "comparison",
                      input_ref: { key: "loan.extension_exercised", version: "1.0.0" },
                      operator: "equal",
                      value: { kind: "boolean", value: true },
                    },
                  },
                ],
              },
            ],
          },
          {
            kind: "not",
            condition: {
              kind: "comparison",
              input_ref: { key: "loan.maturity_date", version: "1.0.0" },
              operator: "less_than",
              value: { kind: "date", value: EFFECTIVE_ON },
            },
          },
        ],
      };
      return candidate;
    }

    it.each([
      ["uses the nested all branch", "1500000", false, "triggered", "2026-12-31"],
      ["uses the alternate any branch", "999999", true, "excluded", "2026-12-31"],
      ["rejects when every any branch is false", "999999", false, "not_triggered", "2026-12-31"],
      ["rejects when the outer not is false", "1500000", false, "not_triggered", "2026-08-02"],
    ] as const)("%s", (_label, balance, extension, status, maturity) => {
      const result = evaluate(nestedCatalog(), {
        "loan.current_balance": decimal(balance),
        "loan.extension_exercised": { kind: "boolean", value: extension },
        "loan.maturity_date": { kind: "date", value: maturity },
      });

      expect(result.status).toBe(status);
      const kinds = traceNodes(result.trace).map((node) => node.kind);
      expect(kinds).toEqual(
        expect.arrayContaining(["all", "any", "not", "comparison", "threshold"]),
      );
    });
  });

  describe("threshold and equality boundaries", () => {
    it.each([
      ["greater_than", "1000000", "not_triggered"],
      ["greater_than_or_equal", "1000000", "triggered"],
      ["less_than", "1000000", "not_triggered"],
      ["less_than_or_equal", "1000000", "triggered"],
    ] as const)("applies %s at the exact single-value threshold", (operator, balance, status) => {
      const candidate = withThreshold({
        kind: "single",
        operator,
        value: { kind: "decimal", value: "1000000", unit: null, currency: "USD" },
      });

      expect(evaluate(candidate, { "loan.current_balance": decimal(balance) }).status).toBe(status);
    });

    it.each([
      ["equal", "1000000.000", "triggered"],
      ["not_equal", "1000000.000", "not_triggered"],
    ] as const)("applies decimal %s without scale sensitivity", (operator, balance, status) => {
      const candidate = catalog();
      findByKey(
        candidate.conditions,
        (definition) => definition.condition_key,
        "loan.material_maturity_within_180_days",
      ).root = {
        kind: "comparison",
        input_ref: { key: "loan.current_balance", version: "1.0.0" },
        operator,
        value: decimal("1000000"),
      };

      expect(evaluate(candidate, { "loan.current_balance": decimal(balance) }).status).toBe(status);
    });

    it.each([
      ["between_inclusive", "1000000", "triggered"],
      ["between_inclusive", "2000000", "triggered"],
      ["between_exclusive", "1000000", "not_triggered"],
      ["between_exclusive", "1500000", "triggered"],
      ["between_exclusive", "2000000", "not_triggered"],
      ["outside", "1000000", "not_triggered"],
      ["outside", "999999.99", "triggered"],
      ["outside", "2000000.01", "triggered"],
    ] as const)("applies %s to %s", (operator, balance, status) => {
      const candidate = withThreshold({
        kind: "range",
        operator,
        lower: { kind: "decimal", value: "1000000", unit: null, currency: "USD" },
        upper: { kind: "decimal", value: "2000000", unit: null, currency: "USD" },
      });

      expect(evaluate(candidate, { "loan.current_balance": decimal(balance) }).status).toBe(status);
    });

    it("fails closed when a supplied numeric unit does not match the threshold", () => {
      const result = evaluate(catalog(), {
        "loan.current_balance": {
          kind: "decimal",
          value: "1500000",
          unit: "square_foot",
          currency: "USD",
        },
      });

      expect(result.status).toBe("error");
      expect(traceNodes(result.trace)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "threshold",
            state: "error",
            code: "threshold_comparison_invalid",
            message: "decimal unit and currency must match",
          }),
        ]),
      );
    });
  });

  describe("dates", () => {
    it.each([
      ["2027-01-30", "triggered"],
      ["2027-01-31", "not_triggered"],
    ] as const)("treats the 180-day comparison boundary for %s as %s", (maturity, status) => {
      expect(
        evaluate(catalog(), {
          "loan.maturity_date": { kind: "date", value: maturity },
        }).status,
      ).toBe(status);
    });

    it.each([
      ["start_of_month", "2024-02-01"],
      ["end_of_month", "2024-02-29"],
      ["start_of_quarter", "2024-01-01"],
      ["end_of_quarter", "2024-03-31"],
      ["start_of_year", "2024-01-01"],
      ["end_of_year", "2024-12-31"],
    ] as const)("computes %s without local-time drift", (boundary, expected) => {
      const result = executeDateOperation(
        {
          kind: "boundary",
          input_ref: { key: "date", version: "1.0.0" },
          boundary,
        },
        () => ({ kind: "date", value: "2024-02-10" }),
      );

      expect(result).toEqual({ ok: true, value: { kind: "date", value: expected } });
    });

    it.each([
      ["add", 1, "month", "2024-01-31", "2024-02-29"],
      ["add", 1, "year", "2024-02-29", "2025-02-28"],
      ["subtract", 1, "week", "2024-03-07", "2024-02-29"],
      ["subtract", 1, "day", "2024-03-01", "2024-02-29"],
    ] as const)("can %s %i %s from %s", (direction, amount, unit, source, expected) => {
      const result = executeDateOperation(
        {
          kind: "offset",
          input_ref: { key: "date", version: "1.0.0" },
          direction,
          amount,
          unit,
        },
        () => ({ kind: "date", value: source }),
      );

      expect(result).toEqual({ ok: true, value: { kind: "date", value: expected } });
    });

    it.each([
      ["floor", "-2"],
      ["ceiling", "-1"],
      ["nearest", "-2"],
    ] as const)("rounds negative fractional day differences with %s", (rounding, expected) => {
      const operation: DateOperationDefinition["operation"] = {
        kind: "difference",
        from_input_ref: { key: "from", version: "1.0.0" },
        to_input_ref: { key: "to", version: "1.0.0" },
        unit: "day",
        rounding,
      };
      const result = executeDateOperation(operation, (reference) =>
        reference.key === "from"
          ? { kind: "instant", value: "2024-03-02T12:00:00.000Z" }
          : { kind: "instant", value: "2024-03-01T00:00:00.000Z" },
      );

      expect(result).toEqual({
        ok: true,
        value: { kind: "integer", value: expected, unit: "day" },
      });
    });

    it("rejects a fractional difference when exact rounding is required", () => {
      const result = executeDateOperation(
        {
          kind: "difference",
          from_input_ref: { key: "from", version: "1.0.0" },
          to_input_ref: { key: "to", version: "1.0.0" },
          unit: "day",
          rounding: "exact",
        },
        (reference) =>
          reference.key === "from"
            ? { kind: "instant", value: "2024-03-01T00:00:00.000Z" }
            : { kind: "instant", value: "2024-03-02T12:00:00.000Z" },
      );

      expect(result).toEqual({
        ok: false,
        reason: "date difference is not an exact whole day",
      });
    });

    it.each(["2026-8-03", "2026-02-30", "not-a-date"])(
      "rejects invalid effective date %s",
      (effectiveOn) => {
        expect(() => evaluate(catalog(), {}, { effectiveOn })).toThrow(TypeError);
      },
    );
  });

  describe("missing and invalid inputs", () => {
    it.each([
      ["loan.current_balance", "unavailable", "input_missing_unavailable"],
      ["query.as_of_date", "error", "input_missing_error"],
    ] as const)("uses the catalog missing behavior for %s", (key, status, code) => {
      const supplied = { ...validInputs() };
      delete supplied[key];
      const result = new RuleEngine(catalog()).evaluateRule({
        rule_ref: RULE_REF,
        effective_on: EFFECTIVE_ON,
        inputs: supplied,
      });

      expect(result.status).toBe(status);
      expect(traceNodes(result.trace).map((node) => node.code)).toContain(code);
    });

    it("supports a not-applicable missing-input policy", () => {
      const candidate = catalog();
      findByKey(
        candidate.required_inputs,
        (definition) => definition.required_input_key,
        "loan.extension_exercised",
      ).missing_behavior = "not_applicable";
      const supplied = { ...validInputs() };
      delete supplied["loan.extension_exercised"];

      const result = new RuleEngine(candidate).evaluateRule({
        rule_ref: RULE_REF,
        effective_on: EFFECTIVE_ON,
        inputs: supplied,
      });

      expect(result.status).toBe("not_applicable");
      expect(traceNodes(result.trace).map((node) => node.code)).toContain(
        "input_missing_not_applicable",
      );
    });

    it("preserves a caller-provided unavailability explanation", () => {
      const result = evaluate(catalog(), {
        "loan.current_balance": {
          state: "unavailable",
          reason: "balance is hidden by source authorization",
        },
      });
      const inputTrace = traceNodes(result.trace).find((node) => node.code === "input_unavailable");

      expect(result.status).toBe("unavailable");
      expect(inputTrace?.message).toBe("balance is hidden by source authorization");
      expect(inputTrace?.actual).toBeNull();
    });

    it("rejects an input whose typed-value kind differs from its definition", () => {
      const result = evaluate(catalog(), {
        "loan.current_balance": { kind: "integer", value: "1500000", unit: null },
      });

      expect(result.status).toBe("error");
      expect(traceNodes(result.trace)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "input_kind_mismatch",
            message: "Expected decimal, received integer.",
          }),
        ]),
      );
    });
  });

  describe("exceptions", () => {
    function addOverride(
      candidate: RuleCatalog,
      key: string,
      priority: number,
      outcomeKey: string,
    ): RuleCatalogReference {
      const existing = findByKey(
        candidate.exceptions,
        (definition) => definition.exception_key,
        "loan.exclude_exercised_extension",
      );
      candidate.exceptions.push({
        ...structuredClone(existing),
        exception_key: key,
        metadata: metadata(),
        priority,
        resolution: {
          kind: "override",
          outcome: {
            outcome_key: outcomeKey,
            label: outcomeKey,
            severity: "warning",
          },
        },
      });
      return { key, version: "1.0.0" };
    }

    it("selects the highest-priority matching exception regardless of declaration order", () => {
      const candidate = catalog();
      const high = addOverride(candidate, "loan.high_priority_override", 200, "loan.review");
      const rule = findByKey(candidate.rules, (definition) => definition.rule_key, RULE_REF.key);
      rule.exception_refs = [...rule.exception_refs, high];

      const result = evaluate(candidate, {
        "loan.extension_exercised": { kind: "boolean", value: true },
      });

      expect(result.status).toBe("triggered");
      expect(result.outcome?.outcome_key).toBe("loan.review");
      expect(result.applied_exception_ref).toEqual(high);
      const exceptionsTrace = traceNodes(result.trace).find(
        (node) => node.code === "exception_selected",
      );
      expect(exceptionsTrace?.children).toHaveLength(1);
      expect(exceptionsTrace?.children[0]?.ref).toEqual(high);
    });

    it("breaks equal-priority ties by versioned exception identity", () => {
      const candidate = catalog();
      const z = addOverride(candidate, "loan.z_override", 300, "loan.z_outcome");
      const a = addOverride(candidate, "loan.a_override", 300, "loan.a_outcome");
      const rule = findByKey(candidate.rules, (definition) => definition.rule_key, RULE_REF.key);
      rule.exception_refs = [z, a];

      const result = evaluate(candidate, {
        "loan.extension_exercised": { kind: "boolean", value: true },
      });

      expect(result.outcome?.outcome_key).toBe("loan.a_outcome");
      expect(result.applied_exception_ref).toEqual(a);
    });

    it("fails closed when a higher-priority exception version is not effective", () => {
      const candidate = catalog();
      const future = addOverride(candidate, "loan.future_override", 500, "loan.future");
      findByKey(
        candidate.exceptions,
        (definition) => definition.exception_key,
        future.key,
      ).metadata.effective_from = "2027-01-01";
      const rule = findByKey(candidate.rules, (definition) => definition.rule_key, RULE_REF.key);
      rule.exception_refs = [...rule.exception_refs, future];

      const result = evaluate(candidate, {
        "loan.extension_exercised": { kind: "boolean", value: true },
      });

      expect(result.status).toBe("error");
      expect(result.outcome).toBeNull();
      expect(result.trace.code).toBe("rule_exception_blocked");
      expect(traceNodes(result.trace).map((node) => node.code)).toContain(
        "exception_version_not_effective",
      );
    });
  });

  describe("versions and effective dates", () => {
    it("uses the version-qualified input when qualified and unqualified values coexist", () => {
      const result = new RuleEngine(catalog()).evaluateRule({
        rule_ref: RULE_REF,
        effective_on: EFFECTIVE_ON,
        inputs: {
          ...validInputs({ "loan.current_balance": decimal("1") }),
          "loan.current_balance@1.0.0": decimal("1500000"),
        },
      });

      expect(result.status).toBe("triggered");
      const balanceTrace = traceNodes(result.trace).find(
        (node) => node.code === "input_ready" && node.ref?.key === "loan.current_balance",
      );
      expect(balanceTrace?.actual).toEqual(decimal("1500000"));
    });

    it("treats both ends of an effective interval as inclusive", () => {
      const candidate = catalog();
      const rule = findByKey(candidate.rules, (definition) => definition.rule_key, RULE_REF.key);
      rule.metadata.effective_to = "2026-08-31";

      expect(evaluate(candidate, {}, { effectiveOn: "2026-08-03" }).status).toBe("triggered");
      expect(evaluate(candidate, {}, { effectiveOn: "2026-08-31" }).status).toBe("triggered");
      expect(evaluate(candidate, {}, { effectiveOn: "2026-09-01" }).status).toBe("not_applicable");
    });

    it("does not execute an unapproved rule version", () => {
      const candidate = catalog();
      const rule = findByKey(candidate.rules, (definition) => definition.rule_key, RULE_REF.key);
      rule.approval = {
        state: "in_review",
        submitted_by: "role.debt_data_steward",
        submitted_at: "2026-08-03T14:00:00Z",
        decision_by: null,
        decision_at: null,
        decision_note: null,
      };

      const result = evaluate(candidate);

      expect(result.status).toBe("not_applicable");
      expect(result.trace.code).toBe("rule_not_approved");
      expect(result.trace.message).toContain("in_review");
    });

    it("requires an exact rule version rather than selecting a nearby version", () => {
      const result = evaluate(
        catalog(),
        {},
        {
          ruleRef: { key: RULE_REF.key, version: "1.0.1" },
        },
      );

      expect(result.status).toBe("error");
      expect(result.rule_ref.version).toBe("1.0.1");
      expect(result.trace.code).toBe("rule_version_not_found");
    });
  });

  describe("explanations and deterministic outcomes", () => {
    it("emits a structured explanation with stable evidence at each decision layer", () => {
      const result = evaluate(catalog());
      const nodes = traceNodes(result.trace);

      expect(result.trace).toMatchObject({
        kind: "rule",
        state: "true",
        code: "rule_triggered",
        ref: RULE_REF,
        actual: null,
        expected: null,
      });
      expect(nodes.find((node) => node.kind === "threshold")).toMatchObject({
        state: "true",
        code: "threshold_evaluated",
        ref: { key: "loan.material_balance", version: "1.0.0" },
        actual: decimal("1500000.00"),
        expected: decimal("1000000"),
      });
      expect(nodes.find((node) => node.kind === "date_operation")).toMatchObject({
        state: "true",
        code: "date_operation_evaluated",
        actual: { kind: "integer", value: "150", unit: "day" },
        expected: { kind: "integer", value: "180", unit: "day" },
      });
      expect(nodes.map((node) => node.code)).toEqual([
        "rule_triggered",
        "required_inputs_ready",
        "input_ready",
        "input_ready",
        "input_ready",
        "input_ready",
        "condition_evaluated",
        "logical_all",
        "threshold_evaluated",
        "date_operation_evaluated",
        "no_exception_applied",
        "exception_not_applied",
        "condition_evaluated",
        "comparison_evaluated",
      ]);
    });

    it("returns byte-for-byte equivalent values for reordered input objects", () => {
      const engine = new RuleEngine(catalog());
      const first = engine.evaluateRule({
        rule_ref: RULE_REF,
        effective_on: EFFECTIVE_ON,
        inputs: validInputs(),
      });
      const second = engine.evaluateRule({
        rule_ref: RULE_REF,
        effective_on: EFFECTIVE_ON,
        inputs: Object.fromEntries(Object.entries(validInputs()).reverse()),
      });

      expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    });

    it("sorts catalog outcomes by exact rule identity on every evaluation", () => {
      const candidate = catalog();
      const original = findByKey(
        candidate.rules,
        (definition) => definition.rule_key,
        RULE_REF.key,
      );
      candidate.rules.push(
        { ...structuredClone(original), rule_key: "z.rule" },
        { ...structuredClone(original), rule_key: "a.rule" },
      );
      const engine = new RuleEngine(candidate);

      const first = engine.evaluateCatalog({ effective_on: EFFECTIVE_ON, inputs: validInputs() });
      const second = engine.evaluateCatalog({ effective_on: EFFECTIVE_ON, inputs: validInputs() });

      expect(first.map((result) => `${result.rule_ref.key}@${result.rule_ref.version}`)).toEqual([
        "a.rule@1.0.0",
        "loan.flag_material_near_term_maturity@1.0.0",
        "z.rule@1.0.0",
      ]);
      expect(first).toEqual(second);
    });
  });
});

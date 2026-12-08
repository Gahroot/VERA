import { describe, expect, it } from "vitest";
import { aggregate, average, count, maximum, minimum, sum } from "./aggregates.js";
import { decimal } from "./decimal.js";
import { defineFormula, FormulaError, FormulaRegistry } from "./formulas.js";
import { aggregateBy, groupBy } from "./grouping.js";
import { NullValueError } from "./nulls.js";
import { comparePeriods, comparePeriodValues } from "./periods.js";
import { ratio, ratioToPercent } from "./ratios.js";
import { metricValue, UnitError, UnitRegistry } from "./units.js";

const amounts = [metricValue("10.1", "USD"), null, metricValue("20.2", "USD")];

function amount(value: { amount: { toString(): string } } | null): string | null {
  return value?.amount.toString() ?? null;
}

describe("metric aggregates and null behavior", () => {
  it("aggregates exact values with explicit null and empty semantics", () => {
    expect(amount(sum(amounts))).toBe("30.3");
    expect(amount(average(amounts))).toBe("15.15");
    expect(sum(amounts, { null_behavior: "propagate" })).toBeNull();
    expect(amount(average(amounts, { null_behavior: "zero", scale: 2 }))).toBe("10.1");
    expect(amount(minimum(amounts, { null_behavior: "zero" }))).toBe("0");
    expect(amount(maximum(amounts))).toBe("20.2");
    expect(amount(count(amounts))).toBe("2");
    expect(amount(count(amounts, "zero"))).toBe("3");
    expect(amount(aggregate(amounts, "sum"))).toBe("30.3");
    expect(amount(sum([], { empty_behavior: "zero", unit: "USD" }))).toBe("0");
    expect(() => sum(amounts, { null_behavior: "error" })).toThrow(NullValueError);
  });

  it("rejects mixed units", () => {
    expect(() => sum([metricValue("1", "USD"), metricValue("1", "square_foot")])).toThrow(
      UnitError,
    );
  });
});

describe("ratios, units, and period comparisons", () => {
  it("computes ratios without conflating ratios, percents, and percentage points", () => {
    const occupancy = ratio(metricValue("9", "suite"), metricValue("10", "suite"));
    expect(amount(occupancy)).toBe("0.9");
    expect(amount(ratioToPercent(occupancy))).toBe("90");
    expect(ratio(metricValue("1", "suite"), metricValue("0", "suite"))).toBeNull();
    expect(
      amount(
        ratio(metricValue("1", "suite"), metricValue("0", "suite"), {
          zero_denominator: "zero",
        }),
      ),
    ).toBe("0");
  });

  it("converts only registered compatible units", () => {
    const units = new UnitRegistry([
      { key: "square_foot", dimension: "area", scale_to_base: "1" },
      { key: "thousand_square_foot", dimension: "area", scale_to_base: "1000" },
      { key: "USD", dimension: "currency:USD", scale_to_base: "1" },
    ] as const);
    expect(amount(units.convert(metricValue("2.5", "thousand_square_foot"), "square_foot"))).toBe(
      "2500",
    );
    expect(() => units.convert(metricValue("1", "USD"), "square_foot")).toThrow(UnitError);
  });

  it("reports exact absolute, relative, percent, and percentage-point changes", () => {
    const comparison = comparePeriodValues(
      metricValue("0.9", "ratio"),
      metricValue("0.8", "ratio"),
      { scale: 4 },
    );
    expect(amount(comparison.absolute_change)).toBe("0.1");
    expect(amount(comparison.relative_change)).toBe("0.125");
    expect(amount(comparison.percent_change)).toBe("12.5");
    expect(amount(comparison.percentage_point_change)).toBe("10");
    expect(comparison.direction).toBe("increase");

    const ranged = comparePeriods(
      { period: { start: "2028-04-01", end: "2028-07-01" }, value: metricValue("90", "USD") },
      { period: { start: "2028-01-01", end: "2028-04-01" }, value: metricValue("100", "USD") },
    );
    expect(ranged.current_period.start).toBe("2028-04-01");
    expect(ranged.direction).toBe("decrease");
  });
});

describe("grouping and versioned formulas", () => {
  const rows = [
    { region: "west", kind: "office", value: metricValue("10", "USD") },
    { region: "east", kind: "office", value: metricValue("5", "USD") },
    { region: "west", kind: "office", value: metricValue("2.5", "USD") },
  ] as const;

  it("creates deterministic typed groups and aggregates each population", () => {
    const groups = groupBy(rows, { region: (row) => row.region, kind: (row) => row.kind });
    expect(groups.map((group) => group.dimensions.region)).toEqual(["east", "west"]);
    const totals = aggregateBy(rows, {
      dimensions: { region: (row) => row.region },
      value: (row) => row.value,
      operation: "sum",
    });
    expect(totals.map((group) => [group.dimensions.region, amount(group.value)])).toEqual([
      ["east", "5"],
      ["west", "12.5"],
    ]);
    const counts = aggregateBy(rows, {
      dimensions: { region: (row) => row.region },
      value: (row) => row.value,
      operation: "count",
    });
    expect(counts.map((group) => amount(group.value))).toEqual(["1", "2"]);
  });

  it("evaluates only the requested immutable formula version with attribution", () => {
    const noiV1 = defineFormula({
      metric_key: "property.noi",
      version: "1.0.0",
      output_unit: "USD",
      null_behavior: "propagate",
      evaluate: (input: { revenue: string; expenses: string }) =>
        metricValue(decimal(input.revenue).subtract(input.expenses), "USD"),
    });
    const noiV2 = defineFormula({
      ...noiV1,
      version: "2.0.0",
      evaluate: (input: { revenue: string; expenses: string }) =>
        metricValue(decimal(input.revenue).subtract(input.expenses).multiply("0.9"), "USD"),
    });
    const registry = new FormulaRegistry().register(noiV1).register(noiV2);
    const result = registry.evaluate<{ revenue: string; expenses: string }, "USD">(
      "property.noi",
      "1.0.0",
      { revenue: "100.1", expenses: "40" },
      { input_versions: { revenue: "actual@3", expenses: "actual@3" } },
    );
    expect(amount(result.value)).toBe("60.1");
    expect(result.formula_version).toBe("1.0.0");
    expect(result.input_versions).toEqual({ revenue: "actual@3", expenses: "actual@3" });
    expect(registry.versions("property.noi")).toEqual(["1.0.0", "2.0.0"]);
    expect(() => registry.register(noiV1)).toThrow("already registered");
    expect(() => registry.evaluate("property.noi", "3.0.0", {})).toThrow(FormulaError);
  });

  it("rejects formula output-unit drift", () => {
    const badFormula = defineFormula({
      metric_key: "property.bad",
      version: "1",
      output_unit: "USD",
      null_behavior: "error",
      evaluate: () => metricValue("1", "EUR") as never,
    });
    expect(() =>
      new FormulaRegistry().register(badFormula).evaluate("property.bad", "1", {}),
    ).toThrow("expected USD");
  });
});

import { describe, expect, it } from "vitest";
import {
  addMetricValues,
  aggregate,
  aggregateBy,
  average,
  comparePeriods,
  comparePeriodValues,
  count,
  decimal,
  defineFormula,
  FormulaError,
  FormulaRegistry,
  groupBy,
  type MetricValue,
  maximum,
  metricValue,
  minimum,
  NullValueError,
  percentToRatio,
  ratio,
  ratioToPercent,
  subtractMetricValues,
  sum,
  UnitError,
  UnitRegistry,
} from "./index.js";

function amount(value: MetricValue | null): string | null {
  return value?.amount.toString() ?? null;
}

describe("aggregate decision table", () => {
  it("computes every aggregate exactly and treats credits as signed values", () => {
    const ledger = [
      metricValue("100.005", "USD"),
      metricValue("-25.005", "USD"),
      metricValue("10", "USD"),
    ];

    expect(amount(sum(ledger))).toBe("85");
    expect(amount(average(ledger, { scale: 4 }))).toBe("28.3333");
    expect(amount(minimum(ledger))).toBe("-25.005");
    expect(amount(maximum(ledger))).toBe("100.005");
    expect(amount(count(ledger))).toBe("3");
    expect(amount(aggregate(ledger, "sum"))).toBe("85");
    expect(amount(aggregate(ledger, "average", { scale: 2 }))).toBe("28.33");
    expect(amount(aggregate(ledger, "minimum"))).toBe("-25.005");
    expect(amount(aggregate(ledger, "maximum"))).toBe("100.005");
    expect(amount(aggregate(ledger, "count"))).toBe("3");
  });

  it("applies every null policy without changing the population implicitly", () => {
    const values = [metricValue("12", "USD"), null, undefined, metricValue("3", "USD")];

    expect(amount(sum(values, { null_behavior: "ignore" }))).toBe("15");
    expect(sum(values, { null_behavior: "propagate" })).toBeNull();
    expect(amount(sum(values, { null_behavior: "zero" }))).toBe("15");
    expect(amount(average(values, { null_behavior: "ignore", scale: 2 }))).toBe("7.5");
    expect(amount(average(values, { null_behavior: "zero", scale: 2 }))).toBe("3.75");
    expect(amount(minimum(values, { null_behavior: "zero" }))).toBe("0");
    expect(amount(count(values, "ignore"))).toBe("2");
    expect(amount(count(values, "zero"))).toBe("4");
    expect(count(values, "propagate")).toBeNull();
    expect(() => maximum(values, { null_behavior: "error" })).toThrow(NullValueError);
    expect(() => count(values, "error")).toThrow(NullValueError);
  });

  it("distinguishes empty and all-null aggregates and requires a unit for zero", () => {
    expect(sum([])).toBeNull();
    expect(sum([null, undefined])).toBeNull();
    expect(amount(sum([], { empty_behavior: "zero", unit: "USD" }))).toBe("0");
    expect(
      amount(
        average([null, undefined], {
          null_behavior: "zero",
          empty_behavior: "zero",
          unit: "USD",
          scale: 2,
        }),
      ),
    ).toBe("0");
    expect(amount(count([]))).toBe("0");
    expect(() => sum([], { empty_behavior: "zero" })).toThrow(
      "unit is required for an empty zero aggregate",
    );
    expect(() => sum([], { empty_behavior: "error", unit: "USD" })).toThrow(NullValueError);
  });

  it("rejects observed or configured unit mismatches", () => {
    expect(() => sum([metricValue("1", "USD"), metricValue("2", "EUR")])).toThrow(UnitError);
    expect(() => sum([metricValue("1", "USD")], { unit: "EUR" })).toThrow(
      "cannot aggregate EUR and USD",
    );
  });
});

describe("ratios and fixed precision", () => {
  it("keeps ratios, percents, and units distinct through round trips", () => {
    const baseRatio = ratio(metricValue("3", "suite"), metricValue("8", "suite"), { scale: 4 });

    expect(baseRatio?.unit).toBe("ratio");
    expect(amount(baseRatio)).toBe("0.375");
    expect(ratioToPercent(baseRatio)?.unit).toBe("percent");
    expect(amount(ratioToPercent(baseRatio))).toBe("37.5");
    expect(amount(percentToRatio(metricValue("37.5", "percent"), { scale: 4 }))).toBe("0.375");
    expect(ratioToPercent(null)).toBeNull();
    expect(percentToRatio(undefined)).toBeNull();
  });

  it("applies null behavior independently to numerator and denominator", () => {
    const ten = metricValue("10", "USD");

    expect(ratio(null, ten)).toBeNull();
    expect(ratio(ten, undefined, { null_behavior: "ignore" })).toBeNull();
    expect(amount(ratio(null, ten, { null_behavior: "zero" }))).toBe("0");
    expect(ratio(ten, null, { null_behavior: "zero" })).toBeNull();
    expect(() => ratio(null, ten, { null_behavior: "error" })).toThrow(NullValueError);
    expect(ratio(null, null, { null_behavior: "zero" })).toBeNull();
  });

  it("handles every zero-denominator policy explicitly", () => {
    const numerator = metricValue("5", "USD");
    const zero = metricValue("0", "USD");

    expect(ratio(numerator, zero)).toBeNull();
    expect(amount(ratio(numerator, zero, { zero_denominator: "zero" }))).toBe("0");
    expect(() => ratio(numerator, zero, { zero_denominator: "error" })).toThrow(
      "ratio denominator is zero",
    );
    expect(amount(ratio(zero, zero, { zero_denominator: "zero" }))).toBe("0");
  });

  it("uses deterministic fixed precision and rejects unlike units", () => {
    expect(
      amount(
        ratio(metricValue("1", "USD"), metricValue("8", "USD"), {
          scale: 2,
          rounding: "half-even",
        }),
      ),
    ).toBe("0.12");
    expect(
      amount(
        ratio(metricValue("1", "USD"), metricValue("8", "USD"), {
          scale: 2,
          rounding: "half-up",
        }),
      ),
    ).toBe("0.13");
    expect(decimal("0.13").toFixed(4)).toBe("0.1300");
    expect(() => ratio(metricValue("1", "USD"), metricValue("1", "EUR"))).toThrow(UnitError);
  });
});

describe("typed grouping and grouped aggregates", () => {
  const rows = [
    { building: "A", floor: 1 as number | string, occupied: true, lease: metricValue("10", "USD") },
    {
      building: "A",
      floor: "1" as number | string,
      occupied: true,
      lease: metricValue("5", "USD"),
    },
    { building: "A", floor: 1 as number | string, occupied: false, lease: null },
    { building: "B", floor: null, occupied: true, lease: metricValue("-2", "USD") },
  ];

  it("keeps dimension types distinct with deterministic keys and row order", () => {
    const groups = groupBy(rows, {
      building: (row) => row.building,
      floor: (row) => row.floor,
      occupied: (row) => row.occupied,
    });

    expect(groups).toHaveLength(4);
    expect(new Set(groups.map((group) => group.key)).size).toBe(4);
    expect(groups.some((group) => group.dimensions.floor === 1)).toBe(true);
    expect(groups.some((group) => group.dimensions.floor === "1")).toBe(true);
    for (const group of groups) {
      expect(Object.isFrozen(group.dimensions)).toBe(true);
      expect(Object.isFrozen(group.rows)).toBe(true);
    }
  });

  it("applies aggregate and null policies inside each group", () => {
    const totals = aggregateBy(rows, {
      dimensions: { building: (row) => row.building },
      value: (row) => row.lease,
      operation: "sum",
      null_behavior: "zero",
    });
    const counts = aggregateBy(rows, {
      dimensions: { building: (row) => row.building },
      value: (row) => row.lease,
      operation: "count",
      null_behavior: "zero",
    });

    expect(totals.map((group) => [group.dimensions.building, amount(group.value)])).toEqual([
      ["A", "15"],
      ["B", "-2"],
    ]);
    expect(counts.map((group) => [group.dimensions.building, amount(group.value)])).toEqual([
      ["A", "3"],
      ["B", "1"],
    ]);
  });

  it("normalizes negative zero and rejects non-finite dimensions", () => {
    const [negativeZeroGroup] = groupBy([{ dimension: -0 }], {
      dimension: (row) => row.dimension,
    });
    expect(Object.is(negativeZeroGroup?.dimensions.dimension, 0)).toBe(true);
    expect(() =>
      groupBy([{ dimension: Number.NaN }], { dimension: (row) => row.dimension }),
    ).toThrow("grouping dimension dimension must be finite");
  });
});

describe("period comparisons", () => {
  it("reports decreases, unchanged values, and credits without losing signs", () => {
    const decrease = comparePeriodValues(metricValue("80", "USD"), metricValue("100", "USD"), {
      scale: 4,
    });
    const unchanged = comparePeriodValues(metricValue("5", "USD"), metricValue("5", "USD"));
    const improvingCredit = comparePeriodValues(
      metricValue("-80", "USD"),
      metricValue("-100", "USD"),
      { scale: 4 },
    );

    expect(amount(decrease.absolute_change)).toBe("-20");
    expect(amount(decrease.relative_change)).toBe("-0.2");
    expect(amount(decrease.percent_change)).toBe("-20");
    expect(decrease.percentage_point_change).toBeNull();
    expect(decrease.direction).toBe("decrease");
    expect(unchanged.direction).toBe("unchanged");
    expect(amount(improvingCredit.absolute_change)).toBe("20");
    expect(amount(improvingCredit.relative_change)).toBe("0.2");
    expect(improvingCredit.direction).toBe("increase");
  });

  it("distinguishes ratio and percent percentage-point changes", () => {
    const ratioChange = comparePeriodValues(
      metricValue("0.825", "ratio"),
      metricValue("0.8", "ratio"),
    );
    const percentChange = comparePeriodValues(
      metricValue("82.5", "percent"),
      metricValue("80", "percent"),
    );

    expect(amount(ratioChange.percentage_point_change)).toBe("2.5");
    expect(amount(percentChange.percentage_point_change)).toBe("2.5");
    expect(ratioChange.absolute_change?.unit).toBe("ratio");
    expect(percentChange.absolute_change?.unit).toBe("percent");
  });

  it("returns unavailable changes for nulls unless zero substitution is requested", () => {
    const unavailable = comparePeriodValues(null, metricValue("5", "USD"));
    const substituted = comparePeriodValues(null, metricValue("5", "USD"), {
      null_behavior: "zero",
    });

    expect(unavailable.direction).toBe("unavailable");
    expect(unavailable.absolute_change).toBeNull();
    expect(amount(substituted.current)).toBe("0");
    expect(amount(substituted.absolute_change)).toBe("-5");
    expect(substituted.direction).toBe("decrease");
    expect(comparePeriodValues(null, null, { null_behavior: "zero" }).direction).toBe(
      "unavailable",
    );
    expect(() =>
      comparePeriodValues(null, metricValue("5", "USD"), { null_behavior: "error" }),
    ).toThrow(NullValueError);
  });

  it("applies all previous-zero policies while retaining absolute change", () => {
    const current = metricValue("5", "USD");
    const previous = metricValue("0", "USD");
    const defaultResult = comparePeriodValues(current, previous);
    const zeroResult = comparePeriodValues(current, previous, { zero_previous: "zero" });

    expect(amount(defaultResult.absolute_change)).toBe("5");
    expect(defaultResult.relative_change).toBeNull();
    expect(defaultResult.percent_change).toBeNull();
    expect(amount(zeroResult.relative_change)).toBe("0");
    expect(amount(zeroResult.percent_change)).toBe("0");
    expect(() => comparePeriodValues(current, previous, { zero_previous: "error" })).toThrow(
      "previous period value is zero",
    );
  });

  it("retains immutable period ranges and rejects comparison unit drift", () => {
    const currentPeriod = { start: "2028-04-01", end: "2028-07-01" };
    const result = comparePeriods(
      { period: currentPeriod, value: metricValue("100", "USD") },
      {
        period: { start: "2028-01-01", end: "2028-04-01" },
        value: metricValue("90", "USD"),
      },
    );

    currentPeriod.start = "changed";
    expect(result.current_period.start).toBe("2028-04-01");
    expect(Object.isFrozen(result.current_period)).toBe(true);
    expect(() => comparePeriodValues(metricValue("1", "USD"), metricValue("1", "EUR"))).toThrow(
      UnitError,
    );
  });
});

describe("unit registry and metric arithmetic", () => {
  const units = new UnitRegistry<string>([
    { key: "square_foot", dimension: "area", scale_to_base: "1" },
    { key: "square_meter", dimension: "area", scale_to_base: "10.763910416709722" },
    { key: "USD", dimension: "currency:USD", scale_to_base: "1" },
    { key: "EUR", dimension: "currency:EUR", scale_to_base: "1" },
  ] as const);

  it("converts registered compatible units with explicit precision", () => {
    const converted = units.convert(metricValue("1", "square_meter"), "square_foot", {
      scale: 6,
      rounding: "half-even",
    });

    expect(amount(converted)).toBe("10.76391");
    expect(converted.unit).toBe("square_foot");
    const same = metricValue("2", "USD");
    expect(units.convert(same, "USD")).toBe(same);
  });

  it("rejects unknown, incompatible, duplicate, and invalid units", () => {
    expect(() => units.convert(metricValue("1", "USD"), "EUR")).toThrow(UnitError);
    expect(() => units.convert(metricValue("1", "unknown"), "unknown")).toThrow("unknown unit");
    expect(() => units.get("unknown")).toThrow("unknown unit");
    expect(
      () =>
        new UnitRegistry([
          { key: "USD", dimension: "currency:USD", scale_to_base: "1" },
          { key: "USD", dimension: "currency:USD", scale_to_base: "1" },
        ]),
    ).toThrow("unit already registered");
    expect(() => new UnitRegistry([{ key: "bad", dimension: "area", scale_to_base: "0" }])).toThrow(
      "unit scale must be positive",
    );
  });

  it("adds and subtracts like units while preserving exact credits", () => {
    expect(amount(addMetricValues(metricValue("10.1", "USD"), metricValue("-0.1", "USD")))).toBe(
      "10",
    );
    expect(amount(subtractMetricValues(metricValue("10", "USD"), metricValue("2.25", "USD")))).toBe(
      "7.75",
    );
    expect(() => addMetricValues(metricValue("1", "USD"), metricValue("1", "EUR"))).toThrow(
      UnitError,
    );
  });
});

describe("versioned formula derivation traces", () => {
  it("emits an immutable trace with exact formula and input attribution", () => {
    let receivedInputVersions: Readonly<Record<string, string>> | undefined;
    const formula = defineFormula({
      metric_key: "property.net_cash_flow",
      version: "2028.4",
      output_unit: "USD",
      null_behavior: "propagate",
      evaluate: (inputs: { revenue: string; expense: string }, context) => {
        receivedInputVersions = context.input_versions;
        return metricValue(decimal(inputs.revenue).subtract(inputs.expense), "USD");
      },
    });
    const sourceVersions: Record<string, string> = {
      revenue: "assertion@7",
      expense: "assertion@9",
    };
    const trace = new FormulaRegistry()
      .register(formula)
      .evaluate(
        "property.net_cash_flow",
        "2028.4",
        { revenue: "100.005", expense: "40.005" },
        { input_versions: sourceVersions },
      );

    sourceVersions.revenue = "mutated";
    expect(trace).toMatchObject({
      metric_key: "property.net_cash_flow",
      formula_version: "2028.4",
      output_unit: "USD",
      input_versions: { revenue: "assertion@7", expense: "assertion@9" },
    });
    expect(amount(trace.value)).toBe("60");
    expect(receivedInputVersions).toBe(trace.input_versions);
    expect(Object.isFrozen(trace)).toBe(true);
    expect(Object.isFrozen(trace.input_versions)).toBe(true);
  });

  it("retains derivation attribution for null results and rejects invalid outputs", () => {
    const unavailable = defineFormula({
      metric_key: "property.unavailable",
      version: "1",
      output_unit: "USD",
      null_behavior: "propagate",
      evaluate: () => null,
    });
    const invalid = defineFormula({
      metric_key: "property.invalid",
      version: "1",
      output_unit: "USD",
      null_behavior: "error",
      evaluate: () => ({ amount: "1", unit: "USD" }) as never,
    });
    const registry = new FormulaRegistry().register(unavailable).register(invalid);
    const trace = registry.evaluate(
      "property.unavailable",
      "1",
      {},
      {
        input_versions: { source: "assertion@1" },
      },
    );

    expect(trace.value).toBeNull();
    expect(trace.input_versions).toEqual({ source: "assertion@1" });
    expect(() => registry.evaluate("property.invalid", "1", {})).toThrow("non-decimal");
    expect(() => registry.evaluate("property.unavailable", "2", {})).toThrow(FormulaError);
  });
});

# `@vera/metric-engine`

Deterministic metric primitives with no runtime dependencies and no binary floating-point arithmetic.

## Rules

- Pass decimals as strings or `bigint`; JavaScript `number` is intentionally not accepted.
- Inputs default to 38 integer digits and 18 fractional digits. Intermediate arithmetic is exact; division and output rounding are explicit and default to scale 18 with half-even rounding.
- Units must match before arithmetic or aggregation. `UnitRegistry` performs only registered same-dimension conversions; currency exchange is never inferred.
- Ratios use base-ratio representation (`1` means 100%). Percent and percentage-point outputs have distinct units.
- Every aggregate, ratio, and period comparison declares deterministic null/empty/zero-denominator behavior through its options.
- Formulas are executable typed functions, not dynamic expressions. Evaluation requires an exact metric key and formula version, validates the output unit, and records input versions.

```ts
import {
  FormulaRegistry,
  aggregateBy,
  comparePeriodValues,
  defineFormula,
  metricValue,
  ratio,
} from "@vera/metric-engine";

const occupancy = ratio(metricValue("90", "suite"), metricValue("100", "suite"));
const comparison = comparePeriodValues(metricValue("0.9", "ratio"), metricValue("0.8", "ratio"));

const registry = new FormulaRegistry().register(
  defineFormula({
    metric_key: "property.noi",
    version: "1.0.0",
    output_unit: "USD",
    null_behavior: "propagate",
    evaluate: ({ revenue, expenses }: { revenue: string; expenses: string }) =>
      metricValue(metricValue(revenue, "USD").amount.subtract(expenses), "USD"),
  }),
);

void occupancy;
void comparison;
void registry;
void aggregateBy;
```

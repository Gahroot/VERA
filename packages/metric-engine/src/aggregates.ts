import { Decimal, type PrecisionOptions } from "./decimal.js";
import { type EmptyBehavior, type NullBehavior, NullValueError } from "./nulls.js";
import { assertSameUnit, type MetricValue, metricValue, UnitError } from "./units.js";

export type AggregateOperation = "sum" | "average" | "median" | "minimum" | "maximum" | "count";

export interface AggregateOptions<UnitKey extends string = string> extends PrecisionOptions {
  readonly null_behavior?: NullBehavior;
  readonly empty_behavior?: EmptyBehavior;
  /** Required to return zero when every input is null or the input is empty. */
  readonly unit?: UnitKey;
}

function selectedUnit<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  configuredUnit: UnitKey | undefined,
): UnitKey | undefined {
  const unit = configuredUnit ?? values.find((value) => value != null)?.unit;
  if (unit === undefined) return undefined;
  for (const value of values) {
    if (value != null && value.unit !== unit) {
      throw new UnitError(`cannot aggregate ${unit} and ${value.unit}`);
    }
  }
  return unit;
}

function emptyResult<UnitKey extends string>(
  behavior: EmptyBehavior,
  unit: UnitKey | undefined,
): MetricValue<UnitKey> | null {
  switch (behavior) {
    case "null":
      return null;
    case "error":
      throw new NullValueError("aggregate has no values");
    case "zero":
      if (unit === undefined) {
        throw new NullValueError("unit is required for an empty zero aggregate");
      }
      return metricValue(0n, unit);
  }
}

/** Aggregates exact metric values after applying the declared null policy. */
export function aggregateMetricValues<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  operation: Exclude<AggregateOperation, "count">,
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  const nullBehavior = options.null_behavior ?? "ignore";
  const emptyBehavior = options.empty_behavior ?? "null";
  const unit = selectedUnit(values, options.unit);
  const hasNull = values.some((value) => value == null);

  if (hasNull && nullBehavior === "error") {
    throw new NullValueError("aggregate contains a null value");
  }
  if (hasNull && nullBehavior === "propagate") return null;

  const amounts: Decimal[] = [];
  for (const value of values) {
    if (value != null) {
      if (unit !== undefined) assertSameUnit(value, metricValue(0n, unit), "aggregate");
      amounts.push(value.amount);
    } else if (nullBehavior === "zero") {
      amounts.push(Decimal.from(0n));
    }
  }
  if (amounts.length === 0 || unit === undefined) return emptyResult(emptyBehavior, unit);

  let amount: Decimal;
  switch (operation) {
    case "sum":
      amount = amounts.reduce((total, current) => total.add(current), Decimal.from(0n));
      break;
    case "average": {
      const total = amounts.reduce((sum, current) => sum.add(current), Decimal.from(0n));
      amount = total.divide(BigInt(amounts.length), options);
      break;
    }
    case "median": {
      const ordered = amounts.toSorted((left, right) => left.compare(right));
      const middle = Math.floor(ordered.length / 2);
      const upper = ordered[middle];
      if (upper === undefined) return emptyResult(emptyBehavior, unit);
      amount =
        ordered.length % 2 === 1
          ? upper
          : (ordered[middle - 1] ?? upper).add(upper).divide(2n, options);
      break;
    }
    case "minimum":
      amount = amounts.reduce((minimum, current) =>
        current.compare(minimum) < 0 ? current : minimum,
      );
      break;
    case "maximum":
      amount = amounts.reduce((maximum, current) =>
        current.compare(maximum) > 0 ? current : maximum,
      );
      break;
  }
  return metricValue(amount, unit);
}

export function countMetricValues(
  values: readonly (MetricValue | null | undefined)[],
  nullBehavior: NullBehavior = "ignore",
): MetricValue<"count"> | null {
  const nullCount = values.filter((value) => value == null).length;
  if (nullCount > 0 && nullBehavior === "error") {
    throw new NullValueError("aggregate contains a null value");
  }
  if (nullCount > 0 && nullBehavior === "propagate") return null;
  const count = nullBehavior === "zero" ? values.length : values.length - nullCount;
  return metricValue(BigInt(count), "count");
}

export function count(
  values: readonly (MetricValue | null | undefined)[],
  nullBehavior: NullBehavior = "ignore",
): MetricValue<"count"> | null {
  return countMetricValues(values, nullBehavior);
}

export function aggregate<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  operation: "count",
  options?: AggregateOptions<UnitKey>,
): MetricValue<"count"> | null;
export function aggregate<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  operation: Exclude<AggregateOperation, "count">,
  options?: AggregateOptions<UnitKey>,
): MetricValue<UnitKey> | null;
export function aggregate<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  operation: AggregateOperation,
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | MetricValue<"count"> | null {
  return operation === "count"
    ? countMetricValues(values, options.null_behavior)
    : aggregateMetricValues(values, operation, options);
}

export function sum<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  return aggregateMetricValues(values, "sum", options);
}

export function average<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  return aggregateMetricValues(values, "average", options);
}

export function median<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  return aggregateMetricValues(values, "median", options);
}

export function minimum<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  return aggregateMetricValues(values, "minimum", options);
}

export function maximum<UnitKey extends string>(
  values: readonly (MetricValue<UnitKey> | null | undefined)[],
  options: AggregateOptions<UnitKey> = {},
): MetricValue<UnitKey> | null {
  return aggregateMetricValues(values, "maximum", options);
}

export class WeightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WeightError";
  }
}

export interface WeightedMetricValue<UnitKey extends string, WeightUnitKey extends string> {
  readonly value: MetricValue<UnitKey> | null | undefined;
  readonly weight: MetricValue<WeightUnitKey> | null | undefined;
}

/**
 * Σ(value·weight) / Σ(weight), carrying the value's unit. A pair missing either its value or its
 * weight contributes nothing: treating either as zero would silently reweight the result. Weights
 * must be non-negative and share one unit; no pairs or a zero total weight follow `empty_behavior`.
 */
export function weightedAverage<UnitKey extends string, WeightUnitKey extends string>(
  pairs: readonly WeightedMetricValue<UnitKey, WeightUnitKey>[],
  options: Omit<AggregateOptions<UnitKey>, "null_behavior"> = {},
): MetricValue<UnitKey> | null {
  const emptyBehavior = options.empty_behavior ?? "null";
  const known = pairs.filter(
    (pair): pair is { value: MetricValue<UnitKey>; weight: MetricValue<WeightUnitKey> } =>
      pair.value != null && pair.weight != null,
  );
  const unit = selectedUnit(
    known.map((pair) => pair.value),
    options.unit,
  );
  selectedUnit(
    known.map((pair) => pair.weight),
    undefined,
  );
  let weighted = Decimal.from(0n);
  let totalWeight = Decimal.from(0n);
  for (const { value, weight } of known) {
    if (weight.amount.compare(0n) < 0) {
      throw new WeightError("weighted average requires non-negative weights");
    }
    weighted = weighted.add(value.amount.multiply(weight.amount));
    totalWeight = totalWeight.add(weight.amount);
  }
  if (known.length === 0 || unit === undefined || totalWeight.isZero()) {
    return emptyResult(emptyBehavior, unit);
  }
  return metricValue(weighted.divide(totalWeight, options), unit);
}

import type { PrecisionOptions } from "./decimal.js";
import { type NullBehavior, NullValueError } from "./nulls.js";
import type { ZeroDenominatorBehavior } from "./ratios.js";
import { assertSameUnit, type MetricValue, metricValue } from "./units.js";

export interface Period {
  readonly start: string;
  readonly end: string;
}

export interface PeriodMetric<UnitKey extends string = string> {
  readonly period: Period;
  readonly value: MetricValue<UnitKey> | null;
}

export type ComparisonDirection = "increase" | "decrease" | "unchanged" | "unavailable";

export interface PeriodComparison<UnitKey extends string = string> {
  readonly current: MetricValue<UnitKey> | null;
  readonly previous: MetricValue<UnitKey> | null;
  readonly absolute_change: MetricValue<UnitKey> | null;
  readonly relative_change: MetricValue<"ratio"> | null;
  readonly percent_change: MetricValue<"percent"> | null;
  readonly percentage_point_change: MetricValue<"percentage_point"> | null;
  readonly direction: ComparisonDirection;
}

export interface ComparePeriodOptions extends PrecisionOptions {
  readonly null_behavior?: NullBehavior;
  readonly zero_previous?: ZeroDenominatorBehavior;
}

function resolveValues<UnitKey extends string>(
  currentInput: MetricValue<UnitKey> | null | undefined,
  previousInput: MetricValue<UnitKey> | null | undefined,
  nullBehavior: NullBehavior,
): readonly [MetricValue<UnitKey>, MetricValue<UnitKey>] | null {
  if (currentInput != null && previousInput != null) return [currentInput, previousInput];
  if (nullBehavior === "error") throw new NullValueError("period comparison contains a null value");
  if (nullBehavior !== "zero") return null;
  const unit = currentInput?.unit ?? previousInput?.unit;
  if (unit === undefined) return null;
  return [currentInput ?? metricValue(0n, unit), previousInput ?? metricValue(0n, unit)];
}

function zeroPreviousResult(behavior: ZeroDenominatorBehavior): MetricValue<"ratio"> | null {
  switch (behavior) {
    case "null":
      return null;
    case "zero":
      return metricValue(0n, "ratio");
    case "error":
      throw new NullValueError("previous period value is zero");
  }
}

/** Compares current and prior values without conflating percent and percentage-point changes. */
export function comparePeriodValues<UnitKey extends string>(
  currentInput: MetricValue<UnitKey> | null | undefined,
  previousInput: MetricValue<UnitKey> | null | undefined,
  options: ComparePeriodOptions = {},
): PeriodComparison<UnitKey> {
  const resolved = resolveValues(currentInput, previousInput, options.null_behavior ?? "propagate");
  if (resolved === null) {
    return Object.freeze({
      current: currentInput ?? null,
      previous: previousInput ?? null,
      absolute_change: null,
      relative_change: null,
      percent_change: null,
      percentage_point_change: null,
      direction: "unavailable",
    });
  }

  const [current, previous] = resolved;
  assertSameUnit(current, previous, "compare");
  const change = current.amount.subtract(previous.amount);
  const relativeChange = previous.amount.isZero()
    ? zeroPreviousResult(options.zero_previous ?? "null")
    : metricValue(change.divide(previous.amount.abs(), options), "ratio");
  const percentChange =
    relativeChange === null ? null : metricValue(relativeChange.amount.multiply(100n), "percent");
  let percentagePointChange: MetricValue<"percentage_point"> | null = null;
  if (current.unit === "ratio") {
    percentagePointChange = metricValue(change.multiply(100n), "percentage_point");
  } else if (current.unit === "percent") {
    percentagePointChange = metricValue(change, "percentage_point");
  }

  return Object.freeze({
    current,
    previous,
    absolute_change: metricValue(change, current.unit),
    relative_change: relativeChange,
    percent_change: percentChange,
    percentage_point_change: percentagePointChange,
    direction: change.isZero() ? "unchanged" : change.compare(0n) > 0 ? "increase" : "decrease",
  });
}

export interface PeriodComparisonWithRanges<UnitKey extends string = string>
  extends PeriodComparison<UnitKey> {
  readonly current_period: Period;
  readonly previous_period: Period;
}

export function comparePeriods<UnitKey extends string>(
  current: PeriodMetric<UnitKey>,
  previous: PeriodMetric<UnitKey>,
  options: ComparePeriodOptions = {},
): PeriodComparisonWithRanges<UnitKey> {
  return Object.freeze({
    ...comparePeriodValues(current.value, previous.value, options),
    current_period: Object.freeze({ ...current.period }),
    previous_period: Object.freeze({ ...previous.period }),
  });
}

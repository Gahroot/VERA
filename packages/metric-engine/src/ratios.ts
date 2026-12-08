import type { PrecisionOptions } from "./decimal.js";
import { type NullBehavior, NullValueError } from "./nulls.js";
import { assertSameUnit, type MetricValue, metricValue } from "./units.js";

export type ZeroDenominatorBehavior = "null" | "zero" | "error";

export interface RatioOptions extends PrecisionOptions {
  readonly null_behavior?: NullBehavior;
  readonly zero_denominator?: ZeroDenominatorBehavior;
}

function resolveRatioOperand<UnitKey extends string>(
  value: MetricValue<UnitKey> | null | undefined,
  other: MetricValue<UnitKey> | null | undefined,
  nullBehavior: NullBehavior,
): MetricValue<UnitKey> | null {
  if (value != null) return value;
  if (nullBehavior === "error") throw new NullValueError("ratio contains a null operand");
  if (nullBehavior !== "zero" || other == null) return null;
  return metricValue(0n, other.unit);
}

/** Divides like-for-like values and returns a dimensionless base ratio (1 = 100%). */
export function ratio<UnitKey extends string>(
  numeratorInput: MetricValue<UnitKey> | null | undefined,
  denominatorInput: MetricValue<UnitKey> | null | undefined,
  options: RatioOptions = {},
): MetricValue<"ratio"> | null {
  const nullBehavior = options.null_behavior ?? "propagate";
  const numerator = resolveRatioOperand(numeratorInput, denominatorInput, nullBehavior);
  const denominator = resolveRatioOperand(denominatorInput, numeratorInput, nullBehavior);
  if (numerator === null || denominator === null) return null;
  assertSameUnit(numerator, denominator, "divide");

  if (denominator.amount.isZero()) {
    switch (options.zero_denominator ?? "null") {
      case "null":
        return null;
      case "zero":
        return metricValue(0n, "ratio");
      case "error":
        throw new NullValueError("ratio denominator is zero");
    }
  }
  return metricValue(numerator.amount.divide(denominator.amount, options), "ratio");
}

export function ratioToPercent(
  value: MetricValue<"ratio"> | null | undefined,
): MetricValue<"percent"> | null {
  return value == null ? null : metricValue(value.amount.multiply(100n), "percent");
}

export function percentToRatio(
  value: MetricValue<"percent"> | null | undefined,
  precision: PrecisionOptions = {},
): MetricValue<"ratio"> | null {
  return value == null ? null : metricValue(value.amount.divide(100n, precision), "ratio");
}

import type { LiveSourceValueComparison, TypedValue } from "@vera/contracts";
import { canonicalJson } from "./semantic-key.js";

interface ScaledInteger {
  readonly integer: bigint;
  readonly scale: number;
}

function parseDecimal(value: string): ScaledInteger {
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  return {
    integer: BigInt(`${whole}${fraction}` || "0") * (negative ? -1n : 1n),
    scale: fraction.length,
  };
}

function powerOfTen(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function align(left: ScaledInteger, right: ScaledInteger): [bigint, bigint, number] {
  const scale = Math.max(left.scale, right.scale);
  return [
    left.integer * powerOfTen(scale - left.scale),
    right.integer * powerOfTen(scale - right.scale),
    scale,
  ];
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function numericValue(value: TypedValue): string | undefined {
  return value.kind === "decimal" || value.kind === "integer" ? value.value : undefined;
}

function sameNumericBasis(left: TypedValue, right: TypedValue): boolean {
  if (left.kind === "decimal" && right.kind === "decimal") {
    return left.unit === right.unit && left.currency === right.currency;
  }
  if (left.kind === "integer" && right.kind === "integer") return left.unit === right.unit;
  return false;
}

/** Compares normalized values without floating-point coercion. */
export function compareTypedValues(
  left: TypedValue,
  right: TypedValue,
  comparison: LiveSourceValueComparison,
): boolean {
  if (comparison.mode === "exact") return canonicalJson(left) === canonicalJson(right);
  const leftValue = numericValue(left);
  const rightValue = numericValue(right);
  if (leftValue === undefined || rightValue === undefined || !sameNumericBasis(left, right)) {
    return canonicalJson(left) === canonicalJson(right);
  }

  const [leftInteger, rightInteger, scale] = align(
    parseDecimal(leftValue),
    parseDecimal(rightValue),
  );
  const difference = absolute(leftInteger - rightInteger);
  if (difference === 0n) return true;

  if (comparison.absolute_tolerance !== null) {
    const tolerance = parseDecimal(comparison.absolute_tolerance);
    const alignedTolerance = tolerance.integer * powerOfTen(Math.max(0, scale - tolerance.scale));
    const alignedDifference =
      scale < tolerance.scale ? difference * powerOfTen(tolerance.scale - scale) : difference;
    if (alignedDifference <= absolute(alignedTolerance)) return true;
  }

  if (comparison.relative_bps !== null) {
    const magnitude = [absolute(leftInteger), absolute(rightInteger)].reduce((max, value) =>
      value > max ? value : max,
    );
    if (difference * 10_000n <= magnitude * BigInt(comparison.relative_bps)) return true;
  }

  return false;
}

import type { ThresholdValue, TypedValue } from "@vera/contracts";

export type ComparisonOperator =
  | "equal"
  | "not_equal"
  | "greater_than"
  | "greater_than_or_equal"
  | "less_than"
  | "less_than_or_equal";

export type ValueComparison =
  | { readonly ok: true; readonly order: -1 | 0 | 1 }
  | { readonly ok: false; readonly reason: string };

function scaledInteger(value: string, scale: number): bigint {
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const magnitude = BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
  return negative ? -magnitude : magnitude;
}

export function compareNumericStrings(left: string, right: string): -1 | 0 | 1 {
  const scale = Math.max(left.split(".")[1]?.length ?? 0, right.split(".")[1]?.length ?? 0);
  const leftValue = scaledInteger(left, scale);
  const rightValue = scaledInteger(right, scale);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function compareStrings(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

export function compareTypedValues(left: TypedValue, right: TypedValue): ValueComparison {
  if (left.kind !== right.kind) {
    return { ok: false, reason: `cannot compare ${left.kind} with ${right.kind}` };
  }

  switch (left.kind) {
    case "decimal": {
      if (right.kind !== "decimal") return { ok: false, reason: "decimal kind mismatch" };
      if (left.unit !== right.unit || left.currency !== right.currency) {
        return { ok: false, reason: "decimal unit and currency must match" };
      }
      return { ok: true, order: compareNumericStrings(left.value, right.value) };
    }
    case "integer": {
      if (right.kind !== "integer") return { ok: false, reason: "integer kind mismatch" };
      if (left.unit !== right.unit) {
        return { ok: false, reason: "integer unit must match" };
      }
      return { ok: true, order: compareNumericStrings(left.value, right.value) };
    }
    case "date":
      return right.kind === "date"
        ? { ok: true, order: compareStrings(left.value, right.value) }
        : { ok: false, reason: "date kind mismatch" };
    case "instant":
      return right.kind === "instant"
        ? { ok: true, order: compareStrings(left.value, right.value) }
        : { ok: false, reason: "instant kind mismatch" };
    case "text":
      return right.kind === "text"
        ? { ok: true, order: compareStrings(left.value, right.value) }
        : { ok: false, reason: "text kind mismatch" };
    case "entity":
      return right.kind === "entity"
        ? { ok: true, order: compareStrings(left.value, right.value) }
        : { ok: false, reason: "entity kind mismatch" };
    case "boolean":
      return right.kind === "boolean"
        ? { ok: true, order: left.value === right.value ? 0 : left.value ? 1 : -1 }
        : { ok: false, reason: "boolean kind mismatch" };
    case "json":
      return right.kind === "json"
        ? { ok: true, order: compareStrings(canonicalJson(left.value), canonicalJson(right.value)) }
        : { ok: false, reason: "json kind mismatch" };
    case "absence":
      return right.kind === "absence"
        ? { ok: true, order: compareStrings(left.value, right.value) }
        : { ok: false, reason: "absence kind mismatch" };
  }
}

export function applyComparison(order: -1 | 0 | 1, operator: ComparisonOperator): boolean {
  switch (operator) {
    case "equal":
      return order === 0;
    case "not_equal":
      return order !== 0;
    case "greater_than":
      return order > 0;
    case "greater_than_or_equal":
      return order >= 0;
    case "less_than":
      return order < 0;
    case "less_than_or_equal":
      return order <= 0;
  }
}

export function thresholdValueToTyped(value: ThresholdValue): TypedValue {
  return value.kind === "decimal"
    ? {
        kind: "decimal",
        value: value.value,
        unit: value.unit,
        currency: value.currency,
      }
    : { kind: "integer", value: value.value, unit: value.unit };
}

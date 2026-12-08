import type { DateOperationDefinition, TypedValue } from "@vera/contracts";

type DateValue = Extract<TypedValue, { kind: "date" | "instant" }>;
type DateOperation = DateOperationDefinition["operation"];
type DateUnit = "day" | "week" | "month" | "year";
type Rounding = "floor" | "ceiling" | "nearest" | "exact";

export type DateOperationResult =
  | { readonly ok: true; readonly value: TypedValue }
  | { readonly ok: false; readonly reason: string };

const DAY_MILLISECONDS = 86_400_000;

function utcDate(value: DateValue): Date {
  return value.kind === "date" ? new Date(`${value.value}T00:00:00.000Z`) : new Date(value.value);
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function setUtcCalendar(source: Date, years: number, months: number): Date {
  const result = new Date(source.getTime());
  const originalDay = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCFullYear(result.getUTCFullYear() + years);
  result.setUTCMonth(result.getUTCMonth() + months);
  result.setUTCDate(
    Math.min(originalDay, daysInUtcMonth(result.getUTCFullYear(), result.getUTCMonth())),
  );
  return result;
}

function offsetDate(source: Date, amount: number, unit: DateUnit): Date {
  switch (unit) {
    case "day":
      return new Date(source.getTime() + amount * DAY_MILLISECONDS);
    case "week":
      return new Date(source.getTime() + amount * 7 * DAY_MILLISECONDS);
    case "month":
      return setUtcCalendar(source, 0, amount);
    case "year":
      return setUtcCalendar(source, amount, 0);
  }
}

function formatDate(value: Date, kind: DateValue["kind"]): DateValue {
  return kind === "date"
    ? { kind: "date", value: value.toISOString().slice(0, 10) }
    : { kind: "instant", value: value.toISOString() };
}

function roundFraction(
  whole: number,
  remainder: number,
  denominator: number,
  sign: 1 | -1,
  rounding: Rounding,
): number | null {
  if (remainder === 0) return sign * whole;
  switch (rounding) {
    case "exact":
      return null;
    case "floor":
      return sign === 1 ? whole : -(whole + 1);
    case "ceiling":
      return sign === 1 ? whole + 1 : -whole;
    case "nearest": {
      const roundedMagnitude = remainder * 2 >= denominator ? whole + 1 : whole;
      return sign * roundedMagnitude;
    }
  }
}

function fixedUnitDifference(
  from: Date,
  to: Date,
  unitMilliseconds: number,
  rounding: Rounding,
): number | null {
  const delta = to.getTime() - from.getTime();
  const sign: 1 | -1 = delta < 0 ? -1 : 1;
  const magnitude = Math.abs(delta);
  const whole = Math.floor(magnitude / unitMilliseconds);
  const remainder = magnitude % unitMilliseconds;
  return roundFraction(whole, remainder, unitMilliseconds, sign, rounding);
}

function calendarUnitDifference(
  from: Date,
  to: Date,
  unit: "month" | "year",
  rounding: Rounding,
): number | null {
  const sign: 1 | -1 = to.getTime() < from.getTime() ? -1 : 1;
  const start = sign === 1 ? from : to;
  const end = sign === 1 ? to : from;
  let whole =
    unit === "month"
      ? (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
        end.getUTCMonth() -
        start.getUTCMonth()
      : end.getUTCFullYear() - start.getUTCFullYear();

  while (whole > 0 && offsetDate(start, whole, unit).getTime() > end.getTime()) whole -= 1;
  while (offsetDate(start, whole + 1, unit).getTime() <= end.getTime()) whole += 1;

  const anchor = offsetDate(start, whole, unit).getTime();
  const next = offsetDate(start, whole + 1, unit).getTime();
  return roundFraction(whole, end.getTime() - anchor, next - anchor, sign, rounding);
}

function difference(
  fromValue: DateValue,
  toValue: DateValue,
  unit: DateUnit,
  rounding: Rounding,
): DateOperationResult {
  if (fromValue.kind !== toValue.kind) {
    return { ok: false, reason: "date difference inputs must use the same value kind" };
  }
  const from = utcDate(fromValue);
  const to = utcDate(toValue);
  const result =
    unit === "day"
      ? fixedUnitDifference(from, to, DAY_MILLISECONDS, rounding)
      : unit === "week"
        ? fixedUnitDifference(from, to, DAY_MILLISECONDS * 7, rounding)
        : calendarUnitDifference(from, to, unit, rounding);
  if (result === null) {
    return { ok: false, reason: `date difference is not an exact whole ${unit}` };
  }
  return { ok: true, value: { kind: "integer", value: String(result), unit } };
}

function boundary(
  value: DateValue,
  operation: Extract<DateOperation, { kind: "boundary" }>,
): DateOperationResult {
  if (value.kind !== "date") {
    return { ok: false, reason: "calendar boundaries require a local date" };
  }
  const date = utcDate(value);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  switch (operation.boundary) {
    case "start_of_month":
      date.setUTCFullYear(year, month, 1);
      break;
    case "end_of_month":
      date.setUTCFullYear(year, month, daysInUtcMonth(year, month));
      break;
    case "start_of_quarter":
      date.setUTCFullYear(year, Math.floor(month / 3) * 3, 1);
      break;
    case "end_of_quarter": {
      const finalMonth = Math.floor(month / 3) * 3 + 2;
      date.setUTCFullYear(year, finalMonth, daysInUtcMonth(year, finalMonth));
      break;
    }
    case "start_of_year":
      date.setUTCFullYear(year, 0, 1);
      break;
    case "end_of_year":
      date.setUTCFullYear(year, 11, 31);
      break;
  }
  return { ok: true, value: formatDate(date, "date") };
}

export function executeDateOperation(
  operation: DateOperation,
  getInput: (reference: { key: string; version: string }) => TypedValue,
): DateOperationResult {
  if (operation.kind === "difference") {
    const from = getInput(operation.from_input_ref);
    const to = getInput(operation.to_input_ref);
    if (
      (from.kind !== "date" && from.kind !== "instant") ||
      (to.kind !== "date" && to.kind !== "instant")
    ) {
      return { ok: false, reason: "date operation received a non-date input" };
    }
    return difference(from, to, operation.unit, operation.rounding);
  }

  const input = getInput(operation.input_ref);
  if (input.kind !== "date" && input.kind !== "instant") {
    return { ok: false, reason: "date operation received a non-date input" };
  }
  if (operation.kind === "boundary") return boundary(input, operation);

  const amount = operation.direction === "add" ? operation.amount : -operation.amount;
  return {
    ok: true,
    value: formatDate(offsetDate(utcDate(input), amount, operation.unit), input.kind),
  };
}

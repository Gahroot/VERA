import { describe, expect, it } from "vitest";
import {
  normalizeCurrency,
  normalizeDecimal,
  normalizeDecimalValue,
  normalizeLocalDate,
  normalizeMoney,
  normalizeNull,
  normalizePercentage,
  normalizeSign,
  normalizeTypedValue,
  normalizeUnit,
  TypedValueNormalizationError,
} from "./typed-normalization.js";

describe("typed lexical normalization", () => {
  it("canonicalizes fixed-precision decimals without using floating point", () => {
    expect(normalizeDecimal(" +001,234.5000 ")).toBe("1234.5");
    expect(normalizeDecimal("(0.000)")).toBe("0");
    expect(normalizeDecimal("12.345,600", { decimal_separator: "," })).toBe("12345.6");
    expect(normalizeDecimal("99999999999999999999999999999999999999.1")).toBe(
      "99999999999999999999999999999999999999.1",
    );
  });

  it("rejects ambiguous separators, malformed grouping, and excess precision", () => {
    expect(() => normalizeDecimal("1,23.45")).toThrow("grouping separators must delimit");
    expect(() =>
      normalizeDecimal("1.25", { decimal_separator: ".", grouping_separator: "." }),
    ).toThrow("must differ");
    expect(() => normalizeDecimal("0.1234567890123456789")).toThrow("fractional precision");
    expect(() => normalizeDecimal("1e3")).toThrow("only digits");
    expect(() => normalizeDecimal(".")).toThrow("at least one digit");
  });

  it("handles accounting, Unicode, and trailing signs exactly once", () => {
    expect(normalizeSign("( 42 )")).toEqual({ sign: -1, magnitude: "42" });
    expect(normalizeSign("42−")).toEqual({ sign: -1, magnitude: "42" });
    expect(() => normalizeSign("(-42)")).toThrow("multiple signs");
    expect(() => normalizeSign("42-", { allow_trailing_sign: false })).toThrow("forbidden");
  });

  it("normalizes currencies and money while preserving the exact lexical source", () => {
    expect(normalizeCurrency(" usd ")).toBe("USD");
    expect(normalizeMoney(" (US$ 1,250.500) ", { currency: "usd" })).toEqual({
      value: { kind: "decimal", value: "-1250.5", unit: null, currency: "USD" },
      original_lexical_value: " (US$ 1,250.500) ",
    });
    expect(
      normalizeMoney("1.250,50 EUR", {
        number: { decimal_separator: ",", grouping_separator: "." },
      }).value,
    ).toEqual({
      kind: "decimal",
      value: "1250.5",
      unit: null,
      currency: "EUR",
    });
    expect(() => normalizeMoney("EUR 10", { currency: "USD" })).toThrow(
      "conflicts with configured currency",
    );
    expect(() => normalizeMoney("$10")).toThrow("three-letter");
  });

  it("converts percent and basis-point lexicals to an exact canonical ratio", () => {
    expect(normalizePercentage("12.500%")).toEqual({
      value: { kind: "decimal", value: "0.125", unit: "ratio", currency: null },
      original_lexical_value: "12.500%",
    });
    expect(normalizePercentage("25 bps").value).toEqual({
      kind: "decimal",
      value: "0.0025",
      unit: "ratio",
      currency: null,
    });
    expect(
      normalizePercentage("0.125", { input_unit: "ratio", output_unit: "percent" }).value,
    ).toEqual({ kind: "decimal", value: "12.5", unit: "percent", currency: null });
    expect(() => normalizePercentage("10%", { input_unit: "basis_point" })).toThrow(
      "conflicts with configured input unit",
    );
    expect(() => normalizePercentage("0.123456789012345678%")).toThrow("contract precision");
  });

  it("normalizes ISO, ordered numeric, and English dates with calendar validation", () => {
    expect(normalizeLocalDate("2028-2-29")).toBe("2028-02-29");
    expect(normalizeLocalDate("6/30/2029", { date_order: "mdy" })).toBe("2029-06-30");
    expect(normalizeLocalDate("30 June, 2029")).toBe("2029-06-30");
    expect(normalizeLocalDate("June 30, 2029")).toBe("2029-06-30");
    expect(() => normalizeLocalDate("01/02/2029")).toThrow("explicit date_order");
    expect(() => normalizeLocalDate("2029-02-29")).toThrow("invalid month or day");
    expect(() => normalizeLocalDate("6/30/29", { date_order: "mdy" })).toThrow(
      "exactly four digits",
    );
  });

  it("uses deterministic unit aliases and explicit allowlists", () => {
    expect(normalizeUnit("  Square   Feet ")).toBe("square_foot");
    expect(normalizeUnit("kWh")).toBe("kWh");
    expect(normalizeUnit("users", { aliases: { users: "count" } })).toBe("count");
    expect(() => normalizeUnit("meters", { allowed_units: ["feet"] })).toThrow("is not allowed");
  });

  it("maps only configured null tokens and preserves their source text", () => {
    expect(normalizeNull(" NULL ")).toEqual({ kind: "absence", value: "none" });
    expect(normalizeNull("N/A")).toEqual({ kind: "absence", value: "not_applicable" });
    expect(normalizeNull("-")).toBeNull();
    expect(
      normalizeTypedValue(" - ", {
        kind: "decimal",
        nulls: { none: ["-"] },
      }),
    ).toEqual({
      value: { kind: "absence", value: "none" },
      original_lexical_value: " - ",
    });
    expect(() =>
      normalizeNull("missing", { none: ["missing"], not_applicable: ["MISSING"] }),
    ).toThrow("conflicting meanings");
  });

  it("produces immutable contract-valid decimal, integer, and date values", () => {
    const decimal = normalizeDecimalValue("0010.00", { unit: "sq ft", currency: "usd" });
    const integer = normalizeTypedValue("2,000", { kind: "integer", unit: "users" });
    const date = normalizeTypedValue("31/12/2029", {
      kind: "date",
      date: { date_order: "dmy" },
    });

    expect(decimal.value).toEqual({
      kind: "decimal",
      value: "10",
      unit: "square_foot",
      currency: "USD",
    });
    expect(integer.value).toEqual({ kind: "integer", value: "2000", unit: "users" });
    expect(date.value).toEqual({ kind: "date", value: "2029-12-31" });
    expect(Object.isFrozen(decimal)).toBe(true);
    expect(Object.isFrozen(decimal.value)).toBe(true);
  });

  it("returns stable machine-readable errors without changing lexical input", () => {
    const lexical = "12,34";
    try {
      normalizeDecimal(lexical);
      throw new Error("expected normalization to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(TypedValueNormalizationError);
      expect(error).toMatchObject({ code: "invalid_decimal", lexical_value: lexical });
    }
  });
});

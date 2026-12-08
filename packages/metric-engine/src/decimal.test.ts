import { describe, expect, it } from "vitest";
import { Decimal, DecimalError, decimal } from "./decimal.js";

function text(value: Decimal): string {
  return value.toString();
}

describe("fixed-precision decimal arithmetic", () => {
  it("parses canonical decimal strings without accepting binary floats", () => {
    expect(text(decimal("99999999999999999999999999999999999999.123456789012345678"))).toBe(
      "99999999999999999999999999999999999999.123456789012345678",
    );
    expect(text(decimal("-0.000"))).toBe("0");
    expect(() => decimal("01.2")).toThrow(DecimalError);
    expect(() => decimal("1e3")).toThrow("invalid fixed-precision");
    // @ts-expect-error JavaScript numbers are deliberately excluded from DecimalInput.
    expect(() => decimal(0.1)).toThrow("must be a string, bigint, or Decimal");
    expect(() => Decimal.fromScaledInteger(1n, 1_001)).toThrow("between 0 and 1000");
  });

  it("adds, subtracts, and multiplies exactly", () => {
    expect(text(decimal("0.1").add("0.2"))).toBe("0.3");
    expect(text(decimal("10000000000000000000.1").subtract("0.1"))).toBe("10000000000000000000");
    expect(text(decimal("1.25").multiply("2.4"))).toBe("3");
  });

  it("requires division precision and applies deterministic rounding", () => {
    expect(text(decimal("1").divide("3", { scale: 4 }))).toBe("0.3333");
    expect(decimal("2.345").toFixed(2, "half-even")).toBe("2.34");
    expect(decimal("2.355").toFixed(2, "half-even")).toBe("2.36");
    expect(decimal("-2.345").toFixed(2, "half-up")).toBe("-2.35");
    expect(decimal("-1.21").toFixed(1, "floor")).toBe("-1.3");
    expect(decimal("-1.21").toFixed(1, "ceiling")).toBe("-1.2");
    expect(() => decimal("1").divide("0")).toThrow("division by zero");
  });

  it("compares values after exact scale alignment", () => {
    expect(decimal("1.00").equals("1")).toBe(true);
    expect(decimal("-0.01").compare("0")).toBe(-1);
    expect(decimal("10000000000000000000").compare("9999999999999999999.9")).toBe(1);
  });
});

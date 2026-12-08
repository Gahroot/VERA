import { describe, expect, it } from "vitest";
import { compareTypedValues } from "./comparison.js";

describe("typed comparison", () => {
  it("uses exact fixed-precision arithmetic for absolute tolerance", () => {
    const policy = {
      mode: "numeric_tolerance" as const,
      absolute_tolerance: "0.01",
      relative_bps: null,
    };
    expect(
      compareTypedValues(
        { kind: "decimal", value: "10000000000000000000.00", unit: "USD", currency: "USD" },
        { kind: "decimal", value: "10000000000000000000.01", unit: "USD", currency: "USD" },
        policy,
      ),
    ).toBe(true);
    expect(
      compareTypedValues(
        { kind: "decimal", value: "100.00", unit: "USD", currency: "USD" },
        { kind: "decimal", value: "100.02", unit: "USD", currency: "USD" },
        policy,
      ),
    ).toBe(false);
  });

  it("never compares mismatched units or currencies as equal", () => {
    const exact = { mode: "exact" as const, absolute_tolerance: null, relative_bps: null };
    expect(
      compareTypedValues(
        { kind: "decimal", value: "1", unit: "USD", currency: "USD" },
        { kind: "decimal", value: "1", unit: "EUR", currency: "EUR" },
        exact,
      ),
    ).toBe(false);
  });
});

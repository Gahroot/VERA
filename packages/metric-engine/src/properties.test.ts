import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { average, count, maximum, minimum, sum } from "./aggregates.js";
import { Decimal } from "./decimal.js";
import { groupBy } from "./grouping.js";
import { metricValue } from "./units.js";

const PROPERTY_OPTIONS = { numRuns: 200, seed: 2_026_080_501 } as const;
const coefficientArbitrary = fc.bigInt({ min: -1_000_000_000n, max: 1_000_000_000n });
const scaleArbitrary = fc.integer({ min: 0, max: 8 });
const decimalArbitrary = fc
  .tuple(coefficientArbitrary, scaleArbitrary)
  .map(([coefficient, scale]) => Decimal.fromScaledInteger(coefficient, scale));

function amount(value: { readonly amount: Decimal } | null): Decimal | null {
  return value?.amount ?? null;
}

describe("decimal arithmetic properties", () => {
  it("preserves exact arithmetic identities across scales", () => {
    fc.assert(
      fc.property(decimalArbitrary, decimalArbitrary, decimalArbitrary, (left, right, third) => {
        expect(left.add(right).equals(right.add(left))).toBe(true);
        expect(left.add(right).subtract(right).equals(left)).toBe(true);
        expect(
          left.multiply(right.add(third)).equals(left.multiply(right).add(left.multiply(third))),
        ).toBe(true);
        expect(Decimal.parse(left.toString()).equals(left)).toBe(true);
        const reverseComparison = right.compare(left);
        const expectedComparison = reverseComparison === 0 ? 0 : -reverseComparison;
        expect(left.compare(right)).toBe(expectedComparison);
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("round-trips exact integer division through multiplication", () => {
    fc.assert(
      fc.property(
        coefficientArbitrary,
        fc.bigInt({ min: -1_000_000n, max: 1_000_000n }).filter((value) => value !== 0n),
        (quotient, divisor) => {
          const product = Decimal.from(quotient * divisor);
          expect(product.divide(divisor, { scale: 0 }).equals(quotient)).toBe(true);
        },
      ),
      PROPERTY_OPTIONS,
    );
  });
});

describe("aggregation properties", () => {
  const valuesArbitrary = fc.array(coefficientArbitrary, { minLength: 1, maxLength: 50 });

  it("keeps sum, average, extrema, and count invariant under reversal", () => {
    fc.assert(
      fc.property(valuesArbitrary, (coefficients) => {
        const values = coefficients.map((value) => metricValue(value, "USD"));
        const reversed = [...values].reverse();
        const total = amount(sum(values));
        const low = amount(minimum(values));
        const high = amount(maximum(values));
        const mean = amount(average(values, { scale: 8 }));

        expect(amount(sum(reversed))?.equals(total ?? 0n)).toBe(true);
        expect(amount(average(reversed, { scale: 8 }))?.equals(mean ?? 0n)).toBe(true);
        expect(amount(minimum(reversed))?.equals(low ?? 0n)).toBe(true);
        expect(amount(maximum(reversed))?.equals(high ?? 0n)).toBe(true);
        expect(amount(count(values))?.equals(BigInt(values.length))).toBe(true);
        expect(low?.compare(mean ?? 0n)).not.toBe(1);
        expect(high?.compare(mean ?? 0n)).not.toBe(-1);

        const midpoint = Math.floor(values.length / 2);
        const splitTotal = (
          amount(sum(values.slice(0, midpoint), { empty_behavior: "zero", unit: "USD" })) ??
          Decimal.from(0n)
        ).add(amount(sum(values.slice(midpoint))) ?? Decimal.from(0n));
        expect(splitTotal.equals(total ?? 0n)).toBe(true);
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("sorts groups deterministically while preserving encounter order within equal keys", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ bucket: fc.integer({ min: -5, max: 5 }), value: fc.integer() }), {
          maxLength: 100,
        }),
        (rows) => {
          const groups = groupBy(rows, { bucket: (row) => row.bucket });
          const keys = groups.map((group) => group.key);
          expect(keys).toEqual([...keys].sort((left, right) => left.localeCompare(right)));
          for (const group of groups) {
            expect(group.rows).toEqual(
              rows.filter((row) => row.bucket === group.dimensions.bucket),
            );
          }
        },
      ),
      PROPERTY_OPTIONS,
    );
  });
});

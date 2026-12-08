import { describe, expect, test } from "vitest";
import { extractNumbers, NumberPool, untracedNumbers } from "./numbers.js";

function pool(...values: unknown[]) {
  const p = new NumberPool();
  for (const v of values) p.addValue(v);
  return p;
}

describe("number trace", () => {
  const tools = pool({ claims: [{ value: "1712345.67", text: "Overdue 91+ days" }, { value: "39.62", unit: "pct" }, { value: "1.31", unit: "ratio" }], headline: "3 loans ($99.0M) mature" });

  test("accepts exact figures, with or without formatting", () => {
    expect(untracedNumbers("Overdue is $1,712,345.67 across 3 loans.", tools)).toEqual([]);
    expect(untracedNumbers("DSCR 1.31x on $99.0M.", tools)).toEqual([]);
  });

  test("accepts declared roundings that keep two significant digits", () => {
    expect(untracedNumbers("About $1.7M overdue; $1.71 million to be exact-ish.", tools)).toEqual([]);
    expect(untracedNumbers("Occupancy share 39.6% (about 40%).", tools)).toEqual([]);
    expect(untracedNumbers("$1,712 thousand", tools)).toEqual([]);
  });

  test("rejects untraced figures and one-digit roundings", () => {
    expect(untracedNumbers("Overdue is $2.4M.", tools)).toEqual(["$2.4M"]);
    expect(untracedNumbers("We lose 17 tenants.", tools)).toEqual(["17"]);
    expect(untracedNumbers("$2M overdue", tools)).toEqual(["$2M"]);
  });

  test("dates and identifiers are not figures", () => {
    const text = "LN-01 matures 2027-08-31 (Aug 31, 2027); lease L-DAL01-003 on 11/30/2026, Q3 2026, FY2025, receipt t3:c12, see t1:r.v2, in 2028.";
    expect(extractNumbers(text)).toEqual([]);
    expect(untracedNumbers(text, tools)).toEqual([]);
  });

  test("figures in the question may be repeated", () => {
    const p = new NumberPool();
    p.addText("What are our top 20 risks over 12 months?");
    expect(untracedNumbers("The top 20 risks over 12 months", p)).toEqual([]);
  });

  test("reads scale and percent", () => {
    const [m, pct] = extractNumbers("$1.7M and 39.6%");
    expect(m).toMatchObject({ digits: 1.7, scale: 1e6, decimals: 1, significant: 2 });
    expect(pct).toMatchObject({ digits: 39.6, percent: true });
  });
});

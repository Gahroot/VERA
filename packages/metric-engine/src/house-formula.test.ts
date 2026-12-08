import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal.js";
import {
  evaluateHouseFormula,
  type HouseFormula,
  parseHouseFormula,
  parseReportedNumber,
} from "./house-formula.js";

function parsed(source: string, inputs: readonly string[]): HouseFormula {
  const result = parseHouseFormula(source, inputs);
  if (!result.ok) throw new Error(result.problems.join(" "));
  return result.formula;
}

function problems(source: string, inputs: readonly string[]): readonly string[] {
  const result = parseHouseFormula(source, inputs);
  if (result.ok) throw new Error(`expected failure for ${source}`);
  return result.problems;
}

function run(source: string, values: Record<string, string>, divisionScale?: number): string {
  const map = new Map(Object.entries(values).map(([k, v]) => [k, Decimal.parse(v)]));
  const result = evaluateHouseFormula(
    parsed(source, Object.keys(values)),
    map,
    divisionScale === undefined ? {} : { divisionScale },
  );
  if (!result.ok) throw new Error(result.reason);
  return result.value.toString();
}

describe("parseHouseFormula and evaluateHouseFormula", () => {
  it("applies precedence", () => {
    expect(run("a + b * c", { a: "1", b: "2", c: "3" })).toBe("7");
    expect(parsed("a + b * c", ["a", "b", "c"]).canonical).toBe("a + b * c");
    expect(parsed("(a + b) * c", ["a", "b", "c"]).canonical).toBe("(a + b) * c");
  });

  it("is left associative", () => {
    expect(run("a - b - c", { a: "10", b: "3", c: "2" })).toBe("5");
    expect(run("a / b / c", { a: "12", b: "3", c: "2" })).toBe("2");
    expect(run("a - (b - c)", { a: "10", b: "3", c: "2" })).toBe("9");
    expect(parsed("a - (b - c)", ["a", "b", "c"]).canonical).toBe("a - (b - c)");
    expect(parsed("a - b - c", ["a", "b", "c"]).canonical).toBe("a - b - c");
  });

  it("handles unary minus", () => {
    expect(run("-a * b", { a: "2", b: "3" })).toBe("-6");
    expect(run("a - -b", { a: "2", b: "3" })).toBe("5");
    expect(run("-(a+b)", { a: "2", b: "3" })).toBe("-5");
    expect(parsed("-(a+b)", ["a", "b"]).canonical).toBe("-(a + b)");
  });

  it("evaluates functions and checks arity", () => {
    expect(run("min(a, b, 4)", { a: "5", b: "3" })).toBe("3");
    expect(run("max(a, b)", { a: "5", b: "3.5" })).toBe("5");
    expect(run("abs(a - b)", { a: "1", b: "3.25" })).toBe("2.25");
    expect(problems("min(a)", ["a"])).toEqual(["min needs at least two values."]);
    expect(problems("abs(a, b)", ["a", "b"])).toEqual(["abs takes exactly one value."]);
    expect(problems("sqrt(a)", ["a"])[0]).toContain("isn't a known function");
    expect(problems("a + min", ["a", "min"])[0]).toContain("function name");
  });

  it("divides exactly at the requested scale", () => {
    expect(run("a / b", { a: "1", b: "3" }, 4)).toBe("0.3333");
    expect(run("a / b", { a: "2", b: "3" })).toBe("0.666666666666666667");
  });

  it("reports division by zero and missing inputs", () => {
    const formula = parsed("a / (b - 1)", ["a", "b"]);
    const zero = evaluateHouseFormula(
      formula,
      new Map([
        ["a", Decimal.parse("1")],
        ["b", Decimal.parse("1")],
      ]),
    );
    expect(zero).toEqual({ ok: false, reason: "division_by_zero" });
    expect(parseHouseFormula("a / 0", ["a"]).ok).toBe(true);
    const missing = evaluateHouseFormula(formula, new Map([["a", Decimal.parse("1")]]));
    expect(missing).toEqual({ ok: false, reason: "missing_input", input: "b" });
  });

  it("enforces bounds", () => {
    expect(problems(`a + ${"1".repeat(500)}`, ["a"])).toEqual([
      "The formula is too long (at most 500 characters).",
    ]);
    expect(problems(Array(101).fill("a").join("+"), ["a"])[0]).toContain("too many parts");
    expect(problems(`${"(".repeat(33)}a${")".repeat(33)}`, ["a"])[0]).toContain(
      "nested too deeply",
    );
    expect(parseHouseFormula(`${"(".repeat(32)}a${")".repeat(32)}`, ["a"]).ok).toBe(true);
  });

  it("reports syntax problems with positions", () => {
    expect(problems("(a + b))", ["a", "b"])).toEqual(['Unexpected ")" at position 8.']);
    expect(problems("a +", ["a"])).toEqual(["The formula ends unexpectedly."]);
    expect(problems("a % b", ["a", "b"])).toEqual(['Unexpected "%" at position 3.']);
  });

  it("reports every unknown and unused input", () => {
    expect(problems("revenue - cost", ["income", "opex"])).toEqual([
      "\"revenue\" isn't one of this calculation's inputs.",
      "\"cost\" isn't one of this calculation's inputs.",
      'Input "income" isn\'t used in the formula.',
      'Input "opex" isn\'t used in the formula.',
    ]);
  });

  it("rejects uppercase identifiers", () => {
    expect(problems("Revenue", ["revenue"])[0]).toContain("isn't a valid name");
  });

  it("keeps canonical text stable across whitespace", () => {
    const a = parsed("a+b*  ( c-d )/2", ["a", "b", "c", "d"]).canonical;
    const b = parsed(" a + b * (c - d) / 2.0 ", ["a", "b", "c", "d"]).canonical;
    expect(a).toBe("a + b * (c - d) / 2");
    expect(b).toBe(a);
  });
});

describe("parseReportedNumber", () => {
  it.each([
    ["$1,234.56", "1234.56"],
    ["(1,234)", "-1234"],
    ["($ 1,234.50)", "-1234.5"],
    ["-12", "-12"],
    ["-$12", "-12"],
    [" 42 ", "42"],
    ["1.5E+06", "1500000"],
    ["1.2e-3", "0.0012"],
    ["0.00", "0"],
  ])("parses %j", (text, expected) => {
    expect(parseReportedNumber(text)?.toString()).toBe(expected);
  });

  it.each([
    "1,23",
    "abc",
    "",
    "-",
    "—",
    "N/A",
    "5%",
    "1 234",
    "--1",
    "1e999",
    "1.0000000000000000001",
  ])("rejects %j", (text) => {
    expect(parseReportedNumber(text)).toBeNull();
  });
});

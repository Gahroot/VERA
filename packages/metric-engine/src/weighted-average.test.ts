import { describe, expect, it } from "vitest";
import { WeightError, weightedAverage } from "./aggregates.js";
import { metricValue, UnitError } from "./units.js";

describe("weightedAverage", () => {
  it("weights values by their weights and keeps the value unit", () => {
    const result = weightedAverage([
      { value: metricValue("0.05", "percent"), weight: metricValue("100", "USD") },
      { value: metricValue("0.08", "percent"), weight: metricValue("300", "USD") },
    ]);
    expect(result?.amount.toString()).toBe("0.0725");
    expect(result?.unit).toBe("percent");
  });

  it("skips pairs missing a value or a weight", () => {
    const result = weightedAverage([
      { value: metricValue("4", "percent"), weight: metricValue("1", "USD") },
      { value: null, weight: metricValue("100", "USD") },
      { value: metricValue("100", "percent"), weight: undefined },
    ]);
    expect(result?.amount.toString()).toBe("4");
  });

  it("returns the empty result for no pairs or a zero total weight", () => {
    expect(weightedAverage([])).toBeNull();
    expect(
      weightedAverage([{ value: metricValue("4", "percent"), weight: metricValue("0", "USD") }]),
    ).toBeNull();
    expect(
      weightedAverage([], { empty_behavior: "zero", unit: "percent" })?.amount.toString(),
    ).toBe("0");
  });

  it("rejects negative weights and mixed units", () => {
    expect(() =>
      weightedAverage([{ value: metricValue("4", "percent"), weight: metricValue("-1", "USD") }]),
    ).toThrow(WeightError);
    expect(() =>
      weightedAverage([
        { value: metricValue("4", "percent"), weight: metricValue("1", "USD") },
        { value: metricValue("4", "percent"), weight: metricValue("1", "EUR") },
      ]),
    ).toThrow(UnitError);
  });
});

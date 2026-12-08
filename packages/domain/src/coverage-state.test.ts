import { describe, expect, it } from "vitest";
import { effectiveCoverageState } from "./coverage-state.js";

const denied = { state: "denied", captured_at: "2026-09-28T00:00:00.000Z" } as const;

describe("effectiveCoverageState", () => {
  it("reads a Graph denial captured before the latest run as partial", () => {
    expect(
      effectiveCoverageState(denied, {
        connector_key: "microsoft-graph",
        started_at: "2026-10-12T00:00:00.000Z",
      }),
    ).toBe("partial");
  });

  it("keeps a denial captured by the current run", () => {
    expect(
      effectiveCoverageState(denied, {
        connector_key: "microsoft-graph",
        started_at: "2026-09-27T00:00:00.000Z",
      }),
    ).toBe("denied");
  });

  it("keeps non-Graph denials and denials without a run", () => {
    expect(
      effectiveCoverageState(denied, {
        connector_key: "yardi",
        started_at: "2026-10-12T00:00:00.000Z",
      }),
    ).toBe("denied");
    expect(effectiveCoverageState(denied, null)).toBe("denied");
  });

  it("never changes non-denied states", () => {
    expect(
      effectiveCoverageState(
        { state: "complete", captured_at: denied.captured_at },
        { connector_key: "microsoft-graph", started_at: "2026-10-12T00:00:00.000Z" },
      ),
    ).toBe("complete");
  });
});

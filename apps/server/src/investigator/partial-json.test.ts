import { describe, expect, it } from "vitest";
import { parsePartialJson } from "./partial-json.js";

describe("parsePartialJson", () => {
  const full = JSON.stringify({ headline: "H", executiveSummary: "Sum \"q\" x", findings: [{ rank: 1, title: "A", values: [{ label: "v", figure: "F1" }], n: 12.5 }, { rank: 2, title: "B" }], coverage: { asOf: "2026" } });
  it("every prefix parses to complete values only; the whole text parses fully", () => {
    for (let n = 0; n <= full.length; n++) {
      const v = parsePartialJson(full.slice(0, n)) as Record<string, unknown> | undefined;
      if (!v) continue;
      if (typeof v.executiveSummary === "string") expect(v.executiveSummary).toBe('Sum "q" x');
      if (typeof v.headline === "string") expect(v.headline).toBe("H");
      const f = v.findings as { n?: number; title?: string }[] | undefined;
      if (f?.[0]?.n !== undefined) expect(f[0].n).toBe(12.5);
      if (f?.[1]?.title !== undefined) expect(f[1].title).toBe("B");
    }
    expect(parsePartialJson(full)).toEqual(JSON.parse(full));
  });
  it("leaves out a string still being written", () => {
    expect(parsePartialJson('{"headline":"Two lo') ?? {}).toEqual({});
    expect(parsePartialJson('{"headline":"Two loans","executiveSummary":"The')).toEqual({ headline: "Two loans" });
  });
});

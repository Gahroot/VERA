import type { ReportDraft } from "@vera/investigation";
import { describe, expect, it } from "vitest";
import { StepBus } from "../investigations/steps.js";
import { type Figure, figureIndex, literalFigures } from "./figures.js";
import { NumberPool, untracedWithHints } from "./numbers.js";
import { ReportStreamer } from "./report-stream.js";
import { patchRequest } from "./runtime.js";

const fig = (id: string, value: string, unit?: Figure["unit"]): [string, Figure] => [id, { id, value, unit, label: id, callId: "t1", evidenceIds: ["acc:x#1"] }];
const figures = new Map<string, Figure>([fig("F1", "1180412.33", "USD"), fig("F2", "0.3961"), fig("F3", "48500000.00", "USD"), fig("F4", "1.2644", "ratio")]);

describe("typed literals map to figures within their rounding", () => {
  it("$1.18M, 39.6%, $48.5M and 1.26x find their figures; a different number doesn't", () => {
    const ix = figureIndex(figures);
    expect(literalFigures("NOI $1.18M, share 39.6%, balance $48.5M, DSCR 1.26x", ix)).toEqual(["F1", "F2", "F3", "F4"]);
    expect(literalFigures("NOI $1.21M", ix)).toEqual([]);
    expect(literalFigures("12 loans", ix)).toEqual([]);
  });
  it("bucket labels in keys (b61_90, b91_plus) trace, so '61+' and '91+' are not inventions", () => {
    const pool = new NumberPool();
    pool.addValue({ rows: [{ tenant_id: "T-1", b61_90: "1.00", b91_plus: "2.00" }] });
    expect(untracedWithHints("over 61+ and 91+ days, 61-90", pool)).toEqual([]);
  });
});

describe("patch requests", () => {
  it("group problems by place and ask only for those parts", () => {
    const msg = patchRequest([
      'finding 2 "LN-02": "60" doesn\'t appear; remove it.',
      'finding 2 "LN-02": "60" doesn\'t appear; remove it.',
      'executiveSummary: "743,435.54" doesn\'t appear.',
      'methodology 1: "1.18M" doesn\'t appear.',
    ]);
    expect(msg).toMatch(/send a PATCH, not a rewrite/);
    expect(msg).toMatch(/\{"findings":\[\{"rank":2/);
    expect(msg).toMatch(/"executiveSummary"/);
    expect(msg).toMatch(/the whole methodology list/);
    expect(msg.split("\n").filter((l) => l.startsWith("- finding 2"))).toHaveLength(1);
  });
});

describe("report streaming", () => {
  const report = JSON.stringify({
    headline: "LN-01 owes {F3|usdm}",
    executiveSummary: "NOI is {F1|usdm}; DSCR {F4}.",
    spoken: "s",
    findings: [
      { rank: 1, title: "LN-01 balance", text: "Balance {F3}.", kind: "fact", values: [{ label: "Balance", figure: "F3" }] },
      { rank: 2, title: "Coverage", text: "DSCR {F4|x}.", values: [{ label: "DSCR", figure: "F4" }] },
    ],
    coverage: { asOf: "2026-11-30", state: "complete", note: "n" },
  });

  it("publishes the summary first, then each finding as it completes, with figures rendered", () => {
    const drafts: ReportDraft[] = [];
    const summaries: string[] = [];
    const st = new ReportStreamer("inv", figures, performance.now(), (d) => drafts.push(d), (h) => summaries.push(h));
    for (let i = 0; i < report.length; i += 7) st.feed("call1", "report", report.slice(i, i + 7));
    st.finish("call1");
    const firstSummary = drafts.findIndex((d) => d.executiveSummary);
    const firstFinding = drafts.findIndex((d) => d.findings.length > 0);
    expect(firstSummary).toBeGreaterThanOrEqual(0);
    expect(firstFinding).toBeGreaterThan(firstSummary);
    expect(drafts[firstSummary]!.executiveSummary).toBe("NOI is $1.18M; DSCR 1.26x.");
    expect(summaries).toEqual(["LN-01 owes $48.50M"]);
    // finding 1 is published before finding 2 is complete
    expect(drafts.some((d) => d.findings.length === 1)).toBe(true);
    const last = drafts.at(-1)!;
    expect(last.findings).toEqual([
      { rank: 1, title: "LN-01 balance", text: "Balance $48,500,000.00.", kind: "fact", values: [{ label: "Balance", value: "48500000.00", unit: "USD" }] },
      { rank: 2, title: "Coverage", text: "DSCR 1.26x.", values: [{ label: "DSCR", value: "1.2644", unit: "ratio" }] },
    ]);
    expect(drafts.map((d) => d.version)).toEqual(drafts.map((_, i) => i + 1));
  });

  it("ignores other tool calls", () => {
    const drafts: ReportDraft[] = [];
    const st = new ReportStreamer("inv", figures, 0, (d) => drafts.push(d));
    st.feed("c", "store_sql", report);
    st.finish("c");
    expect(drafts).toEqual([]);
  });

  it("the step bus sends a late subscriber the latest draft and none after the end", () => {
    const bus = new StepBus();
    const d = (version: number): ReportDraft => ({ investigationId: "i", version, findings: [], elapsedMs: 1 });
    bus.draft("i", d(1));
    bus.draft("i", d(2));
    bus.draft("i", d(1));
    const got: number[] = [];
    bus.subscribe("i", (e) => void (e.kind === "draft" && got.push(e.draft.version)));
    expect(got).toEqual([2]);
    bus.end("i", true);
    const after: string[] = [];
    bus.subscribe("i", (e) => void after.push(e.kind));
    expect(after).toEqual(["end"]);
  });
});

describe("tool-args tap", () => {
  it("relays provider tool-call fragments inside the tap only, leaving the stream intact", async () => {
    const { providerRegistry, StreamResult } = await import("@prestyj/ai");
    const { withToolArgsTap } = await import("./delta-tap.js");
    providerRegistry.register("vera-test", {
      stream: () =>
        new StreamResult(
          (async function* () {
            yield { type: "toolcall_delta", id: "c1", name: "report", argsJson: '{"headline":' } as never;
            yield { type: "toolcall_delta", id: "c1", name: "report", argsJson: '"H"}' } as never;
            yield { type: "toolcall_done", id: "c1", name: "report", args: { headline: "H" } } as never;
            return { message: { role: "assistant", content: [] }, stopReason: "tool_use", usage: { inputTokens: 0, outputTokens: 0 } } as never;
          })(),
        ),
    });
    const seen: string[] = [];
    const run = async () => {
      const events: string[] = [];
      for await (const e of providerRegistry.get("vera-test")!.stream({} as never)) events.push(e.type);
      return events;
    };
    const inside = await withToolArgsTap("vera-test", (e) => void seen.push("done" in e ? `done:${e.id}` : e.fragment), run);
    expect(inside).toEqual(["toolcall_delta", "toolcall_delta", "toolcall_done"]);
    expect(seen).toEqual(['{"headline":', '"H"}', "done:c1"]);
    seen.length = 0;
    expect(await run()).toHaveLength(3);
    expect(seen).toEqual([]);
  });
});

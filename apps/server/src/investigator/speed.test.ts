import { describe, expect, it } from "vitest";
import { V1_ROOT } from "../data-root.js";
import type { ToolContext } from "../tools/registry.js";
import { extractNumbers, NumberPool, untracedWithHints } from "./numbers.js";
import { readReport } from "./report.js";
import { READ_BUDGET_NOTICE, READ_RETRY_NOTICE, ReadBudget, readRoundBudget } from "./runtime.js";

process.env.VERA_DATA_ROOT = V1_ROOT;
const ctx: ToolContext = { investigationId: "speed", emitStep: () => {} };

describe("read-round budget", () => {
  it("counts a round per poll with new reads and closes reading at the budget, once", () => {
    const b = new ReadBudget(2);
    expect(b.poll(0)).toBeUndefined(); // first-turn poll, nothing read
    expect(b.poll(4)).toBeUndefined(); // round 1: four parallel reads
    expect(b.poll(4)).toBeUndefined(); // no new reads (e.g. a rejected report)
    expect(b.poll(5)).toBe(READ_BUDGET_NOTICE); // round 2
    expect(b.closed).toBe(true);
    expect(b.poll(6)).toBeUndefined();
    expect(b.rounds).toBe(3);
  });
  it("doesn't count turns whose reads all failed, and grants one retry round for failed SQL", () => {
    const b = new ReadBudget(2);
    expect(b.poll(0, 3)).toBeUndefined(); // three failed SQL calls: free
    expect(b.rounds).toBe(0);
    expect(b.poll(2, 3)).toBeUndefined(); // round 1
    expect(b.poll(3, 4, true)).toBe(READ_RETRY_NOTICE); // round 2 had a failed query: one more round
    expect(b.closed).toBe(false);
    expect(b.poll(4, 4)).toBe(READ_BUDGET_NOTICE);
    expect(b.closed).toBe(true);
    const c = new ReadBudget(3);
    for (let i = 1; i <= 3; i++) c.poll(0, i); // two free failed rounds, the third counts
    expect(c.rounds).toBe(1);
  });
  it("is configurable by deps or env, default 3", () => {
    expect(readRoundBudget({}, {})).toBe(3);
    expect(readRoundBudget({}, { VERA_INVESTIGATOR_READ_ROUNDS: "5" })).toBe(5);
    expect(readRoundBudget({ maxReadRounds: 2 }, { VERA_INVESTIGATOR_READ_ROUNDS: "5" })).toBe(2);
  });
});

describe("correction hints", () => {
  it("names the closest tool figures for an untraced number", () => {
    const pool = new NumberPool();
    pool.addText("balance 104,385.84 and 99,306.78");
    const [u] = untracedWithHints("gap of $104,390.00", pool);
    expect(u!.raw).toBe("$104,390.00");
    expect(u!.hint).toMatch(/closest tool figures: 104,385.84/);
    expect(untracedWithHints("total 5,079.06", pool)[0]!.hint).toMatch(/don't compute it yourself/);
    expect(extractNumbers("104,385.84")).toHaveLength(1);
  });
  it("a report without confidence is accepted with medium confidence", () => {
    const { report, errors } = readReport({ headline: "h", executiveSummary: "e", spoken: "s", findings: [{ rank: 1, title: "t", text: "x", evidence: ["a"] }], coverage: { asOf: "2026-11-30", state: "complete", note: "n" } });
    expect(errors).toEqual([]);
    expect(report.confidence).toEqual({ level: "medium", limitations: [] });
  });
});

describe("store_sql batches", () => {
  it("runs named queries in one call: each its own rows and evidence, a failed one doesn't sink the rest", async () => {
    const { storeTools } = await import("../tools/store/index.js");
    const sql = storeTools.find((t) => t.name === "store_sql")!;
    const r = await sql.run({ queries: [{ name: "props", sql: "SELECT _lid, property_code FROM properties ORDER BY property_code" }, { name: "loans", sql: "SELECT _lid, loan_id, current_balance FROM loan_tracker" }, { name: "bad", sql: "DELETE FROM loans" }] }, ctx);
    const data = (r as unknown as { data: { results: Record<string, { rows?: { _evidence?: string }[]; error?: string }> } }).data;
    expect(data.results.props!.rows!.length).toBeGreaterThan(5);
    expect(data.results.loans!.rows![0]!._evidence).toMatch(/^trk:/);
    expect(data.results.bad!.error).toBeTruthy();
    expect(r.visuals.map((v) => v.title)).toEqual(["props", "loans"]);
    expect(r.coverage.note).toMatch(/Failed: bad/);
    const single = await sql.run({ sql: "SELECT count(*) n FROM loans" }, ctx);
    expect((single as unknown as { data: { rows: { n: number }[] } }).data.rows[0]!.n).toBeGreaterThan(0);
    await expect(sql.run({ queries: [{ name: "x", sql: "DROP TABLE loans" }] }, ctx)).rejects.toThrow();
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { V1_ROOT } from "../store/index.js";
import type { ToolContext } from "../tools/registry.js";
import { compactForModel, RunLedger } from "./ledger.js";
import { readReport, validateReport } from "./report.js";

const ctx: ToolContext = { investigationId: "inv_store", emitStep: () => {} };
const STORE_TOOLS = ["store_catalog", "store_sql", "store_metric", "store_history", "store_scenario", "store_entities", "store_documents", "store_reconcile"];

beforeAll(() => {
  process.env.VERA_STORE_DIR = V1_ROOT;
});

describe("canonical store tools in the investigator", () => {
  it("the investigator's agent gets every store tool", async () => {
    const { defaultRegistry } = await import("../tools/registry.js");
    const registry = defaultRegistry();
    const names = registry.list().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([...STORE_TOOLS, "investigate"]));
  });

  it("store outputs feed the ledger: their figures trace, their evidence ids resolve, and the model sees rows with evidence", async () => {
    const { storeTools } = await import("../tools/store/index.js");
    const tool = (n: string) => storeTools.find((t) => t.name === n)!;
    const ledger = new RunLedger("What if rates rise 100 bps on LN-01, and do loan balances agree?");
    const calls: [string, Record<string, unknown>][] = [
      ["store_sql", { sql: "SELECT _lid, loan_id, current_balance FROM loan_tracker WHERE loan_id = 'LN-05'" }],
      ["store_scenario", { metric: "dscr", loan_id: "LN-01", rate_change_bps: 100 }],
      ["store_reconcile", { sources: [{ label: "tracker", view: "loan_tracker", key: ["loan_id"], fields: { balance: "current_balance" } }, { label: "accounting", view: "balance_sheet", key: ["loan_id"], fields: { balance: "amount" }, where: { as_of_date: "2026-11-30" }, aggregate: "sum" }] }],
      ["store_entities", { id: "T-1001" }],
      ["store_documents", { mode: "search", query: '"extended maturity date"' }],
      ["store_catalog", {}],
    ];
    const seen: Record<string, string> = {};
    for (const [name, args] of calls) {
      const callId = ledger.nextCallId();
      const result = await tool(name).run(args, ctx);
      ledger.record({ callId, tool: name, label: name, args, ok: true, ms: 1, result });
      seen[name] = compactForModel(callId, result);
      expect(seen[name]!.length).toBeLessThanOrEqual(40_000);
    }
    // the model sees sql rows with their evidence ids, and the catalog's columns
    const sql = JSON.parse(seen.store_sql!) as { data: { rows: { _evidence: string }[] } };
    const rowEv = sql.data.rows[0]!._evidence;
    expect(rowEv).toMatch(/^trk:/);
    expect(JSON.parse(seen.store_catalog!).data.views.find((v: { name: string }) => v.name === "gl").columns).toMatch(/journal_id/);
    const scen = JSON.parse(seen.store_scenario!) as { claims: { id: string; value?: string }[]; calcs: { id: string }[] };
    const stressed = scen.claims.find((c) => c.id === "t2:c2")!;
    expect(stressed.value).toMatch(/^\d+\.\d{2}$/);

    const recon = ledger.entries[2]!.result as unknown as { data: { mismatches: { key: string; governingValue: string; values: { evidenceIds: string[] }[] }[] } };
    const m = recon.data.mismatches.find((x) => x.key === "LN-05")!;
    const report = (spoken: string) =>
      readReport({
        headline: "Rate shock and a balance conflict",
        executiveSummary: `A 100 bps rise takes LN-01 DSCR to ${stressed.value}x. LN-05's tracker balance of $19,587,708.34 differs from the ledger's $19,330,151.85.`,
        spoken,
        findings: [
          { rank: 1, title: "DSCR under +100 bps", text: `Stressed DSCR ${stressed.value}x.`, kind: "estimate", values: [{ label: "DSCR", value: stressed.value, unit: "ratio" }], evidence: ["t2:c2"] },
          { rank: 2, title: "LN-05 balance conflict", text: "Tracker and ledger disagree by $257,556.49.", kind: "fact", values: [{ label: "Ledger", value: m.governingValue, unit: "USD" }], evidence: [...m.values.flatMap((v) => v.evidenceIds), rowEv] },
        ],
        coverage: { asOf: "2026-11-30", state: "complete", note: "LN-01 and LN-05." },
        confidence: { level: "high", limitations: [] },
        actions: [{ priority: 1, text: "Correct the tracker.", evidence: [rowEv] }],
        assumptions: ["Rates rise 100 bps for the whole window."],
      }).report;
    const ok = validateReport(report(`LN-01 DSCR would be ${stressed.value}x.`), ledger);
    expect(ok.errors).toEqual([]);
    expect(ok.ok).toBe(true);
    const bad = validateReport(report("LN-01 DSCR would be 0.37x."), ledger);
    expect(bad.ok).toBe(false);
    expect(bad.errors.join()).toMatch(/0\.37/);
  });
});

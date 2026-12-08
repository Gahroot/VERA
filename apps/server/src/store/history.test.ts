import { describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";
import { runHistory } from "./history.js";
import { Store } from "./index.js";
import { runSql } from "./sql.js";

const store = new Store(writeFixture(), { cache: false });
const exec = store.access();

describe("fixture (v2 shapes): bitemporal loading", () => {
  it("a GL line posted after as_of is invisible even though its period is earlier", () => {
    const q = "SELECT _lid, journal_id FROM gl WHERE period = '2026-10' ORDER BY journal_id";
    expect(runSql(store, { sql: q, as_of: "2026-10-31" }).rows.map((r) => r.journal_id)).toEqual(["JE-1", "JE-3"]);
    expect(runSql(store, { sql: q }).rows.map((r) => r.journal_id)).toEqual(["JE-1", "JE-2", "JE-3"]);
  });
  it("tracker cells and effective-dated terms are resolved at as_of", () => {
    expect(runSql(store, { sql: "SELECT maturity FROM board_loan_master", as_of: "2026-10-31" }).rows[0]!.maturity).toBe("2027-01-31");
    expect(runSql(store, { sql: "SELECT maturity FROM board_loan_master" }).rows[0]!.maturity).toBe("2028-01-31");
    expect(runSql(store, { sql: "SELECT rate FROM loan_terms_recorded WHERE loan_id = 'L1'", as_of: "2026-10-31" }).rows[0]!.rate).toBe(5);
    expect(runSql(store, { sql: "SELECT rate FROM loan_terms_recorded WHERE loan_id = 'L1'" }).rows[0]!.rate).toBe(6);
  });
  it("asset manager scope reaches loans and documents through collateral", () => {
    const bob = runSql(store, { sql: "SELECT _lid, doc_id FROM documents", role: "asset_manager:Bob Ray" });
    expect(bob.rowCount).toBe(0);
    expect(bob.withheldCount).toBe(1);
    expect(runSql(store, { sql: "SELECT _lid, doc_id FROM documents", role: "asset_manager:Ann Lee" }).rowCount).toBe(1);
    const cov = runSql(store, { sql: "SELECT metric, threshold, noi_window FROM covenant_definitions WHERE loan_id = 'L1'" });
    expect(cov.rows[0]).toMatchObject({ metric: "debt_yield", threshold: "8.0", noi_window: "t12" });
  });
});

describe("history", () => {
  it("field value known at X vs Y, with the activity-log change", () => {
    const h = runHistory(store, exec, { mode: "field", board: "loan_master", item: "L1", column: "Maturity", date_a: "2026-10-31", date_b: "2026-12-01" });
    expect(h.valueA).toBe("2027-01-31");
    expect(h.valueB).toBe("2028-01-31");
    expect(h.changes[0]).toMatchObject({ previous: "2027-01-31", current: "2028-01-31", recordedDate: "2026-11-10T15:00:00Z" });
    expect(h.changes[0]!.evidenceIds[0]).toBe("trk:loan_master#log-a1");
  });
  it("diff of an effective-dated view: previous, current, effective and recorded dates", () => {
    const h = runHistory(store, exec, { mode: "diff", view: "loan_terms_recorded", key: ["loan_id"], date_a: "2026-10-31", date_b: "2026-12-01" });
    const rate = h.changes.find((c) => c.field === "rate")!;
    expect(rate).toMatchObject({ previous: "5", current: "6", effectiveDate: "2026-09-01", recordedDate: "2026-11-15" });
    expect(rate.evidenceIds).toHaveLength(2);
  });
  it("changes between two dates include tracker edits and late-uploaded documents", () => {
    const h = runHistory(store, exec, { mode: "changes", date_a: "2026-10-31", date_b: "2026-12-01" });
    expect(h.changes.map((c) => c.key)).toEqual(expect.arrayContaining(["loan_master:L1", "document:DOC-9"]));
  });
});

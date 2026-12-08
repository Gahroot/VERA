import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { V1_ROOT, getStore } from "./index.js";
import { SqlGuardError, guardSql, runSql } from "./sql.js";

const store = getStore(V1_ROOT);

describe("sql guard", () => {
  it.each([
    "DELETE FROM gl",
    "UPDATE gl SET debit = 0",
    "INSERT INTO gl(journal_id) VALUES ('x')",
    "PRAGMA table_info(gl)",
    "ATTACH DATABASE ':memory:' AS x",
    "SELECT 1; DROP TABLE raw_acc_gl_detail",
    "WITH x AS (SELECT 1) DELETE FROM gl",
    "CREATE TABLE t(a)",
  ])("rejects %s", (q) => {
    expect(() => guardSql(q)).toThrow(SqlGuardError);
    expect(() => runSql(store, { sql: q })).toThrow(SqlGuardError);
  });
  it("rejects raw tables and the schema table; allows governed views and WITH", () => {
    expect(() => runSql(store, { sql: "SELECT * FROM raw_acc_gl_detail" })).toThrow(/Not allowed/);
    expect(() => runSql(store, { sql: "SELECT * FROM sqlite_master" })).toThrow(/Not allowed/);
    expect(() => runSql(store, { sql: "SELECT * FROM trk_cells" })).toThrow(/Not allowed/);
    const r = runSql(store, { sql: "WITH p AS (SELECT property_code FROM properties) SELECT count(*) AS n FROM p" });
    expect(r.rows[0]!.n).toBe(14);
  });
  it("applies the row limit", () => {
    const r = runSql(store, { sql: "SELECT _lid, journal_id FROM gl", limit: 5 });
    expect(r.rowCount).toBe(5);
    expect(r.truncated).toBe(true);
  });
});

describe("as_of", () => {
  it("hides rows recorded after as_of", () => {
    const all = runSql(store, { sql: "SELECT count(*) AS n FROM gl WHERE period = '2026-11'" });
    const before = runSql(store, { sql: "SELECT count(*) AS n FROM gl WHERE period = '2026-11'", as_of: "2026-10-31" });
    expect(Number(all.rows[0]!.n)).toBeGreaterThan(1000);
    expect(before.rows[0]!.n).toBe(0);
    const rr = runSql(store, { sql: "SELECT max(month) AS m FROM rent_roll", as_of: "2026-06-30" });
    expect(rr.rows[0]!.m).toBe("2026-06");
    const docs = runSql(store, { sql: "SELECT count(*) AS n FROM documents WHERE doc_id = 'DOC-0012'", as_of: "2026-10-01" });
    expect(docs.rows[0]!.n).toBe(0);
  });
});

describe("role", () => {
  it("asset manager sees only assigned properties and gets a withheld count", () => {
    const mine = runSql(store, { sql: "SELECT property_code FROM property_tracker WHERE asset_manager = 'Priya Natarajan'" }).rows.map((r) => String(r.property_code));
    expect(mine.length).toBeGreaterThan(0);
    const exec = runSql(store, { sql: "SELECT _lid, property_code FROM properties" });
    const am = runSql(store, { sql: "SELECT _lid, property_code FROM properties", role: "asset_manager:Priya Natarajan" });
    expect(am.rows.map((r) => r.property_code).sort()).toEqual([...mine].sort());
    expect(am.withheldCount).toBe(exec.rowCount - mine.length);
    expect(exec.withheldCount).toBe(0);
    const agg = runSql(store, { sql: "SELECT count(*) AS n FROM leases", role: "asset_manager:Priya Natarajan" });
    expect(agg.withheldCount).toBe(1);
    expect(JSON.stringify(am.rows)).not.toContain(exec.rows.find((r) => !mine.includes(String(r.property_code)))!.property_code as string);
  });
});

describe("lineage", () => {
  it("round-trips a row to its source evidence", () => {
    const r = runSql(store, { sql: "SELECT _lid, journal_id, account, debit, credit FROM gl WHERE period = '2026-10' AND account = 7000 ORDER BY journal_id LIMIT 1" });
    const ev = r.evidence.find((e) => e.id === r.rowEvidence[0]![0])!;
    expect(ev.file).toBe("accounting/gl_detail_2026-10.csv");
    expect(ev.system).toBe("accounting");
    expect(ev.excerpt).toContain(String(r.rows[0]!.journal_id));
    expect(ev.locator).toMatch(/^row \d+$/);
    const row = Number(ev.locator.slice(4));
    const line = readFileSync(`${V1_ROOT}/${ev.file}`, "utf8").split("\n")[row]!;
    expect(line.startsWith(String(r.rows[0]!.journal_id))).toBe(true);
    const c = runSql(store, { sql: "SELECT _lid, doc_id, ref FROM clauses WHERE doc_id = 'DOC-0001' AND ref = '§1.5'" });
    expect(c.rowEvidence[0]).toEqual(["doc:DOC-0001#§1.5"]);
    const t = runSql(store, { sql: "SELECT _lid, loan_id FROM loans WHERE loan_id = 'LN-01'" });
    expect(t.evidence[0]!.system).toBe("tracker");
  });
});

describe("query guard", () => {
  // An aggregate over a huge join returns no row until it finishes, so the row loop's deadline
  // never fires; the per-row vera_ok checks stop it instead (Q19 ran to 8 GB without this).
  const HEAVY = "SELECT count(*) AS n, sum(a.debit) AS d FROM gl a JOIN gl b ON a.period || '' = b.period || ''";

  it("stops an aggregate over a runaway join at the time limit, with bounded heap", () => {
    const heap0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    expect(() => runSql(store, { sql: HEAVY, timeLimitMs: 300 })).toThrow(/Query exceeded the 300 ms time limit/);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(process.memoryUsage().heapUsed - heap0).toBeLessThan(512 * 1024 * 1024);
    // The guard is per query: the store still answers afterwards.
    expect(Number(runSql(store, { sql: "SELECT count(*) AS n FROM properties" }).rows[0]!.n)).toBe(14);
  });

  it("stops a query past its row-check budget and throws SqlGuardError", () => {
    let caught: unknown;
    try {
      runSql(store, { sql: HEAVY, maxRowChecks: 100_000 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(SqlGuardError);
    expect(String((caught as Error).message)).toMatch(/row-check budget/);
  });

  it("leaves the store's own unguarded queries alone", () => {
    const n = store.withCtx(store.resolveCtx(store.access()), () => store.db.prepare("SELECT count(*) AS n FROM gl").get()) as { n: number };
    expect(Number(n.n)).toBeGreaterThan(1000);
  });
});

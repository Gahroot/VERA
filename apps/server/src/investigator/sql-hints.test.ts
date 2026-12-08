import { describe, expect, it } from "vitest";
import { V1_ROOT } from "../data-root.js";
import { getStore } from "../store/index.js";
import { runSql } from "../store/sql.js";
import { failedSqlQueries, failuresFromError, sqlErrorHint, sqlHintsFor } from "./sql-hints.js";

const views = [
  { name: "job_cost_lines", columns: ["_lid", "job_id", "property_code", "committed_amount", "approved_budget"] },
  { name: "job_cost_invoices", columns: ["_lid", "job_id", "invoice_amount", "committed"] },
  { name: "loans", columns: ["_lid", "loan_id", "committed"] },
];

describe("sql error hints", () => {
  it("names close columns and the views that have a missing column", () => {
    const h = sqlErrorHint("SQL error: no such column: committed", "SELECT job_id, committed FROM job_cost_lines", views);
    expect(h).toMatch(/committed_amount/);
    expect(h).toMatch(/exists in: job_cost_invoices, loans/);
    expect(h).toMatch(/job_cost_lines\(_lid, job_id/);
  });
  it("explains ambiguous columns and unknown views", () => {
    expect(sqlErrorHint("SQL error: ambiguous column name: committed", "SELECT committed FROM job_cost_invoices i JOIN loans l ON 1=1", views)).toMatch(/qualify it.*alias\.committed/);
    expect(sqlErrorHint("SQL error: no such table: job_costs", "SELECT * FROM job_costs", views)).toMatch(/Did you mean: job_cost_lines/);
  });
  it("maps a thrown batch error and a batch result's failures to their queries", () => {
    const args = { queries: [{ name: "a", sql: "SELECT committed FROM job_cost_lines" }, { name: "b", sql: "SELECT x FROM loans" }] };
    expect(failuresFromError("a: SQL error: no such column: committed; b: SQL error: no such column: x", args).map((f) => f.name)).toEqual(["a", "b"]);
    expect(sqlHintsFor(args, [{ name: "a", error: "SQL error: no such column: committed" }], views)).toMatch(/^SQL hints[\s\S]*- a: .*committed_amount/);
    expect(failedSqlQueries({ data: { results: { a: { error: "boom" }, b: { rows: [] } } } })).toEqual([{ name: "a", error: "boom" }]);
  });
  it("works on the real store's error messages", () => {
    let message = "";
    try {
      runSql(getStore(V1_ROOT), { sql: "SELECT no_such_col FROM gl" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/no such column/);
    expect(sqlErrorHint(message, "SELECT no_such_col FROM gl", [{ name: "gl", columns: ["journal_id"] }])).toMatch(/gl\(journal_id\)/);
  });
});

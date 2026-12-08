import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Decimal } from "@vera/metric-engine";
import { describe, expect, it } from "vitest";
import { csvObjects } from "../engine/csv.js";
import { V1_ROOT, getStore } from "./index.js";
import { monthsEnding, runMetric } from "./metrics.js";

const store = getStore(V1_ROOT);
const exec = store.access();
const csv = (f: string) => csvObjects(readFileSync(join(V1_ROOT, "accounting", f), "utf8")).rows;
const D = (v: unknown) => Decimal.from(String(v || "0"));
const coa = new Map(csv("chart_of_accounts.csv").map((r) => [String(r.account), r]));

/** Hand computation straight from the raw GL CSVs. */
function handNoi(prop: string, months: string[]): { noi: Decimal; interest: (loan: string) => Decimal } {
  let rev = D(0);
  let opx = D(0);
  const lines = months.flatMap((m) => csv(`gl_detail_${m}.csv`));
  for (const r of lines) {
    if (r.property !== prop) continue;
    const a = coa.get(String(r.account))!;
    if (a.in_noi !== "Y") continue;
    const dr = D(r.debit).subtract(D(r.credit));
    if (a.category === "Revenue") rev = rev.add(dr.negate());
    else opx = opx.add(dr);
  }
  return {
    noi: rev.subtract(opx),
    interest: (loan) => lines.filter((r) => String(r.account) === "7000" && String(r.reference).includes(loan)).reduce((s, r) => s.add(D(r.debit)).subtract(D(r.credit)), D(0)),
  };
}

describe("metric: NOI", () => {
  it("T12 accrual NOI equals the hand-computed GL value, with a trace", () => {
    const months = monthsEnding("2026-10", 12);
    const r = runMetric(store, exec, { metric: "noi", properties: ["DAL-TCO"], window: "t12", end_month: "2026-10" });
    expect(r.value).toBe(handNoi("DAL-TCO", months).noi.toFixed(2, "half-up"));
    expect(r.trace.inputs[0]!.evidenceIds[0]).toMatch(/^acc:gl_detail_/);
    expect(r.period).toBe("T12 ending 2026-10");
  });
  it("T3 annualized = 4 × T3, and also matches the income statement", () => {
    const months = monthsEnding("2026-09", 3);
    const r = runMetric(store, exec, { metric: "noi", properties: ["HOU-BRP"], window: "t3_annualized", end_month: "2026-09" });
    expect(r.value).toBe(handNoi("HOU-BRP", months).noi.multiply("4").toFixed(2, "half-up"));
    let is = D(0);
    for (const x of csv("income_statement_monthly.csv")) if (x.property === "HOU-BRP" && months.includes(String(x.month))) is = x.category === "Revenue" ? is.add(D(x.amount)) : x.category === "Operating Expense" ? is.subtract(D(x.amount)) : is;
    expect(r.value).toBe(is.multiply("4").toFixed(2, "half-up"));
  });
  it("as_of before the period makes the window incomplete (missing, never zero)", () => {
    const r = runMetric(store, store.access({ asOf: "2026-10-15" }), { metric: "noi", properties: ["DAL-TCO"], window: "t12", end_month: "2026-10" });
    expect(r.value).toBeNull();
    expect(r.rows[0]!.flags.join()).toMatch(/missing_months/);
  });
});

describe("metric: DSCR per contract", () => {
  it("LN-01 DSCR = T12 accrual NOI / T12 interest, per DOC-0001 §1.5", () => {
    const h = handNoi("DAL-TCO", monthsEnding("2026-09", 12));
    const r = runMetric(store, exec, { metric: "dscr", loan_id: "LN-01", end_month: "2026-09" });
    expect(r.value).toBe(h.noi.divide(h.interest("LN-01"), { scale: 12 }).toFixed(2, "half-up"));
    expect(r.definitionSource).toBe("contract");
    expect(r.definition).toContain("DOC-0001");
    expect(r.evidence.some((e) => e.id === "doc:DOC-0001#§1.5")).toBe(true);
  });
  it("pool loan LN-03 aggregates NOI across its collateral", () => {
    const months = monthsEnding("2026-09", 12);
    const props = ["PHX-SGL", "ATL-CRD", "CLT-ICX"];
    const noi = props.reduce((s, p) => s.add(handNoi(p, months).noi), D(0));
    const r = runMetric(store, exec, { metric: "dscr", loan_id: "LN-03", end_month: "2026-09" });
    expect(r.value).toBe(noi.divide(handNoi("PHX-SGL", months).interest("LN-03"), { scale: 12 }).toFixed(2, "half-up"));
  });
  it("debt yield without a contract definition uses the flagged default; LTV without valuations is unavailable", () => {
    const dy = runMetric(store, exec, { metric: "debt_yield", loan_id: "LN-01" });
    expect(dy.definitionSource).toBe("default");
    expect(dy.flags.join()).toMatch(/default_definition/);
    const ltv = runMetric(store, exec, { metric: "ltv", loan_id: "LN-01" });
    expect(ltv.value).toBeNull();
    expect(ltv.flags).toContain("valuation_unavailable");
  });
});

describe("metric: occupancy and aging", () => {
  it("physical occupancy and rent totals match the raw rent roll", () => {
    const rr = csv("rent_roll_2026-11.csv").filter((r) => r.property === "DAL-TCO");
    const occ = rr.filter((r) => !/vacant/i.test(String(r.status))).reduce((s, r) => s.add(D(r.area_sf)), D(0));
    const tot = rr.reduce((s, r) => s.add(D(r.area_sf)), D(0));
    const base = rr.filter((r) => !/vacant/i.test(String(r.status))).reduce((s, r) => s.add(D(r.monthly_base_rent)), D(0));
    const r = runMetric(store, exec, { metric: "occupancy", properties: ["DAL-TCO"], month: "2026-11" });
    expect(r.value).toBe(occ.multiply("100").divide(tot, { scale: 12 }).toFixed(1, "half-up"));
    expect(r.rows[0]!.values.annual_base_rent).toBe(base.multiply("12").toFixed(2, "half-up"));
  });
  it("aging 91+ sums positive buckets only; credits separate", () => {
    const rows = csv("ar_aging_2026-11-30.csv");
    const pos = rows.reduce((s, r) => (D(r.days_91_plus).compare("0") > 0 ? s.add(D(r.days_91_plus)) : s), D(0));
    const r = runMetric(store, exec, { metric: "aging", min_days_past_due: 91 });
    expect(r.value).toBe(pos.toFixed(2, "half-up"));
    expect(r.period).toBe("2026-11-30");
  });
  it("NOI bridge components sum exactly to the NOI change", () => {
    const r = runMetric(store, exec, { metric: "noi_bridge", properties: ["DAL-TCO"], end_month: "2026-10" });
    const s = r.rows.reduce((t, x) => t.add(D(x.values.noi_impact)), D(0));
    expect(s.toFixed(2, "half-up")).toBe(r.value);
  });
});

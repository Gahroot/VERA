import { existsSync } from "node:fs";
import { join } from "node:path";
import { Decimal } from "@vera/metric-engine";
import { describe, expect, it } from "vitest";
import { FORENSIC_SCREENS, runForensics, type ForensicArgs } from "./forensics.js";
import { getStore, V2_ROOT } from "./index.js";
import { runMetric } from "./metrics.js";

const present = existsSync(join(V2_ROOT, "accounting")) && existsSync(join(V2_ROOT, "manifest.json"));
const dec = (v: unknown) => Decimal.parse(String(v ?? "0"));

describe.skipIf(!present)("forensic screens on v2", () => {
  const store = present ? getStore(V2_ROOT) : (null as never);
  const exec = present ? store.access() : (null as never);
  const raw = (sql: string, ...p: (string | number)[]) => store.withCtx(store.authCtx(exec), () => store.db.prepare(sql).all(...p) as Record<string, unknown>[]);
  const run = (a: ForensicArgs) => runForensics(store, exec, a);

  it.each(FORENSIC_SCREENS.map((s) => s.screen))("%s: ranked rows with cited evidence, under 2 s", (screen) => {
    const t = performance.now();
    const r = run({ screen, limit: 500 });
    expect(performance.now() - t).toBeLessThan(2000);
    expect(r.findings).toBeGreaterThan(0);
    expect(r.rows.length).toBe(Math.min(r.findings, 500));
    const ids = new Set(r.evidence.map((e) => e.id));
    for (const row of r.rows) {
      expect(row.evidenceIds.length).toBeGreaterThan(0);
      for (const id of row.evidenceIds) expect(ids.has(id)).toBe(true);
    }
    expect(r.trace.result).toBe(r.value);
  });

  it("billing_vs_lease compares only billed history and its escalation streaks bill an earlier step", () => {
    const r = run({ screen: "billing_vs_lease", limit: 500 });
    const first = String(raw("SELECT min(period) p FROM invoices")[0]!.p).slice(0, 7);
    expect(r.totals.billing_from).toBe(first);
    for (const row of r.rows) expect(row.values.from_month! >= first).toBe(true);
    const sumUnder = r.rows.filter((x) => dec(x.amount).compare("0") > 0).reduce((s, x) => s.add(x.amount), Decimal.parse("0"));
    if (r.findings <= 500) expect(sumUnder.toFixed(2, "half-up")).toBe(r.value);
    for (const row of r.rows.filter((x) => x.kind === "unbilled_escalation" || x.kind === "missed_burn_off")) {
      expect(dec(row.values.billed_total).compare(row.values.contract_total!)).toBe(-1);
      expect(dec(row.values.contract_total).subtract(row.values.billed_total!).toFixed(2, "half-up")).toBe(row.values.shortfall);
    }
  });

  it("occupancy_vs_billing: occupied-unbilled months really have no invoice line and vacant-billed months have one", () => {
    const r = run({ screen: "occupancy_vs_billing", limit: 500 });
    for (const row of r.rows) {
      const n = Number(raw("SELECT count(*) n FROM invoices WHERE lease_id = ? AND period = ?", row.values.lease_id!, row.values.from_month!)[0]!.n);
      const rr = raw("SELECT status FROM rent_roll WHERE property_code = ? AND unit = ? AND month = ?", row.property_code, row.values.suite!, row.values.from_month!);
      if (row.kind === "occupied_not_billed") {
        expect(n).toBe(0);
        expect(rr.some((x) => /occupied/i.test(String(x.status)))).toBe(true);
      } else {
        expect(n).toBeGreaterThan(0);
        expect(rr.some((x) => /vacant/i.test(String(x.status)))).toBe(true);
      }
    }
  });

  it("duplicates: groups match an independent SQL count, and residual = duplicate − later credits", () => {
    const r = run({ screen: "duplicates", limit: 500 });
    const tenant = raw("SELECT count(*) n FROM (SELECT 1 FROM invoices WHERE amount > 0 GROUP BY coalesce(lease_id, tenant_id), coalesce(charge_code, account), printf('%.2f', amount), substr(period,1,7) HAVING count(*) > 1)")[0]!.n;
    const vendor = raw("SELECT count(*) n FROM (SELECT 1 FROM payables WHERE amount > 0 GROUP BY coalesce(vendor_id, vendor), property_code, printf('%.2f', amount), substr(coalesce(period, invoice_date),1,7) HAVING count(*) > 1)")[0]!.n;
    expect(r.totals.tenant_duplicate_groups).toBe(String(tenant));
    expect(r.totals.vendor_duplicate_groups).toBe(String(vendor));
    for (const row of r.rows) expect(dec(row.values.duplicate_amount).subtract(row.values.credits_applied_later!).toFixed(2, "half-up")).toBe(row.values.net_residual);
    expect(r.rows.some((x) => dec(x.values.credits_applied_later).compare("0") > 0)).toBe(true);
  });

  it("gl_classification: keyword hits sit on the opposite account class; reversal average × months = total", () => {
    const r = run({ screen: "gl_classification", limit: 500 });
    const coa = new Map(raw("SELECT CAST(account AS TEXT) a, category FROM chart_of_accounts").map((x) => [String(x.a), String(x.category)]));
    for (const row of r.rows) {
      const acct = row.values.account?.split(" ")[0] ?? "";
      if (row.kind === "capex_in_opex") expect(coa.get(acct)).toMatch(/expense/i);
      if (row.kind === "opex_capitalized") expect(coa.get(acct)).toMatch(/asset/i);
      if (row.kind === "recurring_reversal") {
        expect(Number(row.values.months)).toBeGreaterThanOrEqual(3);
        const drift = dec(row.values.average).multiply(row.values.months!).subtract(row.values.total!).abs();
        expect(drift.compare(dec("0.005").multiply(row.values.months!))).toBeLessThanOrEqual(0);
      }
    }
    expect(r.rows.some((x) => x.kind === "capex_in_opex")).toBe(true);
    expect(r.rows.some((x) => x.kind === "recurring_reversal")).toBe(true);
  });

  it("unapplied_cash: receipts held in the unapplied-cash account tie to its GL balance; credit balances stay outside the headline", () => {
    const r = run({ screen: "unapplied_cash", limit: 500 });
    const acct = raw("SELECT CAST(account AS TEXT) a FROM chart_of_accounts WHERE account_name LIKE '%unapplied%'").map((x) => String(x.a));
    const gl = raw(`SELECT sum(CAST(round((COALESCE(credit,0) - COALESCE(debit,0))*100) AS INTEGER)) c FROM gl WHERE CAST(account AS TEXT) IN (${acct.map(() => "?").join(",")})`, ...acct)[0]!.c;
    expect(r.totals.gl_unapplied_cash_balance).toBe(dec(gl).divide("100", { scale: 2 }).toFixed(2, "half-up"));
    expect(r.totals.held_vs_gl_difference).toBe("0.00");
    expect(r.value).toBe(r.totals.gl_unapplied_cash_balance);
    for (const row of r.rows) {
      expect(row.kind).toBe("receipt_held_unapplied");
      expect(raw("SELECT count(*) n FROM receipts WHERE receipt_id = ?", row.values.receipt_id!)[0]!.n).toBe(1);
    }
    const wide = run({ screen: "unapplied_cash", include_credit_balances: true, limit: 2000 });
    expect(wide.value).toBe(r.value);
    expect(wide.rows.some((x) => x.kind === "tenant_credit_balance" || x.kind === "prepayment")).toBe(true);
  });

  it("intercompany: differences equal payable − receivable at the latest date per pair", () => {
    const r = run({ screen: "intercompany", limit: 500 });
    for (const row of r.rows) {
      const last = raw("SELECT payable_per_property_gl p, receivable_per_counterparty q, difference d FROM intercompany WHERE entity_id = ? AND counterparty_entity_id = ? ORDER BY as_of DESC LIMIT 1", row.values.entity!, row.values.counterparty!)[0]!;
      expect(dec(last.d).toFixed(2, "half-up")).toBe(row.values.difference);
      expect(dec(last.q).subtract(String(last.p)).toFixed(2, "half-up")).toBe(row.values.difference);
    }
  });

  it("recovery_pool: never negative per pool, matches billed for most lease-years, and the metric hook agrees", () => {
    const r = run({ screen: "recovery_pool", limit: 500 });
    for (const row of r.rows) for (const p of ["cam", "tax", "ins"]) if (row.values[`${p}_recomputed`]) expect(dec(row.values[`${p}_recomputed`]).compare("0") >= 0).toBe(true);
    const off = Number(r.totals.overbilled_leases) + Number(r.totals.underbilled_leases);
    expect(off / Number(r.totals.lease_years_reconciled)).toBeLessThan(0.1);
    const m = runMetric(store, exec, { metric: "recovery_pool" });
    expect(m.value).toBe(r.totals.recomputed_total);
    expect(m.rows.length).toBe(Number(r.totals.lease_years_reconciled));
  });

  it("property scope and as_of narrow the screens", () => {
    const all = run({ screen: "duplicates" });
    const one = run({ screen: "duplicates", properties: [all.rows[0]!.property_code] });
    expect(one.rows.every((x) => x.property_code === all.rows[0]!.property_code)).toBe(true);
    const early = runForensics(store, store.access({ asOf: "2024-06-30" }), { screen: "unapplied_cash", include_credit_balances: true });
    const late = run({ screen: "unapplied_cash", include_credit_balances: true });
    expect(dec(early.totals.tenant_credit_balance_total).compare(late.totals.tenant_credit_balance_total!)).toBe(-1);
  });

  it("occupancy_vs_billing values unbilled months at base rent plus the rent roll's recurring charges, reported separately", () => {
    const r = run({ screen: "occupancy_vs_billing", limit: 500 });
    const occ = r.rows.filter((x) => x.kind === "occupied_not_billed");
    expect(occ.some((x) => dec(x.values.expected_recurring_other).compare("0") > 0)).toBe(true);
    for (const row of occ) {
      expect(dec(row.values.expected_base_rent).add(row.values.expected_recurring_other!).toFixed(2, "half-up")).toBe(row.values.expected_unbilled);
      const rr = raw("SELECT sum(CAST(round(monthly_recoveries * 100) AS INTEGER)) c FROM rent_roll WHERE lease_id = ? AND month BETWEEN ? AND ?", row.values.lease_id!, row.values.from_month!, `${row.values.to_month}-31`)[0]!.c;
      expect(dec(rr ?? 0).divide("100", { scale: 2 }).toFixed(2, "half-up")).toBe(row.values.expected_recurring_other);
    }
    expect(dec(r.totals.occupied_not_billed_base_rent).add(r.totals.occupied_not_billed_recurring_other!).toFixed(2, "half-up")).toBe(r.totals.occupied_not_billed_total);
  });

  it("recurring reversals skip accrue → reverse → actual-invoice cycles and keep reclasses", () => {
    const r = run({ screen: "gl_classification", limit: 500 });
    expect(Number(r.totals.normal_accrual_patterns_excluded)).toBeGreaterThan(0);
    for (const row of r.rows.filter((x) => x.kind === "recurring_reversal")) {
      expect(["reclass_or_reversal", "accrual_reversed_without_replacement_invoice"]).toContain(row.values.pattern);
      expect(Number(row.values.cycles_without_replacement)).toBeGreaterThan(0);
    }
    // an excluded accrual pattern: its reversal periods each carry a vendor invoice on the accrued expense account
    const accrued = raw("SELECT o.property_code p, CAST(o.account AS TEXT) a, r.period rp FROM gl o JOIN gl r ON r.reversal_of = o.journal_id AND r.account = o.account WHERE o.debit > 0 AND o.description LIKE 'Accrue%' LIMIT 50");
    for (const x of accrued) {
      const flagged = r.rows.some((row) => row.kind === "recurring_reversal" && row.property_code === x.p && /accru/i.test(row.values.description ?? ""));
      const invoiced = Number(raw("SELECT count(*) n FROM gl WHERE property_code = ? AND CAST(account AS TEXT) = ? AND period = ? AND vendor_id IS NOT NULL AND reversal_of IS NULL", String(x.p), String(x.a), String(x.rp))[0]!.n) > 0;
      if (invoiced) expect(flagged).toBe(false);
    }
  });

  it("project_status ties to job cost, commitments and draws", () => {
    const r = run({ screen: "project_status", limit: 500 });
    for (const row of r.rows) {
      const j = raw("SELECT max(approved_budget) ab, sum(CAST(round(revised_budget * 100) AS INTEGER)) rb, max(status) st FROM job_cost WHERE job_id = ?", row.values.job_id!)[0]!;
      if (j.ab !== null) expect(dec(j.ab).toFixed(2, "half-up")).toBe(row.values.approved_budget);
      if (row.kind === "over_budget") expect(dec(row.values.eac).subtract(row.values.approved_budget!).toFixed(2, "half-up")).toBe(row.values.over_budget);
      if (row.kind === "on_hold_unspent_commitments") {
        expect(String(j.st)).toMatch(/hold/i);
        expect(dec(row.values.committed).subtract(row.values.cost_to_date!).toFixed(2, "half-up")).toBe(row.values.unspent_commitments);
      }
      if (row.kind === "late") expect(row.values.forecast_completion! > row.values.scheduled_completion!).toBe(true);
      if (row.kind === "funding_shortfall") {
        const d = raw("SELECT max(loan_commitment) lc, sum(CAST(round(funded * 100) AS INTEGER)) f FROM draws WHERE job_id = ?", row.values.job_id!)[0]!;
        expect(dec(d.lc).subtract(dec(d.f).divide("100", { scale: 2 })).toFixed(2, "half-up")).toBe(row.values.undrawn_loan);
        expect(dec(row.values.loan_share_of_remaining).subtract(row.values.undrawn_loan!).toFixed(2, "half-up")).toBe(row.values.loan_funding_shortfall);
      }
    }
    for (const k of ["over_budget", "late", "on_hold_unspent_commitments"]) expect(r.rows.some((x) => x.kind === k)).toBe(true);
    expect(Number(run({ screen: "project_status", budget_tolerance_pct: 1000, late_days: 100000 }).totals.over_budget)).toBe(0);
  });

  it("write_offs: each write-off ties to the register and GL, with the prior AR and the default context", () => {
    const r = run({ screen: "write_offs", limit: 500 });
    const reg = raw("SELECT write_off_id, amount, lease_id FROM write_offs");
    expect(Number(r.totals.write_offs)).toBe(reg.length);
    for (const w of reg) {
      const row = r.rows.find((x) => x.values.write_off_id === w.write_off_id)!;
      expect(row.amount).toBe(dec(w.amount).toFixed(2, "half-up"));
      expect(row.values.gl_bad_debt_posted).toBe(row.amount);
      const l = raw("SELECT status, move_out FROM leases WHERE lease_id = ?", String(w.lease_id))[0];
      if (l && (/terminat|default/i.test(String(l.status)) || (l.move_out && String(l.move_out) <= row.values.date!))) expect(row.kind).toBe("write_off_after_default");
      if (row.values.prior_ar_total) expect(row.values.prior_ar_date! < row.values.date!).toBe(true);
    }
    expect(r.rows.some((x) => x.kind === "write_off_after_default" && x.values.prior_ar_total === x.amount)).toBe(true);
  });

  it("duplicate_tenants groups tenants sharing a tax id or normalized legal name, with combined rent from the rent roll", () => {
    const r = run({ screen: "duplicate_tenants", limit: 500 });
    const shared = raw("SELECT tax_id, group_concat(tenant_id) ids FROM tenants WHERE tax_id IS NOT NULL AND tax_id != '' GROUP BY tax_id HAVING count(*) > 1");
    for (const g of shared) {
      const ids = String(g.ids).split(",").sort();
      const row = r.rows.find((x) => ids.every((id) => x.values.tenant_ids!.split(" ").includes(id)))!;
      expect(row).toBeTruthy();
      const top = String(raw("SELECT max(month) m FROM rent_roll")[0]!.m);
      const base = raw(`SELECT sum(CAST(round(monthly_base_rent * 100) AS INTEGER)) c FROM rent_roll WHERE month = ? AND lower(status) NOT LIKE '%vacant%' AND tenant_id IN (${ids.map(() => "?").join(",")})`, top, ...ids)[0]!.c;
      expect(row.values.combined_monthly_base_rent).toBe(dec(base ?? 0).divide("100", { scale: 2 }).toFixed(2, "half-up"));
    }
    expect(r.rows.some((x) => x.values.tenant_ids === "T-4960 T-5120")).toBe(true);
  });

  it("lease_amendments: amended rent vs the rent roll and net billing, month by month", () => {
    const r = run({ screen: "lease_amendments", limit: 500 });
    const row = r.rows.find((x) => x.values.lease_id === "L-DAL-TCO-001" && x.kind === "rent_roll_not_updated")!;
    expect(row.values.amendment_doc_id).toBe("DOC-LSA-L-DAL-TCO-001-A2");
    for (const m of row.values.months!.split(" ")) {
      const rr = raw("SELECT monthly_base_rent v FROM rent_roll WHERE lease_id = ? AND month = ?", "L-DAL-TCO-001", m)[0]!;
      expect(dec(rr.v).subtract(row.values.amended_rent!).toFixed(2, "half-up")).toBe(row.values.monthly_delta);
    }
    expect(dec(row.values.monthly_delta).multiply(row.values.months_off!).toFixed(2, "half-up")).toBe(row.values.total_delta);
    // billing applied the amendment (rent less the abatement line), so no billing row for it
    expect(r.rows.some((x) => x.values.lease_id === "L-DAL-TCO-001" && x.kind === "billing_not_updated")).toBe(false);
  });

  it("capex-in-opex rows carry the journal and the document id from the journal's lines (SR-24417)", () => {
    const r = run({ screen: "gl_classification", limit: 500 });
    const row = r.rows.find((x) => x.kind === "capex_in_opex" && (x.values.reference_ids ?? "").includes("SR-24417"))!;
    expect(row).toBeTruthy();
    const lines = raw("SELECT description FROM gl WHERE journal_id = ?", row.values.journal_id!);
    expect(lines.some((l) => String(l.description).includes("SR-24417"))).toBe(true);
  });

  it("unapplied_cash rows carry lease and tenant ids", () => {
    const r = run({ screen: "unapplied_cash", include_credit_balances: true, limit: 500 });
    for (const row of r.rows) {
      expect(row.values.lease_id ?? row.values.tenant_id).toBeTruthy();
      if (row.kind === "receipt_held_unapplied") expect(row.values.lease_id && row.values.tenant_id).toBeTruthy();
    }
  });
});

/** Basis ledger (acquisition allocation, capitalized costs, disposals), job cost and construction draws. */
import { addDays, csv, mIdx, money, ym } from "../lib.ts";
import { MN } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";

const BASIS = new Set(["1500", "1510", "1520", "1530", "1550", "1560"]);
const CAT: Record<string, string> = { "1500": "Land", "1510": "Building", "1520": "Site improvements", "1530": "Acquired lease intangibles", "1550": "Capital improvements", "1560": "Construction in progress" };
const toC = (s: string): number => (s ? Math.round(Number(s) * 100) : 0);

export function exportCapital(model: Model, B: Books): Record<string, string> {
  const rows: Record<string, unknown>[] = [];
  const byProp = new Map<string, { date: string; recorded: string; account: string; event: string; amount: number; ref: string; journal: string }[]>();
  const add = (p: string, x: { date: string; recorded: string; account: string; event: string; amount: number; ref: string; journal: string }): void => { const a = byProp.get(p) ?? []; a.push(x); byProp.set(p, a); };
  // GL-based events (aggregated per journal + account)
  const months = [...B.ledger.rows.keys()].sort((a, b) => a - b);
  for (const m of months) {
    const agg = new Map<string, { date: string; account: string; amount: number; ref: string; src: string; prop: string; desc: string }>();
    for (const r of B.ledger.rows.get(m)!) {
      if (!BASIS.has(r.account)) continue;
      const k = `${r.journal_id}|${r.account}`;
      const x = agg.get(k) ?? { date: r.posting_date, account: r.account, amount: 0, ref: r.reference, src: r.source, prop: r.property, desc: r.description };
      x.amount += toC(r.debit) - toC(r.credit);
      agg.set(k, x);
    }
    for (const [k, x] of agg) {
      if (x.src === "Conversion" && x.account !== "1550") continue; // pre-window acquisition rows come from the acquisition record below
      const event = x.src === "Conversion" ? "Capitalized improvements before 2023-12 (opening balance)" : x.src === "Acquisition" ? "Acquisition cost allocation" : x.src === "Disposition" ? "Disposal at sale" : x.src === "Leasing costs" ? "Tenant improvements" : x.src === "Job cost" ? "Capital project cost" : x.desc;
      add(x.prop, { date: x.date, recorded: x.date, account: x.account, event, amount: x.amount, ref: x.ref, journal: k.split("|")[0]! });
    }
  }
  for (const p of model.properties) {
    const a = p.acquisition;
    if (mIdx(a.date) < ym(2023, 12)) {
      const rec = addDays(a.date, 9);
      for (const [acct, amt] of [["1500", a.land_c], ["1510", a.building_c], ["1520", a.site_improvements_c], ["1530", a.intangibles_c]] as const)
        add(p.code, { date: a.date, recorded: rec, account: acct, event: "Acquisition cost allocation (incl. closing costs)", amount: amt, ref: `ACQ-${p.code}`, journal: "" });
    }
    const ev = (byProp.get(p.code) ?? []).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    let cum = 0;
    for (const e of ev) {
      cum += e.amount;
      rows.push({ property: p.code, effective_date: e.date, recorded_date: e.recorded, account: e.account, category: CAT[e.account], event: e.event, amount: money(e.amount), cumulative_basis: money(cum), reference: e.ref, journal_id: e.journal, acquisition_price: money(a.price_c), closing_costs: money(a.closing_costs_c) });
    }
  }
  // job cost
  const vname = new Map(model.vendors.map((v) => [v.id, v.name] as const));
  const asOf = "2026-11-30";
  const lines: Record<string, unknown>[] = [], invs: Record<string, unknown>[] = [], coms: Record<string, unknown>[] = [];
  for (const pr of model.projects) {
    const gc = pr.commitments.find((c) => c.line_code !== "01-100")?.vendor_id ?? pr.commitments[0]?.vendor_id ?? "";
    for (const ln of pr.lines) {
      const li = pr.invoices.filter((i) => i.line_code === ln.code && i.posted_date <= asOf);
      lines.push({
        job_id: pr.id, property: pr.property, job_name: pr.name, status: pr.status, contractor: vname.get(gc) ?? "", cost_code: ln.code, line_description: ln.description,
        original_budget: money(ln.original_c), revised_budget: money(ln.revised_c), committed: money(pr.commitments.filter((c) => c.line_code === ln.code).reduce((s, c) => s + c.amount_c, 0)),
        invoiced_to_date: money(li.reduce((s, i) => s + i.amount_c, 0)), retainage_held: money(li.reduce((s, i) => s + i.retainage_c, 0)), paid_to_date: money(li.filter((i) => i.paid_date && i.paid_date <= asOf).reduce((s, i) => s + i.amount_c - i.retainage_c, 0)),
        approved_budget: money(pr.approved_budget_c), approval_date: pr.approval_date, planned_completion: pr.planned_completion, forecast_completion: pr.forecast_completion, pct_complete: pr.pct_complete, loan_ref: pr.loan_id ?? "",
      });
    }
    for (const i of pr.invoices) if (i.posted_date <= asOf) invs.push({ invoice_id: i.id, job_id: pr.id, property: pr.property, vendor_id: i.vendor_id, vendor: vname.get(i.vendor_id), po_number: i.commitment_id ?? "", cost_code: i.line_code, invoice_date: i.invoice_date, posted_date: i.posted_date, amount: money(i.amount_c), retainage: money(i.retainage_c), paid_date: i.paid_date && i.paid_date <= asOf ? i.paid_date : "", status: i.paid_date && i.paid_date <= asOf ? "Paid" : "Open" });
    for (const c of pr.commitments) coms.push({ po_number: c.id, job_id: pr.id, property: pr.property, vendor_id: c.vendor_id, vendor: vname.get(c.vendor_id), cost_code: c.line_code, po_date: c.date, amount: money(c.amount_c) });
  }
  const draws = model.draws.map((d) => {
    const l = model.loans.find((x) => x.id === d.loan_id)!;
    return { draw_id: d.id, loan_ref: d.loan_id, job_id: d.project_id, property: l.collateral[0]!.property, draw_number: d.seq, requested_date: d.requested_date, requested_amount: money(d.requested_c), approved_amount: money(d.approved_c), funded_date: d.funded_date ?? "", funded_amount: money(d.funded_c), eligible_costs_to_date: money(d.eligible_costs_to_date_c), status: d.status, loan_commitment: money(l.commitment_c) };
  });
  void MN;
  return {
    "accounting/capital/basis_ledger.csv": csv(["property", "effective_date", "recorded_date", "account", "category", "event", "amount", "cumulative_basis", "reference", "journal_id", "acquisition_price", "closing_costs"], rows),
    "accounting/capital/job_cost_lines.csv": csv(Object.keys(lines[0]!), lines),
    "accounting/capital/job_cost_invoices.csv": csv(Object.keys(invs[0]!), invs),
    "accounting/capital/job_cost_commitments.csv": csv(Object.keys(coms[0]!), coms),
    "accounting/capital/construction_draws.csv": csv(Object.keys(draws[0]!), draws),
  };
}

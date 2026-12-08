/** Loans as recorded in accounting (balances and interest from the GL) and appraisals/valuations. */
import { addDays, csv, lastDay, mIdx, money, ymStr } from "../lib.ts";
import { GL0, MN } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";
import { loanBalances } from "./statements.ts";
import { seedsOf } from "../seeds/types.ts";

export function exportDebt(model: Model, B: Books): Record<string, string> {
  const bal = loanBalances(B);
  const interest = new Map<string, number>(), principal = new Map<string, number>();
  for (const [m, rows] of B.ledger.rows) for (const r of rows) {
    if (!r.reference.startsWith("LN-")) continue;
    const k = `${r.property}|${r.reference}|${m}`;
    const d = Math.round(Number(r.debit || 0) * 100) - Math.round(Number(r.credit || 0) * 100);
    if (r.account === "7000") interest.set(k, (interest.get(k) ?? 0) + d);
    if (["2500", "2510", "2520"].includes(r.account) && d > 0) principal.set(k, (principal.get(k) ?? 0) + d);
  }
  const lender = new Map(model.lenders.map((l) => [l.id, l.name] as const));
  const np: Record<string, unknown>[] = [];
  for (const l of model.loans) {
    for (const c of l.collateral) {
      for (let m = GL0; m <= MN; m++) {
        const k = `${c.property}|${l.id}|${m}`;
        const b = bal.get(k) ?? 0, it = interest.get(k) ?? 0, pr = principal.get(k) ?? 0;
        if (b === 0 && it === 0 && pr === 0) continue;
        const e = l.schedule.find((x) => x.month === ymStr(m));
        const mat = l.maturity_current;
        const within12 = mIdx(mat) <= m + 12;
        let cur = 0;
        if (within12) cur = b;
        else if (l.amort_years) cur = Math.min(b, Math.round(((e?.principal_c ?? 0) * 12 * c.allocated_c) / (l.collateral.reduce((s, x) => s + x.allocated_c, 0) || 1)));
        np.push({ month: ymStr(m), property: c.property, loan_ref: l.id, lender: lender.get(l.lender_id), balance: money(b), current_portion: money(cur), long_term_portion: money(b - cur), maturity_date: mat, rate_recorded: e ? (e.rate * 100).toFixed(4) : "", interest_posted: money(it), principal_paid: money(pr), loan_type: l.kind });
      }
    }
  }
  const wrongColl = new Map(seedsOf(model.seeds, "loan record wrong collateral code").map((x) => [String(x.params.loan), { recorded: String(x.params.recorded_code), correct: String(x.params.correct_code) }] as const));
  const reg = model.loans.map((l) => ({
    loan_ref: l.id, loan_name: l.name, loan_type: l.kind, lender: lender.get(l.lender_id), borrower_entity_id: l.borrower_entity_id, fund: l.fund_id,
    collateral_codes: l.collateral.map((c) => wrongColl.get(l.id) && c.property === wrongColl.get(l.id)!.correct ? wrongColl.get(l.id)!.recorded : c.property).join(" "), allocated_amounts: l.collateral.map((c) => money(c.allocated_c)).join(" "),
    original_amount: money(l.original_c || l.commitment_c), commitment: money(l.commitment_c), origination_date: l.origination_date, maturity_date: l.maturity_current,
    rate_type: l.rate.type, fixed_rate: l.rate.fixed ?? "", index: l.rate.index ?? "", spread: l.rate.spread ?? "", amortization_years: l.amort_years ?? "", status: l.status, payoff_date: l.payoff?.date ?? "",
    balance_2026_11: money(l.schedule.find((e) => e.month === "2026-11")?.close_c ?? 0),
  }));
  const appr = model.appraisals.map((a) => ({ appraisal_id: a.id, property: a.property, valuation_date: a.date, value: money(a.value_c), cap_rate: (a.cap_rate * 100).toFixed(2), appraiser: a.appraiser, valuation_type: a.kind, recorded_date: a.kind === "external" ? addDays(a.date, 21 + (a.value_c % 25)) : lastDay(mIdx(a.date) + 1) }));
  return {
    "accounting/debt/notes_payable_monthly.csv": csv(["month", "property", "loan_ref", "lender", "balance", "current_portion", "long_term_portion", "maturity_date", "rate_recorded", "interest_posted", "principal_paid", "loan_type"], np),
    "accounting/debt/loan_register.csv": csv(Object.keys(reg[0]!), reg),
    "accounting/valuations/appraisals.csv": csv(Object.keys(appr[0]!), appr),
  };
}

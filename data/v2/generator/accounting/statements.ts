/** Monthly income statements and balance sheets per property and per fund, built from ledger activity. */
import { csv, lastDay, mIdx, money, ymStr } from "../lib.ts";
import { fundAt } from "../model.ts";
import { GL0, MN } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";
import { COA, type Acct } from "./coa.ts";

const PL = (a: Acct): boolean => a.cat === "Revenue" || a.cat === "Operating Expense" || a.cat.startsWith("Non-Operating");
const natural = (a: Acct, act: number): number => (a.cat === "Revenue" || a.cat === "Non-Operating Income" ? -act : act);
const DEBT = new Set(["2500", "2510", "2520"]);

function classify(a: Acct): string {
  if (a.cat === "Asset") return a.group === "cash" || a.group === "receivables" || a.group === "prepaids" || a.group === "intercompany" ? "Current Asset" : a.group === "real estate" ? "Fixed Asset" : "Other Asset";
  if (a.cat === "Liability") return DEBT.has(a.code) ? "Long-Term Liability" : "Current Liability";
  return "Equity";
}

export interface BSRow { property: string; as_of: string; account: string; account_name: string; classification: string; amount: number; loan_ref: string; period_status: string }
export interface Statements { is: { property: string; month: string; account: string; account_name: string; category: string; amount: number; period_status: string }[]; bs: Map<number, BSRow[]>; fundIs: Map<string, number>; fundBs: Map<string, number> }

/** Per-property, per-loan principal balance by month from GL rows (reference = loan id). */
export function loanBalances(B: Books): Map<string, number> {
  const out = new Map<string, number>(); // prop|loan|m -> balance (credit positive), cumulative
  const delta = new Map<string, number>();
  const months = [...B.ledger.rows.keys()].sort((a, b) => a - b);
  for (const m of months) for (const r of B.ledger.rows.get(m)!) {
    if (!DEBT.has(r.account) || !r.reference) continue;
    const k = `${r.property}|${r.reference}`;
    const amt = Math.round(Number(r.credit || 0) * 100) - Math.round(Number(r.debit || 0) * 100);
    delta.set(`${k}|${m}`, (delta.get(`${k}|${m}`) ?? 0) + amt);
  }
  const keys = new Set([...delta.keys()].map((k) => k.split("|").slice(0, 2).join("|")));
  for (const k of keys) {
    let b = 0;
    for (let m = GL0; m <= MN; m++) { b += delta.get(`${k}|${m}`) ?? 0; out.set(`${k}|${m}`, b); }
  }
  return out;
}

export function buildStatements(model: Model, B: Books): Statements {
  const L = B.ledger;
  const S: Statements = { is: [], bs: new Map(), fundIs: new Map(), fundBs: new Map() };
  const loanBal = loanBalances(B);
  const status = new Map(B.close.map((c) => [`${c.property}|${c.period}`, c.status] as const));
  for (const p of model.properties) {
    const first = Math.max(GL0, mIdx(p.acquisition.date));
    const last = p.disposition ? mIdx(p.disposition.date) : MN;
    if (last < GL0) continue;
    const cum = new Map<string, number>();
    let retained = 0, ytd = 0;
    for (let m = first; m <= last; m++) {
      const mm = ymStr(m);
      const st = status.get(`${p.code}|${mm}`) ?? "Closed";
      const fund = fundAt(model, p.code, lastDay(m)) ?? p.fund_id;
      if (m % 12 === 0) { retained += ytd; ytd = 0; }
      let ni = 0;
      for (const a of COA) {
        const act = L.activity(p.code, a.code, m);
        cum.set(a.code, (cum.get(a.code) ?? 0) + act);
        if (!PL(a) || act === 0) continue;
        const amt = natural(a, act);
        ni -= act;
        S.is.push({ property: p.code, month: mm, account: a.code, account_name: a.name, category: a.cat, amount: amt, period_status: st });
        const fk = `${fund}|${mm}|${a.code}`;
        S.fundIs.set(fk, (S.fundIs.get(fk) ?? 0) + amt);
      }
      ytd += ni;
      const rows: BSRow[] = [];
      const asOf = lastDay(m);
      for (const a of COA) {
        if (PL(a) || a.code === "3800" || a.code === "3900") continue;
        const bal = cum.get(a.code) ?? 0;
        if (bal === 0) continue;
        const amt = a.cat === "Asset" ? bal : -bal;
        if (DEBT.has(a.code)) {
          let acc = 0;
          for (const [k, v] of loanBal) {
            const [pc, loan, km] = k.split("|");
            if (pc !== p.code || Number(km) !== m || v === 0) continue;
            const ln = model.loans.find((x) => x.id === loan);
            if (!ln || (ln.kind === "construction" ? "2510" : ln.kind === "mezzanine" ? "2520" : "2500") !== a.code) continue;
            rows.push({ property: p.code, as_of: asOf, account: a.code, account_name: a.name, classification: classify(a), amount: v, loan_ref: loan!, period_status: st });
            acc += v;
          }
          if (acc !== amt) rows.push({ property: p.code, as_of: asOf, account: a.code, account_name: a.name, classification: classify(a), amount: amt - acc, loan_ref: "UNREFERENCED", period_status: st });
        } else rows.push({ property: p.code, as_of: asOf, account: a.code, account_name: a.name, classification: classify(a), amount: amt, loan_ref: "", period_status: st });
      }
      if (retained) rows.push({ property: p.code, as_of: asOf, account: "3800", account_name: "Retained Earnings (since 2023-12 conversion)", classification: "Equity", amount: retained, loan_ref: "", period_status: st });
      if (ytd) rows.push({ property: p.code, as_of: asOf, account: "3900", account_name: "Current Year Net Income", classification: "Equity", amount: ytd, loan_ref: "", period_status: st });
      for (const r of rows) {
        const fk = `${fund}|${asOf}|${r.account}`;
        S.fundBs.set(fk, (S.fundBs.get(fk) ?? 0) + r.amount);
      }
      const arr = S.bs.get(m) ?? [];
      arr.push(...rows);
      S.bs.set(m, arr);
    }
  }
  return S;
}

export function exportStatements(S: Statements): Record<string, string> {
  const out: Record<string, string> = {};
  const D = "accounting/statements/";
  out[`${D}income_statement_monthly.csv`] = csv(["property", "month", "account", "account_name", "category", "amount", "period_status"], S.is.map((r) => ({ ...r, amount: money(r.amount) })));
  for (const [m, rows] of S.bs) out[`${D}balance_sheet/balance_sheet_${ymStr(m)}.csv`] = csv(["property", "as_of", "account", "account_name", "classification", "amount", "loan_ref", "period_status"], rows.map((r) => ({ ...r, amount: money(r.amount) })));
  const name = new Map(COA.map((a) => [a.code, a] as const));
  out[`${D}income_statement_fund_monthly.csv`] = csv(["fund", "month", "account", "account_name", "category", "amount"], [...S.fundIs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => { const [fund, month, account] = k.split("|"); return { fund, month, account, account_name: name.get(account!)!.name, category: name.get(account!)!.cat, amount: money(v) }; }));
  out[`${D}balance_sheet_fund_monthly.csv`] = csv(["fund", "as_of", "account", "account_name", "amount"], [...S.fundBs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => { const [fund, as_of, account] = k.split("|"); return { fund, as_of, account, account_name: name.get(account!)!.name, amount: money(v) }; }));
  return out;
}

/** Balance sheet balances per property-month, and ties to GL rows recomputed from the exported row strings. */
export function checkStatements(B: Books, S: Statements): string[] {
  let unbal = 0, n = 0;
  const glCum = new Map<string, number>();
  const toC = (s: string): number => (s ? Math.round(Number(s) * 100) : 0);
  const months = [...B.ledger.rows.keys()].sort((a, b) => a - b);
  let tieDiff = 0, ties = 0;
  for (const m of months) {
    for (const r of B.ledger.rows.get(m)!) glCum.set(`${r.property}|${r.account}`, (glCum.get(`${r.property}|${r.account}`) ?? 0) + toC(r.debit) - toC(r.credit));
    const byP = new Map<string, { a: number; le: number; accts: Map<string, number> }>();
    for (const r of S.bs.get(m) ?? []) {
      const x = byP.get(r.property) ?? { a: 0, le: 0, accts: new Map() };
      if (r.classification.endsWith("Asset")) x.a += r.amount; else x.le += r.amount;
      x.accts.set(r.account, (x.accts.get(r.account) ?? 0) + (r.classification.endsWith("Asset") ? r.amount : -r.amount));
      byP.set(r.property, x);
    }
    for (const [p, x] of byP) {
      n++;
      if (x.a !== x.le) unbal++;
      for (const [a, v] of x.accts) { if (a === "3800" || a === "3900") continue; ties++; if (v !== (glCum.get(`${p}|${a}`) ?? 0)) tieDiff++; }
    }
  }
  return [
    `${unbal === 0 ? "PASS" : "FAIL"} balance sheet balances: assets = liabilities + equity (${n} property-months, ${unbal} out of balance)`,
    `${tieDiff === 0 ? "PASS" : "FAIL"} balance sheet ties to GL detail rows (${ties} account balances, ${tieDiff} differences)`,
  ];
}

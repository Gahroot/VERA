/**
 * Loan facts for the v2 debt tools, read from the governed views: the accounting register (loans),
 * the balance sheet notes payable (loans_recorded), the tracker Loan Master (loan_tracker) and the
 * executed loan documents (loan_terms), plus each loan's covenant tests (covenant_test metric).
 * Authority for a contract term: executed documents > accounting > tracker.
 */
import type { Visual } from "@vera/investigation";
import type { MetricResult } from "../../store/metrics.js";
import { portfolioScreen } from "../../store/precompute.js";
import { s, type V2Builder } from "./common.js";

type CompareRow = Extract<Visual, { type: "compare" }>["rows"][number];

export interface CovTest {
  covenant: string;
  value: string | null;
  threshold: string | null;
  status: string;
  cushion: string | null;
  definition: string | null;
  evs: string[];
}

export interface V2Loan {
  id: string;
  lender: string;
  loanType: string;
  collateral: string[];
  status: string;
  floating: boolean;
  rateText: string;
  maturity: { date: string | null; source: "documents" | "accounting" | "tracker" | "none"; evs: string[] };
  acc: { maturity: string | null; balance: string | null; balanceMonth: string | null; evs: string[] };
  trk: { maturity: string | null; balance: string | null; balanceAsOf: string | null; extension: string | null; rateCapExpiry: string | null; evs: string[] };
  doc: { maturity: string | null; principal: string | null; docId: string | null; evs: string[] };
  covenants: CovTest[];
  conflicts: CompareRow[];
}

/** Every loan's covenant tests at as-of, from the per-store precomputed portfolio screen. */
export function covenantTests(b: V2Builder): MetricResult {
  const r = portfolioScreen(b.store, "covenant_test", b.asOf);
  b.evidence(r.evidence);
  return r;
}

const isDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(String(v).replace(/[$,%]/g, "")).toFixed(2));

/** Loans still outstanding at as-of (not repaid or refinanced), with every source's view. */
export function v2Loans(b: V2Builder, opts: { all?: boolean } = {}): V2Loan[] {
  const reg = b.sql("SELECT _lid, loan_id, lender, loan_type, collateral_codes, maturity_date, rate_type, fixed_rate, index_name, spread, all_in_rate, status, payoff_date, current_balance, extension_status, loan_tracker_lid FROM loans ORDER BY loan_id");
  const trk = b.sql("SELECT _lid, loan_id, maturity_date, current_balance, balance_as_of, extension_status, rate_cap_expiry, rate_type, index_name, spread, fixed_rate FROM loan_tracker");
  const doc = b.sql("SELECT _lid, loan_id, field, value, doc_id FROM loan_terms WHERE field IN ('maturity_date','principal','payoff')");
  const bal = b.sql("SELECT r._lid, r.loan_id, r.month, r.balance, r.maturity_date FROM loans_recorded r WHERE r.month = (SELECT max(month) FROM loans_recorded x WHERE x.loan_id = r.loan_id)");
  const trkBy = new Map(trk.rows.map((r, i) => [s(r.loan_id), { r, ev: trk.ev[i] ?? [] }]));
  const docBy = new Map<string, { field: string; value: string; doc: string; ev: string[] }[]>();
  doc.rows.forEach((r, i) => {
    const k = s(r.loan_id);
    docBy.set(k, [...(docBy.get(k) ?? []), { field: s(r.field), value: s(r.value), doc: s(r.doc_id), ev: doc.ev[i] ?? [] }]);
  });
  const balBy = new Map<string, { r: Record<string, unknown>; ev: string[] }[]>();
  bal.rows.forEach((r, i) => {
    const k = s(r.loan_id);
    balBy.set(k, [...(balBy.get(k) ?? []), { r, ev: bal.ev[i] ?? [] }]);
  });

  const cov = covenantTests(b);
  const covBy = new Map<string, CovTest[]>();
  for (const row of cov.rows) {
    if (row.key === "summary") continue;
    const id = s(row.values.loan_id);
    covBy.set(id, [...(covBy.get(id) ?? []), { covenant: s(row.values.covenant), value: row.values.value ?? null, threshold: row.values.threshold ?? null, status: s(row.values.status), cushion: row.values.cushion ?? null, definition: row.values.definition ?? null, evs: row.evidenceIds }]);
  }

  const out: V2Loan[] = [];
  reg.rows.forEach((r, i) => {
    const id = s(r.loan_id);
    const status = s(r.status);
    const docs = docBy.get(id) ?? [];
    const paidOff = docs.some((d) => d.field === "payoff");
    if (!opts.all && (/repaid|refinanced/i.test(status) || isDate(s(r.payoff_date)) || paidOff)) return;
    const t = trkBy.get(id);
    const dm = docs.find((d) => d.field === "maturity_date");
    const dp = docs.find((d) => d.field === "principal");
    const bs = balBy.get(id) ?? [];
    const accBalance = bs.length ? bs.reduce((a, x) => a + Number(x.r.balance ?? 0), 0).toFixed(2) : num(r.current_balance);
    const regEv = reg.ev[i] ?? [];
    const acc = { maturity: isDate(s(bs[0]?.r.maturity_date) || s(r.maturity_date)), balance: accBalance, balanceMonth: bs.length ? s(bs[0]!.r.month) : null, evs: [...regEv, ...bs.flatMap((x) => x.ev)] };
    const trkF = { maturity: isDate(s(t?.r.maturity_date)), balance: num(t?.r.current_balance), balanceAsOf: isDate(s(t?.r.balance_as_of)), extension: s(t?.r.extension_status) || null, rateCapExpiry: isDate(s(t?.r.rate_cap_expiry)), evs: t?.ev ?? [] };
    const docF = { maturity: isDate(dm?.value ?? null), principal: num(dp?.value), docId: dm?.doc ?? dp?.doc ?? null, evs: [...(dm?.ev ?? []), ...(dp?.ev ?? [])] };
    const maturity = docF.maturity ? { date: docF.maturity, source: "documents" as const, evs: docF.evs } : acc.maturity ? { date: acc.maturity, source: "accounting" as const, evs: acc.evs } : trkF.maturity ? { date: trkF.maturity, source: "tracker" as const, evs: trkF.evs } : { date: null, source: "none" as const, evs: [] };
    const floating = /float/i.test(s(r.rate_type) || s(t?.r.rate_type));
    const rateText = floating ? `${s(r.index_name) || s(t?.r.index_name)} + ${s(r.spread) || s(t?.r.spread)}`.trim() : s(r.fixed_rate) || s(t?.r.fixed_rate) || s(r.all_in_rate);
    const conflicts: CompareRow[] = [];
    const mats = [acc.maturity, trkF.maturity, docF.maturity];
    const present = mats.filter(Boolean);
    if (present.length > 1 && new Set(present).size > 1) conflicts.push({ label: `${id} maturity`, cells: mats, agree: false, evidenceIds: [...acc.evs, ...trkF.evs, ...docF.evs] });
    if (acc.balance && trkF.balance && Math.abs(Number(acc.balance) - Number(trkF.balance)) >= 0.01) conflicts.push({ label: `${id} balance`, cells: [acc.balance, trkF.balance, null], agree: false, evidenceIds: [...acc.evs, ...trkF.evs] });
    out.push({
      id,
      lender: s(r.lender),
      loanType: s(r.loan_type),
      collateral: s(r.collateral_codes).split(/[,;|]/).map((x) => x.trim()).filter(Boolean),
      status,
      floating,
      rateText,
      maturity,
      acc,
      trk: trkF,
      doc: docF,
      covenants: covBy.get(id) ?? [],
      conflicts,
    });
  });
  return out;
}

/** The loan's DSCR test (contract definition), if it has one. */
export const dscrTest = (l: V2Loan) => l.covenants.find((c) => c.covenant === "dscr") ?? null;
/** Worst covenant status: breach > near > pass. */
export function worstStatus(l: V2Loan): string | null {
  const order = ["breach", "near", "pass", "unavailable"];
  const st = l.covenants.map((c) => c.status).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return st[0] ?? null;
}
export const toneOf = (status: string | null) => (status === "breach" ? "risk" : status === "near" ? "watch" : status === "pass" ? "good" : "neutral") as "risk" | "watch" | "good" | "neutral";

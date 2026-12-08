/**
 * Forensic screens over the canonical store: generic exception reports a real-estate BI product
 * runs over the full history visible at as_of (role applied), by property or portfolio. Each
 * screen returns ranked rows with exact decimal totals and the lineage evidence behind them, and
 * a CalcTrace that sums the rows to the headline total. Nothing is keyed to a dataset: ids,
 * accounts and charge codes are discovered from the governed views (chart of accounts groups,
 * lease documents, recovery terms), and every threshold is a parameter with a default.
 *
 * Screens: billing_vs_lease, occupancy_vs_billing, duplicates, gl_classification,
 * unapplied_cash, intercompany, recovery_pool. `recoveryPoolMetric` exposes recovery_pool in
 * the governed-metric shape.
 */
import type { CalcTrace, EvidenceRef } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { money, toDec } from "./decimal.js";
import type { Access, Store } from "./index.js";
import type { MetricArgs, MetricResult } from "./metrics.js";

export const FORENSIC_SCREENS = [
  { screen: "billing_vs_lease", definition: "Per lease and month: contract base rent from the executed lease (rent steps, free-rent/abatement windows and their burn-off, rent amendments) vs base rent and concessions invoiced (chart groups rent/concessions, noncash excluded). Months that differ by more than tolerance are classed unbilled_escalation (billed at an earlier step), missed_burn_off (concession still credited after its window), concession_not_applied, billed_outside_term, not_billed, underbilled or overbilled, and grouped into consecutive-month streaks with a running total per lease.", params: "properties, tolerance (default 1.00), min_months (default 1), kinds, limit" },
  { screen: "occupancy_vs_billing", definition: "Rent roll vs billing: occupied suites (lease on the rent roll) with no invoice line in the month, where the lease's contract rent for the month is not fully abated (expected = contract base rent, else rent-roll base rent, plus recurring charges from the rent roll's monthly_* columns such as recoveries/parking, else the lease's recovery estimate; base and recurring reported separately), and vacant suites still billed (invoices that month on a lease for the same property and suite). Grouped into consecutive-month streaks with totals.", params: "properties, min_months (default 1), limit" },
  { screen: "duplicates", definition: "Vendor invoices (payables) and tenant charges (invoice lines) with the same amount, party and period (vendor + property; lease + charge code). Each extra copy is a duplicate; credits recorded later on the same party and account are applied and the net residual is reported.", params: "properties, cross_property (default false), min_amount (default 0), limit" },
  { screen: "gl_classification", definition: "GL lines whose description reads as capital work (replacement, capital, renovation, upgrade, structural...) posted to operating-expense accounts, and routine operating work (repair, maintenance, service, supplies...) posted to capital asset accounts; recurring reversals (a journal reversed in the next period, repeating for the same property and description: count, average, total), excluding normal accrual cycles (expense accrued to a liability, reversed, and replaced by the actual vendor/AP invoice on the same expense account in the reversal period) — only reclasses and reversals with no replacement are flagged; and manual / top-side adjustments posted in the last days of a period that are not part of a recurring reversal.", params: "properties, capital_keywords, opex_keywords, min_amount (default 0), min_reversal_months (default 3), month_end_days (default 3), limit" },
  { screen: "unapplied_cash", definition: "Receipts (or portions) posted to the unapplied-cash account (chart account named unapplied cash) and still unapplied at as_of: per receipt reference, GL credits less later applications/reversals, tied to the receipt and to the account's GL balance (difference reported). Tenant credit balances and prepayments (unapplied portions on receipts that were not posted to unapplied cash) are listed separately, outside the headline, when include_credit_balances / include_prepayments is set.", params: "properties, include_credit_balances (default false), include_prepayments (default false), min_amount (default 0), limit" },
  { screen: "intercompany", definition: "Intercompany balances by entity pair at the latest balance date ≤ as_of: payable per the property GL vs receivable per the counterparty, the difference, how many consecutive balance dates it has not netted, and the property GL balance on the intercompany account recomputed from GL lines.", params: "properties, tolerance (default 0.01), limit" },
  { screen: "recovery_pool", definition: "Per lease, year and pool (CAM/TAX/INS) for reconciled years: recoverable pool = Σ pool accounts (actual − pool exclusions − GL lines matching the lease's own exclusions) + gross-up of variable expenses to the lease's gross-up occupancy; base-year leases recover the excess over the base-year amount; × pro-rata share × months occupied ÷ 12; CAM capped at the cap base × (1 + cap %)^(year − cap base year) × share × months ÷ 12; + admin fee on CAM. Lease terms come from the executed lease where it states them, else the recovery-terms export. Compared with the reconciliation billed (tenant share due); also reports balances waived above the stated threshold or left unbilled.", params: "properties, year, tolerance (default 1.00), base_year_source (terms | actuals, default terms), limit" },
  { screen: "project_status", definition: "Capital projects from job cost (accounting), job commitments, job invoices, the capex tracker and construction draws. Approved budget = job approval (else tracker); cost to date = Σ job invoices (else job-cost invoiced); committed = Σ commitments; EAC = max(Σ revised budget lines, committed, cost to date). Flags: over_budget (EAC − approved above tolerance), late (latest forecast completion, or as_of for an unfinished job past its date, beyond the scheduled completion), on_hold_unspent_commitments (job on hold with committed − invoiced > 0), funding_shortfall (loan-funded jobs: remaining cost × advance rate vs undrawn loan; the remainder is equity to complete). Tracker vs job-cost status conflicts are noted.", params: "properties, budget_tolerance_pct (default 0), late_days (default 0), advance_rate (default observed), limit" },
  { screen: "write_offs", definition: "Write-offs (write-off register) and bad-debt postings (GL lines on accounts the chart names bad debt / doubtful) by lease and tenant, with the tenant's AR at the latest aging report before the write-off (total and 91+), the residual AR after it, the security deposit held, and whether the write-off came after default (lease terminated / defaulted, tenant moved out, or tenant on the watchlist as default risk). Bad-debt postings with no write-off record and write-offs with no GL posting are reported separately.", params: "properties, min_amount (default 0), limit" },
  { screen: "duplicate_tenants", definition: "Tenant records that are probably one party: the same tax id, or legal names identical after removing punctuation, case and entity suffixes (LLC, Inc., Corp., L.P. ...). Each group reports its tenant ids, legal names, the leases, combined in-place monthly base rent and recoveries (latest rent roll month, occupied leases) and combined AR at the latest aging report (gross owed and credits separately).", params: "properties, limit" },
  { screen: "lease_amendments", definition: "Executed lease amendments that change base rent (\"effective <date>, base rent ... is changed from X to Y\") vs what the rent roll and billing show for each month the amendment covers (through the latest billed month): rent roll base rent − amended rent, and net base rent billed (rent + concession accounts) − amended rent. Kinds: rent_roll_not_updated, billing_not_updated (beyond tolerance); the monthly delta and the total over the months covered.", params: "properties, tolerance (default 1.00), limit" },
] as const;

export type ScreenName = (typeof FORENSIC_SCREENS)[number]["screen"];

export interface ForensicArgs {
  screen: ScreenName;
  properties?: string[] | undefined;
  limit?: number | undefined;
  tolerance?: number | undefined;
  min_months?: number | undefined;
  min_amount?: number | undefined;
  kinds?: string[] | undefined;
  cross_property?: boolean | undefined;
  capital_keywords?: string[] | undefined;
  opex_keywords?: string[] | undefined;
  min_reversal_months?: number | undefined;
  month_end_days?: number | undefined;
  include_prepayments?: boolean | undefined;
  include_credit_balances?: boolean | undefined;
  year?: number | undefined;
  base_year_source?: "terms" | "actuals" | undefined;
  /** project_status: % over approved budget tolerated before a project is flagged (default 0). */
  budget_tolerance_pct?: number | undefined;
  /** project_status: days past scheduled completion tolerated (default 0). */
  late_days?: number | undefined;
  /** project_status: loan advance rate (0.62 or 62); default each loan's funded ÷ eligible cost to date. */
  advance_rate?: number | undefined;
}

export interface ForensicRow {
  rank: number;
  key: string;
  property_code: string;
  kind: string;
  /** The ranking amount (exact, 2 dp). */
  amount: string;
  values: Record<string, string | null>;
  flags: string[];
  evidenceIds: string[];
}

export interface ForensicResult {
  screen: ScreenName;
  definition: string;
  asOf: string;
  period: string;
  params: Record<string, unknown>;
  /** Headline total (exact, 2 dp) and what it is. */
  value: string;
  valueLabel: string;
  findings: number;
  rows: ForensicRow[];
  totals: Record<string, string>;
  flags: string[];
  withheld: string[];
  trace: CalcTrace;
  evidence: EvidenceRef[];
  elapsedMs: number;
}

type Row = Record<string, unknown>;
const ZERO = toDec("0")!;
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;
const s = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const ym = (d: unknown): string => String(d ?? "").slice(0, 7);
const sum = (xs: Decimal[]): Decimal => xs.reduce((a, b) => a.add(b), ZERO);
const cents = (d: Decimal): Decimal => d.round(2, "half-up");

export function addMonths(m: string, n: number): string {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y!, mo! - 1 + n, 1)).toISOString().slice(0, 7);
}
export function monthRange(a: string, b: string): string[] {
  const out: string[] = [];
  for (let m = a; m <= b && out.length < 1200; m = addMonths(m, 1)) out.push(m);
  return out;
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86400000);
const isoDate = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

class Ctx {
  ev = new Map<string, EvidenceRef>();
  props: Set<string> | null = null;
  withheld: string[] = [];
  unknown: string[] = [];
  constructor(
    readonly store: Store,
    readonly access: Access,
  ) {}
  q(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.authCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  qAll(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.resolveCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  has(view: string): boolean {
    const v = this.store.views.get(view);
    return !!v && !v.source.startsWith("NOT") && (this.access.executive || !v.execOnly);
  }
  inScope(p: unknown): boolean {
    return !this.props || this.props.has(String(p));
  }
  cite(lids: (number | null | undefined)[], max = 8): string[] {
    const ids: string[] = [];
    for (const lid of [...new Set(lids.filter((x): x is number => typeof x === "number" && x > 0))].slice(0, max)) {
      const e = this.store.evidence(lid);
      if (e) {
        this.ev.set(e.id, e);
        ids.push(e.id);
      }
    }
    return ids;
  }
  get asOfMonth(): string {
    return this.access.asOf.slice(0, 7);
  }
}

function scope(c: Ctx, wanted: string[] | undefined): void {
  const visible = new Set(c.q("SELECT property_code FROM properties").map((r) => String(r.property_code)));
  const global = new Set(c.qAll("SELECT property_code FROM properties").map((r) => String(r.property_code)));
  if (!wanted?.length) {
    c.props = c.access.properties ? visible : null;
    c.withheld = [...global].filter((p) => !visible.has(p));
    return;
  }
  c.props = new Set(wanted.filter((p) => visible.has(p)));
  c.withheld = wanted.filter((p) => global.has(p) && !visible.has(p));
  c.unknown = wanted.filter((p) => !global.has(p));
}

interface Finding {
  key: string;
  property_code: string;
  kind: string;
  amount: Decimal;
  values: Record<string, string | null>;
  flags?: string[];
  lids: number[];
}

/* ------------------------------------------------------------ chart helpers */

interface Account {
  account: string;
  name: string;
  category: string;
  group: string;
  noncash: boolean;
}
function chart(c: Ctx): Map<string, Account> {
  return new Map(c.q("SELECT CAST(account AS TEXT) AS a, account_name, category, account_group, noncash FROM chart_of_accounts").map((r) => [String(r.a), { account: String(r.a), name: String(r.account_name ?? ""), category: String(r.category ?? ""), group: String(r.account_group ?? ""), noncash: String(r.noncash ?? "").toUpperCase() === "Y" }]));
}
const isOpex = (a: Account | undefined) => !!a && /expense/i.test(a.category) && !/non-?operating/i.test(a.category);
const isCapitalAsset = (a: Account | undefined) => !!a && /asset/i.test(a.category) && /real estate|building|improvement|construction|capital|site|land/i.test(`${a.group} ${a.name}`) && !/accumulated|depreciation|amortization|reserve|intangible/i.test(a.name);
const isRentAccount = (a: Account | undefined) => !!a && /revenue|income/i.test(a.category) && !a.noncash && /^(rent|concessions?)$|base rent|free rent|abatement/i.test(`${a.group}|${a.name}`.split("|").find((x) => /rent|concession|abatement/i.test(x)) ?? "") && !/straight|parking|recover|termination/i.test(a.name);
const isConcessionAccount = (a: Account | undefined) => !!a && /concession|free rent|abatement/i.test(`${a.group} ${a.name}`);

/* ------------------------------------------------------- lease documents */

export interface LeaseTerms {
  lease_id: string;
  doc_ids: string[];
  steps: { from: string; amount: Decimal; lid: number }[];
  concessions: { from: string; to: string; pct: Decimal; kind: string; lid: number }[];
  amendments: { from: string; to: string | null; amount: Decimal; previous: Decimal | null; lid: number }[];
  recovery: {
    method?: string;
    pools?: string[];
    share?: Decimal;
    baseYear?: number;
    cap?: { pct: Decimal; type: string; baseYear: number | null } | null;
    exclusions?: string[];
    grossUpPct?: Decimal | null;
    adminPct?: Decimal | null;
    lids: Record<string, number>;
  };
}

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
const num = (t: string) => toDec(t.replace(/[*$,\s]/g, ""));

/** Executed lease documents and amendments visible at as_of, parsed into rent steps, concessions, rent amendments and recovery terms. */
export function leaseTerms(c: Ctx | { q: Ctx["q"] }, leaseIds: Set<string>): Map<string, LeaseTerms> {
  const docs = c.q("SELECT doc_id, doc_type, title, related, executed, effective_date FROM documents WHERE doc_type LIKE 'lease%' AND doc_type NOT LIKE '%estoppel%'");
  const leaseOf = new Map<string, string>();
  for (const d of docs) {
    if (Number(d.executed) !== 1 && String(d.executed).toLowerCase() !== "true") continue;
    const ids = String(d.related ?? "").split(",").map((x) => x.trim()).filter((x) => leaseIds.has(x));
    const title = String(d.title ?? "");
    const pick = ids.find((x) => title.includes(x)) ?? (ids.length === 1 ? ids[0] : undefined);
    if (pick) leaseOf.set(String(d.doc_id), pick);
  }
  const out = new Map<string, LeaseTerms>();
  if (!leaseOf.size) return out;
  const clauses = c.q("SELECT c._lid, c.doc_id, c.ref, c.text FROM clauses c WHERE c.doc_id IN (SELECT doc_id FROM documents WHERE doc_type LIKE 'lease%' AND doc_type NOT LIKE '%estoppel%') ORDER BY c._lid");
  for (const cl of clauses) {
    const lease = leaseOf.get(String(cl.doc_id));
    if (!lease) continue;
    let t = out.get(lease);
    if (!t) out.set(lease, (t = { lease_id: lease, doc_ids: [], steps: [], concessions: [], amendments: [], recovery: { lids: {} } }));
    if (!t.doc_ids.includes(String(cl.doc_id))) t.doc_ids.push(String(cl.doc_id));
    const lid = Number(cl._lid);
    const text = String(cl.text ?? "");
    const plain = text.replace(/\*\*/g, "");
    const low = plain.toLowerCase();
    if (/base rent/.test(low) && /\|/.test(text)) {
      for (const m of plain.matchAll(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*\$?\s*([\d,]+(?:\.\d+)?)/gm)) {
        const amt = num(m[2]!);
        if (amt) t.steps.push({ from: m[1]!, amount: amt, lid });
      }
    }
    for (const m of plain.matchAll(/(free rent|abatement|abated rent|rent abatement)\s+of\s+(\d+(?:\.\d+)?)%\s+of\s+(?:the\s+)?(?:monthly\s+)?base rent\s+from\s+(\d{4}-\d{2}-\d{2})\s+(?:through|to|until)\s+(\d{4}-\d{2}-\d{2})/gi)) {
      t.concessions.push({ kind: m[1]!.toLowerCase().includes("free") ? "free_rent" : "abatement", pct: toDec(m[2]!)!, from: m[3]!, to: m[4]!, lid });
    }
    const am = /effective (\d{4}-\d{2}-\d{2}),\s*([^.]*?base rent[^.]*?)\s+is changed from\s+\$?([\d,.]+)\s+to\s+\$?([\d,.]+)/i.exec(plain);
    if (am) {
      const toks = [...am[2]!.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s-]*(\d{4})\b/gi)].map((x) => `${x[2]}-${MONTHS[x[1]!.toLowerCase()]}`);
      const amount = num(am[4]!.replace(/\.$/, ""));
      if (amount) t.amendments.push({ from: am[1]!, to: toks.length >= 2 ? toks[toks.length - 1]! : null, amount, previous: num(am[3]!.replace(/\.$/, "")), lid });
    }
    // recovery terms (lease article on operating expenses)
    const r = t.recovery;
    let m: RegExpExecArray | null;
    if ((m = /^§[\d.]+\s*method\.\s*([^;.]+)(?:;\s*pools?:\s*([^.]+))?/i.exec(plain))) {
      r.method = /gross/i.test(m[1]!) ? "gross" : /fixed/i.test(m[1]!) ? "fixed CAM" : /base year/i.test(m[1]!) ? "base year" : /nnn|net/i.test(m[1]!) ? "NNN" : m[1]!.trim();
      r.pools = m[2] ? m[2].split(/,|\band\b/).map((x) => x.trim().toUpperCase()).filter(Boolean) : [];
      r.lids.method = lid;
    } else if ((m = /^§[\d.]+\s*tenant'?s (?:pro[- ]rata )?share\.\s*(\d+(?:\.\d+)?)%/i.exec(plain))) {
      r.share = toDec(m[1]!)!.divide("100", { scale: 10 });
      r.lids.share = lid;
    } else if ((m = /^§[\d.]+\s*base year\.\s*(?:calendar year\s*)?(\d{4})/i.exec(plain))) {
      r.baseYear = Number(m[1]);
      r.lids.base_year = lid;
    } else if (/^§[\d.]+\s*(?:cam|controllable)[^.]*cap\./i.test(plain)) {
      const cm = /(\d+(?:\.\d+)?)%[^(]*\((non-cumulative|cumulative|compounding|non-compounding)\)(?:\s*over\s*(\d{4}))?/i.exec(plain) ?? /(\d+(?:\.\d+)?)%/.exec(plain);
      r.cap = /\bnone\b/i.test(plain) || !cm ? null : { pct: toDec(cm[1]!)!.divide("100", { scale: 10 }), type: (cm[2] ?? "").toLowerCase(), baseYear: cm[3] ? Number(cm[3]) : null };
      r.lids.cap = lid;
    } else if ((m = /^§[\d.]+\s*exclusions\.\s*(?:operating expenses exclude:?)?\s*(.+)$/is.exec(plain))) {
      r.exclusions = m[1]!.replace(/\.\s*$/, "").split(/;/).map((x) => x.trim()).filter(Boolean);
      r.lids.exclusions = lid;
    } else if (/^§[\d.]+\s*gross[- ]up\./i.test(plain)) {
      const g = /(\d+(?:\.\d+)?)%/.exec(plain);
      r.grossUpPct = /\bnone\b/i.test(plain) || !g ? null : toDec(g[1]!)!.divide("100", { scale: 10 });
      r.lids.gross_up = lid;
    } else if (/^§[\d.]+\s*administrative fee\./i.test(plain)) {
      const g = /(\d+(?:\.\d+)?)%/.exec(plain);
      r.adminPct = /\bnone\b/i.test(plain) || !g ? null : toDec(g[1]!)!.divide("100", { scale: 10 });
      r.lids.admin_fee = lid;
    }
  }
  for (const t of out.values()) t.steps.sort((a, b) => a.from.localeCompare(b.from));
  return out;
}

/** Contract base rent for a month per the lease terms (null when no step is in effect). */
export function contractRent(t: LeaseTerms, month: string): { amount: Decimal; gross: Decimal; step: LeaseTerms["steps"][number]; concession: LeaseTerms["concessions"][number] | null; amendment: LeaseTerms["amendments"][number] | null } | null {
  let step: LeaseTerms["steps"][number] | undefined;
  for (const x of t.steps) if (ym(x.from) <= month) step = x;
  if (!step) return null;
  const concession = t.concessions.find((x) => ym(x.from) <= month && month <= ym(x.to)) ?? null;
  let amount = concession ? cents(step.amount.multiply(toDec("100")!.subtract(concession.pct)).divide("100", { scale: 10 })) : step.amount;
  const amendment = [...t.amendments].reverse().find((x) => ym(x.from) <= month && (!x.to || month <= x.to)) ?? null;
  if (amendment) amount = amendment.amount;
  return { amount, gross: step.amount, step, concession, amendment };
}

/* ------------------------------------------------------------- streaks */

interface MonthIssue {
  month: string;
  kind: string;
  expected: Decimal;
  billed: Decimal;
  lids: number[];
  /** occupancy_vs_billing: recurring non-base charges expected in the month (recoveries, parking, other). */
  other?: Decimal;
}

function streaks(items: MonthIssue[]): MonthIssue[][] {
  const out: MonthIssue[][] = [];
  for (const it of [...items].sort((a, b) => a.month.localeCompare(b.month))) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && prev.kind === it.kind && addMonths(prev.month, 1) === it.month) last!.push(it);
    else out.push([it]);
  }
  return out;
}

/* ---------------------------------------------------- billing_vs_lease */

interface LeaseRow {
  lease_id: string;
  property_code: string;
  tenant_id: string | null;
  suite: string | null;
  start: string;
  end: string | null;
  move_out: string | null;
  lid: number;
}
function leases(c: Ctx): Map<string, LeaseRow> {
  return new Map(
    c
      .q("SELECT _lid, lease_id, property_code, tenant_id, suite, start_date, end_date, move_out FROM leases")
      .filter((r) => c.inScope(r.property_code))
      .map((r) => [String(r.lease_id), { lease_id: String(r.lease_id), property_code: String(r.property_code), tenant_id: s(r.tenant_id), suite: s(r.suite), start: String(r.start_date ?? ""), end: s(r.end_date), move_out: s(r.move_out), lid: Number(r._lid) }]),
  );
}

/** Invoice lines by lease and month (optionally only some accounts). */
function invoiceLines(c: Ctx, accounts: Set<string> | null): Map<string, Map<string, Row[]>> {
  const out = new Map<string, Map<string, Row[]>>();
  for (const r of c.q("SELECT _lid, lease_id, property_code, period, CAST(account AS TEXT) AS account, charge_code, amount, invoice_id, invoice_date FROM invoices")) {
    if (accounts && !accounts.has(String(r.account))) continue;
    if (!c.inScope(r.property_code) || r.lease_id === null) continue;
    const l = String(r.lease_id);
    let byM = out.get(l);
    if (!byM) out.set(l, (byM = new Map()));
    const m = ym(r.period);
    const list = byM.get(m);
    if (list) list.push(r);
    else byM.set(m, [r]);
  }
  return out;
}

function lastBilledMonth(c: Ctx): string {
  const r = c.q("SELECT max(period) AS p FROM invoices WHERE period <= ?", c.asOfMonth);
  return ym(r[0]?.p ?? c.asOfMonth) || c.asOfMonth;
}

function billingVsLease(c: Ctx, a: ForensicArgs): Screen {
  const tol = D(String(a.tolerance ?? 1));
  const coa = chart(c);
  const rentAccts = new Set([...coa.values()].filter(isRentAccount).map((x) => x.account));
  const concAccts = new Set([...coa.values()].filter(isConcessionAccount).map((x) => x.account));
  const ls = leases(c);
  const terms = leaseTerms(c, new Set(ls.keys()));
  const inv = invoiceLines(c, rentAccts);
  const horizon = lastBilledMonth(c);
  // billing history starts at the first invoiced month in the store; earlier lease months are not comparable
  const billingStart = ym(c.q("SELECT min(period) AS p FROM invoices")[0]?.p) || horizon;
  // each property is compared only over the months its billing is in the store (acquired late / sold / not exported)
  const coverage = new Map(c.q("SELECT property_code, min(period) AS a, max(period) AS b FROM invoices GROUP BY property_code").map((r) => [String(r.property_code), { from: ym(r.a), to: ym(r.b) }]));
  let outsideCoverage = 0;
  const findings: Finding[] = [];
  let compared = 0;
  let months = 0;
  const noDoc: string[] = [];
  for (const l of ls.values()) {
    const t = terms.get(l.lease_id);
    if (!t || !t.steps.length) {
      if (inv.has(l.lease_id)) noDoc.push(l.lease_id);
      continue;
    }
    compared++;
    const termEnd = [l.end, l.move_out].filter((x): x is string => !!x).map(ym).sort()[0] ?? horizon;
    const billedMonths = [...(inv.get(l.lease_id)?.keys() ?? [])];
    const cov = coverage.get(l.property_code);
    if (!cov) {
      outsideCoverage++;
      continue;
    }
    const first = [[ym(l.start), cov.from].sort().pop()!, ...billedMonths].sort()[0]!;
    const last = [[termEnd, horizon, cov.to].sort()[0]!, ...billedMonths.filter((m) => m <= horizon)].sort().pop()!;
    const issues: MonthIssue[] = [];
    for (const m of monthRange(first, last)) {
      const lines = inv.get(l.lease_id)?.get(m) ?? [];
      const inTerm = m >= ym(l.start) && m <= termEnd;
      const billed = sum(lines.map((x) => D(x.amount)));
      const cr = inTerm ? contractRent(t, m) : null;
      if (inTerm && !cr) continue;
      months++;
      const expected = cr?.amount ?? ZERO;
      const diff = expected.subtract(billed);
      if (diff.abs().compare(tol) <= 0) continue;
      const conc = lines.filter((x) => concAccts.has(String(x.account)) || D(x.amount).compare(ZERO) < 0);
      const grossBilled = sum(lines.filter((x) => !conc.includes(x)).map((x) => D(x.amount)));
      let kind: string;
      if (!inTerm) kind = "billed_outside_term";
      else if (diff.compare(ZERO) > 0) {
        if (conc.length && !cr!.concession && !cr!.amendment) kind = "missed_burn_off";
        else if (!lines.length) kind = "not_billed";
        else if (t.steps.some((st) => st.from < cr!.step.from && st.amount.subtract(grossBilled).abs().compare(tol) <= 0)) kind = "unbilled_escalation";
        else kind = "underbilled";
      } else kind = cr!.concession && !conc.length ? "concession_not_applied" : "overbilled";
      issues.push({ month: m, kind, expected, billed, lids: [...lines.map((x) => Number(x._lid)), cr?.step.lid ?? 0, cr?.concession?.lid ?? 0, cr?.amendment?.lid ?? 0] });
    }
    let running = ZERO;
    for (const st of streaks(issues)) {
      const shortfall = sum(st.map((x) => x.expected.subtract(x.billed)));
      running = running.add(shortfall);
      if (st.length < (a.min_months ?? 1)) continue;
      if (a.kinds?.length && !a.kinds.includes(st[0]!.kind)) continue;
      const k = st[0]!.kind;
      const lids = [...new Set(st.flatMap((x) => x.lids))].filter((x) => x > 0);
      // the clause behind the expectation first, then invoice lines
      const docLids = lids.filter((x) => x >= 1e10 || !st.some((y) => y.lids.slice(0, -3).includes(x)));
      findings.push({
        key: `${l.lease_id}:${st[0]!.month}`,
        property_code: l.property_code,
        kind: k,
        amount: shortfall,
        values: {
          lease_id: l.lease_id,
          tenant_id: l.tenant_id,
          from_month: st[0]!.month,
          to_month: st[st.length - 1]!.month,
          months: String(st.length),
          contract_total: money(sum(st.map((x) => x.expected))),
          billed_total: money(sum(st.map((x) => x.billed))),
          shortfall: money(shortfall),
          running_total_lease: money(running),
          monthly: st.slice(0, 24).map((x) => `${x.month}: contract ${money(x.expected)} billed ${money(x.billed)}`).join("; "),
          documents: t.doc_ids.join(","),
        },
        lids: [...docLids, ...lids.filter((x) => !docLids.includes(x))],
      });
    }
  }
  const under = findings.filter((f) => f.amount.compare(ZERO) > 0);
  const over = findings.filter((f) => f.amount.compare(ZERO) < 0);
  const byKind = new Map<string, Decimal>();
  for (const f of findings) byKind.set(f.kind, (byKind.get(f.kind) ?? ZERO).add(f.amount));
  return {
    findings,
    rank: (f) => f.amount.abs(),
    value: sum(under.map((f) => f.amount)),
    valueLabel: "Base rent under-billed vs lease (sum of shortfall streaks)",
    totals: { leases_compared: String(compared), lease_months_compared: String(months), leases_billed_without_lease_document: String(noDoc.length), leases_at_properties_without_billing: String(outsideCoverage), underbilled_total: money(sum(under.map((f) => f.amount))), overbilled_total: money(sum(over.map((f) => f.amount)).negate()), ...Object.fromEntries([...byKind].map(([k, v]) => [`${k}_total`, money(v)])), billing_from: billingStart, billing_through: horizon },
    flags: noDoc.length ? [`no_executed_lease_document:${noDoc.length} leases not compared`] : [],
    period: `${billingStart} through ${horizon}`,
  };
}

/* ------------------------------------------------- occupancy_vs_billing */

function occupancyVsBilling(c: Ctx, a: ForensicArgs): Screen {
  const ls = leases(c);
  const allLeases = new Map(c.q("SELECT lease_id, property_code, suite, tenant_id, _lid FROM leases").map((r) => [String(r.lease_id), r]));
  const terms = leaseTerms(c, new Set(ls.keys()));
  const inv = invoiceLines(c, null);
  const horizon = lastBilledMonth(c);
  const rrCols = new Set(c.store.views.get("rent_roll")?.columns.filter((x) => x.available).map((x) => x.name) ?? []);
  // recurring non-base charges per month: any rent-roll monthly_* column besides base rent (recoveries, parking, other)
  const otherCols = [...rrCols].filter((n) => /^monthly_/.test(n) && n !== "monthly_base_rent");
  const rr = c.q(`SELECT _lid, month, property_code, unit, lease_id, tenant_id, status, monthly_base_rent${otherCols.map((n) => `, ${n}`).join("")} FROM rent_roll WHERE month <= ?`, horizon).filter((r) => c.inScope(r.property_code));
  // fallback when the rent roll carries no recurring charges: the lease's recovery estimate for the year
  const estimates = new Map<string, Row>();
  if (!otherCols.length && c.has("recovery_terms")) for (const r of c.q("SELECT * FROM recovery_terms")) estimates.set(String(r.lease_id), r);
  const otherFor = (r: Row, m: string): Decimal => {
    if (otherCols.length) return sum(otherCols.map((n) => D(r[n])));
    const e = estimates.get(String(r.lease_id));
    return e ? D(e[`estimate_${m.slice(0, 4)}_monthly`]) : ZERO;
  };
  const bySuite = new Map<string, string[]>();
  for (const [id, l] of allLeases) {
    const k = `${l.property_code}|${l.suite}`;
    bySuite.set(k, [...(bySuite.get(k) ?? []), id]);
  }
  const occ = new Map<string, MonthIssue[]>();
  const vac = new Map<string, MonthIssue[]>();
  let occupiedMonths = 0;
  let vacantMonths = 0;
  let abated = 0;
  for (const r of rr) {
    const m = ym(r.month);
    const status = String(r.status ?? "").toLowerCase();
    if (/vacant/.test(status) || !r.lease_id) {
      vacantMonths++;
      for (const lid of bySuite.get(`${r.property_code}|${r.unit}`) ?? []) {
        const lines = inv.get(lid)?.get(m) ?? [];
        const billed = sum(lines.map((x) => D(x.amount)));
        if (!lines.length || billed.compare(ZERO) <= 0) continue;
        const k = `${r.property_code}|${r.unit}|${lid}`;
        vac.set(k, [...(vac.get(k) ?? []), { month: m, kind: "vacant_billed", expected: ZERO, billed, lids: [Number(r._lid), ...lines.map((x) => Number(x._lid))] }]);
      }
      continue;
    }
    occupiedMonths++;
    const lease = String(r.lease_id);
    if ((inv.get(lease)?.get(m) ?? []).length) continue;
    const t = terms.get(lease);
    const cr = t ? contractRent(t, m) : null;
    const expected = cr ? cr.amount : D(r.monthly_base_rent);
    if (expected.compare(ZERO) <= 0) {
      abated++;
      continue;
    }
    const k = `${r.property_code}|${r.unit}|${lease}`;
    occ.set(k, [...(occ.get(k) ?? []), { month: m, kind: "occupied_not_billed", expected, other: otherFor(r, m), billed: ZERO, lids: [Number(r._lid), cr?.step.lid ?? 0, cr?.concession?.lid ?? 0] }]);
  }
  const findings: Finding[] = [];
  for (const [k, items] of [...occ, ...vac]) {
    const [prop, unit, lease] = k.split("|") as [string, string, string];
    let running = ZERO;
    for (const st of streaks(items)) {
      if (st.length < (a.min_months ?? 1)) continue;
      const vacant = st[0]!.kind === "vacant_billed";
      const base = sum(st.map((x) => x.expected));
      const other = sum(st.map((x) => x.other ?? ZERO));
      const amt = vacant ? sum(st.map((x) => x.billed)) : base.add(other);
      running = running.add(amt);
      findings.push({
        key: `${k}:${st[0]!.month}`,
        property_code: prop,
        kind: st[0]!.kind,
        amount: amt,
        values: { suite: unit, lease_id: lease, tenant_id: s(allLeases.get(lease)?.tenant_id), from_month: st[0]!.month, to_month: st[st.length - 1]!.month, months: String(st.length), [vacant ? "billed_while_vacant" : "expected_unbilled"]: money(amt), ...(vacant ? {} : { expected_base_rent: money(base), expected_recurring_other: money(other), recurring_basis: otherCols.length ? `rent roll ${otherCols.join(", ")}` : "recovery estimate (lease terms)" }), running_total_suite: money(running), expected_basis: vacant ? "invoices on a vacant suite" : terms.has(lease) ? "executed lease rent + recurring charges" : "rent roll base rent + recurring charges" },
        lids: [...new Set(st.flatMap((x) => x.lids))].filter((x) => x > 0),
      });
    }
  }
  const o = findings.filter((f) => f.kind === "occupied_not_billed");
  const v = findings.filter((f) => f.kind === "vacant_billed");
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(findings.map((f) => f.amount)),
    valueLabel: "Occupied-unbilled expected charges (base rent + recurring) + billed on vacant suites",
    totals: { occupied_suite_months: String(occupiedMonths), vacant_suite_months: String(vacantMonths), fully_abated_months_skipped: String(abated), occupied_not_billed_streaks: String(o.length), occupied_not_billed_months: String(o.reduce((n, f) => n + Number(f.values.months), 0)), occupied_not_billed_total: money(sum(o.map((f) => f.amount))), occupied_not_billed_base_rent: money(sum(o.map((f) => D(f.values.expected_base_rent)))), occupied_not_billed_recurring_other: money(sum(o.map((f) => D(f.values.expected_recurring_other)))), multi_month_streaks: String(o.filter((f) => Number(f.values.months) > 1).length), vacant_billed_streaks: String(v.length), vacant_billed_total: money(sum(v.map((f) => f.amount))), billing_through: horizon },
    flags: [],
    period: `rent rolls through ${horizon}`,
  };
}

/* ----------------------------------------------------------- duplicates */

function duplicates(c: Ctx, a: ForensicArgs): Screen {
  const minAmt = D(String(a.min_amount ?? 0));
  const findings: Finding[] = [];
  const credits = c.has("credits") ? c.q("SELECT _lid, credit_id, credit_date, lease_id, tenant_id, CAST(account AS TEXT) AS account, reason, amount FROM credits") : [];
  // vendor invoices
  let vendorGroups = 0;
  if (c.has("payables")) {
    const groups = new Map<string, Row[]>();
    for (const r of c.q("SELECT _lid, property_code, vendor_id, vendor, invoice_no, invoice_date, posted_date, period, CAST(account AS TEXT) AS account, description, amount, status, journal_id FROM payables")) {
      if (!c.inScope(r.property_code)) continue;
      const amt = D(r.amount);
      if (amt.compare(ZERO) <= 0 || amt.compare(minAmt) < 0) continue;
      const k = [r.vendor_id ?? r.vendor, a.cross_property ? "" : r.property_code, money(amt), ym(r.period ?? r.invoice_date)].join("|");
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const allPay = c.q("SELECT _lid, property_code, vendor_id, invoice_no, invoice_date, amount, description FROM payables WHERE amount < 0");
    for (const [k, g] of groups) {
      if (g.length < 2) continue;
      vendorGroups++;
      g.sort((x, y) => String(x.invoice_date).localeCompare(String(y.invoice_date)));
      const amt = D(g[0]!.amount);
      const dup = amt.multiply(String(g.length - 1));
      const later = allPay.filter((p) => p.vendor_id === g[0]!.vendor_id && (a.cross_property || p.property_code === g[0]!.property_code) && String(p.invoice_date) >= String(g[0]!.invoice_date));
      const credited = sum(later.map((p) => D(p.amount).abs()));
      const residual = dup.subtract(credited);
      const sameNo = new Set(g.map((x) => x.invoice_no)).size < g.length;
      findings.push({
        key: `vendor:${k}`,
        property_code: String(g[0]!.property_code),
        kind: "vendor_invoice",
        amount: residual,
        values: { party: `${g[0]!.vendor_id ?? ""} ${g[0]!.vendor ?? ""}`.trim(), period: ym(g[0]!.period), amount_each: money(amt), copies: String(g.length), invoice_numbers: g.map((x) => x.invoice_no).join(","), same_invoice_number: sameNo ? "yes" : "no", invoice_dates: g.map((x) => x.invoice_date).join(","), status: g.map((x) => x.status).join(","), account: String(g[0]!.account), duplicate_amount: money(dup), credits_applied_later: money(credited), net_residual: money(residual), journals: g.map((x) => x.journal_id).join(",") },
        lids: [...g.map((x) => Number(x._lid)), ...later.map((x) => Number(x._lid))],
      });
    }
  }
  // tenant charges
  let tenantGroups = 0;
  const groups = new Map<string, Row[]>();
  for (const r of c.q("SELECT _lid, invoice_id, property_code, tenant_id, lease_id, invoice_date, period, charge_code, CAST(account AS TEXT) AS account, amount FROM invoices")) {
    if (!c.inScope(r.property_code)) continue;
    const amt = D(r.amount);
    if (amt.compare(ZERO) <= 0 || amt.compare(minAmt) < 0) continue;
    const k = [r.lease_id ?? r.tenant_id, r.charge_code ?? r.account, money(amt), ym(r.period)].join("|");
    const list = groups.get(k);
    if (list) list.push(r);
    else groups.set(k, [r]);
  }
  for (const [k, g] of groups) {
    if (g.length < 2) continue;
    tenantGroups++;
    g.sort((x, y) => String(x.invoice_date).localeCompare(String(y.invoice_date)) || String(x.invoice_id).localeCompare(String(y.invoice_id)));
    const amt = D(g[0]!.amount);
    const dup = amt.multiply(String(g.length - 1));
    const later = credits.filter((cr) => (cr.lease_id ?? cr.tenant_id) === (g[0]!.lease_id ?? g[0]!.tenant_id) && String(cr.account) === String(g[0]!.account) && String(cr.credit_date) >= String(g[1]!.invoice_date));
    const credited = sum(later.map((cr) => D(cr.amount).abs()));
    const residual = dup.subtract(credited);
    findings.push({
      key: `tenant:${k}`,
      property_code: String(g[0]!.property_code),
      kind: "tenant_charge",
      amount: residual,
      values: { party: `${g[0]!.tenant_id ?? ""} ${g[0]!.lease_id ?? ""}`.trim(), period: ym(g[0]!.period), charge_code: s(g[0]!.charge_code), amount_each: money(amt), copies: String(g.length), invoice_numbers: g.map((x) => x.invoice_id).join(","), invoice_dates: g.map((x) => x.invoice_date).join(","), account: String(g[0]!.account), duplicate_amount: money(dup), credits_applied_later: money(credited), credit_ids: later.map((x) => `${x.credit_id} ${x.credit_date} (${x.reason})`).join("; ") || null, net_residual: money(residual) },
      flags: credited.compare(ZERO) > 0 && !residual.isZero() ? ["credit_does_not_clear_duplicate"] : [],
      lids: [...g.map((x) => Number(x._lid)), ...later.map((x) => Number(x._lid))],
    });
  }
  const v = findings.filter((f) => f.kind === "vendor_invoice");
  const t = findings.filter((f) => f.kind === "tenant_charge");
  const dupOf = (fs: Finding[]) => sum(fs.map((f) => D(f.values.duplicate_amount)));
  return {
    findings,
    rank: (f) => D(f.values.duplicate_amount),
    value: sum(findings.map((f) => f.amount)),
    valueLabel: "Net residual of duplicates after later credits",
    totals: { vendor_duplicate_groups: String(vendorGroups), vendor_duplicate_amount: money(dupOf(v)), vendor_net_residual: money(sum(v.map((f) => f.amount))), tenant_duplicate_groups: String(tenantGroups), tenant_duplicate_amount: money(dupOf(t)), tenant_credits_applied: money(sum(t.map((f) => D(f.values.credits_applied_later)))), tenant_net_residual: money(sum(t.map((f) => f.amount))) },
    flags: c.has("payables") ? [] : ["unavailable:payables (vendor duplicates not screened)"],
    period: "full history",
  };
}

/* ---------------------------------------------------- gl_classification */

const DEFAULT_CAPITAL = ["replacement", "replace", "capital", "capitalize", "renovation", "renovate", "remodel", "retrofit", "upgrade", "improvement", "installation", "install new", "new roof", "structural", "build-out", "buildout", "expansion", "addition", "overhaul", "reconstruction"];
const DEFAULT_OPEX = ["repair", "maintenance", "service", "services", "cleaning", "janitorial", "landscaping", "pest", "snow", "supplies", "utilities", "utility", "inspection", "patch", "routine", "monthly"];
const kwRe = (words: string[]) => new RegExp(`\\b(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")})`, "i");

function glClassification(c: Ctx, a: ForensicArgs): Screen {
  const coa = chart(c);
  const minAmt = D(String(a.min_amount ?? 0));
  const capRe = kwRe(a.capital_keywords?.length ? a.capital_keywords : DEFAULT_CAPITAL);
  const opexRe = kwRe(a.opex_keywords?.length ? a.opex_keywords : DEFAULT_OPEX);
  // a capitalised line describing an expense that is explicitly capital ("... (capitalized)") still reads as opex when the work is routine
  const negCap = /\b(tenant improvement allowance|acquisition allocation|conversion|accumulated)\b/i;
  const meDays = a.month_end_days ?? 3;
  const minRev = a.min_reversal_months ?? 3;
  // Narrow reads instead of the whole GL: keyword hits on distinct (account, description), reversal
  // journals and their originals, and manual / adjustment journals (each fetched whole).
  const COLS = "_lid, journal_id, period, entry_date, posting_date, property_code, CAST(account AS TEXT) AS account, description, debit, credit, reversal_of, adjustment_flag, source, entered_by";
  const lineCount = Number(c.q("SELECT count(*) AS n FROM gl")[0]?.n ?? 0);
  const hitDesc = new Set<string>();
  for (const p of c.q("SELECT CAST(account AS TEXT) AS a, description AS d FROM gl WHERE debit > 0 AND reversal_of IS NULL GROUP BY 1, 2")) {
    const acct = coa.get(String(p.a));
    const d = String(p.d ?? "");
    if ((isOpex(acct) && capRe.test(d)) || (isCapitalAsset(acct) && opexRe.test(d) && !negCap.test(d))) hitDesc.add(d);
  }
  const cand = hitDesc.size ? c.q(`SELECT ${COLS} FROM gl WHERE debit > 0 AND reversal_of IS NULL AND description IN (${[...hitDesc].map(() => "?").join(",")})`, ...hitDesc) : [];
  const revs = c.q("SELECT journal_id, reversal_of FROM gl WHERE reversal_of IS NOT NULL AND reversal_of != ''");
  const manualIds = c.q("SELECT DISTINCT journal_id FROM gl WHERE upper(adjustment_flag) = 'Y' OR source LIKE '%manual%' OR source LIKE '%adjust%' OR source LIKE '%top%side%' OR description LIKE '%top%side%'");
  const jids = [...new Set([...revs.flatMap((r) => [String(r.journal_id), String(r.reversal_of)]), ...manualIds.map((r) => String(r.journal_id))])];
  const jrows: Row[] = [];
  for (let i = 0; i < jids.length; i += 5000) {
    const chunk = jids.slice(i, i + 5000);
    jrows.push(...c.q(`SELECT ${COLS} FROM gl WHERE journal_id IN (${chunk.map(() => "?").join(",")})`, ...chunk));
  }
  const findings: Finding[] = [];
  const journals = new Map<string, Row[]>();
  for (const r of jrows) {
    if (!c.inScope(r.property_code)) continue;
    const j = String(r.journal_id);
    const list = journals.get(j);
    if (list) list.push(r);
    else journals.set(j, [r]);
  }
  // document ids on the hit journals (service request / work order / vendor invoice numbers on any line of the journal)
  const hitJournals = [...new Set(cand.map((r) => String(r.journal_id)))];
  const refIds = new Map<string, { ids: Set<string>; vendor: string | null; lids: number[] }>();
  for (let i = 0; i < hitJournals.length; i += 5000) {
    const chunk = hitJournals.slice(i, i + 5000);
    for (const r of c.q(`SELECT _lid, journal_id, description, vendor_id FROM gl WHERE journal_id IN (${chunk.map(() => "?").join(",")})`, ...chunk)) {
      const e = refIds.get(String(r.journal_id)) ?? { ids: new Set<string>(), vendor: null, lids: [] };
      for (const m of String(r.description ?? "").matchAll(/\b([A-Z]{2,5}-\d{3,}(?:-\d+)?)\b/g)) e.ids.add(m[1]!);
      e.vendor = e.vendor ?? s(r.vendor_id);
      e.lids.push(Number(r._lid));
      refIds.set(String(r.journal_id), e);
    }
  }
  for (const r of cand) {
    if (!c.inScope(r.property_code)) continue;
    const acct = coa.get(String(r.account));
    const desc = String(r.description ?? "");
    const amt = D(r.debit).subtract(D(r.credit));
    if (amt.compare(ZERO) <= 0 || amt.compare(minAmt) < 0) continue;
    const refs = refIds.get(String(r.journal_id));
    const base = { journal_id: String(r.journal_id), reference_ids: refs?.ids.size ? [...refs.ids].join(" ") : null, vendor_id: refs?.vendor ?? null, period: ym(r.period), account: `${r.account} ${acct?.name ?? ""}`.trim(), account_category: acct?.category ?? null, description: desc, source: s(r.source), entered_by: s(r.entered_by) };
    const lids = [Number(r._lid), ...(refs?.lids ?? []).filter((x) => x !== Number(r._lid)).slice(0, 2)];
    if (isOpex(acct) && capRe.test(desc)) findings.push({ key: `capex_in_opex:${r._lid}`, property_code: String(r.property_code), kind: "capex_in_opex", amount: amt, values: { ...base, matched: capRe.exec(desc)![1]!, amount: money(amt), suggested: "capital asset account" }, lids });
    else if (isCapitalAsset(acct) && opexRe.test(desc) && !negCap.test(desc)) findings.push({ key: `opex_capitalized:${r._lid}`, property_code: String(r.property_code), kind: "opex_capitalized", amount: amt, values: { ...base, matched: opexRe.exec(desc)![1]!, amount: money(amt), suggested: "operating expense account" }, lids });
  }
  // recurring reversals: original journal + its reversal, grouped by property and normalized description
  const reversed = new Map<string, Row[]>();
  for (const ls of journals.values()) {
    const orig = ls.find((x) => x.reversal_of)?.reversal_of;
    if (orig) reversed.set(String(orig), ls);
  }
  const norm = (d: unknown) => String(d ?? "").replace(/^\s*(reverse|reversal|reversing)[:\s-]*(of\s*)?/i, "").replace(/\d{4}-\d{2}(-\d{2})?|\d+/g, "#").trim().toLowerCase();
  const patterns = new Map<string, { prop: string; desc: string; months: string[]; amounts: Decimal[]; lids: number[]; accounts: Set<string>; journals: string[]; cycles: { expense: string[]; liability: boolean; revPeriod: string }[] }>();
  const inPattern = new Set<string>();
  for (const [orig, rev] of reversed) {
    const o = journals.get(orig);
    if (!o) continue;
    const d = norm(o[0]!.description);
    const k = `${o[0]!.property_code}|${d}`;
    const p = patterns.get(k) ?? { prop: String(o[0]!.property_code), desc: String(o[0]!.description ?? "").replace(/\s*\d{4}-\d{2}(-\d{2})?\s*$/, ""), months: [], amounts: [], lids: [], accounts: new Set(), journals: [], cycles: [] };
    // accrual shape: debit an expense, credit a liability (accrued expenses); reversed in a later period
    const expense = [...new Set(o.filter((x) => D(x.debit).compare(ZERO) > 0 && isOpex(coa.get(String(x.account)))).map((x) => String(x.account)))];
    const liability = o.some((x) => D(x.credit).compare(ZERO) > 0 && /liabilit/i.test(coa.get(String(x.account))?.category ?? ""));
    p.cycles.push({ expense, liability, revPeriod: ym(rev[0]!.period) });
    p.months.push(ym(o[0]!.period));
    p.amounts.push(sum(o.map((x) => D(x.debit))));
    p.lids.push(...o.map((x) => Number(x._lid)), ...rev.map((x) => Number(x._lid)));
    for (const x of o) p.accounts.add(String(x.account));
    p.journals.push(orig, String(rev[0]!.journal_id));
    patterns.set(k, p);
  }
  // normal accrual cycles: accrue → reverse → the actual (vendor / AP) invoice posts to the same expense account in the
  // reversal period. Those are routine month-end accounting, not exceptions; only reclasses and reversals with no
  // replacement are flagged.
  const accrualProps = [...new Set([...patterns.values()].filter((p) => p.months.length >= minRev && p.cycles.some((cy) => cy.liability && cy.expense.length)).map((p) => p.prop))];
  const replacement = new Set<string>();
  if (accrualProps.length)
    for (const r of c.q(`SELECT property_code, CAST(account AS TEXT) AS account, period FROM gl WHERE property_code IN (${accrualProps.map(() => "?").join(",")}) AND debit > 0 AND (reversal_of IS NULL OR reversal_of = '') AND upper(COALESCE(adjustment_flag, '')) != 'Y' AND (vendor_id IS NOT NULL OR source LIKE '%AP%' OR source LIKE '%invoice%' OR source LIKE '%payable%') AND source NOT LIKE '%manual%' AND source NOT LIKE '%JE%' GROUP BY 1, 2, 3`, ...accrualProps))
      replacement.add(`${r.property_code}|${r.account}|${ym(r.period)}`);
  let normalAccruals = 0;
  let normalAccrualTotal = ZERO;
  for (const [k, p] of patterns) {
    if (p.months.length < minRev) continue;
    const accrual = p.cycles.every((cy) => cy.liability && cy.expense.length);
    const unreplaced = accrual ? p.cycles.filter((cy) => !cy.expense.some((acct) => replacement.has(`${p.prop}|${acct}|${cy.revPeriod}`))).length : p.cycles.length;
    if (accrual && unreplaced === 0) {
      normalAccruals++;
      normalAccrualTotal = normalAccrualTotal.add(sum(p.amounts));
      for (const j of p.journals) inPattern.add(j);
      continue;
    }
    for (const j of p.journals) inPattern.add(j);
    const total = sum(p.amounts);
    const pnl = [...p.accounts].some((x) => /revenue|income|expense/i.test(coa.get(x)?.category ?? ""));
    const ms = [...p.months].sort();
    findings.push({ key: `reversal:${k}`, property_code: p.prop, kind: "recurring_reversal", amount: total, values: { description: p.desc, accounts: [...p.accounts].map((x) => `${x} ${coa.get(x)?.name ?? ""}`.trim()).join(", "), months: String(p.months.length), first_month: ms[0]!, last_month: ms[ms.length - 1]!, average: money(total.divide(String(p.months.length), { scale: 10 })), total: money(total), affects_income_statement: pnl ? "yes" : "no", pattern: accrual ? "accrual_reversed_without_replacement_invoice" : "reclass_or_reversal", cycles_without_replacement: String(unreplaced) }, lids: p.lids });
  }
  // manual / top-side adjustments at period end (not part of a recurring reversal pattern)
  let manualJournals = 0;
  for (const [j, ls] of journals) {
    const r0 = ls[0]!;
    const manual = ls.some((x) => String(x.adjustment_flag ?? "").toUpperCase() === "Y" || /manual|top[- ]?side|adjust/i.test(String(x.source ?? "")) || /top[- ]?side/i.test(String(x.description ?? "")));
    if (!manual || inPattern.has(j) || ls.some((x) => x.reversal_of)) continue;
    manualJournals++;
    const period = ym(r0.period);
    const day = String(r0.entry_date ?? r0.posting_date ?? "");
    const posted = String(r0.posting_date ?? day);
    const toEnd = daysBetween(day, monthEnd(period));
    const late = posted.slice(0, 10) > monthEnd(period);
    if (!(toEnd >= 0 && toEnd < meDays) && !late) continue;
    const amt = sum(ls.map((x) => D(x.debit)));
    if (amt.compare(minAmt) < 0) continue;
    const topside = ls.some((x) => /top[- ]?side/i.test(String(x.description ?? "")));
    findings.push({ key: `manual:${j}`, property_code: String(r0.property_code), kind: topside ? "topside_adjustment" : "manual_period_end", amount: amt, values: { journal_id: j, period, entry_date: day.slice(0, 10), posting_date: posted.slice(0, 10), posted_after_period_end: late ? "yes" : "no", description: String(r0.description ?? ""), accounts: [...new Set(ls.map((x) => `${x.account} ${coa.get(String(x.account))?.name ?? ""}`.trim()))].join(", "), entered_by: s(r0.entered_by), source: s(r0.source), amount: money(amt) }, lids: ls.map((x) => Number(x._lid)) });
  }
  const tot = (k: string) => money(sum(findings.filter((f) => f.kind === k).map((f) => f.amount)));
  const cnt = (k: string) => String(findings.filter((f) => f.kind === k).length);
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(findings.filter((f) => f.kind === "capex_in_opex" || f.kind === "opex_capitalized").map((f) => f.amount)),
    valueLabel: "Possibly misclassified (capex in opex + opex capitalised)",
    totals: { gl_lines_screened: String(lineCount), capex_in_opex_lines: cnt("capex_in_opex"), capex_in_opex_total: tot("capex_in_opex"), opex_capitalized_lines: cnt("opex_capitalized"), opex_capitalized_total: tot("opex_capitalized"), normal_accrual_patterns_excluded: String(normalAccruals), normal_accrual_total_excluded: money(normalAccrualTotal), recurring_reversal_patterns: cnt("recurring_reversal"), recurring_reversal_total: tot("recurring_reversal"), manual_journals: String(manualJournals), period_end_manual_adjustments: String(Number(cnt("manual_period_end")) + Number(cnt("topside_adjustment"))), topside_adjustments_total: tot("topside_adjustment"), manual_period_end_total: tot("manual_period_end") },
    flags: [],
    period: "full GL history",
  };
}

/* ------------------------------------------------------- unapplied_cash */

function unappliedCash(c: Ctx, a: ForensicArgs): Screen {
  const minAmt = D(String(a.min_amount ?? 0));
  // the unapplied-cash account(s) by name in the chart; receipts held there are tied to the GL by reference
  const coa = chart(c);
  const ua = [...coa.values()].filter((x) => /unapplied/i.test(x.name)).map((x) => x.account);
  const findings: Finding[] = [];
  const glBal = new Map<string, Decimal>();
  let recorded = ZERO;
  let unlinked = ZERO;
  const held = new Set<string>();
  if (ua.length) {
    const lines = c.q(`SELECT _lid, journal_id, posting_date, period, property_code, tenant_id, lease_id, reference, description, debit, credit, reversal_of FROM gl WHERE CAST(account AS TEXT) IN (${ua.map(() => "?").join(",")})`, ...ua).filter((r) => c.inScope(r.property_code));
    // a reversal clears the journal it reverses; otherwise lines net by receipt reference (credit = held, debit = applied out)
    const journalRef = new Map(lines.map((r) => [String(r.journal_id), s(r.reference) ?? String(r.journal_id)]));
    const byRef = new Map<string, Row[]>();
    for (const r of lines) {
      const net = D(r.credit).subtract(D(r.debit));
      glBal.set(String(r.property_code), (glBal.get(String(r.property_code)) ?? ZERO).add(net));
      recorded = recorded.add(net);
      const ref = r.reversal_of ? (journalRef.get(String(r.reversal_of)) ?? String(r.reversal_of)) : (s(r.reference) ?? String(r.journal_id));
      byRef.set(ref, [...(byRef.get(ref) ?? []), r]);
    }
    const refs = [...byRef.keys()];
    const receipts = new Map<string, Row>();
    for (let i = 0; i < refs.length; i += 5000) {
      const chunk = refs.slice(i, i + 5000);
      for (const r of c.q(`SELECT _lid, receipt_id, property_code, tenant_id, lease_id, receipt_date, amount, applied_amount, unapplied_amount, status, method, journal_id FROM receipts WHERE receipt_id IN (${chunk.map(() => "?").join(",")}) OR journal_id IN (${chunk.map(() => "?").join(",")})`, ...chunk, ...chunk)) {
        receipts.set(String(r.receipt_id), r);
        if (r.journal_id) receipts.set(String(r.journal_id), r);
      }
    }
    for (const [ref, ls] of byRef) {
      const open = sum(ls.map((r) => D(r.credit).subtract(D(r.debit))));
      if (open.compare(ZERO) <= 0) continue;
      const rc = receipts.get(ref);
      if (!rc) unlinked = unlinked.add(open);
      if (open.compare(minAmt) < 0) continue;
      ls.sort((x, y) => String(x.posting_date).localeCompare(String(y.posting_date)));
      const first = ls[0]!;
      const prop = String(first.property_code);
      const posted = String(first.posting_date ?? first.period);
      if (rc) held.add(String(rc.receipt_id));
      findings.push({
        key: `held:${ref}`,
        property_code: prop,
        kind: rc ? "receipt_held_unapplied" : "unapplied_without_receipt",
        amount: open,
        values: { receipt_id: rc ? String(rc.receipt_id) : null, reference: ref, lease_id: s(first.lease_id) ?? s(rc?.lease_id), tenant_id: s(first.tenant_id) ?? s(rc?.tenant_id), receipt_date: s(rc?.receipt_date), receipt_amount: rc ? money(D(rc.amount)) : null, receipt_status: s(rc?.status), held_in_gl: money(open), posted, age_days: String(daysBetween(posted, c.access.asOf)), gl_account: ua.join(","), journal_id: String(first.journal_id), description: s(first.description), gl_unapplied_cash_balance_property: money(glBal.get(prop) ?? ZERO) },
        flags: rc ? [] : ["no_matching_receipt"],
        lids: [...ls.slice(0, 4).map((r) => Number(r._lid)), Number(rc?._lid ?? 0)],
      });
    }
    // the property balance after this loop is final; refresh it on each row
    for (const f of findings) f.values.gl_unapplied_cash_balance_property = money(glBal.get(f.property_code) ?? ZERO);
  }
  // tenant credit balances and prepayments: receipts' unapplied portions not held in the unapplied-cash account
  let creditTotal = ZERO;
  let creditLeases = 0;
  let prepayTotal = ZERO;
  if (a.include_credit_balances || a.include_prepayments) {
    const groups = new Map<string, Row[]>();
    for (const r of c.q("SELECT _lid, receipt_id, property_code, tenant_id, lease_id, receipt_date, unapplied_amount, status, method FROM receipts WHERE unapplied_amount > 0")) {
      if (!c.inScope(r.property_code) || held.has(String(r.receipt_id))) continue;
      const prepay = /prepay|advance/i.test(`${r.method ?? ""} ${r.status ?? ""}`);
      if (prepay ? !a.include_prepayments && !a.include_credit_balances : !a.include_credit_balances) continue;
      const k = `${prepay ? "prepayment" : "tenant_credit_balance"}|${r.property_code}|${r.lease_id ?? r.tenant_id}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const [k, g] of groups) {
      const [kind, prop] = k.split("|") as [string, string];
      const total = sum(g.map((r) => D(r.unapplied_amount)));
      if (kind === "prepayment") prepayTotal = prepayTotal.add(total);
      else creditTotal = creditTotal.add(total);
      creditLeases++;
      if (total.compare(minAmt) < 0) continue;
      g.sort((x, y) => String(x.receipt_date).localeCompare(String(y.receipt_date)));
      findings.push({ key: k, property_code: prop, kind, amount: total, values: { lease_id: s(g[0]!.lease_id), tenant_id: s(g[0]!.tenant_id), receipts: String(g.length), unapplied_on_receipts: money(total), first_receipt: String(g[0]!.receipt_date), last_receipt: String(g[g.length - 1]!.receipt_date), methods: [...new Set(g.map((r) => r.method))].join(",") }, flags: ["not_in_unapplied_cash_account"], lids: g.slice(0, 6).map((r) => Number(r._lid)) });
    }
  }
  const heldRows = findings.filter((f) => f.kind === "receipt_held_unapplied" || f.kind === "unapplied_without_receipt");
  const total = sum(heldRows.map((f) => f.amount));
  return {
    findings,
    rank: (f) => (f.kind === "receipt_held_unapplied" || f.kind === "unapplied_without_receipt" ? f.amount.add("1000000000000") : f.amount),
    value: total,
    valueLabel: "Cash held in the unapplied-cash account and still unapplied at as_of",
    totals: { receipts_held_unapplied: String(heldRows.filter((f) => f.kind === "receipt_held_unapplied").length), held_unapplied_total: money(total), gl_unapplied_cash_balance: ua.length ? money(recorded) : "unavailable", held_vs_gl_difference: ua.length ? money(total.subtract(recorded)) : "unavailable", gl_balance_without_receipt: money(unlinked), unapplied_cash_accounts: ua.join(",") || "none", ...(a.include_credit_balances || a.include_prepayments ? { tenant_credit_balance_total: money(creditTotal), prepayment_total: money(prepayTotal), credit_or_prepayment_leases: String(creditLeases) } : {}) },
    flags: ua.length ? [] : ["no_unapplied_cash_account_in_chart"],
    period: `GL through ${c.access.asOf}`,
  };
}

/* -------------------------------------------------------- intercompany */

function intercompany(c: Ctx, a: ForensicArgs): Screen {
  if (!c.has("intercompany")) return { findings: [], rank: (f) => f.amount, value: ZERO, valueLabel: "Intercompany differences", totals: {}, flags: ["unavailable:intercompany (executive only or not exported)"], period: "" };
  const tol = D(String(a.tolerance ?? 0.01));
  const rows = c.q("SELECT * FROM intercompany ORDER BY as_of").filter((r) => c.inScope(r.property_code));
  const pairs = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.entity_id ?? r.property_code}|${r.counterparty_entity_id ?? ""}|${r.account ?? ""}`;
    pairs.set(k, [...(pairs.get(k) ?? []), r]);
  }
  const findings: Finding[] = [];
  const glCache = new Map<string, Map<string, Decimal>>();
  const glBalance = (acct: string, prop: string, through: string): Decimal => {
    let m = glCache.get(acct);
    if (!m) {
      m = new Map();
      for (const r of c.q("SELECT property_code, period, sum(CAST(round(COALESCE(credit,0)*100) AS INTEGER)) - sum(CAST(round(COALESCE(debit,0)*100) AS INTEGER)) AS c FROM gl WHERE CAST(account AS TEXT) = ? GROUP BY 1,2", acct)) m.set(`${r.property_code}|${r.period}`, D(String(r.c)).divide("100", { scale: 2 }));
      glCache.set(acct, m);
    }
    let b = ZERO;
    for (const [k, v] of m) if (k.startsWith(`${prop}|`) && k.slice(prop.length + 1) <= through) b = b.add(v);
    return b;
  };
  for (const [k, g] of pairs) {
    const last = g[g.length - 1]!;
    const diff = (r: Row) => (r.difference !== undefined && r.difference !== null ? D(r.difference) : D(r.payable_per_property_gl).subtract(D(r.receivable_per_counterparty)).negate());
    const d = diff(last);
    let streak = 0;
    for (let i = g.length - 1; i >= 0 && diff(g[i]!).abs().compare(tol) > 0; i--) streak++;
    const everOff = g.filter((r) => diff(r).abs().compare(tol) > 0);
    if (!everOff.length) continue;
    const first = everOff[0]!;
    const maxAbs = everOff.map((r) => diff(r).abs()).reduce((x, y) => (x.compare(y) >= 0 ? x : y));
    const acct = s(last.account);
    const gl = acct ? glBalance(acct, String(last.property_code), ym(last.period ?? last.as_of)) : null;
    findings.push({
      key: k,
      property_code: String(last.property_code),
      kind: d.abs().compare(tol) > 0 ? "not_netting" : "netted_now",
      amount: d.abs(),
      values: { entity: s(last.entity_id), counterparty: s(last.counterparty_entity_id), account: acct, latest_date: String(last.as_of ?? last.period), payable_per_property_gl: money(D(last.payable_per_property_gl)), receivable_per_counterparty: money(D(last.receivable_per_counterparty)), difference: money(d), consecutive_dates_not_netting: String(streak), dates_not_netting: String(everOff.length), first_difference_date: String(first.as_of ?? first.period), max_abs_difference: money(maxAbs), gl_recomputed_balance: gl ? money(gl) : null, gl_vs_reported_payable: gl ? money(gl.subtract(D(last.payable_per_property_gl))) : null },
      lids: [Number(last._lid), Number(first._lid)],
    });
  }
  const open = findings.filter((f) => f.kind === "not_netting");
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(open.map((f) => f.amount)),
    valueLabel: "Absolute intercompany differences not netting at the latest date",
    totals: { entity_pairs: String(pairs.size), pairs_not_netting_now: String(open.length), pairs_with_history_of_differences: String(findings.length), abs_difference_now: money(sum(open.map((f) => f.amount))) },
    flags: [],
    period: `balances through ${c.access.asOf}`,
  };
}

/* ------------------------------------------------------- recovery_pool */

const EXCLUSION_RX: [RegExp, RegExp][] = [
  [/capital/i, /\b(capital|capitaliz|replacement|renovat|structural|roof replac|upgrade|retrofit)/i],
  [/insurance/i, /\b(insurance (claim|proceeds|reimburs)|reimbursed by insurance)/i],
  [/leasing commission/i, /\b(leasing commission|broker(age)? commission)/i],
  [/ground rent/i, /\bground (rent|lease)/i],
  [/debt service/i, /\b(debt service|loan interest|principal payment)/i],
  [/roof/i, /\broof (replacement|replace)/i],
  [/structural/i, /\bstructural/i],
  [/build-?out|tenant improvement/i, /\b(build-?out|tenant improvement)/i],
];
function exclusionMatchers(ex: string[]): { label: string; re: RegExp }[] {
  const out: { label: string; re: RegExp }[] = [];
  for (const e of ex) {
    if (/above \d|in excess of|gross receipts/i.test(e)) continue; // needs revenue context; reported as not screened
    const hit = EXCLUSION_RX.find(([k]) => k.test(e));
    if (hit) out.push({ label: e, re: hit[1] });
  }
  return out;
}

interface RecoveryCalc {
  key: string;
  property_code: string;
  lease_id: string;
  tenant_id: string | null;
  year: number;
  pools: Record<string, { billed: Decimal; recomputed: Decimal; variance: Decimal; drivers: string[]; excluded: Decimal }>;
  billed: Decimal;
  recomputed: Decimal;
  variance: Decimal;
  status: string;
  balance: Decimal;
  waivedAbove: Decimal;
  unbilled: Decimal;
  lids: number[];
  flags: string[];
}

function recoveryCalcs(c: Ctx, a: ForensicArgs): { calcs: RecoveryCalc[]; flags: string[]; years: number[]; notScreened: Set<string> } {
  const tol = D(String(a.tolerance ?? 1));
  const flags: string[] = [];
  if (!c.has("recovery_reconciliations") || !c.has("recovery_pools")) return { calcs: [], flags: ["unavailable: no recovery pool / reconciliation exports"], years: [], notScreened: new Set() };
  const recon = c.q("SELECT * FROM recovery_reconciliations").filter((r) => c.inScope(r.property_code) && (!a.year || Number(r.year) === a.year));
  const poolsRaw = c.q("SELECT * FROM recovery_pools").filter((r) => c.inScope(r.property_code));
  const termsRows = new Map(c.has("recovery_terms") ? c.q("SELECT * FROM recovery_terms").map((r) => [String(r.lease_id), r]) : []);
  const ls = new Map(c.q("SELECT _lid, lease_id, property_code, start_date, end_date, move_out FROM leases").map((r) => [String(r.lease_id), r]));
  const docs = leaseTerms(c, new Set(recon.map((r) => String(r.lease_id))));
  // pools by property|year|pool → accounts
  const pools = new Map<string, Row[]>();
  for (const p of poolsRaw) {
    const k = `${p.property_code}|${p.year}|${String(p.pool).toUpperCase()}`;
    pools.set(k, [...(pools.get(k) ?? []), p]);
  }
  // GL lines on pool accounts (for lease-specific exclusions), by property|year|account
  const poolAccts = [...new Set(poolsRaw.map((p) => String(p.account)))];
  const glLines = new Map<string, Row[]>();
  if (poolAccts.length) {
    for (const r of c.q(`SELECT _lid, property_code, period, CAST(account AS TEXT) AS account, description, debit, credit FROM gl WHERE CAST(account AS TEXT) IN (${poolAccts.map(() => "?").join(",")}) AND reversal_of IS NULL`, ...poolAccts)) {
      const k = `${r.property_code}|${String(r.period).slice(0, 4)}|${r.account}`;
      const l = glLines.get(k);
      if (l) l.push(r);
      else glLines.set(k, [r]);
    }
  }
  const notScreened = new Set<string>();
  const byLeaseYear = new Map<string, RecoveryCalc>();
  const pct = (v: unknown): Decimal | null => {
    const d = toDec(v);
    if (!d) return null;
    return d.compare("1") > 0 ? d.divide("100", { scale: 10 }) : d;
  };
  for (const r of recon) {
    const lease = String(r.lease_id);
    const year = Number(r.year);
    const pool = String(r.pool).toUpperCase();
    const prop = String(r.property_code);
    const tr = termsRows.get(lease);
    const doc = docs.get(lease)?.recovery;
    const drivers: string[] = [];
    // terms: executed lease first, then the recovery-terms export
    const method = String(doc?.method ?? tr?.method ?? r.method ?? "");
    const share = doc?.share ?? toDec(tr?.pro_rata_share) ?? D(r.pro_rata_share);
    if (doc?.share && tr && toDec(tr.pro_rata_share) && doc.share.subtract(D(tr.pro_rata_share)).abs().compare("0.000001") > 0) drivers.push("terms_export_share_differs_from_lease");
    if (D(r.pro_rata_share).subtract(share).abs().compare("0.000001") > 0) drivers.push(`share_billed_${D(r.pro_rata_share).toString()}_vs_lease_${share.round(6, "half-up").toString()}`);
    const grossUpPct = doc && doc.grossUpPct !== undefined ? doc.grossUpPct : pct(tr?.gross_up_pct);
    const adminPct = doc && doc.adminPct !== undefined ? doc.adminPct ?? ZERO : pct(tr?.admin_fee_pct) ?? ZERO;
    const cap = doc && doc.cap !== undefined ? doc.cap : tr?.cam_cap_pct ? { pct: pct(tr.cam_cap_pct)!, type: String(tr.cam_cap_type ?? ""), baseYear: tr.cam_cap_base_year ? Number(tr.cam_cap_base_year) : null } : null;
    const capBaseAmount = toDec(tr?.cam_cap_base_amount);
    const exclusions = exclusionMatchers(doc?.exclusions ?? String(tr?.exclusions ?? "").split(";").map((x) => x.trim()).filter(Boolean));
    for (const e of doc?.exclusions ?? String(tr?.exclusions ?? "").split(";")) if (/above \d|in excess of|gross receipts/i.test(e)) notScreened.add(e.trim());
    // months occupied in the year
    const l = ls.get(lease);
    let months = Number(r.months_occupied ?? 12);
    if (l) {
      const end = [s(l.end_date), s(l.move_out)].filter((x): x is string => !!x).map(ym).sort()[0] ?? `${year}-12`;
      const from = [ym(l.start_date), `${year}-01`].sort().pop()!;
      const to = [end, `${year}-12`].sort()[0]!;
      const m = from <= to ? monthRange(from, to).length : 0;
      if (m !== months) drivers.push(`months_billed_${months}_vs_lease_${m}`);
      months = m;
    }
    const accts = pools.get(`${prop}|${year}|${pool}`) ?? [];
    let eligible = ZERO;
    let grossUp = ZERO;
    let excluded = ZERO;
    const exLids: number[] = [];
    for (const p of accts) {
      eligible = eligible.add(D(p.actual_amount)).subtract(D(p.excluded_amount));
      for (const g of glLines.get(`${prop}|${year}|${p.account}`) ?? []) {
        const desc = String(g.description ?? "");
        if (exclusions.some((e) => e.re.test(desc))) {
          const amt = D(g.debit).subtract(D(g.credit));
          excluded = excluded.add(amt);
          exLids.push(Number(g._lid));
        }
      }
      if (grossUpPct && grossUpPct.compare(ZERO) > 0) {
        const gu = D(p.gross_up_amount);
        const occ = D(p.occupancy_avg);
        const actual = D(p.actual_amount);
        if (gu.compare(ZERO) > 0 && occ.compare(ZERO) > 0) {
          // the export grossed up at its own occupancy target; reuse it when that target is the lease's, else recompute
          const implied = occ.multiply(actual.add(gu)).divide(actual, { scale: 10 }).round(2, "half-up");
          grossUp = grossUp.add(implied.equals(grossUpPct.round(2, "half-up")) ? gu : grossUpPct.compare(occ) > 0 ? cents(actual.multiply(grossUpPct.divide(occ, { scale: 12 }).subtract("1"))) : ZERO);
        }
      }
    }
    if (excluded.compare(ZERO) > 0) drivers.push(`lease_exclusions_${money(excluded)}`);
    if (!grossUpPct && D(r.gross_up_amount).compare(ZERO) > 0) drivers.push("gross_up_billed_but_lease_has_none");
    const poolTotal = eligible.subtract(excluded).add(grossUp);
    if (accts.length && D(r.pool_eligible).add(D(r.gross_up_amount)).subtract(poolTotal).abs().compare(tol) > 0) drivers.push(`pool_billed_${money(D(r.pool_eligible).add(D(r.gross_up_amount)))}_vs_recomputed_${money(poolTotal)}`);
    let recomputed: Decimal;
    const isBaseYear = /base year/i.test(method) || (method === "" && toDec(r.base_year_amount)?.compare(ZERO) === 1);
    if (/gross/i.test(method) || (/fixed/i.test(method) && pool === "CAM")) recomputed = ZERO;
    else {
      let basis = poolTotal.compare(ZERO) < 0 ? ZERO : poolTotal;
      if (poolTotal.compare(ZERO) < 0) drivers.push(`negative_pool_${money(poolTotal)}_floored_at_0`);
      if (isBaseYear) {
        const by = doc?.baseYear ?? (tr?.base_year ? Number(tr.base_year) : r.base_year ? Number(r.base_year) : null);
        let baseAmt = toDec(tr?.[`base_year_${pool.toLowerCase()}`]) ?? D(r.base_year_amount);
        const byPools = by ? pools.get(`${prop}|${by}|${pool}`) : undefined;
        if (byPools?.length && byPools.every((p) => /full/i.test(String(p.scope ?? "full")))) {
          const actualBase = sum(byPools.map((p) => D(p.eligible_amount ?? p.actual_amount).add(grossUpPct ? D(p.gross_up_amount) : ZERO)));
          if (actualBase.subtract(baseAmt).abs().compare(tol) > 0) drivers.push(`base_year_amount_${money(baseAmt)}_vs_${by}_actuals_${money(actualBase)}`);
          if (a.base_year_source === "actuals") baseAmt = actualBase;
        }
        if (D(r.base_year_amount).subtract(baseAmt).abs().compare(tol) > 0) drivers.push(`base_amount_billed_${money(D(r.base_year_amount))}_vs_${money(baseAmt)}`);
        basis = poolTotal.subtract(baseAmt);
        if (basis.compare(ZERO) < 0) basis = ZERO;
      }
      let share12 = cents(basis.multiply(share).multiply(String(months)).divide("12", { scale: 12 }));
      if (pool === "CAM" && cap && capBaseAmount && cap.baseYear) {
        const n = year - cap.baseYear;
        let f = toDec("1")!;
        for (let i = 0; i < n; i++) f = f.multiply(toDec("1")!.add(cap.pct));
        const capAmt = cents(capBaseAmount.multiply(f).multiply(share).multiply(String(months)).divide("12", { scale: 12 }));
        if (n >= 0 && share12.compare(capAmt) > 0) {
          share12 = capAmt;
          if (toDec(r.cap_amount) === null) drivers.push("cap_not_applied");
        }
        if (toDec(r.cap_amount) && D(r.cap_amount).subtract(capAmt).abs().compare(tol) > 0) drivers.push(`cap_billed_${money(D(r.cap_amount))}_vs_${money(capAmt)}`);
      }
      const admin = pool === "CAM" ? cents(share12.multiply(adminPct)) : ZERO;
      if (D(r.admin_fee).subtract(admin).abs().compare(tol) > 0) drivers.push(`admin_fee_billed_${money(D(r.admin_fee))}_vs_${money(admin)}`);
      recomputed = share12.add(admin);
    }
    const billed = D(r.tenant_share_due);
    const variance = billed.subtract(recomputed);
    const k = `${lease}|${year}`;
    const e = byLeaseYear.get(k) ?? { key: k, property_code: prop, lease_id: lease, tenant_id: s(r.tenant_id), year, pools: {}, billed: ZERO, recomputed: ZERO, variance: ZERO, status: String(r.status ?? ""), balance: ZERO, waivedAbove: ZERO, unbilled: ZERO, lids: [], flags: [] };
    e.pools[pool] = { billed, recomputed, variance, drivers, excluded };
    e.billed = e.billed.add(billed);
    e.recomputed = e.recomputed.add(recomputed);
    e.variance = e.variance.add(variance);
    const bal = D(r.balance_due);
    e.balance = e.balance.add(bal);
    const status = String(r.status ?? "");
    const thr = /below \$?([\d,]+(?:\.\d+)?)/i.exec(status);
    if (/waiv/i.test(status) && thr && bal.abs().compare(num(thr[1]!) ?? ZERO) >= 0) e.waivedAbove = e.waivedAbove.add(bal);
    if (/unbilled|not billed/i.test(status) && bal.compare(ZERO) > 0) e.unbilled = e.unbilled.add(bal);
    e.lids.push(Number(r._lid), ...exLids.slice(0, 3));
    if (tr?._lid) e.lids.push(Number(tr._lid));
    for (const lid of Object.values(doc?.lids ?? {})) e.lids.push(lid);
    byLeaseYear.set(k, e);
  }
  const years = [...new Set(recon.map((r) => Number(r.year)))].sort();
  const open = [...new Set(poolsRaw.map((p) => Number(p.year)))].filter((y) => !years.includes(y));
  if (open.length && !a.year) flags.push(`pool_years_without_reconciliation:${open.join(",")} (not compared)`);
  return { calcs: [...byLeaseYear.values()], flags, years, notScreened };
}

function recoveryPool(c: Ctx, a: ForensicArgs): Screen {
  const tol = D(String(a.tolerance ?? 1));
  const { calcs, flags, years, notScreened } = recoveryCalcs(c, a);
  const findings: Finding[] = [];
  for (const e of calcs) {
    const off = e.variance.abs().compare(tol) > 0;
    if (!off && e.waivedAbove.isZero() && e.unbilled.isZero()) continue;
    const kind = off ? (e.variance.compare(ZERO) > 0 ? "overbilled" : "underbilled") : !e.waivedAbove.isZero() ? "waived_above_threshold" : "unbilled_balance";
    const poolVals: Record<string, string | null> = {};
    for (const [p, v] of Object.entries(e.pools)) {
      poolVals[`${p.toLowerCase()}_billed`] = money(v.billed);
      poolVals[`${p.toLowerCase()}_recomputed`] = money(v.recomputed);
      poolVals[`${p.toLowerCase()}_variance`] = money(v.variance);
    }
    const drivers = [...new Set(Object.entries(e.pools).flatMap(([p, v]) => (v.variance.abs().compare(tol) > 0 || v.drivers.some((d) => /exclusion/.test(d)) ? v.drivers.map((d) => `${p}:${d}`) : [])))];
    findings.push({
      key: e.key,
      property_code: e.property_code,
      kind,
      amount: off ? e.variance : !e.waivedAbove.isZero() ? e.waivedAbove : e.unbilled,
      values: { lease_id: e.lease_id, tenant_id: e.tenant_id, year: String(e.year), billed_share_due: money(e.billed), recomputed_share_due: money(e.recomputed), over_under_billed: money(e.variance), ...poolVals, reconciliation_status: e.status, balance_due: money(e.balance), waived_above_threshold: e.waivedAbove.isZero() ? null : money(e.waivedAbove), unbilled_balance: e.unbilled.isZero() ? null : money(e.unbilled), drivers: drivers.join("; ") || null },
      lids: e.lids,
    });
  }
  const over = findings.filter((f) => f.kind === "overbilled");
  const under = findings.filter((f) => f.kind === "underbilled");
  if (notScreened.size) flags.push(`exclusions_not_screened (need revenue context): ${[...notScreened].join("; ")}`);
  return {
    findings,
    rank: (f) => f.amount.abs(),
    value: sum(findings.filter((f) => f.kind === "overbilled" || f.kind === "underbilled").map((f) => f.amount.abs())),
    valueLabel: "Absolute recovery billing variance (reconciliation vs recomputed)",
    totals: { lease_years_reconciled: String(calcs.length), years: years.join(","), overbilled_leases: String(over.length), overbilled_total: money(sum(over.map((f) => f.amount))), underbilled_leases: String(under.length), underbilled_total: money(sum(under.map((f) => f.amount)).negate()), billed_total: money(sum(calcs.map((x) => x.billed))), recomputed_total: money(sum(calcs.map((x) => x.recomputed))), waived_above_threshold_total: money(sum(calcs.map((x) => x.waivedAbove))), unbilled_balance_total: money(sum(calcs.map((x) => x.unbilled))) },
    flags,
    period: years.length ? `reconciliation years ${years.join(", ")}` : "",
  };
}

/* --------------------------------------------------------------- runner */

function projectStatus(c: Ctx, a: ForensicArgs): Screen {
  const tol = Number(a.budget_tolerance_pct ?? 0) / 100;
  const lateDays = a.late_days ?? 0;
  const advOverride = a.advance_rate === undefined ? null : D(String(a.advance_rate > 1 ? a.advance_rate / 100 : a.advance_rate));
  type Job = { id: string; prop: string; name: string | null; status: string; approved: Decimal | null; revised: Decimal; committedLines: Decimal; invoicedLines: Decimal; planned: string | null; forecast: string | null; pct: number | null; loan: string | null; lids: number[] };
  const jobs = new Map<string, Job>();
  const maxDate = (x: string | null, y: unknown) => { const v = s(y)?.slice(0, 10) ?? null; return !v ? x : !x || v > x ? v : x; };
  if (c.has("job_cost"))
    for (const r of c.q("SELECT _lid, job_id, property_code, job_name, status, revised_budget, approved_budget, committed, invoiced_to_date, planned_completion, forecast_completion, pct_complete, loan_id FROM job_cost")) {
      if (!c.inScope(r.property_code)) continue;
      const id = String(r.job_id);
      const j = jobs.get(id) ?? { id, prop: String(r.property_code), name: s(r.job_name), status: String(r.status ?? ""), approved: null, revised: ZERO, committedLines: ZERO, invoicedLines: ZERO, planned: null, forecast: null, pct: null, loan: null, lids: [] };
      j.revised = j.revised.add(D(r.revised_budget));
      j.committedLines = j.committedLines.add(D(r.committed));
      j.invoicedLines = j.invoicedLines.add(D(r.invoiced_to_date));
      const ab = toDec(r.approved_budget);
      if (ab && (!j.approved || ab.compare(j.approved) > 0)) j.approved = ab;
      j.planned = maxDate(j.planned, r.planned_completion);
      j.forecast = maxDate(j.forecast, r.forecast_completion);
      if (r.pct_complete !== null && r.pct_complete !== undefined) j.pct = Math.max(j.pct ?? 0, Number(r.pct_complete) > 1 ? Number(r.pct_complete) / 100 : Number(r.pct_complete));
      j.loan = j.loan ?? s(r.loan_id);
      if (j.lids.length < 3) j.lids.push(Number(r._lid));
      jobs.set(id, j);
    }
  const tracker = new Map<string, Row>();
  if (c.has("capex_tracker"))
    for (const r of c.q("SELECT _lid, job_id, project, property_code, status, approved_budget, revised_budget, committed, invoiced_to_date, pct_complete, planned_completion, forecast_completion FROM capex_tracker WHERE job_id IS NOT NULL")) {
      if (!c.inScope(r.property_code)) continue;
      tracker.set(String(r.job_id), r);
      if (!jobs.has(String(r.job_id))) jobs.set(String(r.job_id), { id: String(r.job_id), prop: String(r.property_code), name: s(r.project), status: String(r.status ?? ""), approved: toDec(r.approved_budget), revised: D(r.revised_budget), committedLines: D(r.committed), invoicedLines: D(r.invoiced_to_date), planned: s(r.planned_completion)?.slice(0, 10) ?? null, forecast: s(r.forecast_completion)?.slice(0, 10) ?? null, pct: r.pct_complete === null ? null : Number(r.pct_complete) / 100, loan: null, lids: [] });
    }
  const agg = (view: string, col: string) => {
    const m = new Map<string, { amt: Decimal; lid: number }>();
    if (c.has(view)) for (const r of c.q(`SELECT job_id, sum(CAST(round(${col} * 100) AS INTEGER)) AS c, max(_lid) AS lid FROM ${view} GROUP BY job_id`)) m.set(String(r.job_id), { amt: D(String(r.c ?? 0)).divide("100", { scale: 2 }), lid: Number(r.lid) });
    return m;
  };
  const commits = agg("job_commitments", "amount");
  const invoices = agg("job_invoices", "amount");
  const draws = new Map<string, { loan: string; funded: Decimal; commitment: Decimal; eligible: Decimal; lid: number }>();
  if (c.has("draws"))
    for (const r of c.q("SELECT job_id, loan_id, sum(CAST(round(COALESCE(funded, 0) * 100) AS INTEGER)) AS f, max(loan_commitment) AS lc, max(eligible_costs_to_date) AS e, max(_lid) AS lid FROM draws GROUP BY job_id, loan_id"))
      draws.set(String(r.job_id), { loan: String(r.loan_id), funded: D(String(r.f ?? 0)).divide("100", { scale: 2 }), commitment: D(r.lc), eligible: D(r.e), lid: Number(r.lid) });
  const findings: Finding[] = [];
  const asOf = c.access.asOf;
  const counts = { jobs: 0, open: 0 };
  for (const j of jobs.values()) {
    counts.jobs++;
    const complete = /complete|closed/i.test(j.status);
    const onHold = /hold|suspend|paused/i.test(j.status);
    if (!complete) counts.open++;
    const tr = tracker.get(j.id);
    const approved = j.approved ?? toDec(tr?.approved_budget) ?? j.revised;
    const committed = commits.get(j.id)?.amt ?? j.committedLines;
    const cost = invoices.get(j.id)?.amt ?? j.invoicedLines;
    const eac = [j.revised, committed, cost].reduce((x, y) => (y.compare(x) > 0 ? y : x));
    const remaining = complete ? ZERO : eac.subtract(cost).compare(ZERO) > 0 ? eac.subtract(cost) : ZERO;
    const lids = [...j.lids, Number(tr?._lid ?? 0), commits.get(j.id)?.lid ?? 0, invoices.get(j.id)?.lid ?? 0].filter((x) => x > 0);
    const statusConflict = tr && String(tr.status ?? "").toLowerCase() !== j.status.toLowerCase() ? `tracker_status:${tr.status} vs job_cost:${j.status}` : null;
    const base = { job_id: j.id, project: j.name, status: j.status, tracker_status: s(tr?.status), approved_budget: money(approved), revised_budget: money(j.revised), committed: money(committed), cost_to_date: money(cost), eac: money(eac), remaining_cost: money(remaining), pct_complete: j.pct === null ? null : (j.pct * 100).toFixed(0), scheduled_completion: j.planned, forecast_completion: j.forecast };
    const flags = statusConflict ? [statusConflict] : [];
    const over = eac.subtract(approved);
    if (approved.compare(ZERO) > 0 && over.compare(approved.multiply(String(tol))) > 0)
      findings.push({ key: `over_budget:${j.id}`, property_code: j.prop, kind: "over_budget", amount: over, values: { ...base, over_budget: money(over), over_budget_pct: over.multiply("100").divide(approved, { scale: 2 }).toFixed(2, "half-up") }, flags, lids });
    // late: forecast (either source) beyond schedule, or an unfinished job already past its scheduled date
    const forecast = [j.forecast, s(tr?.forecast_completion)?.slice(0, 10) ?? null, !complete && j.planned && j.planned < asOf ? asOf : null].filter((x): x is string => !!x).sort().pop() ?? null;
    if (j.planned && forecast && !complete) {
      const delay = daysBetween(j.planned, forecast);
      if (delay > lateDays) findings.push({ key: `late:${j.id}`, property_code: j.prop, kind: "late", amount: remaining, values: { ...base, forecast_completion: forecast, days_late: String(delay), past_scheduled_at_as_of: j.planned < asOf ? "yes" : "no" }, flags, lids });
    }
    if (onHold) {
      const unspent = committed.subtract(cost);
      if (unspent.compare(ZERO) > 0) findings.push({ key: `on_hold:${j.id}`, property_code: j.prop, kind: "on_hold_unspent_commitments", amount: unspent, values: { ...base, unspent_commitments: money(unspent) }, flags, lids });
    }
    const d = draws.get(j.id);
    if (d && !complete) {
      const undrawn = d.commitment.subtract(d.funded);
      const adv = advOverride ?? (d.eligible.compare(ZERO) > 0 ? d.funded.divide(d.eligible, { scale: 6 }) : ZERO);
      const loanShare = remaining.multiply(adv).round(2, "half-up");
      const short = loanShare.subtract(undrawn);
      const equity = remaining.subtract(loanShare.compare(undrawn) < 0 ? loanShare : undrawn);
      if (short.compare(ZERO) > 0) findings.push({ key: `funding:${j.id}`, property_code: j.prop, kind: "funding_shortfall", amount: short, values: { ...base, loan_id: d.loan, loan_commitment: money(d.commitment), funded_to_date: money(d.funded), undrawn_loan: money(undrawn), advance_rate: adv.toFixed(4, "half-up"), advance_rate_source: advOverride ? "parameter" : "observed funded ÷ eligible cost", loan_share_of_remaining: money(loanShare), loan_funding_shortfall: money(short), equity_required_to_complete: money(equity) }, flags, lids: [...lids, d.lid] });
    }
  }
  const by = (k: string) => findings.filter((f) => f.kind === k);
  const tot = (k: string) => money(sum(by(k).map((f) => f.amount)));
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(findings.filter((f) => f.kind !== "late").map((f) => f.amount)),
    valueLabel: "Over budget + unspent commitments on hold + loan funding shortfall (late projects counted, not summed)",
    totals: { projects: String(counts.jobs), open_projects: String(counts.open), over_budget: String(by("over_budget").length), over_budget_total: tot("over_budget"), late: String(by("late").length), late_remaining_cost: tot("late"), on_hold_unspent: String(by("on_hold_unspent_commitments").length), on_hold_unspent_total: tot("on_hold_unspent_commitments"), funding_shortfall: String(by("funding_shortfall").length), funding_shortfall_total: tot("funding_shortfall"), tracker_status_conflicts: String([...jobs.values()].filter((j) => tracker.has(j.id) && String(tracker.get(j.id)!.status ?? "").toLowerCase() !== j.status.toLowerCase()).length) },
    flags: c.has("job_cost") ? [] : ["job_cost_unavailable: tracker only"],
    period: `as of ${asOf}`,
  };
}

function writeOffs(c: Ctx, a: ForensicArgs): Screen {
  const minAmt = D(String(a.min_amount ?? 0));
  const coa = chart(c);
  const badAccts = [...coa.values()].filter((x) => /bad debt|doubtful|uncollect/i.test(`${x.name} ${x.group}`) && /expense/i.test(x.category)).map((x) => x.account);
  const wos = c.has("write_offs") ? c.q("SELECT _lid, write_off_id, write_off_date, period, property_code, tenant_id, lease_id, reason, amount, journal_id, account, approved_by FROM write_offs").filter((r) => c.inScope(r.property_code)) : [];
  const gl = badAccts.length ? c.q(`SELECT _lid, journal_id, period, posting_date, property_code, tenant_id, lease_id, description, debit, credit, source FROM gl WHERE CAST(account AS TEXT) IN (${badAccts.map(() => "?").join(",")})`, ...badAccts).filter((r) => c.inScope(r.property_code)) : [];
  const glByJournal = new Map<string, Row[]>();
  for (const r of gl) glByJournal.set(String(r.journal_id), [...(glByJournal.get(String(r.journal_id)) ?? []), r]);
  const leaseRows = new Map(c.q("SELECT _lid, lease_id, status, move_out, end_date, security_deposit FROM leases").map((r) => [String(r.lease_id), r]));
  const watch = new Map<string, Row>();
  if (c.has("watchlist")) for (const r of c.q("SELECT _lid, tenant_id, property_code, status, created_at FROM watchlist")) watch.set(`${r.property_code}|${r.tenant_id}`, r);
  const agingBefore = (prop: string, tenant: string, date: string) =>
    c.has("aging") ? c.q("SELECT _lid, report_date, b91_plus, total FROM aging WHERE property_code = ? AND tenant_id = ? AND report_date < ? ORDER BY report_date DESC LIMIT 1", prop, tenant, date)[0] : undefined;
  const agingAfter = (prop: string, tenant: string, date: string) =>
    c.has("aging") ? c.q("SELECT _lid, report_date, total FROM aging WHERE property_code = ? AND tenant_id = ? AND report_date >= ? ORDER BY report_date LIMIT 1", prop, tenant, date)[0] : undefined;
  const findings: Finding[] = [];
  const seenJournals = new Set<string>();
  const entry = (kind: string, prop: string, tenant: string | null, lease: string | null, date: string, amt: Decimal, extra: Record<string, string | null>, lids: number[], flags: string[]) => {
    const l = lease ? leaseRows.get(lease) : undefined;
    const prior = tenant ? agingBefore(prop, tenant, date) : undefined;
    const after = tenant ? agingAfter(prop, tenant, date) : undefined;
    const w = tenant ? watch.get(`${prop}|${tenant}`) : undefined;
    const moveOut = isoDate(l?.move_out);
    const defaulted = /terminat|default|evict/i.test(String(l?.status ?? "")) || (!!moveOut && moveOut <= date) || /default/i.test(String(w?.status ?? ""));
    const k = defaulted && kind === "write_off" ? "write_off_after_default" : kind;
    const deposit = D(l?.security_deposit);
    findings.push({
      key: `${kind}:${extra.write_off_id ?? extra.journal_id}`,
      property_code: prop,
      kind: k,
      amount: amt,
      values: { ...extra, lease_id: lease, tenant_id: tenant, date, amount: money(amt), prior_ar_date: s(prior?.report_date)?.slice(0, 10) ?? null, prior_ar_total: prior ? money(D(prior.total)) : null, prior_ar_91_plus: prior ? money(D(prior.b91_plus)) : null, residual_ar_after: after ? money(D(after.total)) : null, residual_ar_date: s(after?.report_date)?.slice(0, 10) ?? null, write_off_vs_prior_ar: prior ? money(amt.subtract(D(prior.total))) : null, lease_status: s(l?.status), move_out: moveOut, days_after_move_out: moveOut ? String(daysBetween(moveOut, date)) : null, security_deposit: l ? money(deposit) : null, watchlist_status: s(w?.status), after_default: defaulted ? "yes" : "no" },
      flags: [...flags, ...(defaulted ? ["after_default"] : []), ...(deposit.compare(ZERO) > 0 && defaulted ? ["security_deposit_held"] : [])],
      lids: [...lids, Number(prior?._lid ?? 0), Number(l?._lid ?? 0), Number(w?._lid ?? 0)].filter((x) => x > 0),
    });
  };
  for (const w of wos) {
    const amt = D(w.amount);
    if (amt.compare(minAmt) < 0) continue;
    const j = s(w.journal_id);
    const posted = j ? glByJournal.get(j) : undefined;
    if (j) seenJournals.add(j);
    entry("write_off", String(w.property_code), s(w.tenant_id), s(w.lease_id), isoDate(w.write_off_date) ?? `${ym(w.period)}-01`, amt, { write_off_id: String(w.write_off_id), journal_id: j, reason: s(w.reason), approved_by: s(w.approved_by), gl_bad_debt_posted: posted ? money(sum(posted.map((x) => D(x.debit).subtract(D(x.credit))))) : "0.00" }, [Number(w._lid), ...(posted ?? []).map((x) => Number(x._lid))], posted ? [] : ["no_gl_bad_debt_posting"]);
  }
  for (const [j, ls] of glByJournal) {
    if (seenJournals.has(j)) continue;
    const amt = sum(ls.map((x) => D(x.debit).subtract(D(x.credit))));
    if (amt.compare(ZERO) <= 0 || amt.compare(minAmt) < 0) continue;
    const r0 = ls[0]!;
    entry("bad_debt_without_write_off_record", String(r0.property_code), s(r0.tenant_id), s(r0.lease_id), isoDate(r0.posting_date) ?? `${ym(r0.period)}-28`, amt, { journal_id: j, reason: s(r0.description), source: s(r0.source) }, ls.map((x) => Number(x._lid)), []);
  }
  const total = sum(findings.map((f) => f.amount));
  const cnt = (k: string) => findings.filter((f) => f.kind === k);
  return {
    findings,
    rank: (f) => f.amount,
    value: total,
    valueLabel: "Write-offs and bad-debt postings",
    totals: { write_offs: String(wos.length), write_off_total: money(sum(findings.filter((f) => f.kind !== "bad_debt_without_write_off_record").map((f) => f.amount))), after_default: String(cnt("write_off_after_default").length), after_default_total: money(sum(cnt("write_off_after_default").map((f) => f.amount))), bad_debt_without_write_off_record: String(cnt("bad_debt_without_write_off_record").length), write_offs_without_gl_posting: String(findings.filter((f) => f.flags?.includes("no_gl_bad_debt_posting")).length), bad_debt_accounts: badAccts.join(",") || "none" },
    flags: [...(c.has("write_offs") ? [] : ["no_write_off_register"]), ...(badAccts.length ? [] : ["no_bad_debt_account_in_chart"])],
    period: `through ${c.access.asOf}`,
  };
}

const ENTITY_SUFFIX = /\b(l\s*l\s*c|l\s*l\s*p|l\s*p|inc(orporated)?|corp(oration)?|co(mpany)?|ltd|limited|p\s*c|p\s*l\s*l\s*c|p\s*a|n\s*a|plc|the)\b/g;
export const normalizeName = (n: unknown) =>
  String(n ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[.,'’"()]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(ENTITY_SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim();

function duplicateTenants(c: Ctx, _a: ForensicArgs): Screen {
  const tenants = c.has("tenants") ? c.q("SELECT _lid, tenant_id, legal_name, dba, tax_id FROM tenants") : [];
  // union-find over shared tax id and normalized legal name
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const byKey = new Map<string, string>();
  const reason = new Map<string, Set<string>>();
  for (const t of tenants) parent.set(String(t.tenant_id), String(t.tenant_id));
  for (const t of tenants) {
    const id = String(t.tenant_id);
    const tax = String(t.tax_id ?? "").replace(/[^0-9]/g, "");
    const name = normalizeName(t.legal_name);
    for (const [k, why] of [[tax.length >= 6 ? `tax:${tax}` : "", "same_tax_id"], [name.length >= 4 ? `name:${name}` : "", "same_legal_name"]] as const) {
      if (!k) continue;
      const other = byKey.get(k);
      if (other) {
        union(id, other);
        reason.set(k, (reason.get(k) ?? new Set()).add(why));
      } else byKey.set(k, id);
    }
  }
  const groups = new Map<string, Row[]>();
  for (const t of tenants) {
    const r = find(String(t.tenant_id));
    groups.set(r, [...(groups.get(r) ?? []), t]);
  }
  const multi = [...groups.values()].filter((g) => g.length > 1);
  const ids = new Set(multi.flat().map((t) => String(t.tenant_id)));
  // in-place rent (latest rent-roll month, non-vacant) and latest AR, per tenant
  const rent = new Map<string, { base: Decimal; rec: Decimal; leases: Set<string>; props: Set<string>; lids: number[] }>();
  if (ids.size && c.has("rent_roll")) {
    const top = String(c.q("SELECT max(month) AS m FROM rent_roll")[0]?.m ?? "");
    for (const r of c.q(`SELECT _lid, tenant_id, lease_id, property_code, status, monthly_base_rent, monthly_recoveries FROM rent_roll WHERE month = ? AND tenant_id IN (${[...ids].map(() => "?").join(",")})`, top, ...ids)) {
      if (!c.inScope(r.property_code) || /vacant/i.test(String(r.status ?? ""))) continue;
      const e = rent.get(String(r.tenant_id)) ?? { base: ZERO, rec: ZERO, leases: new Set(), props: new Set(), lids: [] };
      e.base = e.base.add(D(r.monthly_base_rent));
      e.rec = e.rec.add(D(r.monthly_recoveries));
      e.leases.add(String(r.lease_id));
      e.props.add(String(r.property_code));
      e.lids.push(Number(r._lid));
      rent.set(String(r.tenant_id), e);
    }
  }
  const ar = new Map<string, { owed: Decimal; credit: Decimal; lids: number[] }>();
  if (ids.size && c.has("aging")) {
    const date = String(c.q("SELECT max(report_date) AS d FROM aging")[0]?.d ?? "");
    for (const r of c.q(`SELECT _lid, tenant_id, property_code, b0_30, b31_60, b61_90, b91_plus FROM aging WHERE report_date = ? AND tenant_id IN (${[...ids].map(() => "?").join(",")})`, date, ...ids)) {
      if (!c.inScope(r.property_code)) continue;
      const e = ar.get(String(r.tenant_id)) ?? { owed: ZERO, credit: ZERO, lids: [] };
      for (const b of [r.b0_30, r.b31_60, r.b61_90, r.b91_plus]) {
        const v = D(b);
        if (v.compare(ZERO) > 0) e.owed = e.owed.add(v);
        else e.credit = e.credit.add(v);
      }
      e.lids.push(Number(r._lid));
      ar.set(String(r.tenant_id), e);
    }
  }
  const findings: Finding[] = [];
  for (const g of multi) {
    const tids = g.map((t) => String(t.tenant_id)).sort();
    const rs = tids.map((id) => rent.get(id));
    const as = tids.map((id) => ar.get(id));
    if (c.props && !rs.some(Boolean) && !as.some(Boolean)) continue; // nothing in scope
    const base = sum(rs.map((x) => x?.base ?? ZERO));
    const rec = sum(rs.map((x) => x?.rec ?? ZERO));
    const owed = sum(as.map((x) => x?.owed ?? ZERO));
    const credit = sum(as.map((x) => x?.credit ?? ZERO));
    const taxes = new Set(g.map((t) => String(t.tax_id ?? "").replace(/[^0-9]/g, "")).filter((x) => x.length >= 6));
    const names = new Set(g.map((t) => normalizeName(t.legal_name)));
    const why = [...(taxes.size === 1 ? ["same_tax_id"] : []), ...(names.size === 1 ? ["same_legal_name"] : []), ...(taxes.size > 1 ? ["different_tax_ids"] : [])];
    const props = [...new Set(rs.flatMap((x) => [...(x?.props ?? [])]))].sort();
    findings.push({
      key: `dup_tenant:${tids.join("+")}`,
      property_code: props[0] ?? "portfolio",
      kind: taxes.size === 1 ? "same_tax_id" : "near_identical_name",
      amount: base.add(rec),
      values: { tenant_ids: tids.join(" "), tenant_id: tids[0]!, legal_names: g.map((t) => `${t.tenant_id}: ${t.legal_name}`).join("; "), tax_ids: [...new Set(g.map((t) => s(t.tax_id)).filter(Boolean))].join(" ") || null, matched_on: why.join(" "), leases: [...new Set(rs.flatMap((x) => [...(x?.leases ?? [])]))].sort().join(" ") || null, properties: props.join(" ") || null, per_tenant_monthly_base_rent: tids.map((id, i) => `${id}:${money(rs[i]?.base ?? ZERO)}`).join(" "), combined_monthly_base_rent: money(base), combined_monthly_recoveries: money(rec), combined_monthly_rent: money(base.add(rec)), combined_annual_base_rent: money(base.multiply("12")), combined_ar_owed: money(owed), combined_ar_credits: money(credit) },
      flags: why,
      lids: [...g.map((t) => Number(t._lid)), ...rs.flatMap((x) => x?.lids.slice(0, 2) ?? []), ...as.flatMap((x) => x?.lids.slice(0, 1) ?? [])],
    });
  }
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(findings.map((f) => f.amount)),
    valueLabel: "Combined monthly rent (base + recoveries) of tenant records that look like one party",
    totals: { tenants_screened: String(tenants.length), duplicate_groups: String(findings.length), same_tax_id_groups: String(findings.filter((f) => f.kind === "same_tax_id").length), name_only_groups: String(findings.filter((f) => f.kind === "near_identical_name").length) },
    flags: c.has("tenants") ? [] : ["no_tenant_master"],
    period: `as of ${c.access.asOf}`,
  };
}

function leaseAmendments(c: Ctx, a: ForensicArgs): Screen {
  const tol = D(String(a.tolerance ?? 1));
  const coa = chart(c);
  const rentAccts = new Set([...coa.values()].filter((x) => isRentAccount(x) || isConcessionAccount(x)).map((x) => x.account));
  const ls = leases(c);
  const terms = leaseTerms(c, new Set(ls.keys()));
  const horizon = lastBilledMonth(c);
  const withAm = [...terms.values()].filter((t) => t.amendments.length && c.inScope(ls.get(t.lease_id)?.property_code));
  const inv = withAm.length ? invoiceLines(c, rentAccts) : new Map<string, Map<string, Row[]>>();
  const docOfClause = new Map(withAm.length ? c.q(`SELECT _lid, doc_id FROM clauses WHERE _lid IN (${withAm.flatMap((t) => t.amendments.map((x) => x.lid)).join(",")})`).map((r) => [Number(r._lid), String(r.doc_id)]) : []);
  const findings: Finding[] = [];
  for (const t of withAm) {
    const l = ls.get(t.lease_id)!;
    const rr = new Map(c.q("SELECT _lid, month, monthly_base_rent FROM rent_roll WHERE lease_id = ?", t.lease_id).map((r) => [ym(r.month), r]));
    for (const am of t.amendments) {
      const end = [am.to ?? horizon, horizon].sort()[0]!;
      const months = monthRange(ym(am.from), end);
      const doc = docOfClause.get(am.lid) ?? null;
      for (const [kind, get] of [
        ["rent_roll_not_updated", (m: string) => (rr.has(m) ? { v: D(rr.get(m)!.monthly_base_rent), lids: [Number(rr.get(m)!._lid)] } : null)],
        ["billing_not_updated", (m: string) => {
          const lines = inv.get(t.lease_id)?.get(m);
          return lines ? { v: sum(lines.map((x) => D(x.amount))), lids: lines.map((x) => Number(x._lid)) } : null;
        }],
      ] as const) {
        const off: { m: string; shown: Decimal; delta: Decimal; lids: number[] }[] = [];
        for (const m of months) {
          const x = get(m);
          if (!x) continue;
          const delta = x.v.subtract(am.amount);
          if (delta.abs().compare(tol) > 0) off.push({ m, shown: x.v, delta, lids: x.lids });
        }
        if (!off.length) continue;
        const total = sum(off.map((o) => o.delta));
        findings.push({
          key: `${kind}:${t.lease_id}:${am.from}`,
          property_code: l.property_code,
          kind,
          amount: total.abs(),
          values: { lease_id: t.lease_id, tenant_id: l.tenant_id ?? null, amendment_doc_id: doc, effective: am.from, through: am.to, previous_rent: am.previous ? money(am.previous) : null, amended_rent: money(am.amount), shown_rent: money(off[off.length - 1]!.shown), source: kind === "rent_roll_not_updated" ? "rent roll base rent" : "net base rent billed", monthly_delta: money(off[off.length - 1]!.delta), months_off: String(off.length), months: off.map((o) => o.m).join(" "), total_delta: money(total) },
          lids: [am.lid, ...off.flatMap((o) => o.lids).slice(0, 4)],
        });
      }
    }
  }
  return {
    findings,
    rank: (f) => f.amount,
    value: sum(findings.map((f) => f.amount)),
    valueLabel: "Rent differences between executed amendments and the rent roll / billing (months covered)",
    totals: { leases_with_rent_amendments: String(withAm.length), rent_roll_not_updated: String(findings.filter((f) => f.kind === "rent_roll_not_updated").length), billing_not_updated: String(findings.filter((f) => f.kind === "billing_not_updated").length) },
    flags: [],
    period: `amendments in effect through ${horizon}`,
  };
}

interface Screen {
  findings: Finding[];
  rank: (f: Finding) => Decimal;
  value: Decimal;
  valueLabel: string;
  totals: Record<string, string>;
  flags: string[];
  period: string;
}

const RUNNERS: Record<ScreenName, (c: Ctx, a: ForensicArgs) => Screen> = {
  billing_vs_lease: billingVsLease,
  occupancy_vs_billing: occupancyVsBilling,
  duplicates,
  gl_classification: glClassification,
  unapplied_cash: unappliedCash,
  intercompany,
  recovery_pool: recoveryPool,
  project_status: projectStatus,
  write_offs: writeOffs,
  duplicate_tenants: duplicateTenants,
  lease_amendments: leaseAmendments,
};

export function runForensics(store: Store, access: Access, args: ForensicArgs): ForensicResult {
  const started = performance.now();
  const def = FORENSIC_SCREENS.find((x) => x.screen === args.screen);
  if (!def) throw new Error(`Unknown screen "${args.screen}". Screens: ${FORENSIC_SCREENS.map((x) => x.screen).join(", ")}.`);
  const c = new Ctx(store, access);
  scope(c, args.properties);
  const sc = RUNNERS[args.screen](c, args);
  const limit = Math.max(1, Math.min(args.limit ?? 50, 5000));
  const ranked = [...sc.findings].sort((x, y) => sc.rank(y).compare(sc.rank(x)) || x.key.localeCompare(y.key));
  const rows: ForensicRow[] = ranked.slice(0, limit).map((f, i) => ({ rank: i + 1, key: f.key, property_code: f.property_code, kind: f.kind, amount: money(f.amount), values: f.values, flags: f.flags ?? [], evidenceIds: c.cite(f.lids) }));
  const flags = [...sc.flags];
  if (c.withheld.length) flags.push(`withheld_properties:${c.withheld.length}`);
  if (c.unknown.length) flags.push(`property_not_resolved:${c.unknown.join(",")}`);
  if (ranked.length > limit) flags.push(`showing_top_${limit}_of_${ranked.length}`);
  const value = money(sc.value);
  const params = Object.fromEntries(Object.entries(args).filter(([k, v]) => k !== "screen" && v !== undefined));
  return {
    screen: args.screen,
    definition: def.definition,
    asOf: access.asOf,
    period: sc.period,
    params,
    value,
    valueLabel: sc.valueLabel,
    findings: ranked.length,
    rows,
    totals: sc.totals,
    flags,
    withheld: c.withheld,
    trace: {
      id: `forensics:${args.screen}:${access.asOf}`,
      label: `${args.screen.replace(/_/g, " ")}: ${sc.valueLabel}`,
      formula: `ranked findings (${ranked.length}); headline = ${sc.valueLabel.toLowerCase()}`,
      definition: def.definition,
      period: sc.period,
      inputs: rows.map((r) => ({ label: `#${r.rank} ${r.kind} ${r.key}`, value: r.amount, unit: "USD" as const, evidenceIds: r.evidenceIds })),
      result: value,
      unit: "USD",
      excluded: ranked.length > limit ? [{ label: `${ranked.length - limit} lower-ranked findings`, reason: "below the row limit; included in totals" }] : [],
    },
    evidence: [...c.ev.values()],
    elapsedMs: Math.round(performance.now() - started),
  };
}

/* ----------------------------------------------- governed metric adapter */

/**
 * recovery_pool in the governed-metric shape: per lease (and year), the recomputed recovery due vs
 * the reconciliation billed. Value = Σ recomputed share due. Year from `year`, else `end_month`'s year.
 * Hook in metrics.ts runMetric: `case "recovery_pool": return recoveryPoolMetric(store, access, args);`
 */
export function recoveryPoolMetric(store: Store, access: Access, args: MetricArgs & { year?: number }): MetricResult {
  const c = new Ctx(store, access);
  scope(c, args.properties);
  const year = args.year ?? (args.end_month ? Number(args.end_month.slice(0, 4)) : undefined);
  const { calcs, flags, years } = recoveryCalcs(c, { screen: "recovery_pool", year });
  const def = FORENSIC_SCREENS.find((x) => x.screen === "recovery_pool")!.definition;
  calcs.sort((x, y) => x.key.localeCompare(y.key));
  const total = sum(calcs.map((x) => x.recomputed));
  const rows = calcs.map((e) => ({ key: e.key, values: { lease_id: e.lease_id, year: String(e.year), recomputed: money(e.recomputed), billed: money(e.billed), variance: money(e.variance), ...Object.fromEntries(Object.entries(e.pools).map(([p, v]) => [`${p.toLowerCase()}_recomputed`, money(v.recomputed)])) }, flags: [...new Set(Object.values(e.pools).flatMap((v) => v.drivers))], evidenceIds: c.cite(e.lids, 4) }));
  if (c.withheld.length) flags.push(`withheld_properties:${c.withheld.length}`);
  const period = years.length ? `reconciliation years ${years.join(", ")}` : "";
  return {
    metric: "recovery_pool",
    value: calcs.length ? money(total) : null,
    unit: "USD",
    period,
    asOf: access.asOf,
    definition: def,
    definitionSource: "contract",
    flags,
    rows,
    withheld: c.withheld,
    evidence: [...c.ev.values()],
    trace: { id: `metric:recovery_pool:${year ?? "all"}`, label: `Recoverable pool share due (${calcs.length} lease-years)`, formula: "Σ lease-year [(pool − exclusions + gross-up − base) × share × months/12, CAM capped] + admin fee", definition: def, period, inputs: rows.slice(0, 50).map((r) => ({ label: r.key, value: r.values.recomputed, unit: "USD" as const, evidenceIds: r.evidenceIds })), result: calcs.length ? money(total) : "unavailable", unit: "USD", excluded: [] },
  };
}

/**
 * Shared reads for the debt & exposure tools. Everything here is parsed from
 * the records (loan master, balance sheet, notes payable, income statement, GL,
 * rent roll, AR aging, executed documents); nothing names a specific tenant,
 * property or loan. Each read returns the evidence ids that support it.
 */
import type { Decimal } from "@vera/metric-engine";
import type { CsvRow } from "../../engine/csv.js";
import { type Board, type BoardItem, type Dataset, type Doc, type DocSection, type Table, periodTables, rowsOf } from "../../engine/dataset.js";
import { latestMonth, monthsBack, noiAccounts, noiWindow } from "../../engine/financials.js";
import { D, ZERO, ratio, sum } from "../../engine/money.js";
import type { Receipts } from "../../engine/receipts.js";

export const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
export const BOLD_DATE = /\*\*(\d{4}-\d{2}-\d{2})\*\*/;
export const plain = (s: string) => s.replace(/\*\*/g, "");

export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d!, last));
  return t.toISOString().slice(0, 10);
}
export function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}
export function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}
export const fmtX = (r: string) => `${r}x`;
export const pctStr = (p: string) => `${p}%`;

export function section(doc: Doc, re: RegExp): DocSection | undefined {
  return doc.sections.find((s) => re.test(s.text));
}
export function sectionsUnder(doc: Doc, ref: string): DocSection[] {
  return doc.sections.filter((s) => s.ref === ref || s.ref.startsWith(`${ref}.`));
}
export const excerptOf = (s: DocSection, max = 420) => {
  const t = plain(`${s.ref} ${s.text}`);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/* ------------------------------------------------------------------ tables */

export function latestTable(ds: Dataset, recordType: string): Table | undefined {
  return periodTables(ds, recordType).at(-1);
}
export function tableByPrefix(ds: Dataset, prefix: string): Table | undefined {
  return [...ds.tables.values()].filter((t) => t.name.startsWith(prefix)).sort((a, b) => a.name.localeCompare(b.name)).at(-1);
}
export function propertyRow(ds: Dataset, code: string): CsvRow | undefined {
  return rowsOf(ds, "properties").find((p) => p.code === code);
}
export function propertyName(ds: Dataset, code: string): string {
  return str(propertyRow(ds, code)?.name ?? code);
}
export function tenantRow(ds: Dataset, id: string): CsvRow | undefined {
  return rowsOf(ds, "tenants").find((t) => t.tenant_id === id);
}

/* ------------------------------------------------------------------ loans */

export interface ClauseRef {
  doc: Doc;
  section: DocSection;
  ev: string;
}

export interface LoanFile {
  id: string;
  board: Board;
  item: BoardItem;
  trackerEv: string;
  lender: string;
  collateral: string[];
  tracker: {
    balance: string;
    balanceAsOf: string;
    rateType: string;
    index: string;
    spread: string;
    fixedRate: string;
    allIn: string;
    amortization: string;
    maturity: string;
    extensionStatus: string;
    covenants: string;
    guarantor: string;
    notes: string;
    lastUpdated: string;
  };
  agreement: Doc | null;
  agreementEv: string | null;
  unsignedAgreements: Doc[];
  maturityClause: (ClauseRef & { date: string }) | null;
  rateClause: (ClauseRef & { kind: "fixed" | "floating"; pct: string }) | null;
  dscrDef: ClauseRef | null;
  debtServiceDef: (ClauseRef & { includesPrincipal: boolean }) | null;
  minDscr: (ClauseRef & { value: string }) | null;
  sweep: (ClauseRef & { value: string }) | null;
  defaultDscr: (ClauseRef & { value: string; consecutive: boolean }) | null;
  extension: {
    available: boolean;
    clause: ClauseRef | null;
    extendedTo: string | null;
    dscrTest: (ClauseRef & { value: string }) | null;
    feePct: string | null;
    noticeMaxDays: number | null;
    noticeMinDays: number | null;
  };
  crossDefault: (ClauseRef & { threshold: string; lenderName: string }) | null;
  crossCollateral: ClauseRef | null;
  extensionDocs: { doc: Doc; executed: boolean; extendedTo: string | null; ev: string; clauseEv: string | null }[];
  modifications: { doc: Doc; spreadPct: string | null; effective: string | null; ev: string }[];
  rateCaps: { doc: Doc; strike: string | null; termination: string | null; ev: string }[];
  compliance: { doc: Doc; reportedDscr: string | null; period: string | null; ev: string }[];
  accounting: {
    balance: Decimal | null;
    current: Decimal;
    longTerm: Decimal;
    classification: "current" | "long-term" | "split" | null;
    asOf: string | null;
    evs: string[];
    npMaturity: string | null;
    npMonth: string | null;
    npEv: string | null;
    npBalance: string | null;
  };
  maturity: { date: string | null; source: "documents" | "accounting" | "tracker" | null; why: string; evs: string[] };
}

function clauseRef(rx: Receipts, doc: Doc, s: DocSection | undefined): ClauseRef | null {
  if (!s) return null;
  return { doc, section: s, ev: rx.clause(doc, s.ref, excerptOf(s)) };
}

const relatedTo = (ds: Dataset, id: string) => ds.documents.filter((d) => d.related.includes(id));

export function loanItems(ds: Dataset): { board: Board; item: BoardItem }[] {
  const board = ds.boards.get("loan_master");
  return board ? board.items.map((item) => ({ board, item })) : [];
}

export function loanFile(ds: Dataset, rx: Receipts, board: Board, item: BoardItem): LoanFile {
  const v = item.values;
  const id = item.name;
  const docs = relatedTo(ds, id);
  const agreements = docs.filter((d) => d.docType === "loan_agreement");
  const agreement = agreements.find((d) => d.executed) ?? null;
  const agreementEv = agreement ? rx.clause(agreement) : null;
  const c = (re: RegExp) => (agreement ? clauseRef(rx, agreement, section(agreement, re)) : null);

  let maturityClause: LoanFile["maturityClause"] = null;
  const mc = c(/^Maturity Date\b/);
  const md = mc ? BOLD_DATE.exec(mc.section.text) : null;
  if (mc && md) maturityClause = { ...mc, date: md[1]! };

  let rateClause: LoanFile["rateClause"] = null;
  const rc = c(/^Interest Rate\b/);
  if (rc) {
    const fixed = /fixed rate of ([\d.]+)%/i.exec(rc.section.text);
    const flt = /plus ([\d.]+)%/i.exec(rc.section.text);
    if (fixed) rateClause = { ...rc, kind: "fixed", pct: fixed[1]! };
    else if (flt) rateClause = { ...rc, kind: "floating", pct: flt[1]! };
  }
  const dsc = c(/^"Debt Service" means/);
  const minC = c(/^(Pool )?Minimum DSCR\b|^Minimum (Pool )?DSCR\b/);
  const minV = minC ? /([\d.]+)x/.exec(minC.section.text) : null;
  const swC = c(/^Cash Sweep\b/);
  const swV = swC ? /less than \**([\d.]+)x/.exec(swC.section.text) : null;
  const eodC = c(/^Events of Default\b/);
  const eodV = eodC ? /DSCR is less than ([\d.]+)x as of (two \(2\) consecutive)?/i.exec(eodC.section.text) : null;

  // Extension option: the section that grants or denies it, and its subsections.
  const extHead = agreement ? section(agreement, /^Extension( Option)?\b/) : undefined;
  const extension: LoanFile["extension"] = { available: false, clause: null, extendedTo: null, dscrTest: null, feePct: null, noticeMaxDays: null, noticeMinDays: null };
  if (agreement && extHead) {
    const subs = sectionsUnder(agreement, extHead.ref);
    const all = subs.map((s) => s.text).join(" ");
    extension.available = !/no option to extend/i.test(all);
    if (extension.available) {
      const grant = subs.find((s) => /extend the Maturity Date/i.test(s.text)) ?? extHead;
      extension.clause = clauseRef(rx, agreement, grant);
      const to = /to \**(\d{4}-\d{2}-\d{2})\**\s*\(the "Extended/i.exec(grant.text) ?? /to \*\*(\d{4}-\d{2}-\d{2})\*\*/.exec(grant.text);
      extension.extendedTo = to ? to[1]! : null;
      const cond = subs.find((s) => /DSCR[^.;]*not less than/i.test(s.text));
      if (cond) {
        const dv = /DSCR[^;]*?not less than \**([\d.]+)x/i.exec(cond.text);
        const cr = clauseRef(rx, agreement, cond)!;
        if (dv) extension.dscrTest = { ...cr, value: dv[1]! };
        const fee = /fee equal to \**([\d.]+)%/i.exec(cond.text);
        extension.feePct = fee ? fee[1]! : null;
        const win = /not more than [^(]*\((\d+)\) days nor less than [^(]*\((\d+)\) days/i.exec(cond.text);
        if (win) {
          extension.noticeMaxDays = Number(win[1]);
          extension.noticeMinDays = Number(win[2]);
        }
      }
    } else extension.clause = clauseRef(rx, agreement, extHead);
  }

  let crossDefault: LoanFile["crossDefault"] = null;
  const cd = c(/^Cross-Default\b/i);
  if (cd) {
    const th = /greater than \$([\d,]+(?:\.\d+)?)/i.exec(cd.section.text);
    const ln = /made by Lender \(([^)]+)\)/i.exec(cd.section.text);
    crossDefault = { ...cd, threshold: th ? th[1]!.replace(/,/g, "") : "0", lenderName: ln ? ln[1]! : str(v.Lender) };
  }

  const extensionDocs = docs
    .filter((d) => d.docType === "loan_extension")
    .map((d) => {
      const s = section(d, /^Extended Maturity Date\b/) ?? section(d, /extended from/i);
      const m = s ? BOLD_DATE.exec(s.text) : null;
      return { doc: d, executed: d.executed, extendedTo: m ? m[1]! : null, ev: rx.clause(d), clauseEv: s ? rx.clause(d, s.ref, excerptOf(s)) : null };
    });
  const modifications = docs
    .filter((d) => d.docType === "loan_modification" && d.executed)
    .map((d) => {
      const s = section(d, /plus ([\d.]+)% per annum/i);
      const sp = s ? /plus ([\d.]+)% per annum/i.exec(s.text) : null;
      const eff = s ? /Effective (\d{4}-\d{2}-\d{2})/i.exec(s.text) : null;
      return { doc: d, spreadPct: sp ? sp[1]! : null, effective: eff ? eff[1]! : null, ev: s ? rx.clause(d, s.ref, excerptOf(s)) : rx.clause(d) };
    });
  const rateCaps = docs
    .filter((d) => d.docType === "rate_cap_confirmation" && d.executed)
    .map((d) => {
      const term = /Termination Date\**\s*\|\s*\**(\d{4}-\d{2}-\d{2})/i.exec(d.body);
      const strike = /Strike Rate\**\s*\|\s*\**([\d.]+)%/i.exec(d.body);
      const ex = `Termination Date: ${term?.[1] ?? "not stated"} · Cap Strike Rate: ${strike?.[1] ?? "not stated"}%`;
      const s = d.sections.find((x) => /Economic Terms/i.test(x.text));
      return { doc: d, strike: strike ? strike[1]! : null, termination: term ? term[1]! : null, ev: rx.clause(d, s?.ref ?? "terms", ex) };
    });
  const compliance = docs
    .filter((d) => d.docType === "compliance_certificate")
    .map((d) => {
      const r = /DSCR \(as reported\)\**\s*\|\s*\**([\d.]+)x/i.exec(d.body);
      const p = /T12 period is (\d{4}-\d{2}-\d{2}) through (\d{4}-\d{2}-\d{2})/i.exec(d.body);
      const s = d.sections.find((x) => /DSCR Calculation/i.test(x.text));
      return {
        doc: d,
        reportedDscr: r ? r[1]! : null,
        period: p ? `${p[1]} to ${p[2]}` : null,
        ev: rx.clause(d, s?.ref ?? "calc", `${d.title}: DSCR (as reported) ${r?.[1] ?? "?"}x; T12 period ${p ? `${p[1]} to ${p[2]}` : "not stated"}`),
      };
    });

  // Accounting: balance sheet notes payable for this loan, and the notes payable schedule.
  const bs = latestTable(ds, "balance_sheet");
  let current = ZERO;
  let longTerm = ZERO;
  const evs: string[] = [];
  let bsAsOf: string | null = null;
  let any = false;
  for (const r of bs?.rows ?? []) {
    if (r.loan_ref !== id) continue;
    any = true;
    bsAsOf = str(r.as_of);
    evs.push(rx.row(bs!, r, ["property", "as_of", "account_name", "classification", "amount", "loan_ref"]));
    if (/current/i.test(str(r.classification)) && !/long/i.test(str(r.classification))) current = current.add(D(str(r.amount)));
    else longTerm = longTerm.add(D(str(r.amount)));
  }
  const balance = any ? current.add(longTerm) : null;
  const classification = !any ? null : current.isZero() ? "long-term" : longTerm.isZero() ? "current" : "split";
  const np = tableByPrefix(ds, "notes_payable");
  const npRows = (np?.rows ?? []).filter((r) => r.loan_ref === id).sort((a, b) => str(a.month).localeCompare(str(b.month)));
  const npLast = npRows.at(-1);

  const tracker = {
    balance: str(v["Current Balance"]),
    balanceAsOf: str(v["Balance As Of"]),
    rateType: str(v["Rate Type"]),
    index: str(v.Index),
    spread: str(v.Spread),
    fixedRate: str(v["Fixed Rate"]),
    allIn: str(v["All-in Rate"]),
    amortization: str(v.Amortization),
    maturity: str(v.Maturity),
    extensionStatus: str(v["Extension Status"]),
    covenants: str(v.Covenants),
    guarantor: str(v.Guarantor),
    notes: str(v.Notes),
    lastUpdated: str(v["Last Updated"]),
  };
  const lf: LoanFile = {
    id,
    board,
    item,
    trackerEv: rx.item(board, item),
    lender: str(v.Lender),
    collateral: str(v.Collateral)
      .split(/[,&]/)
      .map((s) => s.trim())
      .filter(Boolean),
    tracker,
    agreement,
    agreementEv,
    unsignedAgreements: agreements.filter((d) => !d.executed),
    maturityClause,
    rateClause,
    dscrDef: c(/^"Debt Service Coverage Ratio"/),
    debtServiceDef: dsc ? { ...dsc, includesPrincipal: /principal/i.test(dsc.section.text) } : null,
    minDscr: minC && minV ? { ...minC, value: minV[1]! } : null,
    sweep: swC && swV ? { ...swC, value: swV[1]! } : null,
    defaultDscr: eodC && eodV ? { ...eodC, value: eodV[1]!, consecutive: Boolean(eodV[2]) } : null,
    extension,
    crossDefault,
    crossCollateral: c(/^Cross-Collateralization\b/i),
    extensionDocs,
    modifications,
    rateCaps,
    compliance,
    accounting: {
      balance,
      current,
      longTerm,
      classification,
      asOf: bsAsOf,
      evs,
      npMaturity: npLast ? str(npLast.maturity_date) : null,
      npMonth: npLast ? str(npLast.month) : null,
      npEv: npLast && np ? rx.row(np, npLast) : null,
      npBalance: npLast ? str(npLast.balance) : null,
    },
    maturity: { date: null, source: null, why: "", evs: [] },
  };
  lf.maturity = authoritativeMaturity(lf);
  return lf;
}

/** Executed extension > executed agreement > accounting schedule > tracker. Unsigned documents never count. */
export function authoritativeMaturity(l: LoanFile): LoanFile["maturity"] {
  const ext = l.extensionDocs.find((e) => e.executed && e.extendedTo);
  if (ext) return { date: ext.extendedTo, source: "documents", why: `executed extension agreement (${ext.doc.title}, signed ${ext.doc.signedDate})`, evs: [ext.clauseEv ?? ext.ev] };
  if (l.maturityClause) return { date: l.maturityClause.date, source: "documents", why: `executed loan agreement ${l.maturityClause.section.ref}`, evs: [l.maturityClause.ev] };
  if (l.accounting.npMaturity) return { date: l.accounting.npMaturity, source: "accounting", why: "accounting notes payable schedule (no executed agreement in the document library)", evs: [l.accounting.npEv!] };
  if (l.tracker.maturity) return { date: l.tracker.maturity, source: "tracker", why: "tracker Loan Master only (no executed agreement or accounting schedule)", evs: [l.trackerEv] };
  return { date: null, source: null, why: "no source records a maturity", evs: [] };
}

export function allLoans(ds: Dataset, rx: Receipts): LoanFile[] {
  return loanItems(ds).map(({ board, item }) => loanFile(ds, rx, board, item));
}
export function loansForProperty(ds: Dataset, rx: Receipts, code: string): LoanFile[] {
  return loanItems(ds)
    .filter(({ item }) => str(item.values.Collateral).split(/[,&]/).map((s) => s.trim()).includes(code))
    .map(({ board, item }) => loanFile(ds, rx, board, item));
}

/** Current contract rate per the documents (agreement + executed modifications). */
export function documentRate(l: LoanFile): { text: string; spreadPct: string | null; fixedPct: string | null; evs: string[] } | null {
  if (!l.rateClause) return null;
  if (l.rateClause.kind === "fixed") return { text: `${l.rateClause.pct}% fixed`, spreadPct: null, fixedPct: l.rateClause.pct, evs: [l.rateClause.ev] };
  const mod = l.modifications.filter((m) => m.spreadPct).sort((a, b) => str(a.effective).localeCompare(str(b.effective))).at(-1);
  if (mod) return { text: `SOFR + ${mod.spreadPct}% (from ${mod.effective ?? "modification"})`, spreadPct: mod.spreadPct, fixedPct: null, evs: [l.rateClause.ev, mod.ev] };
  return { text: `SOFR + ${l.rateClause.pct}%`, spreadPct: l.rateClause.pct, fixedPct: null, evs: [l.rateClause.ev] };
}

export const isFloating = (l: LoanFile) => (l.rateClause ? l.rateClause.kind === "floating" : /float/i.test(l.tracker.rateType));

/* ---------------------------------------------------------- coverage (DSCR) */

interface GlLine {
  table: Table;
  row: CsvRow;
  period: string;
  property: string;
  account: string;
  tenant: string;
  reference: string;
  net: Decimal; // debit - credit
}
const glCache = new WeakMap<Dataset, GlLine[]>();
export function glLines(ds: Dataset): GlLine[] {
  let out = glCache.get(ds);
  if (out) return out;
  out = [];
  for (const t of periodTables(ds, "gl_detail")) {
    for (const r of t.rows) {
      out.push({
        table: t,
        row: r,
        period: str(r.period),
        property: str(r.property),
        account: str(r.account),
        tenant: str(r.vendor_tenant),
        reference: str(r.reference),
        net: D(str(r.debit)).subtract(D(str(r.credit))),
      });
    }
  }
  glCache.set(ds, out);
  return out;
}

export interface Coverage {
  properties: string[];
  endMonth: string | null;
  months: string[];
  missing: { property: string; months: string[] }[];
  revenue: Decimal;
  opex: Decimal;
  noi: Decimal;
  interest: Decimal;
  principal: Decimal;
  debtService: Decimal;
  dscr: string | null;
  noiEvs: string[];
  interestEvs: string[];
  principalEvs: string[];
  perProperty: { property: string; noi: Decimal; revenue: Decimal; interest: Decimal }[];
  includesPrincipal: boolean;
  /** Base rent + recoveries over the T12 (for occupancy scenarios). */
  rentAndRecoveries: Decimal;
}

const ISM_COLS = ["property", "month", "account_name", "amount"];

/** T12 NOI over the loan's collateral and T12 Debt Service per the agreement's definition. */
export function loanCoverage(ds: Dataset, rx: Receipts, l: LoanFile, atMonth?: string): Coverage {
  const props = l.collateral;
  const ends = props.map((p) => latestMonth(ds, p)).filter((m): m is string => Boolean(m));
  const endMonth = atMonth ?? (ends.length ? ends.sort()[0]! : null);
  const ism = ds.tables.get("income_statement_monthly");
  const accts = noiAccounts(ds);
  const cov: Coverage = {
    properties: props,
    endMonth,
    months: endMonth ? monthsBack(endMonth, 12) : [],
    missing: [],
    revenue: ZERO,
    opex: ZERO,
    noi: ZERO,
    interest: ZERO,
    principal: ZERO,
    debtService: ZERO,
    dscr: null,
    noiEvs: [],
    interestEvs: [],
    principalEvs: [],
    perProperty: [],
    includesPrincipal: l.debtServiceDef ? l.debtServiceDef.includesPrincipal : /amortiz/i.test(l.tracker.amortization),
    rentAndRecoveries: ZERO,
  };
  if (!endMonth || !ism) return cov;
  for (const p of props) {
    const w = noiWindow(ds, p, endMonth, 12);
    if (w.missingMonths.length) cov.missing.push({ property: p, months: w.missingMonths });
    cov.revenue = cov.revenue.add(w.revenue);
    cov.opex = cov.opex.add(w.opex);
    cov.interest = cov.interest.add(w.interest);
    cov.perProperty.push({ property: p, noi: w.noi, revenue: w.revenue, interest: w.interest });
    for (const ln of w.lines) {
      if (ln.category === "Interest Expense") cov.interestEvs.push(rx.row(ism, ln.row, ISM_COLS));
      else if (accts.has(ln.account)) {
        cov.noiEvs.push(rx.row(ism, ln.row, ISM_COLS));
        if (ln.category === "Revenue" && /rent|recover/i.test(ln.accountName)) cov.rentAndRecoveries = cov.rentAndRecoveries.add(ln.amount);
      }
    }
  }
  cov.noi = cov.revenue.subtract(cov.opex);
  if (cov.includesPrincipal) {
    for (const g of glLines(ds)) {
      if (!props.includes(g.property) || !cov.months.includes(g.period)) continue;
      if (g.account !== "2500" || !g.reference.startsWith(l.id) || g.net.compare(ZERO) <= 0) continue;
      cov.principal = cov.principal.add(g.net);
      cov.principalEvs.push(rx.row(g.table, g.row, ["date", "property", "account_name", "description", "reference", "debit"]));
    }
  }
  cov.debtService = cov.interest.add(cov.principal);
  cov.dscr = cov.debtService.isZero() ? null : ratio(cov.noi, cov.debtService, 2);
  return cov;
}

/** A tenant's billed (accrual) revenue over months at given properties, from the GL. */
export function tenantRevenue(ds: Dataset, rx: Receipts, tenantIds: string[], properties: string[], months: string[]) {
  const accts = noiAccounts(ds);
  const per = new Map<string, { base: Decimal; recoveries: Decimal; other: Decimal; total: Decimal; evs: string[]; byMonthBase: Map<string, Decimal> }>();
  for (const t of tenantIds) per.set(t, { base: ZERO, recoveries: ZERO, other: ZERO, total: ZERO, evs: [], byMonthBase: new Map() });
  for (const g of glLines(ds)) {
    const e = per.get(g.tenant);
    if (!e || !properties.includes(g.property) || !months.includes(g.period)) continue;
    const a = accts.get(g.account);
    if (!a || a.category !== "Revenue") continue;
    const amt = g.net.negate();
    if (/base rent/i.test(a.name)) {
      e.base = e.base.add(amt);
      e.byMonthBase.set(g.period, (e.byMonthBase.get(g.period) ?? ZERO).add(amt));
    } else if (/recover/i.test(a.name)) e.recoveries = e.recoveries.add(amt);
    else e.other = e.other.add(amt);
    e.total = e.total.add(amt);
    e.evs.push(rx.row(g.table, g.row, ["date", "property", "account_name", "vendor_tenant", "reference", "credit"]));
  }
  return per;
}

/* --------------------------------------------------------- rent roll & AR */

export interface RollLine {
  table: Table;
  row: CsvRow;
  ev: string;
  leaseId: string;
  tenantId: string;
  tenantName: string;
  area: Decimal;
  monthlyBase: Decimal;
  monthlyRecoveries: Decimal;
  leaseTo: string;
  unit: string;
}

/** The latest rent roll that contains this property, with occupied lines. */
export function latestRoll(ds: Dataset, rx: Receipts, property: string): { table: Table | null; lines: RollLine[]; vacantSf: Decimal; totalSf: Decimal } {
  const tables = periodTables(ds, "rent_roll");
  for (let i = tables.length - 1; i >= 0; i--) {
    const t = tables[i]!;
    const rows = t.rows.filter((r) => r.property === property);
    if (!rows.length) continue;
    const lines: RollLine[] = [];
    let vacantSf = ZERO;
    let totalSf = ZERO;
    for (const r of rows) {
      totalSf = totalSf.add(D(str(r.area_sf)));
      if (!/occupied/i.test(str(r.status))) {
        vacantSf = vacantSf.add(D(str(r.area_sf)));
        continue;
      }
      lines.push({
        table: t,
        row: r,
        ev: rx.row(t, r, ["property", "unit", "lease_id", "tenant_id", "tenant_name", "area_sf", "monthly_base_rent", "monthly_recoveries", "lease_to"]),
        leaseId: str(r.lease_id),
        tenantId: str(r.tenant_id),
        tenantName: str(r.tenant_name),
        area: D(str(r.area_sf)),
        monthlyBase: D(str(r.monthly_base_rent)),
        monthlyRecoveries: D(str(r.monthly_recoveries)),
        leaseTo: str(r.lease_to),
        unit: str(r.unit),
      });
    }
    return { table: t, lines, vacantSf, totalSf };
  }
  return { table: null, lines: [], vacantSf: ZERO, totalSf: ZERO };
}

export interface ArLine {
  tenantId: string;
  tenantName: string;
  property: string;
  ev: string;
  buckets: { b0: Decimal; b31: Decimal; b61: Decimal; b91: Decimal };
  /** Sum of positive buckets only (credits are never netted). */
  owed: Decimal;
  credits: Decimal;
}

export function arLines(ds: Dataset, rx: Receipts, filter: (r: CsvRow) => boolean): { table: Table | null; lines: ArLine[] } {
  const t = latestTable(ds, "ar_aging");
  if (!t) return { table: null, lines: [] };
  const lines: ArLine[] = [];
  for (const r of t.rows) {
    if (!filter(r)) continue;
    const b = { b0: D(str(r.current_0_30)), b31: D(str(r.days_31_60)), b61: D(str(r.days_61_90)), b91: D(str(r.days_91_plus)) };
    const vals = Object.values(b);
    lines.push({
      tenantId: str(r.tenant_id),
      tenantName: str(r.tenant_name),
      property: str(r.property),
      ev: rx.row(t, r),
      buckets: b,
      owed: sum(vals.filter((x) => x.compare(ZERO) > 0)),
      credits: sum(vals.filter((x) => x.compare(ZERO) < 0)),
    });
  }
  return { table: t, lines };
}

/* ------------------------------------------------------- tenant families */

const normParent = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export interface FamilyLink {
  tenantId: string;
  parent: string;
  parentKey: string;
  how: string;
  ev: string;
  system: "tracker" | "documents";
}

/** Every explicit parent link in the records: tracker watchlist Parent field, lease recitals, guaranty recitals. */
export function parentLinks(ds: Dataset, rx: Receipts): FamilyLink[] {
  const out: FamilyLink[] = [];
  const wl = ds.boards.get("tenant_watchlist");
  for (const it of wl?.items ?? []) {
    const tid = str(it.values["Tenant ID"]);
    const parent = str(it.values.Parent);
    if (tid && parent) out.push({ tenantId: tid, parent, parentKey: normParent(parent), how: `tracker Tenant Watchlist Parent field: “${parent}”`, ev: rx.item(wl!, it, ["Tenant ID", "Property", "Parent", "Status", "Note"]), system: "tracker" });
  }
  const tenantIds = new Set(rowsOf(ds, "tenants").map((t) => str(t.tenant_id)));
  for (const d of ds.documents) {
    if (!d.executed) continue;
    const tids = d.related.filter((r) => tenantIds.has(r));
    if (tids.length !== 1) continue;
    const lines = d.body.split(/\r?\n/);
    const idx = lines.findIndex((l) => /subsidiary of/i.test(l));
    if (idx < 0) continue;
    const line = plain(lines[idx]!);
    let parent: string | null = null;
    const m = /subsidiary of\s+([A-Z][A-Za-z0-9&.,' -]+?),\s+an?\s/i.exec(line);
    if (m && !/^Guarantor$/i.test(m[1]!.trim())) parent = m[1]!.trim();
    else if (/subsidiary of Guarantor/i.test(line)) {
      const g = d.parties.find((p) => /\(Guarantor/i.test(p));
      if (g) parent = g.replace(/\s*\(.*\)\s*$/, "").trim();
    }
    if (!parent) continue;
    const label = /^([A-Z])\.\s/.exec(line)?.[1];
    const ref = label ? `Recital ${label}` : `line ${idx + 1}`;
    out.push({ tenantId: tids[0]!, parent, parentKey: normParent(parent), how: `${d.docType === "guaranty" ? "guaranty" : d.docType.replace(/_/g, " ")} recital (${d.title}): “${line.replace(/^[A-Z]\.\s*/, "").slice(0, 160)}”`, ev: rx.clause(d, ref, `${ref}: ${line}`), system: "documents" });
  }
  return out;
}

export interface Family {
  parent: string | null;
  tenantIds: string[];
  links: FamilyLink[];
}

/** The tenant plus every tenant record that shares an evidenced parent (transitively). */
export function familyOf(ds: Dataset, rx: Receipts, tenantIds: string[]): Family {
  const links = parentLinks(ds, rx);
  const ids = new Set(tenantIds);
  const keys = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of links) {
      if (ids.has(l.tenantId) && !keys.has(l.parentKey)) {
        keys.add(l.parentKey);
        grew = true;
      }
      if (keys.has(l.parentKey) && !ids.has(l.tenantId)) {
        ids.add(l.tenantId);
        grew = true;
      }
    }
  }
  const used = links.filter((l) => keys.has(l.parentKey) && ids.has(l.tenantId));
  // Prefer a source that writes the name in normal case (recitals often SHOUT it).
  const cased = used.find((l) => l.parent !== l.parent.toUpperCase());
  const parent = cased?.parent ?? (used[0] ? used[0].parent.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bLlc\b/g, "LLC") : null);
  return { parent, tenantIds: [...ids].sort(), links: used };
}

/** Executed guaranties covering a tenant or lease, with the cap parsed from the guaranty. */
export function guarantiesFor(ds: Dataset, rx: Receipts, ids: string[]) {
  return ds.documents
    .filter((d) => d.docType === "guaranty" && d.related.some((r) => ids.includes(r)))
    .map((d) => {
      const capSec = d.sections.find((s) => /shall not exceed|Guaranty Cap/i.test(s.text));
      const capM = capSec ? /\(\$([\d,]+\.\d{2})\)|\$([\d,]+\.\d{2})/.exec(capSec.text) : null;
      const cap = capM ? (capM[1] ?? capM[2])!.replace(/,/g, "") : null;
      const scope = d.sections.find((s) => /applies solely|does not extend/i.test(s.text));
      const guarantor = d.parties.find((p) => /\(Guarantor/i.test(p))?.replace(/\s*\(.*\)\s*$/, "") ?? "Guarantor";
      return {
        doc: d,
        guarantor,
        executed: d.executed,
        cap,
        covers: d.related.filter((r) => /^L-/.test(r) || /^T-/.test(r)),
        capEv: capSec ? rx.clause(d, capSec.ref, excerptOf(capSec)) : rx.clause(d),
        scopeEv: scope ? rx.clause(d, scope.ref, excerptOf(scope)) : null,
      };
    });
}

/** Active leases of a tenant from the lease register. */
export function leasesOf(ds: Dataset, rx: Receipts, tenantId: string) {
  const t = ds.tables.get("leases");
  return (t?.rows ?? [])
    .filter((r) => r.tenant_id === tenantId && /active/i.test(str(r.status)))
    .map((r) => ({ row: r, ev: rx.row(t!, r), leaseId: str(r.lease_id), property: str(r.property), area: str(r.area_sf), start: str(r.start), end: str(r.end), type: str(r.lease_type) }));
}

export const toneFor = (dscr: string | null, min: string | null): "good" | "watch" | "risk" | "neutral" => {
  if (!dscr || !min) return "neutral";
  const d = D(dscr);
  if (d.compare(D(min)) < 0) return "risk";
  if (d.compare(D(min).add("0.10")) < 0) return "watch";
  return "good";
};

export const mmLabel = (s: string) => s.replace(/["[\]{}()<>|#;]/g, " ").replace(/\s+/g, " ").trim();
export const mmId = (s: string) => s.replace(/[^A-Za-z0-9]/g, "_");

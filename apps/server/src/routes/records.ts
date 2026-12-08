/**
 * Records & sources: browsable views of the synthetic company's records
 * (properties, tenants, leases, loans, documents) and the health of each
 * source system. Every figure is read or computed here from the active
 * dataset, as an exact decimal string, with evidence ids pointing at the
 * records it came from. Loan conflicts come from the same reconciliation the
 * debt tools run; nothing is re-derived in the browser.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidenceRef, Issue } from "@vera/investigation";
import type { Hono } from "hono";
import type { CsvRow } from "../engine/csv.js";
import { type Dataset, type Doc, activeDataset, periodTables, rowsOf } from "../engine/dataset.js";
import { monthsBack } from "../engine/financials.js";
import { D, ZERO, pct, sum, usd } from "../engine/money.js";
import { Receipts } from "../engine/receipts.js";
import { ResultBuilder } from "../engine/result.js";
import { type LoanFile, addDays, addMonths, allLoans, arLines, daysBetween, documentRate, familyOf, latestTable, loanCoverage, str } from "../tools/debt/common.js";
import { dscrClaims } from "../tools/debt/dscr.js";
import { reconcileLoan } from "../tools/debt/reconcile.js";
import { recordsRoutesV2 } from "./v2/records.js";

const PROP_COLS = ["code", "name", "city", "state", "type", "rsf"];
const RR_COLS = ["property", "unit", "lease_id", "tenant_id", "tenant_name", "status", "area_sf", "monthly_base_rent", "lease_to"];
const asOfMonth = (ds: Dataset) => ds.asOf.slice(0, 7);
const isLeased = (r: CsvRow) => /occupied|leased/i.test(str(r.status));

/* ---------------------------------------------------------------- shared reads */

interface RollView {
  month: string | null;
  rows: CsvRow[];
  table: ReturnType<typeof periodTables>[number] | null;
}

/** The newest rent roll that has rows for the property (the property may be on an older one). */
function latestRollFor(ds: Dataset, code: string): RollView {
  const tables = periodTables(ds, "rent_roll");
  for (let i = tables.length - 1; i >= 0; i--) {
    const t = tables[i]!;
    const rows = t.rows.filter((r) => r.property === code);
    if (rows.length) return { month: t.name.slice("rent_roll_".length), rows, table: t };
  }
  return { month: null, rows: [], table: null };
}

function latestGlMonthFor(ds: Dataset, code: string): string | null {
  const tables = periodTables(ds, "gl_detail");
  for (let i = tables.length - 1; i >= 0; i--) if (tables[i]!.rows.some((r) => r.property === code)) return tables[i]!.name.slice("gl_detail_".length);
  return null;
}

function trackerItem(ds: Dataset, board: string, match: (values: Record<string, string>, name: string) => boolean) {
  const b = ds.boards.get(board);
  const item = b?.items.find((it) => match(it.values, it.name));
  return b && item ? { board: b, item } : null;
}

function docSummary(d: Doc) {
  return {
    id: d.id,
    title: d.title,
    docType: d.docType,
    executed: d.executed,
    status: d.executed ? "executed" : "draft",
    signedDate: d.signedDate,
    modified: d.modified,
    parties: d.parties,
    related: d.related,
    file: d.file,
    sharepointPath: d.sharepointPath,
    sectionCount: d.sections.length,
  };
}

/** Freshness of one property's accounting feeds against the as-of month. */
function propertyFreshness(ds: Dataset, code: string) {
  const want = asOfMonth(ds);
  const rr = latestRollFor(ds, code).month;
  const gl = latestGlMonthFor(ds, code);
  const issues: { kind: "stale" | "missing"; severity: Issue["severity"]; feed: string; latest: string | null; text: string }[] = [];
  if (!rr) issues.push({ kind: "missing", severity: "material", feed: "rent_roll", latest: null, text: "No rent roll covers this property." });
  else if (rr < want) issues.push({ kind: "stale", severity: "watch", feed: "rent_roll", latest: rr, text: `Latest rent roll is ${rr}; the data set is as of ${ds.asOf}. Occupancy and rent are as of ${rr}.` });
  if (!gl) issues.push({ kind: "missing", severity: "material", feed: "gl_detail", latest: null, text: "No general ledger activity at all." });
  else if (gl < want) issues.push({ kind: "missing", severity: "material", feed: "gl_detail", latest: gl, text: `No ${want} close in the general ledger (latest: ${gl}). Missing, not zero.` });
  return { rentRollMonth: rr, glMonth: gl, issues };
}

function occupancyOf(ds: Dataset, rx: Receipts, p: CsvRow) {
  const roll = latestRollFor(ds, str(p.code));
  const rsf = D(str(p.rsf));
  const leased = sum(roll.rows.filter(isLeased).map((r) => str(r.area_sf)));
  const annual = sum(roll.rows.filter(isLeased).map((r) => str(r.monthly_base_rent))).multiply("12");
  const evs = roll.table ? roll.rows.map((r) => rx.row(roll.table!, r, RR_COLS)) : [];
  return {
    roll,
    occupancy: roll.month ? { pct: pct(leased, rsf), leasedSf: usd(leased).replace(/\.00$/, ""), rsf: str(p.rsf), month: roll.month, evidenceIds: evs } : null,
    annualBaseRent: roll.month ? { value: usd(annual), month: roll.month, evidenceIds: evs } : null,
  };
}

function propertyRow(ds: Dataset, rx: Receipts, p: CsvRow) {
  const code = str(p.code);
  const pt = ds.tables.get("properties")!;
  const pl = trackerItem(ds, "property_list", (v) => v["Property Code"] === code);
  const occ = occupancyOf(ds, rx, p);
  const loans = (ds.boards.get("loan_master")?.items ?? []).filter((it) => str(it.values.Collateral).split(/[,&]/).map((s) => s.trim()).includes(code)).map((it) => it.name);
  const fresh = propertyFreshness(ds, code);
  return {
    code,
    name: str(p.name),
    city: str(p.city),
    state: str(p.state),
    type: str(p.type),
    rsf: str(p.rsf),
    ownerLlc: str(p.owner_llc),
    occupancy: occ.occupancy,
    annualBaseRent: occ.annualBaseRent,
    loanIds: loans,
    assetManager: pl ? str(pl.item.values["Asset Manager"]) || null : null,
    propertyManager: pl ? str(pl.item.values["Property Manager"]) || null : null,
    freshness: fresh,
    evidenceIds: [rx.row(pt, p, PROP_COLS), ...(pl ? [rx.item(pl.board, pl.item, ["Property Code", "Asset Manager", "Property Manager", "Loan"])] : [])],
    _roll: occ.roll,
  };
}

/* ---------------------------------------------------------------- loans */

function loanView(ds: Dataset, l: LoanFile, rb = new ResultBuilder(ds, "records_loan", "records")) {
  // The same reconciliation the debt tools run: executed docs > accounting > tracker; drafts never count.
  const rec = reconcileLoan(rb, l);
  const res = rb.finish({ question: "", entities: [], period: ds.asOf, headline: "", spoken: "", followUps: [] });
  const dr = documentRate(l);
  return { rb, rec, res, dr };
}

/** `rx` is where the caller collects evidence; reconciliation receipts are merged into it. */
function loanSummary(ds: Dataset, l: LoanFile, rx?: Receipts) {
  const { rec, res, dr } = loanView(ds, l);
  if (rx) for (const e of res.evidence) rx.adopt(e);
  const conflicts = res.issues.filter((i) => i.kind === "conflict" || i.kind === "stale");
  return {
    id: l.id,
    lender: l.lender,
    collateral: l.collateral,
    balance: l.accounting.balance ? l.accounting.balance.toFixed(2) : null,
    balanceAsOf: l.accounting.asOf,
    classification: l.accounting.classification,
    rate: dr?.text ?? (l.tracker.rateType ? (/float/i.test(l.tracker.rateType) ? `${l.tracker.index} + ${l.tracker.spread}` : `${l.tracker.fixedRate} fixed`) : null),
    rateSource: dr ? "documents" : "tracker",
    maturity: l.maturity.date,
    maturitySource: l.maturity.source,
    maturityWhy: l.maturity.why,
    trackerMaturity: l.tracker.maturity || null,
    accountingMaturity: l.accounting.npMaturity,
    maturityConflict: rec.maturityConflict,
    daysToMaturity: l.maturity.date ? daysBetween(ds.asOf, l.maturity.date) : null,
    minDscr: l.minDscr?.value ?? null,
    executedAgreement: Boolean(l.agreement),
    extensionStatus: l.tracker.extensionStatus || null,
    conflictCount: conflicts.length,
    issues: res.issues,
    evidenceIds: [l.trackerEv, ...l.accounting.evs, ...l.maturity.evs],
  };
}

function loanDetail(ds: Dataset, id: string) {
  const rb = new ResultBuilder(ds, "records_loan", "records");
  const l = allLoans(ds, rb.rx).find((x) => x.id === id);
  if (!l) return null;
  const { rec, dr } = loanView(ds, l, rb);
  const cov = loanCoverage(ds, rb.rx, l);
  const dc = dscrClaims(rb, l, cov);
  const res = rb.finish({ question: "", entities: [], period: ds.asOf, headline: "", spoken: "", followUps: [] });
  const conflictFor = (label: string) => rec.rows.find((r) => r.label === label)?.agree === false;
  type Term = { field: string; value: string | null; system: "accounting" | "tracker" | "documents" | null; basis: string; evidenceIds: string[]; conflict: boolean };
  const t = l.tracker;
  const terms: Term[] = [
    { field: "Lender", value: l.lender || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: false },
    { field: "Collateral", value: l.collateral.join(", ") || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: false },
    { field: "Original balance", value: str(l.item.values["Original Balance"]) || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: false },
    { field: "Balance", value: l.accounting.balance ? l.accounting.balance.toFixed(2) : null, system: "accounting", basis: `Balance sheet ${l.accounting.asOf ?? ""}`.trim(), evidenceIds: l.accounting.evs, conflict: conflictFor("Balance") },
    { field: "Tracker balance", value: t.balance || null, system: "tracker", basis: `Loan Master (as of ${t.balanceAsOf || "?"})`, evidenceIds: [l.trackerEv], conflict: conflictFor("Balance") },
    { field: "Rate", value: dr?.text ?? null, system: dr ? "documents" : null, basis: dr ? `Executed agreement ${l.rateClause?.section.ref ?? ""}`.trim() : "No executed rate clause", evidenceIds: dr?.evs ?? [], conflict: conflictFor("Rate") },
    { field: "Rate (tracker)", value: t.rateType ? `${t.rateType}${t.index ? ` · ${t.index} + ${t.spread}` : t.fixedRate ? ` · ${t.fixedRate}` : ""}${t.allIn ? ` (all-in ${t.allIn})` : ""}` : null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: conflictFor("Rate") },
    { field: "Amortization", value: t.amortization || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: false },
    { field: "Maturity", value: l.maturity.date, system: l.maturity.source, basis: l.maturity.why, evidenceIds: l.maturity.evs, conflict: rec.maturityConflict },
    { field: "Maturity (tracker)", value: t.maturity || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: Boolean(t.maturity && l.maturity.date && t.maturity !== l.maturity.date) },
    { field: "Maturity (accounting)", value: l.accounting.npMaturity, system: "accounting", basis: `Notes payable schedule ${l.accounting.npMonth ?? ""}`.trim(), evidenceIds: l.accounting.npEv ? [l.accounting.npEv] : [], conflict: Boolean(l.accounting.npMaturity && l.maturity.date && l.accounting.npMaturity !== l.maturity.date) },
    { field: "Extension", value: l.extensionDocs.find((e) => e.executed) ? `Executed to ${l.extensionDocs.find((e) => e.executed)!.extendedTo ?? "?"}` : l.extension.available ? `Option to ${l.extension.extendedTo ?? "?"}${l.extension.dscrTest ? `, DSCR ≥ ${l.extension.dscrTest.value}x` : ""}${l.extension.feePct ? `, fee ${l.extension.feePct}%` : ""}` : l.extension.clause ? "No extension option" : null, system: l.extension.clause || l.extensionDocs.length ? "documents" : null, basis: l.extension.clause ? `Executed agreement ${l.extension.clause.section.ref}` : "Not in the executed agreement", evidenceIds: [...(l.extension.clause ? [l.extension.clause.ev] : []), ...l.extensionDocs.filter((e) => e.executed).map((e) => e.ev)], conflict: rec.trackerSaysExecutedButUnsigned },
    { field: "Extension (tracker)", value: t.extensionStatus || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: rec.trackerSaysExecutedButUnsigned },
    { field: "Minimum DSCR", value: l.minDscr ? `${l.minDscr.value}x` : null, system: l.minDscr ? "documents" : null, basis: l.minDscr ? `Executed agreement ${l.minDscr.section.ref}` : "No covenant clause found", evidenceIds: l.minDscr ? [l.minDscr.ev] : [], conflict: conflictFor("Minimum DSCR") },
    { field: "Covenants (tracker)", value: t.covenants || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: conflictFor("Minimum DSCR") },
    { field: "Cash sweep", value: l.sweep ? `below ${l.sweep.value}x` : null, system: l.sweep ? "documents" : null, basis: l.sweep ? `Executed agreement ${l.sweep.section.ref}` : "—", evidenceIds: l.sweep ? [l.sweep.ev] : [], conflict: false },
    { field: "Default DSCR", value: l.defaultDscr ? `below ${l.defaultDscr.value}x${l.defaultDscr.consecutive ? ", two consecutive quarters" : ""}` : null, system: l.defaultDscr ? "documents" : null, basis: l.defaultDscr ? `Executed agreement ${l.defaultDscr.section.ref}` : "—", evidenceIds: l.defaultDscr ? [l.defaultDscr.ev] : [], conflict: false },
    { field: "Cross-default", value: l.crossDefault ? `Other ${l.crossDefault.lenderName} debt over $${l.crossDefault.threshold}` : null, system: l.crossDefault ? "documents" : null, basis: l.crossDefault ? `Executed agreement ${l.crossDefault.section.ref}` : "—", evidenceIds: l.crossDefault ? [l.crossDefault.ev] : [], conflict: false },
    { field: "Guarantor", value: t.guarantor || null, system: "tracker", basis: "Loan Master", evidenceIds: [l.trackerEv], conflict: false },
  ].filter((r) => r.value !== null || ["Balance", "Maturity", "Rate", "Minimum DSCR"].includes(r.field)) as Term[];

  const events: { date: string; label: string; kind: string; tone: "neutral" | "good" | "watch" | "risk"; evidenceIds: string[] }[] = [];
  if (l.agreement?.signedDate) events.push({ date: l.agreement.signedDate, label: "Loan agreement signed", kind: "signed", tone: "neutral", evidenceIds: l.agreementEv ? [l.agreementEv] : [] });
  for (const e of l.extensionDocs) events.push({ date: e.executed ? (e.doc.signedDate ?? e.doc.modified) : e.doc.modified, label: e.executed ? `Extension executed${e.extendedTo ? ` (to ${e.extendedTo})` : ""}` : "Extension draft (unsigned)", kind: e.executed ? "extension" : "draft", tone: e.executed ? "good" : "watch", evidenceIds: [e.ev] });
  events.push({ date: ds.asOf, label: "As of", kind: "asof", tone: "neutral", evidenceIds: [] });
  for (const c of l.rateCaps) if (c.termination) events.push({ date: c.termination, label: `Rate cap expires (strike ${c.strike ?? "?"}%)`, kind: "cap", tone: l.maturity.date && c.termination < l.maturity.date ? "risk" : "neutral", evidenceIds: [c.ev] });
  if (l.extension.available && l.maturity.date && l.extension.noticeMinDays !== null && !l.extensionDocs.some((e) => e.executed)) events.push({ date: addDays(l.maturity.date, -l.extension.noticeMinDays), label: "Extension notice deadline", kind: "notice", tone: "watch", evidenceIds: l.extension.clause ? [l.extension.clause.ev] : [] });
  if (l.maturity.date) events.push({ date: l.maturity.date, label: `Maturity (${l.maturity.source})`, kind: "maturity", tone: l.maturity.date <= addMonths(ds.asOf, 12) ? "risk" : "watch", evidenceIds: l.maturity.evs });
  if (t.maturity && t.maturity !== l.maturity.date) events.push({ date: t.maturity, label: "Tracker says maturity", kind: "conflict", tone: "risk", evidenceIds: [l.trackerEv] });
  if (l.accounting.npMaturity && l.accounting.npMaturity !== l.maturity.date) events.push({ date: l.accounting.npMaturity, label: "Accounting says maturity", kind: "conflict", tone: "risk", evidenceIds: l.accounting.npEv ? [l.accounting.npEv] : [] });
  if (l.extension.available && l.extension.extendedTo && !l.extensionDocs.some((e) => e.executed)) events.push({ date: l.extension.extendedTo, label: "Extended maturity if exercised", kind: "option", tone: "neutral", evidenceIds: l.extension.clause ? [l.extension.clause.ev] : [] });
  events.sort((a, b) => a.date.localeCompare(b.date));

  const docs = ds.documents.filter((d) => d.related.includes(l.id)).map(docSummary);
  return {
    loan: loanSummary(ds, l, rb.rx),
    terms,
    compare: { columns: ["accounting", "tracker", "documents"], rows: rec.rows },
    dscr: { value: dc.dscr, min: dc.min, period: dc.period, breach: dc.breach, missing: cov.missing },
    timeline: events,
    documents: docs,
    issues: res.issues,
    evidence: rb.rx.list(),
  };
}

/* ---------------------------------------------------------------- tenants */

function arFor(ds: Dataset, rx: Receipts, tenantId: string) {
  const { table, lines } = arLines(ds, rx, (r) => r.tenant_id === tenantId);
  const tot = (f: (l: (typeof lines)[number]) => ReturnType<typeof D>) => usd(sum(lines.map(f)));
  return {
    asOf: table ? (/(\d{4}-\d{2}-\d{2})/.exec(table.name)?.[1] ?? null) : null,
    rows: lines.map((l) => ({ property: l.property, current: usd(l.buckets.b0), d31_60: usd(l.buckets.b31), d61_90: usd(l.buckets.b61), d91_plus: usd(l.buckets.b91), total: usd(sum(Object.values(l.buckets))), evidenceId: l.ev })),
    current: tot((l) => l.buckets.b0),
    d31_60: tot((l) => l.buckets.b31),
    d61_90: tot((l) => l.buckets.b61),
    d91_plus: tot((l) => l.buckets.b91),
    overdue: tot((l) => [l.buckets.b31, l.buckets.b61, l.buckets.b91].filter((x) => x.compare(ZERO) > 0).reduce((a, b) => a.add(b), ZERO)),
    total: tot((l) => sum(Object.values(l.buckets))),
  };
}

function tenantRentRoll(ds: Dataset, tenantId: string) {
  const out: { row: CsvRow; month: string; table: NonNullable<RollView["table"]> }[] = [];
  for (const p of rowsOf(ds, "properties")) {
    const roll = latestRollFor(ds, str(p.code));
    for (const r of roll.rows) if (r.tenant_id === tenantId && isLeased(r)) out.push({ row: r, month: roll.month!, table: roll.table! });
  }
  return out;
}

function tenantSummary(ds: Dataset, rx: Receipts, t: CsvRow) {
  const id = str(t.tenant_id);
  const leases = rowsOf(ds, "leases").filter((l) => l.tenant_id === id);
  const rr = tenantRentRoll(ds, id);
  const ar = arFor(ds, rx, id);
  const wl = trackerItem(ds, "tenant_watchlist", (v) => v["Tenant ID"] === id);
  return {
    id,
    legalName: str(t.legal_name),
    dba: str(t.dba) || null,
    properties: [...new Set(leases.map((l) => str(l.property)))].sort(),
    activeLeases: leases.filter((l) => /active/i.test(str(l.status))).length,
    leaseCount: leases.length,
    leasedSf: usd(sum(rr.map((x) => str(x.row.area_sf)))).replace(/\.00$/, ""),
    annualBaseRent: usd(sum(rr.map((x) => str(x.row.monthly_base_rent))).multiply("12")),
    arTotal: ar.total,
    arOverdue: ar.overdue,
    ar91Plus: ar.d91_plus,
    watch: wl ? { status: str(wl.item.values.Status), group: wl.item.group, evidenceId: rx.item(wl.board, wl.item, ["Tenant ID", "Property", "Parent", "Status", "Note"]) } : null,
    evidenceIds: [...rr.map((x) => rx.row(x.table, x.row, RR_COLS)), ...ar.rows.map((r) => r.evidenceId)],
  };
}

/* ---------------------------------------------------------------- leases */

function leaseRows(ds: Dataset, rx: Receipts, filter: { property?: string; tenant?: string; status?: string }) {
  const lt = ds.tables.get("leases");
  const tenants = new Map(rowsOf(ds, "tenants").map((t) => [str(t.tenant_id), t]));
  const rolls = new Map<string, RollView>();
  const roll = (code: string) => {
    if (!rolls.has(code)) rolls.set(code, latestRollFor(ds, code));
    return rolls.get(code)!;
  };
  return (lt?.rows ?? [])
    .filter((l) => (!filter.property || l.property === filter.property) && (!filter.tenant || l.tenant_id === filter.tenant) && (!filter.status || str(l.status).toLowerCase() === filter.status.toLowerCase()))
    .map((l) => {
      const rv = roll(str(l.property));
      const rr = rv.rows.find((r) => r.lease_id === l.lease_id);
      const monthly = rr && str(rr.monthly_base_rent) ? usd(D(str(rr.monthly_base_rent))) : null;
      const end = str(l.end);
      return {
        leaseId: str(l.lease_id),
        property: str(l.property),
        tenantId: str(l.tenant_id),
        tenantName: str(tenants.get(str(l.tenant_id))?.legal_name) || null,
        suite: str(l.suite),
        areaSf: str(l.area_sf),
        start: str(l.start),
        end,
        leaseType: str(l.lease_type),
        status: str(l.status),
        moveOut: str(l.move_out) || null,
        monthlyBaseRent: monthly,
        annualBaseRent: monthly ? usd(D(monthly).multiply("12")) : null,
        rentRollMonth: rr ? rv.month : null,
        daysToExpiry: end && /active/i.test(str(l.status)) ? daysBetween(ds.asOf, end) : null,
        evidenceIds: [rx.row(lt!, l), ...(rr && rv.table ? [rx.row(rv.table, rr, RR_COLS)] : [])],
      };
    });
}

/* ---------------------------------------------------------------- sources */

function readManifest(ds: Dataset): { synthetic: boolean; company: string; generatedBy: string | null; files: Map<string, number> } {
  try {
    const m = JSON.parse(readFileSync(join(ds.root, "manifest.json"), "utf8")) as { synthetic?: boolean; company?: string; generated_by?: string; files?: { path: string; rows: number }[] };
    return { synthetic: m.synthetic === true, company: m.company ?? ds.company, generatedBy: m.generated_by ?? null, files: new Map((m.files ?? []).map((f) => [f.path, f.rows])) };
  } catch {
    return { synthetic: false, company: ds.company, generatedBy: null, files: new Map() };
  }
}

function sources(ds: Dataset) {
  const manifest = readManifest(ds);
  const want = asOfMonth(ds);
  const props = rowsOf(ds, "properties");
  const periodOf = (name: string) => /(\d{4}-\d{2}(?:-\d{2})?)$/.exec(name)?.[1] ?? null;
  type Gap = { kind: "stale" | "missing" | "unverified"; severity: Issue["severity"]; subject: string; text: string };

  // Accounting: files, monthly feeds per property vs the as-of month.
  const accFiles = [...ds.tables.values()].sort((a, b) => a.file.localeCompare(b.file)).map((t) => ({ file: t.file, recordType: t.recordType, period: periodOf(t.name), rows: t.rows.length, manifestRows: manifest.files.get(t.file) ?? null }));
  const accGaps: Gap[] = [];
  for (const p of props) {
    const code = str(p.code);
    for (const f of propertyFreshness(ds, code).issues) accGaps.push({ kind: f.kind, severity: f.severity, subject: `${str(p.name)} (${code})`, text: f.text });
  }
  for (const rt of ["ar_aging", "balance_sheet"]) {
    const t = latestTable(ds, rt);
    const per = t ? periodOf(t.name) : null;
    if (!t) accGaps.push({ kind: "missing", severity: "material", subject: rt, text: `No ${rt.replace(/_/g, " ")} export.` });
    else if (per && per.slice(0, 7) < want) accGaps.push({ kind: "stale", severity: "watch", subject: rt, text: `Latest ${rt.replace(/_/g, " ")} is ${per}; the data set is as of ${ds.asOf}.` });
  }
  const rrMonths = periodTables(ds, "rent_roll").map((t) => t.name.slice(10));
  const glMonths = periodTables(ds, "gl_detail").map((t) => t.name.slice(10));
  const coverage = props.map((p) => {
    const f = propertyFreshness(ds, str(p.code));
    return { property: str(p.code), name: str(p.name), rentRollMonth: f.rentRollMonth, glMonth: f.glMonth, current: f.issues.length === 0 };
  });

  // Tracker: board export time; items whose balance/updated date lags the as-of.
  const boards = [...ds.boards.values()].sort((a, b) => a.file.localeCompare(b.file));
  const trkGaps: Gap[] = [];
  for (const it of ds.boards.get("loan_master")?.items ?? []) {
    const balAsOf = str(it.values["Balance As Of"]);
    if (balAsOf && balAsOf < ds.asOf) trkGaps.push({ kind: "stale", severity: "watch", subject: it.name, text: `Loan Master balance is as of ${balAsOf} (last updated ${str(it.values["Last Updated"]) || "?"}); the data set is as of ${ds.asOf}.` });
  }

  // Documents: executed vs draft.
  const drafts = ds.documents.filter((d) => !d.executed);
  const docGaps: Gap[] = drafts.map((d) => ({ kind: "unverified", severity: "info", subject: d.title, text: "Not executed (no signatures): never used as authoritative for any term." }));
  const docLatest = ds.documents.map((d) => d.modified).filter(Boolean).sort().at(-1) ?? null;

  const health = (gaps: Gap[]) => (gaps.some((g) => g.severity === "material") ? "risk" : gaps.some((g) => g.severity === "watch") ? "watch" : "good");
  return {
    variant: ds.variant,
    asOf: ds.asOf,
    company: manifest.company,
    synthetic: manifest.synthetic,
    generatedBy: manifest.generatedBy,
    loadedAt: ds.loadedAt,
    systems: [
      {
        system: "accounting" as const,
        label: "Accounting",
        files: accFiles,
        fileCount: accFiles.length,
        rows: accFiles.reduce((a, f) => a + f.rows, 0),
        asOf: [rrMonths.at(-1), glMonths.at(-1)].filter(Boolean).sort().at(-1) ?? null,
        exportedAt: null,
        latest: { rentRoll: rrMonths.at(-1) ?? null, gl: glMonths.at(-1) ?? null },
        coverage,
        gaps: accGaps,
        health: health(accGaps),
      },
      {
        system: "tracker" as const,
        label: "Project tracker",
        files: boards.map((b) => ({ file: b.file, recordType: b.name, title: b.title, period: null, rows: b.items.length, exportedAt: b.exportedAt, updatedAt: b.updatedAt, manifestRows: manifest.files.get(b.file) ?? null })),
        fileCount: boards.length,
        rows: boards.reduce((a, b) => a + b.items.length, 0),
        asOf: null,
        exportedAt: boards.map((b) => b.exportedAt).filter(Boolean).sort().at(-1) ?? null,
        gaps: trkGaps,
        health: health(trkGaps),
      },
      {
        system: "documents" as const,
        label: "Document library",
        files: ds.documents.map((d) => ({ file: d.file, recordType: d.docType, title: d.title, period: d.signedDate ?? d.modified, rows: d.sections.length, executed: d.executed, docId: d.id })),
        fileCount: ds.documents.length,
        rows: ds.documents.reduce((a, d) => a + d.sections.length, 0),
        executed: ds.documents.length - drafts.length,
        drafts: drafts.length,
        asOf: docLatest,
        exportedAt: null,
        gaps: docGaps,
        health: health(docGaps),
      },
    ],
  };
}

/* ---------------------------------------------------------------- routes */

const evidence = (rx: Receipts): EvidenceRef[] => rx.list();
const strip = <T extends { _roll?: unknown }>(o: T): Omit<T, "_roll"> => {
  const { _roll: _, ...rest } = o;
  return rest;
};

export function recordsRoutes(app: Hono) {
  // v2 enterprise: governed views of the canonical store (routes/v2/records.ts); v1 below otherwise.
  recordsRoutesV2(app);
  app.get("/api/records/properties", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const rows = rowsOf(ds, "properties").map((p) => strip(propertyRow(ds, rx, p)));
    return c.json({ asOf: ds.asOf, variant: ds.variant, properties: rows, evidence: evidence(rx) });
  });

  app.get("/api/records/properties/:code", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const code = c.req.param("code");
    const p = rowsOf(ds, "properties").find((r) => r.code === code);
    if (!p) return c.json({ error: `No property with code ${code}.` }, 404);
    const row = propertyRow(ds, rx, p);
    const roll = row._roll;
    const rsf = D(str(p.rsf));
    const series = monthsBack(asOfMonth(ds), 12).map((m) => {
      const t = ds.tables.get(`rent_roll_${m}`);
      const rows = (t?.rows ?? []).filter((r) => r.property === code);
      if (!t || !rows.length) return { month: m, pct: null, leasedSf: null, evidenceIds: [] as string[] };
      const leased = sum(rows.filter(isLeased).map((r) => str(r.area_sf)));
      return { month: m, pct: pct(leased, rsf), leasedSf: usd(leased).replace(/\.00$/, ""), evidenceIds: [rx.row(t, rows[0]!, ["property", "unit", "status", "area_sf"], `Rent roll (${m}), ${code}`)] };
    });
    const rentRoll = roll.rows.map((r) => ({
      unit: str(r.unit),
      leaseId: str(r.lease_id) || null,
      tenantId: str(r.tenant_id) || null,
      tenantName: str(r.tenant_name) || null,
      status: str(r.status),
      areaSf: str(r.area_sf),
      monthlyBaseRent: str(r.monthly_base_rent) ? usd(D(str(r.monthly_base_rent))) : null,
      annualRentPsf: str(r.annual_rent_psf) || null,
      monthlyRecoveries: str(r.monthly_recoveries) ? usd(D(str(r.monthly_recoveries))) : null,
      leaseFrom: str(r.lease_from) || null,
      leaseTo: str(r.lease_to) || null,
      evidenceId: rx.row(roll.table!, r, RR_COLS),
    }));
    const loans = allLoans(ds, rx).filter((l) => l.collateral.includes(code)).map((l) => loanSummary(ds, l, rx));
    const documents = ds.documents.filter((d) => d.related.includes(code)).map(docSummary);
    const arT = latestTable(ds, "ar_aging");
    const arRows = (arT?.rows ?? []).filter((r) => r.property === code);
    const ar = { total: usd(sum(arRows.map((r) => str(r.total)))), d91_plus: usd(sum(arRows.map((r) => str(r.days_91_plus)))), evidenceIds: arRows.map((r) => rx.row(arT!, r)) };
    return c.json({ asOf: ds.asOf, variant: ds.variant, property: strip(row), rentRollMonth: roll.month, rentRoll, occupancySeries: series, loans, documents, receivables: ar, evidence: evidence(rx) });
  });

  app.get("/api/records/tenants", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const tenants = rowsOf(ds, "tenants").map((t) => tenantSummary(ds, rx, t));
    return c.json({ asOf: ds.asOf, variant: ds.variant, tenants, evidence: evidence(rx) });
  });

  app.get("/api/records/tenants/:id", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const id = c.req.param("id");
    const t = rowsOf(ds, "tenants").find((r) => r.tenant_id === id);
    if (!t) return c.json({ error: `No tenant with id ${id}.` }, 404);
    const fam = familyOf(ds, rx, [id]);
    const names = new Map(rowsOf(ds, "tenants").map((r) => [str(r.tenant_id), str(r.legal_name)]));
    const leases = leaseRows(ds, rx, { tenant: id });
    const leaseIds = leases.map((l) => l.leaseId);
    const documents = ds.documents.filter((d) => d.related.includes(id) || d.related.some((r) => leaseIds.includes(r))).map(docSummary);
    const wl = ds.boards.get("tenant_watchlist");
    const watch = (wl?.items ?? []).filter((it) => it.values["Tenant ID"] === id).map((it) => ({ status: str(it.values.Status), owner: str(it.values.Owner), note: str(it.values.Note), nextStep: str(it.values["Next Step"]), updatedAt: it.updatedAt, evidenceId: rx.item(wl!, it) }));
    return c.json({
      asOf: ds.asOf,
      variant: ds.variant,
      tenant: tenantSummary(ds, rx, t),
      leases,
      receivables: arFor(ds, rx, id),
      family: {
        parent: fam.parent,
        members: fam.tenantIds.map((tid) => ({ id: tid, name: names.get(tid) ?? tid })),
        // Only explicit links from the tracker watchlist or executed documents; tenant-register names are never used to infer a family.
        links: fam.links.map((l) => ({ tenantId: l.tenantId, parent: l.parent, system: l.system, how: l.how, evidenceId: l.ev })),
      },
      watchlist: watch,
      documents,
      evidence: evidence(rx),
    });
  });

  app.get("/api/records/leases", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const q = c.req.query();
    const leases = leaseRows(ds, rx, { ...(q.property ? { property: q.property } : {}), ...(q.tenant ? { tenant: q.tenant } : {}), ...(q.status ? { status: q.status } : {}) });
    return c.json({ asOf: ds.asOf, variant: ds.variant, leases, evidence: evidence(rx) });
  });

  app.get("/api/records/loans", (c) => {
    const ds = activeDataset();
    const rx = new Receipts(ds);
    const loans = allLoans(ds, rx).map((l) => loanSummary(ds, l, rx));
    return c.json({ asOf: ds.asOf, variant: ds.variant, loans, evidence: evidence(rx) });
  });

  app.get("/api/records/loans/:id", (c) => {
    const ds = activeDataset();
    const id = c.req.param("id");
    const detail = loanDetail(ds, id);
    if (!detail) return c.json({ error: `No loan ${id} in the Loan Master.` }, 404);
    return c.json({ asOf: ds.asOf, variant: ds.variant, ...detail });
  });

  app.get("/api/records/documents", (c) => {
    const ds = activeDataset();
    const type = c.req.query("type");
    const related = c.req.query("related");
    const docs = ds.documents.filter((d) => (!type || d.docType === type) && (!related || d.related.includes(related))).map(docSummary);
    return c.json({ asOf: ds.asOf, variant: ds.variant, types: [...new Set(ds.documents.map((d) => d.docType))].sort(), documents: docs });
  });

  app.get("/api/records/documents/:docId", (c) => {
    const ds = activeDataset();
    const d = ds.documents.find((x) => x.id === c.req.param("docId"));
    if (!d) return c.json({ error: `No document ${c.req.param("docId")}.` }, 404);
    const rx = new Receipts(ds);
    const sections = d.sections.map((s) => ({ ...s, evidenceId: rx.clause(d, s.ref) }));
    return c.json({ asOf: ds.asOf, variant: ds.variant, document: { ...docSummary(d), frontMatter: { id: d.id, title: d.title, doc_type: d.docType, executed: d.executed, signed_date: d.signedDate, modified: d.modified, parties: d.parties, related: d.related, sharepoint_path: d.sharepointPath }, body: d.body, sections }, evidence: evidence(rx) });
  });

  app.get("/api/sources", (c) => c.json(sources(activeDataset())));
}

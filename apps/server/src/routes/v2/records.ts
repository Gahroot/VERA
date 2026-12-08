/**
 * Records & sources on the v2 enterprise: the same response shapes as routes/records.ts, read from
 * the canonical store's governed views (as_of applied) with lineage evidence on every figure, and
 * the source health from the manifest and the catalog (no raw file is parsed per request).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidenceRef, Issue } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import type { Context, Hono, Next } from "hono";
import { dataRoot, isV2Root } from "../../data-root.js";
import { activeDatasetInfo } from "../../engine/dataset.js";
import { catalog } from "../../store/catalog.js";
import { money, toDec } from "../../store/decimal.js";
import { getStore } from "../../store/index.js";
import { Reader, type Row, str } from "../../store/reader.js";
import { type Base, addMonths, v2Base } from "../../tools/briefing/v2/checks.js";

const ZERO = toDec("0")!;
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;
const pos = (v: unknown) => (D(v).compare(ZERO) > 0 ? D(v) : ZERO);
const sum = (xs: unknown[]) => xs.reduce<Decimal>((a, x) => a.add(D(x)), ZERO);
const sf = (d: Decimal) => d.toFixed(0, "half-up");
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const pct1 = (n: Decimal, d: Decimal) => (d.isZero() ? null : n.multiply("100").divide(d, { scale: 1, rounding: "half-up" }).toFixed(1));
const isLeased = (r: Row) => /occupied|leased/i.test(str(r.status) ?? "");

/** One request's reads: governed queries, evidence for lineage ids and for metric rows. */
class Ctx {
  readonly b: Base;
  readonly r: Reader;
  private readonly ev = new Map<string, EvidenceRef>();
  constructor() {
    const store = getStore();
    const access = store.access({});
    this.b = v2Base(store, access);
    this.r = new Reader(store, access);
  }
  q(sql: string, ...p: (string | number | null)[]): Row[] {
    return this.r.q(sql, ...p);
  }
  cite(lids: unknown[], max = 25): string[] {
    return this.r.cite(lids, max);
  }
  /** Evidence ids already resolved by the briefing base (metric rows). */
  use(ids: string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      const e = this.b.ev.get(id);
      if (e) {
        this.ev.set(id, e);
        out.push(id);
      }
    }
    return out;
  }
  evidence(): EvidenceRef[] {
    for (const e of this.r.evidence()) this.ev.set(e.id, e);
    return [...this.ev.values()];
  }
}

/* ------------------------------------------------------------- shared reads */

function latestRoll(x: Ctx, where = "", ...p: string[]): Row[] {
  return x.q(`SELECT r._lid, r.month, r.property_code, r.unit, r.lease_id, r.tenant_id, r.tenant_name, r.status, r.area_sf, r.monthly_base_rent, r.monthly_recoveries, r.annual_rent_psf, r.lease_from, r.lease_to FROM rent_roll r JOIN (SELECT property_code AS pc, max(month) AS m FROM rent_roll GROUP BY property_code) l ON r.property_code = l.pc AND r.month = l.m ${where}`, ...p);
}

function glMonths(x: Ctx): Map<string, string> {
  return new Map(x.q("SELECT property_code, max(period) AS m FROM gl GROUP BY property_code").filter((r) => str(r.m)).map((r) => [String(r.property_code), String(r.m)]));
}

function closedThrough(b: Base): string | null {
  const n = new Map<string, number>();
  for (const c of b.close) if (c.latestClosed) n.set(c.latestClosed, (n.get(c.latestClosed) ?? 0) + 1);
  return [...n.entries()].sort((a, c) => c[1] - a[1] || c[0].localeCompare(a[0]))[0]?.[0] ?? null;
}

function freshness(x: Ctx, code: string, gl: Map<string, string>) {
  const b = x.b;
  const portfolioRr = [...b.rentRoll.values()].sort().at(-1) ?? null;
  const through = closedThrough(b);
  const rr = b.rentRoll.get(code) ?? null;
  const glM = gl.get(code) ?? null;
  const closed = b.close.find((c) => c.code === code)?.latestClosed ?? null;
  const issues: { kind: "stale" | "missing"; severity: Issue["severity"]; feed: string; latest: string | null; text: string }[] = [];
  if (b.disposed.has(code)) return { rentRollMonth: rr, glMonth: glM, closedThrough: closed, issues };
  if (!rr) issues.push({ kind: "missing", severity: "material", feed: "rent_roll", latest: null, text: "No rent roll covers this property." });
  else if (portfolioRr && rr < portfolioRr) issues.push({ kind: "stale", severity: "watch", feed: "rent_roll", latest: rr, text: `Latest rent roll is ${rr}; the portfolio's is ${portfolioRr}. Occupancy and rent are as of ${rr}.` });
  if (!glM) issues.push({ kind: "missing", severity: "material", feed: "gl_detail", latest: null, text: "No general ledger activity at all." });
  if (through && (!closed || closed < through)) issues.push({ kind: "stale", severity: "watch", feed: "close", latest: closed, text: `Books closed only through ${closed ?? "no period"}; the portfolio is closed through ${through}. Later figures are missing, not zero.` });
  return { rentRollMonth: rr, glMonth: glM, closedThrough: closed, issues };
}

function docSummary(d: Row, sections: Map<string, number>) {
  const id = String(d.doc_id);
  const executed = Number(d.executed) === 1;
  return {
    id,
    title: str(d.title) ?? id,
    docType: str(d.doc_type) ?? "document",
    executed,
    status: executed ? "executed" : "draft",
    signedDate: str(d.signed_date),
    modified: str(d.uploaded_at) ?? "",
    parties: [] as string[],
    related: (str(d.related) ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean),
    file: str(d.file) ?? "",
    sharepointPath: str(d.file) ?? "",
    sectionCount: sections.get(id) ?? 0,
  };
}

const DOC_COLS = "_lid, doc_id, title, doc_type, executed, signed_date, uploaded_at, related, property_code, loan_id, tenant_id, file";
function sectionCounts(x: Ctx): Map<string, number> {
  return new Map(x.q("SELECT doc_id, count(*) AS n FROM clauses GROUP BY doc_id").map((r) => [String(r.doc_id), Number(r.n)]));
}
function docsRelated(x: Ctx, id: string): Row[] {
  return x.q(`SELECT ${DOC_COLS} FROM documents WHERE property_code = ? OR loan_id = ? OR tenant_id = ? OR (',' || replace(related, ';', ',') || ',') LIKE ? ORDER BY signed_date`, id, id, id, `%,${id},%`);
}

/* ---------------------------------------------------------------- properties */

function propertyRows(x: Ctx, only?: string) {
  const b = x.b;
  const gl = glMonths(x);
  const occ = new Map(b.occ.rows.filter((r) => r.key !== "TOTAL").map((r) => [r.key, r]));
  const loansBy = new Map<string, string[]>();
  for (const l of b.loans) if (/active|matured|default/i.test(l.status)) for (const c of l.collateral) loansBy.set(c, [...(loansBy.get(c) ?? []), l.id]);
  const props = only ? x.q("SELECT _lid, property_code, name, city, state, property_type, rsf, owner_llc, status FROM properties WHERE property_code = ?", only) : x.q("SELECT _lid, property_code, name, city, state, property_type, rsf, owner_llc, status FROM properties ORDER BY property_code");
  return props.map((p) => {
    const code = String(p.property_code);
    const o = occ.get(code);
    const owner = b.owners.get(code);
    const occEv = o ? x.use(o.evidenceIds) : [];
    return {
      code,
      name: str(p.name) ?? code,
      city: str(p.city) ?? "",
      state: str(p.state) ?? "",
      type: str(p.property_type) ?? "",
      rsf: str(p.rsf) ?? "",
      ownerLlc: str(p.owner_llc) ?? "",
      status: str(p.status),
      occupancy: o ? { pct: o.values.physical_occupancy_pct ?? null, leasedSf: o.values.occupied_sf ?? null, rsf: o.values.total_sf ?? str(p.rsf), month: o.values.month ?? null, evidenceIds: occEv } : null,
      annualBaseRent: o ? { value: o.values.annual_base_rent ?? null, month: o.values.month ?? null, evidenceIds: occEv } : null,
      loanIds: loansBy.get(code) ?? [],
      assetManager: owner?.assetManager || null,
      propertyManager: owner?.propertyManager || null,
      freshness: freshness(x, code, gl),
      evidenceIds: [...x.cite([p._lid], 1), ...(owner?.evidenceId ? x.use([owner.evidenceId]) : [])],
    };
  });
}

/* -------------------------------------------------------------------- loans */

function loanSummaries(x: Ctx, ids?: string[]) {
  const b = x.b;
  const want = ids ? new Set(ids) : null;
  const terms = new Map<string, Row[]>();
  for (const t of x.q("SELECT _lid, loan_id, field, value, doc_id, clause_ref, effective_date FROM loan_terms WHERE executed = 1 ORDER BY effective_date")) terms.set(String(t.loan_id), [...(terms.get(String(t.loan_id)) ?? []), t]);
  const trk = new Map(x.q("SELECT _lid, loan_id, maturity_date, current_balance, balance_as_of, rate_type, index_name, spread, fixed_rate, all_in_rate, amortization, extension_status, covenants, guarantor, rate_cap_expiry FROM loan_tracker").map((r) => [String(r.loan_id), r]));
  const reg = new Map(x.q("SELECT _lid, loan_id, rate_type, fixed_rate, index_name, spread, maturity_date, original_amount FROM loans").map((r) => [String(r.loan_id), r]));
  const conflicts = new Map<string, typeof b.maturityRecon.mismatches>();
  for (const m of b.maturityRecon.mismatches) if (m.kind === "value_mismatch") conflicts.set(m.key, [...(conflicts.get(m.key) ?? []), m]);
  const cov = new Map<string, typeof b.cov.rows>();
  for (const r of b.cov.rows) if (r.values.loan_id) cov.set(r.values.loan_id, [...(cov.get(r.values.loan_id) ?? []), r]);
  return b.loans
    .filter((l) => !want || want.has(l.id))
    .map((l) => {
      const t = trk.get(l.id);
      const g = reg.get(l.id);
      const ts = terms.get(l.id) ?? [];
      const term = (f: string) => ts.filter((r) => r.field === f).at(-1);
      const fixed = term("fixed_rate_pct");
      const spread = term("spread_pct");
      const rate = fixed ? { text: `${fixed.value}% fixed`, ev: x.cite([fixed._lid], 1) } : spread ? { text: `${str(g?.index_name) ?? "index"} + ${spread.value}%`, ev: x.cite([spread._lid], 1) } : null;
      const dscr = (cov.get(l.id) ?? []).find((r) => r.values.covenant === "dscr");
      const issues: Issue[] = (conflicts.get(l.id.toUpperCase()) ?? []).map((m, i) => ({ id: `${l.id}.c${i + 1}`, kind: "conflict", severity: "material", text: `${m.field} disagrees: ${m.values.map((v) => `${v.source} ${v.value ?? "none"}`).join(", ")}; governing ${m.governing ?? "?"}.`, evidenceIds: x.use(m.values.flatMap((v) => v.evidenceIds)) }));
      const tBal = str(t?.balance_as_of);
      if (t && tBal && l.balanceMonth && tBal.slice(0, 7) < l.balanceMonth && /active/i.test(l.status)) issues.push({ id: `${l.id}.stale`, kind: "stale", severity: "watch", text: `Loan Master balance is as of ${tBal}; accounting has ${l.balanceMonth}.`, evidenceIds: x.cite([t._lid], 1) });
      return {
        id: l.id,
        lender: l.lender,
        collateral: l.collateral,
        status: l.status,
        balance: l.balance ? money(l.balance) : null,
        balanceAsOf: l.balanceMonth,
        classification: null as string | null,
        rate: rate?.text ?? (str(t?.rate_type) ? (/float/i.test(String(t!.rate_type)) ? `${str(t!.index_name) ?? ""} + ${str(t!.spread) ?? ""}` : `${str(t!.fixed_rate) ?? ""} fixed`) : null),
        rateSource: rate ? "documents" : "tracker",
        maturity: l.maturity,
        maturitySource: l.maturitySource,
        maturityWhy: l.maturitySource === "documents" ? "Latest executed loan document" : l.maturitySource === "accounting" ? "Accounting loan register (no executed document term)" : "Tracker only",
        trackerMaturity: str(t?.maturity_date),
        accountingMaturity: str(g?.maturity_date),
        maturityConflict: (conflicts.get(l.id.toUpperCase()) ?? []).some((m) => m.field === "maturity"),
        daysToMaturity: l.maturity ? daysBetween(x.b.asOf, l.maturity) : null,
        minDscr: dscr?.values.threshold ?? null,
        dscr: dscr ? { value: dscr.values.value ?? null, status: dscr.values.status ?? null, evidenceIds: x.use(dscr.evidenceIds) } : null,
        executedAgreement: ts.length > 0,
        extensionStatus: l.extension,
        conflictCount: issues.filter((i) => i.kind === "conflict" || i.kind === "stale").length,
        issues,
        evidenceIds: [...x.use([...l.registerEv, ...l.balanceEv]), ...(rate?.ev ?? [])],
        _terms: ts,
        _trk: t,
        _reg: g,
        _cov: cov.get(l.id) ?? [],
      };
    });
}
type LoanSum = ReturnType<typeof loanSummaries>[number];
const publicLoan = (l: LoanSum) => {
  const { _terms: _a, _trk: _b, _reg: _c, _cov: _d, ...rest } = l;
  return rest;
};

function loanDetail(x: Ctx, id: string) {
  const l = loanSummaries(x, [id])[0];
  if (!l) return null;
  const t = l._trk;
  const trkEv = t ? x.cite([t._lid], 1) : [];
  const termRows = l._terms.map((r) => ({ field: `${String(r.field).replace(/_/g, " ")} (executed ${r.doc_id} ${r.clause_ref ?? ""})`.trim(), value: str(r.value), system: "documents" as const, basis: `Effective ${r.effective_date ?? "?"}`, evidenceIds: x.cite([r._lid], 1), conflict: false }));
  const trkField = (label: string, col: string) => ({ field: label, value: t ? str(t[col]) : null, system: "tracker" as const, basis: "Loan Master", evidenceIds: trkEv, conflict: false });
  const terms = [
    { field: "Lender", value: l.lender || null, system: "accounting" as const, basis: "Loan register", evidenceIds: l.evidenceIds.slice(0, 1), conflict: false },
    { field: "Balance", value: l.balance, system: "accounting" as const, basis: `Notes payable ${l.balanceAsOf ?? ""}`.trim(), evidenceIds: l.evidenceIds, conflict: false },
    { field: "Maturity", value: l.maturity, system: (l.maturitySource ?? "accounting") as "documents" | "accounting" | "tracker", basis: l.maturityWhy, evidenceIds: l.evidenceIds, conflict: l.maturityConflict },
    ...termRows,
    trkField("Tracker balance", "current_balance"),
    trkField("Maturity (tracker)", "maturity_date"),
    trkField("Rate (tracker)", "all_in_rate"),
    trkField("Amortization (tracker)", "amortization"),
    trkField("Extension (tracker)", "extension_status"),
    trkField("Covenants (tracker)", "covenants"),
    trkField("Guarantor", "guarantor"),
  ].filter((r) => r.value !== null);
  const recon = x.b.maturityRecon.mismatches.filter((m) => m.key === id.toUpperCase());
  const compareRows = recon.map((m) => {
    const by = (s: string) => m.values.find((v) => v.source === s)?.value ?? null;
    return { label: m.field, cells: [by("accounting"), by("tracker"), by("documents")], agree: false, evidenceIds: x.use(m.values.flatMap((v) => v.evidenceIds)) };
  });
  const dscr = l._cov.find((r) => r.values.covenant === "dscr");
  const events: { date: string; label: string; kind: string; tone: "neutral" | "good" | "watch" | "risk"; evidenceIds: string[] }[] = [];
  for (const r of l._terms) if (r.field === "maturity_date" && str(r.effective_date)) events.push({ date: String(r.effective_date), label: `Executed ${r.doc_id}: maturity ${r.value}`, kind: "signed", tone: "neutral", evidenceIds: x.cite([r._lid], 1) });
  events.push({ date: x.b.asOf, label: "As of", kind: "asof", tone: "neutral", evidenceIds: [] });
  if (l.maturity) events.push({ date: l.maturity, label: `Maturity (${l.maturitySource})`, kind: "maturity", tone: l.maturity <= addMonths(x.b.asOf, 12) ? "risk" : "watch", evidenceIds: l.evidenceIds });
  if (l.trackerMaturity && l.trackerMaturity !== l.maturity) events.push({ date: l.trackerMaturity, label: "Tracker says maturity", kind: "conflict", tone: "risk", evidenceIds: trkEv });
  const cap = t ? str(t.rate_cap_expiry) : null;
  if (cap) events.push({ date: cap, label: "Rate cap expires (tracker)", kind: "cap", tone: l.maturity && cap < l.maturity ? "risk" : "neutral", evidenceIds: trkEv });
  events.sort((a, b) => a.date.localeCompare(b.date));
  const sections = sectionCounts(x);
  return {
    loan: publicLoan(l),
    terms,
    compare: { columns: ["accounting", "tracker", "documents"], rows: compareRows },
    covenants: l._cov.map((r) => ({ covenant: r.values.covenant ?? null, value: r.values.value ?? null, threshold: r.values.threshold ?? null, cushion: r.values.cushion ?? null, status: r.values.status ?? null, definition: r.values.definition ?? null, evidenceIds: x.use(r.evidenceIds) })),
    dscr: { value: dscr?.values.value ?? null, min: dscr?.values.threshold ?? null, period: x.b.cov.period, breach: dscr?.values.status === "breach", missing: dscr ? [] : ["No executed DSCR covenant tested"] },
    timeline: events,
    documents: docsRelated(x, id).map((d) => docSummary(d, sections)),
    issues: l.issues,
    evidence: x.evidence(),
  };
}

/* ------------------------------------------------------------------ tenants */

function agingLines(x: Ctx) {
  return x.b.aging.rows.filter((r) => r.key !== "TOTAL" && r.values.tenant_id);
}

function tenantSummaries(x: Ctx, only?: string) {
  const tenants = only ? x.q("SELECT _lid, tenant_id, legal_name, dba, parent_name FROM tenants WHERE tenant_id = ?", only) : x.q("SELECT _lid, tenant_id, legal_name, dba, parent_name FROM tenants ORDER BY tenant_id");
  const leases = new Map<string, Row[]>();
  for (const l of only ? x.q("SELECT property_code, tenant_id, status FROM leases WHERE tenant_id = ?", only) : x.q("SELECT property_code, tenant_id, status FROM leases")) leases.set(String(l.tenant_id), [...(leases.get(String(l.tenant_id)) ?? []), l]);
  const roll = new Map<string, Row[]>();
  for (const r of only ? latestRoll(x, "WHERE r.tenant_id = ?", only) : latestRoll(x)) if (str(r.tenant_id) && isLeased(r)) roll.set(String(r.tenant_id), [...(roll.get(String(r.tenant_id)) ?? []), r]);
  const ar = new Map<string, ReturnType<typeof agingLines>>();
  for (const a of agingLines(x)) ar.set(a.values.tenant_id!, [...(ar.get(a.values.tenant_id!) ?? []), a]);
  const watch = new Map<string, Row>();
  for (const w of x.q("SELECT _lid, tenant_id, status, item_group FROM watchlist")) if (str(w.tenant_id)) watch.set(String(w.tenant_id), w);
  return tenants.map((t) => {
    const id = String(t.tenant_id);
    const ls = leases.get(id) ?? [];
    const rr = roll.get(id) ?? [];
    const lines = ar.get(id) ?? [];
    const w = watch.get(id);
    const overdue = lines.reduce((a, l) => a.add(pos(l.values.b31_60)).add(pos(l.values.b61_90)).add(pos(l.values.b91_plus)), ZERO);
    return {
      id,
      legalName: str(t.legal_name) ?? id,
      dba: str(t.dba),
      parentName: str(t.parent_name),
      properties: [...new Set(ls.map((l) => String(l.property_code)))].sort(),
      activeLeases: ls.filter((l) => /active/i.test(str(l.status) ?? "")).length,
      leaseCount: ls.length,
      leasedSf: sf(sum(rr.map((r) => r.area_sf))),
      annualBaseRent: money(sum(rr.map((r) => r.monthly_base_rent)).multiply("12")),
      arTotal: money(lines.reduce((a, l) => a.add(D(l.values.overdue)).add(D(l.values.credit_balance)), ZERO)),
      arOverdue: money(overdue),
      ar91Plus: money(lines.reduce((a, l) => a.add(pos(l.values.b91_plus)), ZERO)),
      watch: w ? { status: str(w.status) ?? "", group: str(w.item_group) ?? "", evidenceId: x.cite([w._lid], 1)[0] ?? null } : null,
      evidenceIds: [...x.cite([t._lid], 1), ...x.cite(rr.map((r) => r._lid), 10), ...x.use(lines.flatMap((l) => l.evidenceIds))],
    };
  });
}

function receivablesFor(x: Ctx, id: string) {
  const lines = agingLines(x).filter((l) => l.values.tenant_id === id);
  const tot = (k: string) => money(lines.reduce((a, l) => a.add(D(l.values[k])), ZERO));
  return {
    asOf: x.b.aging.period || null,
    rows: lines.map((l) => ({ property: l.values.property_code ?? "", current: l.values.b0_30 ?? "0.00", d31_60: l.values.b31_60 ?? "0.00", d61_90: l.values.b61_90 ?? "0.00", d91_plus: l.values.b91_plus ?? "0.00", total: money(sum([l.values.b0_30, l.values.b31_60, l.values.b61_90, l.values.b91_plus])), evidenceId: x.use(l.evidenceIds)[0] ?? null })),
    current: tot("b0_30"),
    d31_60: tot("b31_60"),
    d61_90: tot("b61_90"),
    d91_plus: tot("b91_plus"),
    overdue: money(lines.reduce((a, l) => a.add(pos(l.values.b31_60)).add(pos(l.values.b61_90)).add(pos(l.values.b91_plus)), ZERO)),
    total: money(lines.reduce((a, l) => a.add(sum([l.values.b0_30, l.values.b31_60, l.values.b61_90, l.values.b91_plus])), ZERO)),
  };
}

/* ------------------------------------------------------------------- leases */

function leaseRows(x: Ctx, f: { property?: string | undefined; tenant?: string | undefined; status?: string | undefined }) {
  const where: string[] = [];
  const p: string[] = [];
  if (f.property) (where.push("l.property_code = ?"), p.push(f.property));
  if (f.tenant) (where.push("l.tenant_id = ?"), p.push(f.tenant));
  if (f.status) (where.push("lower(l.status) = lower(?)"), p.push(f.status));
  const rows = x.q(`SELECT l._lid, l.lease_id, l.property_code, l.tenant_id, t.legal_name, l.suite, l.area_sf, l.start_date, l.end_date, l.lease_type, l.status, l.move_out FROM leases l LEFT JOIN tenants t ON t.tenant_id = l.tenant_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.lease_id`, ...p);
  const roll = new Map<string, Row>();
  for (const r of f.property ? latestRoll(x, "WHERE r.property_code = ?", f.property) : f.tenant ? latestRoll(x, "WHERE r.tenant_id = ?", f.tenant) : latestRoll(x)) if (str(r.lease_id)) roll.set(String(r.lease_id), r);
  return rows.map((l) => {
    const rr = roll.get(String(l.lease_id));
    const monthly = rr && toDec(rr.monthly_base_rent) ? money(D(rr.monthly_base_rent)) : null;
    const end = str(l.end_date) ?? "";
    return {
      leaseId: String(l.lease_id),
      property: String(l.property_code ?? ""),
      tenantId: String(l.tenant_id ?? ""),
      tenantName: str(l.legal_name),
      suite: str(l.suite) ?? "",
      areaSf: str(l.area_sf) ?? "",
      start: str(l.start_date) ?? "",
      end,
      leaseType: str(l.lease_type) ?? "",
      status: str(l.status) ?? "",
      moveOut: str(l.move_out),
      monthlyBaseRent: monthly,
      annualBaseRent: monthly ? money(D(monthly).multiply("12")) : null,
      rentRollMonth: rr ? str(rr.month) : null,
      daysToExpiry: end && /active/i.test(str(l.status) ?? "") ? daysBetween(x.b.asOf, end) : null,
      evidenceIds: [...x.cite([l._lid], 1), ...(rr ? x.cite([rr._lid], 1) : [])],
    };
  });
}

/* ------------------------------------------------------------------ sources */

interface Manifest {
  synthetic?: boolean;
  company?: string;
  generated_by?: string;
  books_closed_through?: string;
  files?: { path: string; rows: number; bytes?: number }[];
}
const manifests = new Map<string, Manifest>();
function manifest(root: string): Manifest {
  let m = manifests.get(root);
  if (!m) {
    try {
      m = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as Manifest;
    } catch {
      m = {};
    }
    manifests.set(root, m);
  }
  return m;
}

/**
 * Rows of the tracker_items view (item × column values in force at as_of) and the items behind them.
 * Same filter as the view, grouped before the join (the view itself joins 47k cells row by row).
 * Cached per store and as_of: a loaded store never changes.
 */
const trackerCache = new WeakMap<object, Map<string, { cells: number; items: number }>>();
function trackerCounts(x: Ctx): { cells: number; items: number } {
  const store = getStore();
  let m = trackerCache.get(store);
  if (!m) trackerCache.set(store, (m = new Map()));
  const hit = m.get(x.b.asOf);
  if (hit) return hit;
  const r = x.q("SELECT sum(c.n) AS n, count(*) AS items FROM trk_items i JOIN (SELECT board, item_id, count(*) AS n FROM trk_cells WHERE (known_from IS NULL OR known_from <= vera_asof()) AND (known_to IS NULL OR known_to > vera_asof()) GROUP BY board, item_id) c ON c.board = i.board AND c.item_id = i.item_id WHERE vera_ok(i.created_at, i._prop, i._restricted)")[0];
  const out = { cells: Number(r?.n ?? 0), items: Number(r?.items ?? 0) };
  m.set(x.b.asOf, out);
  return out;
}

function sources(x: Ctx) {
  const b = x.b;
  const root = dataRoot();
  const m = manifest(root);
  const info = activeDatasetInfo();
  const files = m.files ?? [];
  const periodOf = (p: string) => /(\d{4}-\d{2}(?:-\d{2})?)\.\w+$/.exec(p)?.[1] ?? null;
  const recordOf = (p: string) => (p.split("/").at(-1) ?? p).replace(/\.\w+$/, "").replace(/_\d{4}-\d{2}(-\d{2})?$/, "");
  const sys = (s: string) => files.filter((f) => f.path.startsWith(`${s}/`));
  type Gap = { kind: "stale" | "missing" | "unverified"; severity: Issue["severity"]; subject: string; text: string; detail?: string };
  const gl = glMonths(x);
  const codes = [...b.names.keys()].filter((c) => !b.disposed.has(c)).sort();
  const accGaps: Gap[] = [];
  const coverage = codes.map((code) => {
    const f = freshness(x, code, gl);
    for (const i of f.issues) accGaps.push({ kind: i.kind, severity: i.severity, subject: `${b.names.get(code)} (${code})`, text: i.text });
    return { property: code, name: b.names.get(code) ?? code, rentRollMonth: f.rentRollMonth, glMonth: f.glMonth, closedThrough: f.closedThrough, current: f.issues.length === 0 };
  });
  const latestAging = b.aging.period || null;
  if (!latestAging) accGaps.push({ kind: "missing", severity: "material", subject: "ar_aging", text: "No receivables aging report at or before the as-of date." });
  const trkGaps: Gap[] = [];
  const through = closedThrough(b);
  // One gap per Loan Master balance date older than the last close (not one card per loan).
  const staleBy = new Map<string, string[]>();
  for (const [id, d] of b.trackerBalanceAsOf) if (through && d.slice(0, 7) < through && b.loans.some((l) => l.id === id && /active/i.test(l.status))) staleBy.set(d.slice(0, 10), [...(staleBy.get(d.slice(0, 10)) ?? []), id]);
  for (const [d, ids] of [...staleBy.entries()].sort((a, c) => c[1].length - a[1].length || a[0].localeCompare(c[0]))) {
    ids.sort();
    trkGaps.push({ kind: "stale", severity: "watch", subject: `Loan Master balances as of ${d}`, text: `Loan Master balances as of ${d} for ${ids.length} loan${ids.length === 1 ? "" : "s"}; books closed through ${through}. Accounting balances are used.`, detail: ids.join(", ") });
  }
  const drafts = x.q("SELECT doc_id, title FROM documents WHERE executed = 0");
  const docGaps: Gap[] = drafts.map((d) => ({ kind: "unverified", severity: "info", subject: str(d.title) ?? String(d.doc_id), text: "Not executed: never used as authoritative for any term." }));
  const docCount = Number(x.q("SELECT count(*) AS n FROM documents")[0]?.n ?? 0);
  const docLatest = str(x.q("SELECT max(uploaded_at) AS m FROM documents")[0]?.m);
  const clauseCount = Number(x.q("SELECT count(*) AS n FROM clauses")[0]?.n ?? 0);
  const tracker = trackerCounts(x);
  const itemCount = tracker.cells;
  const boards = [...getStore().raw.boards.values()];
  const boardByFile = new Map(boards.map((bd) => [`tracker/${bd.name}.json`, bd]));
  const exported = boards.map((bd) => bd.exportedAt).filter((e) => e && e.slice(0, 10) <= b.asOf).sort().at(-1) ?? null;
  const lastActivity = str(x.q("SELECT max(changed_at) AS m FROM activity_log")[0]?.m);
  const health = (g: Gap[]) => (g.some((x) => x.severity === "material") ? "risk" : g.some((x) => x.severity === "watch") ? "watch" : "good");
  const store = getStore();
  const cat = catalog(store, store.access({}), { counts: false });
  const views = (system: string) => cat.views.filter((v) => store.views.get(v.name)?.system === system).map((v) => ({ name: v.name, available: v.available, meaning: v.meaning }));
  const rows = (fs: typeof files) => fs.reduce((a, f) => a + (f.rows ?? 0), 0);
  const acc = sys("accounting");
  const trk = sys("tracker");
  const docs = sys("documents");
  return {
    variant: info.variant,
    asOf: b.asOf,
    company: m.company ?? info.company,
    synthetic: m.synthetic === true,
    generatedBy: m.generated_by ?? null,
    loadedAt: new Date(Date.now() - store.loadMs).toISOString(),
    booksClosedThrough: through,
    systems: [
      { system: "accounting" as const, label: "Accounting", files: acc.map((f) => ({ file: f.path, recordType: recordOf(f.path), period: periodOf(f.path), rows: f.rows, manifestRows: f.rows })), fileCount: acc.length, rows: rows(acc), asOf: [...b.rentRoll.values()].sort().at(-1) ?? null, exportedAt: null, latest: { rentRoll: [...b.rentRoll.values()].sort().at(-1) ?? null, gl: [...gl.values()].sort().at(-1) ?? null, aging: latestAging, closedThrough: through }, coverage, gaps: accGaps, health: health(accGaps), views: views("accounting") },
      { system: "tracker" as const, label: "Project tracker", files: trk.map((f) => { const bd = boardByFile.get(f.path); return { file: f.path, recordType: recordOf(f.path), title: bd?.title ?? recordOf(f.path).replace(/_/g, " "), period: null, rows: bd?.items ?? f.rows ?? null, exportedAt: bd?.exportedAt ?? null, updatedAt: null, manifestRows: f.rows }; }), fileCount: trk.length, rows: itemCount, asOf: null, exportedAt: exported ?? lastActivity, lastActivity, items: tracker.items, gaps: trkGaps, health: health(trkGaps), views: views("tracker") },
      { system: "documents" as const, label: "Document library", files: docs.map((f) => ({ file: f.path, recordType: "document", title: (f.path.split("/").at(-1) ?? f.path).replace(/\.md$/, ""), period: null, rows: f.rows })), fileCount: docs.length, rows: clauseCount, documents: docCount, executed: docCount - drafts.length, drafts: drafts.length, asOf: docLatest, exportedAt: null, gaps: docGaps, health: health(docGaps), views: views("documents") },
    ],
  };
}

/* ------------------------------------------------------------------- routes */

type H = (c: Context) => Response | Promise<Response>;
/** Register a v2 handler ahead of the v1 one: it answers only when the data root is v2. */
function v2(app: Hono, path: string, h: H) {
  app.get(path, async (c: Context, next: Next) => {
    if (!isV2Root()) return next();
    return h(c);
  });
}

export function recordsRoutesV2(app: Hono): void {
  v2(app, "/api/records/properties", (c) => {
    const x = new Ctx();
    const properties = propertyRows(x);
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, properties, evidence: x.evidence() });
  });

  v2(app, "/api/records/properties/:code", (c) => {
    const x = new Ctx();
    const code = c.req.param("code") ?? "";
    const row = propertyRows(x, code)[0];
    if (!row) return c.json({ error: `No property with code ${code}.` }, 404);
    const roll = latestRoll(x, "WHERE r.property_code = ?", code);
    const rentRoll = roll.map((r) => ({ unit: str(r.unit) ?? "", leaseId: str(r.lease_id), tenantId: str(r.tenant_id), tenantName: str(r.tenant_name), status: str(r.status) ?? "", areaSf: str(r.area_sf) ?? "", monthlyBaseRent: toDec(r.monthly_base_rent) ? money(D(r.monthly_base_rent)) : null, annualRentPsf: str(r.annual_rent_psf), monthlyRecoveries: toDec(r.monthly_recoveries) ? money(D(r.monthly_recoveries)) : null, leaseFrom: str(r.lease_from), leaseTo: str(r.lease_to), evidenceId: x.cite([r._lid], 1)[0] ?? null }));
    const months = x.q("SELECT month, status, area_sf, _lid FROM rent_roll WHERE property_code = ? ORDER BY month", code);
    const byMonth = new Map<string, Row[]>();
    for (const r of months) byMonth.set(String(r.month), [...(byMonth.get(String(r.month)) ?? []), r]);
    const occupancySeries = [...byMonth.entries()].slice(-12).map(([month, rs]) => {
      const leased = sum(rs.filter(isLeased).map((r) => r.area_sf));
      const total = sum(rs.map((r) => r.area_sf));
      return { month, pct: pct1(leased, total), leasedSf: sf(leased), evidenceIds: x.cite([rs[0]!._lid], 1) };
    });
    const loans = loanSummaries(x, row.loanIds).map(publicLoan);
    const sections = sectionCounts(x);
    const documents = docsRelated(x, code).map((d) => docSummary(d, sections));
    const lines = agingLines(x).filter((l) => l.values.property_code === code);
    const receivables = { asOf: x.b.aging.period || null, total: money(lines.reduce((a, l) => a.add(sum([l.values.b0_30, l.values.b31_60, l.values.b61_90, l.values.b91_plus])), ZERO)), d91_plus: money(lines.reduce((a, l) => a.add(D(l.values.b91_plus)), ZERO)), evidenceIds: x.use(lines.flatMap((l) => l.evidenceIds)) };
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, property: row, rentRollMonth: row.freshness.rentRollMonth, rentRoll, occupancySeries, loans, documents, receivables, evidence: x.evidence() });
  });

  v2(app, "/api/records/tenants", (c) => {
    const x = new Ctx();
    const tenants = tenantSummaries(x);
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, tenants, evidence: x.evidence() });
  });

  v2(app, "/api/records/tenants/:id", (c) => {
    const x = new Ctx();
    const id = c.req.param("id") ?? "";
    const tenant = tenantSummaries(x, id)[0];
    if (!tenant) return c.json({ error: `No tenant with id ${id}.` }, 404);
    const leases = leaseRows(x, { tenant: id });
    const sections = sectionCounts(x);
    const docMap = new Map<string, Row>();
    for (const k of [id, ...leases.map((l) => l.leaseId)]) for (const d of docsRelated(x, k)) docMap.set(String(d.doc_id), d);
    const wl = x.q("SELECT _lid, status, owner, note, next_step, updated_at, parent_guarantor FROM watchlist WHERE tenant_id = ?", id);
    // Family: only explicit links (the register's parent field, the watchlist's parent/guarantor, executed guaranties).
    const members = tenant.parentName ? x.q("SELECT tenant_id, legal_name FROM tenants WHERE parent_name = ?", tenant.parentName).map((r) => ({ id: String(r.tenant_id), name: str(r.legal_name) ?? String(r.tenant_id) })) : [{ id, name: tenant.legalName }];
    const tRow = x.q("SELECT _lid FROM tenants WHERE tenant_id = ?", id)[0];
    const links = [
      ...(tenant.parentName && tRow ? [{ tenantId: id, parent: tenant.parentName, system: "accounting", how: "Tenant register parent", evidenceId: x.cite([tRow._lid], 1)[0] ?? null }] : []),
      ...wl.filter((w) => str(w.parent_guarantor)).map((w) => ({ tenantId: id, parent: String(w.parent_guarantor), system: "tracker", how: "Watchlist parent / guarantor", evidenceId: x.cite([w._lid], 1)[0] ?? null })),
      ...x.q("SELECT _lid, doc_id, title FROM guaranties WHERE tenant_id = ? AND executed = 1", id).map((g) => ({ tenantId: id, parent: str(g.title) ?? String(g.doc_id), system: "documents", how: "Executed guaranty", evidenceId: x.cite([g._lid], 1)[0] ?? null })),
    ];
    return c.json({
      asOf: x.b.asOf,
      variant: activeDatasetInfo().variant,
      tenant,
      leases,
      receivables: receivablesFor(x, id),
      family: { parent: tenant.parentName, members, links },
      watchlist: wl.map((w) => ({ status: str(w.status) ?? "", owner: str(w.owner) ?? "", note: str(w.note) ?? "", nextStep: str(w.next_step) ?? "", updatedAt: str(w.updated_at) ?? "", evidenceId: x.cite([w._lid], 1)[0] ?? null })),
      documents: [...docMap.values()].map((d) => docSummary(d, sections)),
      evidence: x.evidence(),
    });
  });

  v2(app, "/api/records/leases", (c) => {
    const x = new Ctx();
    const q = c.req.query();
    const leases = leaseRows(x, { property: q.property, tenant: q.tenant, status: q.status });
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, leases, evidence: x.evidence() });
  });

  v2(app, "/api/records/loans", (c) => {
    const x = new Ctx();
    const loans = loanSummaries(x).map(publicLoan);
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, loans, evidence: x.evidence() });
  });

  v2(app, "/api/records/loans/:id", (c) => {
    const x = new Ctx();
    const id = c.req.param("id") ?? "";
    const detail = loanDetail(x, id);
    if (!detail) return c.json({ error: `No loan ${id} in the loan register.` }, 404);
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, ...detail });
  });

  v2(app, "/api/records/documents", (c) => {
    const x = new Ctx();
    const type = c.req.query("type");
    const related = c.req.query("related");
    const sections = sectionCounts(x);
    const rows = related ? docsRelated(x, related) : x.q(`SELECT ${DOC_COLS} FROM documents ORDER BY doc_id`);
    const documents = rows.filter((d) => !type || d.doc_type === type).map((d) => docSummary(d, sections));
    const types = x.q("SELECT DISTINCT doc_type FROM documents ORDER BY doc_type").map((r) => String(r.doc_type));
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, types, documents });
  });

  v2(app, "/api/records/documents/:docId", (c) => {
    const x = new Ctx();
    const id = c.req.param("docId") ?? "";
    const d = x.q(`SELECT ${DOC_COLS} FROM documents WHERE doc_id = ?`, id)[0];
    if (!d) return c.json({ error: `No document ${id}.` }, 404);
    let body = "";
    try {
      body = readFileSync(join(dataRoot(), String(d.file)), "utf8");
    } catch {
      body = "";
    }
    const sections = x.q("SELECT _lid, ref, text, line FROM clauses WHERE doc_id = ? ORDER BY line", id).map((s) => ({ ref: String(s.ref), text: String(s.text), line: Number(s.line), evidenceId: x.cite([s._lid], 1)[0] ?? null }));
    const sum0 = docSummary(d, new Map([[id, sections.length]]));
    const docEv = x.cite([d._lid], 1);
    return c.json({ asOf: x.b.asOf, variant: activeDatasetInfo().variant, document: { ...sum0, frontMatter: { id, title: sum0.title, doc_type: sum0.docType, executed: sum0.executed, signed_date: sum0.signedDate, modified: sum0.modified, parties: [], related: sum0.related, sharepoint_path: sum0.file }, body, sections, evidenceIds: docEv }, evidence: x.evidence() });
  });

  v2(app, "/api/sources", (c) => c.json(sources(new Ctx())));
}

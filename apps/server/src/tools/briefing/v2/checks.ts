/**
 * VERA's standing checks on the v2 enterprise, built only on the canonical store's generic
 * screens: covenant_test, property_screen, aging, occupancy (metrics.ts), a three-source loan
 * maturity reconciliation (reconcile.ts), and the close calendar / feed dates (governed views).
 * Each check returns an InvestigationResult (claims, receipts, issues, visuals) for a property
 * scope, plus per-issue metadata (properties, loans, tenants, largest cited USD) that the review
 * inbox and the risk register use to rank and assign owners. All money is exact decimal.
 *
 * Severity policy (stated, not tuned per company; every threshold is a parameter here):
 *  - covenant breach → material; within the near band → watch
 *  - governing maturity passed or within 6 months → material; within 12 months → watch
 *  - sources disagree on a live loan's maturity → material when any date falls within 12 months
 *  - tenant AR 91+ days ≥ $100,000 → material; ≥ $25,000 → watch
 *  - property with 3 of the screen's signals → material; 2 → watch (covenants are counted above)
 *  - a property behind the portfolio's close or rent roll → watch; the open month → info
 */
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult, Issue, IssueKind, Tone, Visual } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { money, toDec } from "../../../store/decimal.js";
import type { Access, Store } from "../../../store/index.js";
import { type MetricResult, runMetric } from "../../../store/metrics.js";
import { portfolioScreen } from "../../../store/precompute.js";
import { Reader, type Row, str } from "../../../store/reader.js";
import { type ReconcileResult, runReconcile } from "../../../store/reconcile.js";

export const POLICY = {
  maturityWatchMonths: 12,
  maturityMaterialMonths: 6,
  ar91Material: "100000",
  ar91Watch: "25000",
  /** covenant_test default near band (%); the precomputed screen uses the same default. */
  nearPct: 10,
  screenMaterialSignals: 3,
  screenWatchSignals: 2,
} as const;

export type CheckKey = "debt" | "covenants" | "ar" | "properties" | "freshness";
export const CHECK_AREAS: Record<CheckKey, string> = {
  debt: "Debt maturities",
  covenants: "Loan covenants",
  ar: "Receivables",
  properties: "Property performance",
  freshness: "Data freshness & close",
};

export interface Owner {
  code: string;
  name: string;
  assetManager: string;
  propertyManager: string;
  type: string;
  market: string;
  evidenceId: string | null;
}

/** What an issue is about, for ranking and ownership. */
export interface IssueMeta {
  properties: string[];
  loans: string[];
  tenants: { id: string; name: string }[];
  /** The largest USD figure the issue itself cites (absolute value ranks). */
  usd: { value: string; label: string } | null;
}

export interface CheckOutput {
  result: InvestigationResult;
  meta: Map<string, IssueMeta>;
}

interface LoanRow {
  id: string;
  lender: string;
  status: string;
  collateral: string[];
  balance: Decimal | null;
  balanceMonth: string | null;
  balanceEv: string[];
  registerEv: string[];
  maturity: string | null;
  maturitySource: string | null;
  extension: string | null;
}

/** Everything the checks read, computed once per store, as_of and role. */
export interface Base {
  store: Store;
  access: Access;
  asOf: string;
  reader: Reader;
  ev: Map<string, EvidenceRef>;
  owners: Map<string, Owner>;
  names: Map<string, string>;
  /** Properties disposed of at or before as_of (no longer expected to close books). */
  disposed: Set<string>;
  loans: LoanRow[];
  maturityRecon: ReconcileResult;
  cov: MetricResult;
  screen: MetricResult;
  aging: MetricResult;
  occ: MetricResult;
  close: { code: string; latestClosed: string | null; open: string[]; evidenceId: string | null }[];
  rentRoll: Map<string, string>;
  trackerBalanceAsOf: Map<string, string>;
  ms: number;
}

const ZERO = toDec("0")!;
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;
const isMoney = (v: unknown) => toDec(v) !== null;

export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

const fmtUsd = (v: string) => {
  const d = D(v);
  const neg = d.compare(ZERO) < 0;
  const [i, f] = money(d.abs()).split(".") as [string, string];
  return `${neg ? "−" : ""}$${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${f === "00" ? "" : `.${f}`}`;
};
export { fmtUsd };

/* ------------------------------------------------------------------ base */

const baseCache = new WeakMap<Store, Map<string, Base>>();

export function v2Base(store: Store, access: Access): Base {
  const key = `${access.asOf}|${access.role}|${access.person ?? ""}`;
  let per = baseCache.get(store);
  if (!per) baseCache.set(store, (per = new Map()));
  const hit = per.get(key);
  if (hit) return hit;
  const started = performance.now();
  const reader = new Reader(store, access);
  const ev = new Map<string, EvidenceRef>();
  const adopt = (list: EvidenceRef[]) => list.forEach((e) => ev.set(e.id, e));
  const cite = (lids: unknown[], max = 6) => {
    const ids = reader.cite(lids, max);
    adopt(reader.evidence());
    return ids;
  };

  // Owners: the Project tracker's property list as of the date.
  const owners = new Map<string, Owner>();
  if (reader.has("property_tracker")) {
    for (const r of reader.q("SELECT _lid, property_code, name, asset_manager, property_manager, type, market FROM property_tracker")) {
      const code = str(r.property_code);
      if (!code || owners.has(code)) continue;
      owners.set(code, { code, name: str(r.name) ?? code, assetManager: str(r.asset_manager) ?? "", propertyManager: str(r.property_manager) ?? "", type: str(r.type) ?? "", market: str(r.market) ?? "", evidenceId: cite([r._lid], 1)[0] ?? null });
    }
  }
  const names = new Map<string, string>();
  const disposed = new Set<string>();
  for (const r of reader.q("SELECT property_code, name, status, disposition_date FROM properties")) {
    const code = str(r.property_code);
    if (!code) continue;
    names.set(code, str(r.name) ?? code);
    const disp = str(r.disposition_date);
    if ((disp && disp.slice(0, 10) <= access.asOf) || /sold|disposed/i.test(str(r.status) ?? "")) disposed.add(code);
  }
  for (const [c, o] of owners) if (!names.has(c)) names.set(c, o.name);

  // Loans: register + latest recorded balance + governing maturity (documents > accounting > tracker).
  const recorded = new Map<string, Row>();
  for (const r of reader.q("SELECT _lid, loan_id, month, balance FROM loans_recorded ORDER BY month")) recorded.set(String(r.loan_id), r);
  const maturityRecon = runReconcile(store, access, {
    sources: [
      { label: "documents", view: "loan_terms", key: ["loan_id"], fields: { maturity: "value" }, where: { field: "maturity_date", executed: 1 }, aggregate: "latest", order_by: "effective_date" },
      { label: "accounting", view: "loans", key: ["loan_id"], fields: { maturity: "maturity_date" } },
      { label: "tracker", view: "loan_tracker", key: ["loan_id"], fields: { maturity: "maturity_date" } },
    ],
    limit: 500,
  });
  adopt(maturityRecon.evidence);
  const docMaturity = new Map<string, Row>();
  for (const r of reader.q("SELECT _lid, loan_id, value, effective_date FROM loan_terms WHERE field = 'maturity_date' AND executed = 1 ORDER BY effective_date")) docMaturity.set(String(r.loan_id), r);
  const trkMaturity = new Map<string, Row>();
  for (const r of reader.q("SELECT _lid, loan_id, maturity_date, balance_as_of FROM loan_tracker")) trkMaturity.set(String(r.loan_id), r);
  const loans: LoanRow[] = reader.q("SELECT _lid, loan_id, lender, status, collateral_codes, maturity_date, extension_status, current_balance FROM loans ORDER BY loan_id").map((r) => {
    const id = String(r.loan_id);
    const rec = recorded.get(id);
    const doc = docMaturity.get(id);
    const trk = trkMaturity.get(id);
    const m = str(doc?.value) ? { d: String(doc!.value), s: "documents" } : str(r.maturity_date) ? { d: String(r.maturity_date), s: "accounting" } : str(trk?.maturity_date) ? { d: String(trk!.maturity_date), s: "tracker" } : null;
    return {
      id,
      lender: str(r.lender) ?? "",
      status: str(r.status) ?? "",
      collateral: (str(r.collateral_codes) ?? "").split(/[,;&]/).map((s) => s.trim()).filter(Boolean),
      balance: rec && isMoney(rec.balance) ? D(rec.balance) : isMoney(r.current_balance) ? D(r.current_balance) : null,
      balanceMonth: rec ? str(rec.month) : null,
      balanceEv: rec ? cite([rec._lid], 1) : [],
      registerEv: cite([r._lid], 1),
      maturity: m?.d.slice(0, 10) ?? null,
      maturitySource: m?.s ?? null,
      extension: str(r.extension_status),
    };
  });
  for (const l of loans) {
    const doc = docMaturity.get(l.id);
    if (doc) l.registerEv.push(...cite([doc._lid], 1));
  }
  const trackerBalanceAsOf = new Map<string, string>();
  for (const [id, r] of trkMaturity) if (str(r.balance_as_of)) trackerBalanceAsOf.set(id, String(r.balance_as_of));

  // Executive scope reuses the per-store screens precomputed at warm (store/precompute.ts).
  const shared = access.executive && access.properties === null;
  const cov = shared ? portfolioScreen(store, "covenant_test", access.asOf) : runMetric(store, access, { metric: "covenant_test", near_pct: POLICY.nearPct });
  const screen = shared ? portfolioScreen(store, "property_screen", access.asOf) : runMetric(store, access, { metric: "property_screen", include_covenants: false });
  const aging = runMetric(store, access, { metric: "aging" });
  const occ = runMetric(store, access, { metric: "occupancy" });
  for (const m of [cov, screen, aging, occ]) adopt(m.evidence);

  // Close calendar at as_of: latest closed period and open periods per property.
  const closeBy = new Map<string, { latestClosed: string | null; open: string[]; lid: unknown }>();
  for (const r of reader.q("SELECT _lid, property_code, period, status_at_as_of FROM close_status ORDER BY period")) {
    const code = String(r.property_code);
    const c = closeBy.get(code) ?? { latestClosed: null, open: [], lid: null };
    if (str(r.status_at_as_of) === "closed") {
      c.latestClosed = String(r.period);
      c.lid = r._lid;
    } else c.open.push(String(r.period));
    closeBy.set(code, c);
  }
  const close = [...closeBy.entries()].filter(([code]) => !disposed.has(code)).map(([code, c]) => ({ code, latestClosed: c.latestClosed, open: c.open.filter((p) => !c.latestClosed || p > c.latestClosed), evidenceId: c.lid !== null ? (cite([c.lid], 1)[0] ?? null) : null }));
  const rentRoll = new Map<string, string>();
  for (const r of reader.q("SELECT property_code, max(month) AS m FROM rent_roll GROUP BY property_code")) if (str(r.m) && !disposed.has(String(r.property_code))) rentRoll.set(String(r.property_code), String(r.m));

  const base: Base = { store, access, asOf: access.asOf, reader, ev, owners, names, disposed, loans, maturityRecon, cov, screen, aging, occ, close, rentRoll, trackerBalanceAsOf, ms: 0 };
  base.ms = Math.round(performance.now() - started);
  per.set(key, base);
  return base;
}

/* ------------------------------------------------------------- result builder */

class RB {
  readonly claims: Claim[] = [];
  readonly calcs: CalcTrace[] = [];
  readonly issues: Issue[] = [];
  readonly meta = new Map<string, IssueMeta>();
  private readonly ev = new Map<string, EvidenceRef>();
  private n = 0;
  constructor(
    readonly base: Base,
    readonly key: string,
  ) {}
  /** Keep only evidence ids that resolve; adopt their records. */
  cite(ids: (string | null | undefined)[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (!id || out.includes(id)) continue;
      const e = this.base.ev.get(id);
      if (!e) continue;
      this.ev.set(id, e);
      out.push(id);
    }
    return out;
  }
  claim(c: Omit<Claim, "id" | "evidenceIds"> & { evidenceIds?: (string | null | undefined)[] }, id?: string): Claim {
    const claim: Claim = { ...c, id: id ?? `${this.key}.c${++this.n}`, evidenceIds: this.cite(c.evidenceIds ?? []) };
    this.claims.push(claim);
    return claim;
  }
  issue(i: { kind: IssueKind; severity: Issue["severity"]; text: string; evidenceIds: (string | null | undefined)[]; claims?: Claim[] }, meta: Partial<IssueMeta> = {}): Issue {
    const usdClaim = (i.claims ?? []).filter((c) => c.unit === "USD" && c.value && toDec(c.value)).sort((a, b) => D(b.value).abs().compare(D(a.value).abs()))[0];
    const issue: Issue = { id: `${this.key}.i${this.issues.length + 1}`, kind: i.kind, severity: i.severity, text: i.text, evidenceIds: this.cite(i.evidenceIds), ...(i.claims?.length ? { claimIds: i.claims.map((c) => c.id) } : {}) };
    this.issues.push(issue);
    this.meta.set(issue.id, { properties: meta.properties ?? [], loans: meta.loans ?? [], tenants: meta.tenants ?? [], usd: meta.usd ?? (usdClaim ? { value: usdClaim.value!, label: usdClaim.text } : null) });
    return issue;
  }
  finish(o: { ctxId: string; tool: string; question: string; period: string; headline: string; spoken: string; visuals: Visual[]; followUps: string[]; coverage: InvestigationResult["coverage"]; started: number; entities?: InvestigationResult["interpreted"]["entities"] }): CheckOutput {
    return {
      result: {
        investigationId: o.ctxId,
        tool: o.tool,
        interpreted: { question: o.question, entities: o.entities ?? [], period: o.period, asOf: this.base.asOf },
        headline: o.headline,
        spoken: o.spoken,
        claims: this.claims,
        calcs: this.calcs,
        evidence: [...this.ev.values()],
        issues: this.issues,
        visuals: o.visuals,
        followUps: o.followUps,
        coverage: o.coverage,
        elapsedMs: Math.round(performance.now() - o.started),
      },
      meta: this.meta,
    };
  }
}

export type Scope = Set<string> | null;
const inScope = (scope: Scope, codes: string[]) => !scope || codes.some((c) => scope.has(c));
const sevTone = (s: Issue["severity"]): Tone => (s === "material" ? "risk" : s === "watch" ? "watch" : "neutral");
const nameOf = (b: Base, code: string) => b.names.get(code) ?? code;
const SEV = { material: 0, watch: 1, info: 2 } as const;

/* ------------------------------------------------------------------ debt */

export function debtCheck(b: Base, scope: Scope, ctxId: string, key = "debt"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const horizon = addMonths(b.asOf, POLICY.maturityWatchMonths);
  const soon = addMonths(b.asOf, POLICY.maturityMaterialMonths);
  const live = b.loans.filter((l) => /active|matured|default/i.test(l.status) && inScope(scope, l.collateral));
  const maturing = live.filter((l) => l.maturity && l.maturity <= horizon).sort((x, y) => x.maturity!.localeCompare(y.maturity!));
  const total = maturing.reduce((a, l) => a.add(l.balance ?? ZERO), ZERO);
  const noBalance = maturing.filter((l) => !l.balance).length;
  const cTotal = rb.claim({ kind: "computed", text: `Recorded balance of loans maturing by ${horizon}`, value: money(total), unit: "USD", evidenceIds: maturing.flatMap((l) => l.balanceEv).slice(0, 25) }, `${key}.total`);
  const cCount = rb.claim({ kind: "computed", text: `Live loans whose governing maturity falls on or before ${horizon}`, value: String(maturing.length), unit: "count", evidenceIds: maturing.flatMap((l) => l.registerEv).slice(0, 25) }, `${key}.count`);
  rb.calcs.push({ id: `${key}.calc`, label: "Balance maturing", formula: "Σ latest recorded balance (notes payable ≤ as_of; loan register when none)", definition: "Governing maturity = latest executed loan document, else the accounting loan register, else the tracker.", period: `${b.asOf} to ${horizon}`, inputs: maturing.map((l) => ({ label: l.id, value: money(l.balance ?? ZERO), unit: "USD" as const, evidenceIds: rb.cite(l.balanceEv) })), result: money(total), unit: "USD", excluded: [{ label: "Repaid / refinanced loans", reason: "Not live at as_of." }] });
  cTotal.calcId = `${key}.calc`;
  for (const l of maturing) {
    const past = l.maturity! <= b.asOf;
    const sev: Issue["severity"] = past || l.maturity! <= soon ? "material" : "watch";
    const bal = rb.claim({ kind: "fact", text: `${l.id} recorded balance${l.balanceMonth ? ` (${l.balanceMonth})` : ""}`, value: money(l.balance ?? ZERO), unit: "USD", evidenceIds: l.balanceEv });
    const mat = rb.claim({ kind: "fact", text: `${l.id} maturity (${l.maturitySource})`, value: l.maturity!, unit: "date", evidenceIds: l.registerEv });
    const where = l.collateral.map((c) => nameOf(b, c)).join(", ") || "no collateral recorded";
    rb.issue(
      { kind: "risk", severity: sev, text: past ? `${l.id} (${l.lender}, ${where}) passed its ${l.maturity} maturity and is still ${l.status}; ${fmtUsd(bal.value!)} outstanding.` : `${l.id} (${l.lender}, ${where}) matures ${l.maturity}; ${fmtUsd(bal.value!)} outstanding${l.extension && !/^none$/i.test(l.extension) ? `, extension ${l.extension.toLowerCase()} per the tracker` : ", no extension per the tracker"}.`, evidenceIds: [...l.balanceEv, ...l.registerEv], claims: [bal, mat] },
      { properties: l.collateral, loans: [l.id] },
    );
  }
  // Sources disagree on a live loan's maturity.
  const liveIds = new Map(live.map((l) => [l.id.toUpperCase(), l]));
  const conflicts = b.maturityRecon.mismatches.filter((m) => m.kind === "value_mismatch" && liveIds.has(m.key));
  for (const m of conflicts) {
    const l = liveIds.get(m.key)!;
    const dates = m.values.map((v) => v.value).filter((v): v is string => !!v);
    const near = dates.some((d) => d.slice(0, 10) <= horizon);
    const bal = rb.claim({ kind: "fact", text: `${l.id} recorded balance`, value: money(l.balance ?? ZERO), unit: "USD", evidenceIds: l.balanceEv });
    rb.issue(
      { kind: "conflict", severity: near ? "material" : "watch", text: `${l.id} maturity disagrees across systems: ${m.values.map((v) => `${v.source} ${v.value ?? "none"}`).join(", ")}. Governing: ${m.governing ?? "?"} (${m.governingValue ?? "?"}).`, evidenceIds: m.values.flatMap((v) => v.evidenceIds), claims: [bal] },
      { properties: l.collateral, loans: [l.id] },
    );
  }
  if (noBalance) rb.issue({ kind: "missing", severity: "info", text: `${noBalance} maturing loan(s) have no recorded balance; counted as $0, not estimated.`, evidenceIds: [] });
  const material = rb.issues.filter((i) => i.severity === "material").length;
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Debt maturities", tiles: [
      { label: "Loans maturing (12 mo)", value: cCount.value!, unit: "count", tone: maturing.length ? "watch" : "good", claimId: cCount.id },
      { label: "Balance maturing", value: cTotal.value!, unit: "USD", tone: material ? "risk" : "neutral", claimId: cTotal.id },
      { label: "Maturity conflicts", value: String(conflicts.length), unit: "count", tone: conflicts.length ? "risk" : "good" },
    ] },
    { type: "table", id: `${key}.v2`, title: `Loans maturing by ${horizon}`, columns: [{ key: "loan", label: "Loan" }, { key: "lender", label: "Lender" }, { key: "collateral", label: "Collateral" }, { key: "maturity", label: "Maturity" }, { key: "source", label: "Per" }, { key: "balance", label: "Balance", unit: "USD" }, { key: "extension", label: "Extension (tracker)" }],
      rows: maturing.map((l) => ({ loan: l.id, lender: l.lender, collateral: l.collateral.map((c) => nameOf(b, c)).join(", "), maturity: l.maturity, source: l.maturitySource, balance: money(l.balance ?? ZERO), extension: l.extension })) },
    { type: "timeline", id: `${key}.v3`, title: "Maturity ladder", events: maturing.map((l) => ({ date: l.maturity!, label: `${l.id} · ${fmtUsd(money(l.balance ?? ZERO))}`, tone: l.maturity! <= soon ? "risk" : "watch", evidenceIds: rb.cite(l.registerEv) })) },
  ];
  const headline = `${maturing.length} loans (${fmtUsd(cTotal.value!)}) mature by ${horizon}; ${conflicts.length} maturity conflict${conflicts.length === 1 ? "" : "s"}`;
  return rb.finish({ ctxId, tool: "debt_maturities", question: "Which loans mature in the next 12 months?", period: `${b.asOf} to ${horizon}`, headline, spoken: `${maturing.length} loans mature in the next 12 months, ${fmtUsd(cTotal.value!)} in all.`, visuals, followUps: ["Which loans fail their covenants?", "Do our systems agree on these maturities?"], coverage: { state: noBalance ? "partial" : "complete", note: "Loan register, notes payable, executed loan documents and the Loan Master, read from the canonical store at as_of." }, started });
}

/* ------------------------------------------------------------- covenants */

export function covenantCheck(b: Base, scope: Scope, ctxId: string, key = "covenants"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const loanById = new Map(b.loans.map((l) => [l.id, l]));
  const rows = b.cov.rows.filter((r) => r.key !== "summary" && r.values.loan_id);
  const scoped = rows.filter((r) => inScope(scope, (r.values.collateral ?? "").split(/[,;&]/).map((s) => s.trim())));
  const byLoan = new Map<string, typeof rows>();
  for (const r of scoped) byLoan.set(r.values.loan_id!, [...(byLoan.get(r.values.loan_id!) ?? []), r]);
  const unit = (c: string) => (c === "dscr" ? "x" : "%");
  const label = (c: string) => (c === "dscr" ? "DSCR" : c === "debt_yield" ? "debt yield" : c === "ltv" ? "LTV" : c);
  let breach = 0;
  let near = 0;
  let unavailable = 0;
  for (const [id, rs] of byLoan) {
    const worst = rs.some((r) => r.values.status === "breach") ? "breach" : rs.some((r) => r.values.status === "near") ? "near" : rs.every((r) => !r.values.status || r.values.status === "unavailable") ? "unavailable" : "pass";
    if (worst === "unavailable") unavailable++;
    if (worst !== "breach" && worst !== "near") continue;
    if (worst === "breach") breach++;
    else near++;
    const hit = rs.filter((r) => r.values.status === worst);
    const l = loanById.get(id);
    const collateral = l?.collateral.length ? l.collateral : (rs[0]!.values.collateral ?? "").split(/[,;&]/).map((s) => s.trim()).filter(Boolean);
    const claims = hit.map((r) => rb.claim({ kind: "computed", text: `${id} ${label(r.values.covenant!)} at the ${b.cov.period.replace(/^test date /, "")} test (threshold ${r.values.threshold}${unit(r.values.covenant!)})`, value: r.values.value ?? "", unit: r.values.covenant === "dscr" ? "ratio" : "pct", evidenceIds: r.evidenceIds }));
    const bal = l?.balance ? [rb.claim({ kind: "fact", text: `${id} recorded balance`, value: money(l.balance), unit: "USD", evidenceIds: l.balanceEv })] : [];
    const parts = hit.map((r) => `${label(r.values.covenant!)} ${r.values.value}${unit(r.values.covenant!)} vs ${r.values.covenant === "ltv" ? "maximum" : "minimum"} ${r.values.threshold}${unit(r.values.covenant!)}`);
    rb.issue(
      { kind: "risk", severity: worst === "breach" ? "material" : "watch", text: `${id} (${l?.lender ?? "lender"}, ${collateral.map((c) => nameOf(b, c)).join(", ")}) ${worst === "breach" ? "fails" : "is within " + POLICY.nearPct + "% of"} its covenant: ${parts.join("; ")}${bal[0] ? `; ${fmtUsd(bal[0].value!)} outstanding` : ""}.`, evidenceIds: hit.flatMap((r) => r.evidenceIds), claims: [...claims, ...bal] },
      { properties: collateral, loans: [id] },
    );
  }
  if (unavailable) rb.issue({ kind: "missing", severity: "info", text: `${unavailable} loan(s) couldn't be tested (no executed covenant definition or inputs at the test date); not assumed to pass.`, evidenceIds: [] });
  const cB = rb.claim({ kind: "computed", text: "Loans in covenant breach", value: String(breach), unit: "count", evidenceIds: [] }, `${key}.breach`);
  const cN = rb.claim({ kind: "computed", text: `Loans within ${POLICY.nearPct}% of a covenant`, value: String(near), unit: "count", evidenceIds: [] }, `${key}.near`);
  const cT = rb.claim({ kind: "computed", text: "Loans tested", value: String(byLoan.size - unavailable), unit: "count", evidenceIds: [] }, `${key}.tested`);
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Covenants", tiles: [
      { label: "Covenant breaches", value: cB.value!, unit: "count", tone: breach ? "risk" : "good", claimId: cB.id },
      { label: "Near the line", value: cN.value!, unit: "count", tone: near ? "watch" : "good", claimId: cN.id },
      { label: "Loans tested", value: cT.value!, unit: "count", claimId: cT.id },
    ] },
    { type: "table", id: `${key}.v2`, title: `Covenant tests (${b.cov.period})`, columns: [{ key: "loan", label: "Loan" }, { key: "covenant", label: "Covenant" }, { key: "value", label: "Value" }, { key: "threshold", label: "Threshold" }, { key: "cushion_pct", label: "Cushion %", unit: "pct" }, { key: "status", label: "Status" }, { key: "definition", label: "Definition" }],
      rows: scoped.filter((r) => r.values.status && r.values.status !== "unavailable").sort((x, y) => D(x.values.cushion_pct).compare(D(y.values.cushion_pct))).map((r) => ({ loan: r.values.loan_id!, covenant: label(r.values.covenant!), value: r.values.value ?? null, threshold: r.values.threshold ?? null, cushion_pct: r.values.cushion_pct ?? null, status: r.values.status ?? null, definition: r.values.definition ?? null })) },
  ];
  return rb.finish({ ctxId, tool: "covenant_test", question: "Which loans fail or are close to their covenants?", period: b.cov.period, headline: `${breach} loans in covenant breach, ${near} near the line`, spoken: `${breach} loans fail a covenant and ${near} are close to the line.`, visuals, followUps: ["Why does the weakest loan fail its covenant?"], coverage: { state: unavailable ? "partial" : "complete", note: `covenant_test on each loan's executed definitions (${b.cov.period}).` }, started });
}

/* ------------------------------------------------------------ receivables */

export function arCheck(b: Base, scope: Scope, ctxId: string, minDays: 0 | 91 = 91, key = "ar"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const rows = b.aging.rows.filter((r) => r.key !== "TOTAL" && r.values.tenant_id && inScope(scope, [r.values.property_code ?? ""]));
  const pos = (v: unknown) => {
    const d = D(v);
    return d.compare(ZERO) > 0 ? d : ZERO;
  };
  const bucketKeys = ["b0_30", "b31_60", "b61_90", "b91_plus"] as const;
  const totals = Object.fromEntries(bucketKeys.map((k) => [k, rows.reduce((a, r) => a.add(pos(r.values[k])), ZERO)])) as Record<(typeof bucketKeys)[number], Decimal>;
  const overdueAll = rows.reduce((a, r) => a.add(D(r.values.overdue)), ZERO);
  const byTenant = new Map<string, { id: string; name: string; props: string[]; b91: Decimal; overdue: Decimal; ev: string[] }>();
  for (const r of rows) {
    const id = r.values.tenant_id!;
    const t = byTenant.get(id) ?? { id, name: r.values.tenant_name ?? id, props: [], b91: ZERO, overdue: ZERO, ev: [] };
    t.b91 = t.b91.add(pos(r.values.b91_plus));
    t.overdue = t.overdue.add(D(r.values.overdue));
    if (r.values.property_code) t.props.push(r.values.property_code);
    t.ev.push(...r.evidenceIds);
    byTenant.set(id, t);
  }
  const ranked = [...byTenant.values()].sort((x, y) => (minDays === 91 ? y.b91.compare(x.b91) : y.overdue.compare(x.overdue)));
  const cOver = rb.claim({ kind: "computed", text: `Receivables owed at the ${b.aging.period} aging (positive buckets, credits excluded)`, value: money(overdueAll), unit: "USD", evidenceIds: [] }, `${key}.overdue`);
  const c91 = rb.claim({ kind: "computed", text: `Owed 91+ days at the ${b.aging.period} aging`, value: money(totals.b91_plus), unit: "USD", evidenceIds: ranked.filter((t) => t.b91.compare(ZERO) > 0).flatMap((t) => t.ev).slice(0, 25) }, `${key}.b91`);
  const cRep = rb.claim({ kind: "fact", text: "Aging report used", value: b.aging.period, unit: "date", evidenceIds: [] }, `${key}.report`);
  rb.calcs.push({ id: `${key}.calc`, label: "Owed 91+ days", formula: "Σ positive 91+ bucket per tenant line", definition: b.aging.definition, period: b.aging.period, inputs: ranked.filter((t) => t.b91.compare(ZERO) > 0).slice(0, 25).map((t) => ({ label: t.name, value: money(t.b91), unit: "USD" as const, evidenceIds: rb.cite(t.ev) })), result: money(totals.b91_plus), unit: "USD", excluded: [{ label: "Credit balances", reason: "Credits are shown separately, never netted against amounts owed." }] });
  c91.calcId = `${key}.calc`;
  const matT = D(POLICY.ar91Material);
  const watT = D(POLICY.ar91Watch);
  for (const t of ranked) {
    if (t.b91.compare(watT) < 0) continue;
    const c = rb.claim({ kind: "fact", text: `${t.name} owed 91+ days (${b.aging.period})`, value: money(t.b91), unit: "USD", evidenceIds: t.ev });
    const props = [...new Set(t.props)];
    rb.issue({ kind: "risk", severity: t.b91.compare(matT) >= 0 ? "material" : "watch", text: `${t.name} owes ${fmtUsd(c.value!)} more than 90 days past due at ${props.map((p) => nameOf(b, p)).join(", ")} (aging ${b.aging.period}).`, evidenceIds: t.ev, claims: [c] }, { properties: props, tenants: [{ id: t.id, name: t.name }] });
  }
  const stale = b.aging.period && b.aging.period < addMonths(b.asOf, -1);
  if (stale) rb.issue({ kind: "stale", severity: "watch", text: `The latest aging report is ${b.aging.period}, more than a month before ${b.asOf}.`, evidenceIds: [] });
  const shown = ranked.filter((t) => (minDays === 91 ? t.b91.compare(ZERO) > 0 : t.overdue.compare(ZERO) > 0)).slice(0, 25);
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Receivables", tiles: [
      ...(minDays === 91 ? [] : [{ label: "Owed (all buckets)", value: cOver.value!, unit: "USD" as const, claimId: cOver.id }]),
      { label: "Owed 91+ days", value: c91.value!, unit: "USD", tone: totals.b91_plus.compare(ZERO) > 0 ? "risk" : "good", claimId: c91.id },
      { label: "Tenants 91+ over threshold", value: String(rb.issues.filter((i) => i.kind === "risk").length), unit: "count", tone: rb.issues.some((i) => i.severity === "material") ? "risk" : "good" },
      { label: "Aging report", value: cRep.value!, unit: "date", claimId: cRep.id },
    ] },
    { type: "bars", id: `${key}.v2`, title: "Aging buckets (amounts owed)", unit: "USD", bars: bucketKeys.map((k) => ({ label: k === "b0_30" ? "0–30" : k === "b31_60" ? "31–60" : k === "b61_90" ? "61–90" : "91+", value: money(totals[k]), tone: k === "b91_plus" ? "risk" : k === "b61_90" ? "watch" : "neutral" })) },
    { type: "table", id: `${key}.v3`, title: minDays === 91 ? "Largest 91+ day balances" : "Largest balances owed", columns: [{ key: "tenant", label: "Tenant" }, { key: "property", label: "Property" }, { key: "overdue", label: "Owed", unit: "USD" }, { key: "b91", label: "91+ days", unit: "USD" }],
      rows: shown.map((t) => ({ tenant: t.name, property: [...new Set(t.props)].map((p) => nameOf(b, p)).join(", "), overdue: money(t.overdue), b91: money(t.b91) })) },
  ];
  const headline = minDays === 91 ? `${fmtUsd(c91.value!)} owed 91+ days (aging ${b.aging.period})` : `${fmtUsd(cOver.value!)} owed, ${fmtUsd(c91.value!)} of it 91+ days`;
  return rb.finish({ ctxId, tool: "receivables_aging", question: minDays === 91 ? "Who owes us more than 90 days?" : "What do tenants owe us?", period: b.aging.period, headline, spoken: headline + ".", visuals, followUps: ranked[0] ? [`What's our exposure to ${ranked[0].name}?`] : [], coverage: rows.length ? { state: "complete", note: `aging metric at the latest report ≤ ${b.asOf}.` } : { state: "unavailable", note: "No aging report lines in scope." }, started });
}

/* ------------------------------------------------------ property performance */

const SIGNAL_LABEL: Record<string, string> = { noi_decline: "NOI down vs a year ago", ar61_rising: "AR 61+ rising", rollover_12m: "rent expiring within 12 months" };

export function propertyCheck(b: Base, scope: Scope, ctxId: string, key = "properties"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const rows = b.screen.rows.filter((r) => inScope(scope, [r.key]));
  const sigs = (r: (typeof rows)[number]) => (r.values.signals ?? "").split(/\s+/).filter((s) => s && !s.startsWith("covenant"));
  const flagged = rows.map((r) => ({ r, s: sigs(r) })).filter((x) => x.s.length >= POLICY.screenWatchSignals).sort((x, y) => y.s.length - x.s.length || D(x.r.values.noi_change).compare(D(y.r.values.noi_change)));
  for (const { r, s } of flagged) {
    const v = r.values;
    const claims: Claim[] = [];
    const parts: string[] = [];
    if (s.includes("noi_decline")) {
      claims.push(rb.claim({ kind: "computed", text: `${nameOf(b, r.key)} NOI change, T3 vs a year earlier`, value: v.noi_change ?? "0", unit: "USD", evidenceIds: r.evidenceIds }));
      parts.push(`NOI T3 ${fmtUsd(v.noi_change ?? "0")} (${v.noi_change_pct}%) vs a year earlier`);
    }
    if (s.includes("ar61_rising")) {
      claims.push(rb.claim({ kind: "computed", text: `${nameOf(b, r.key)} AR 61+ days now`, value: v.ar61_now ?? "0", unit: "USD", evidenceIds: r.evidenceIds }));
      parts.push(`AR 61+ ${fmtUsd(v.ar61_now ?? "0")} (up ${fmtUsd(v.ar61_change ?? "0")} in a quarter)`);
    }
    if (s.includes("rollover_12m")) {
      claims.push(rb.claim({ kind: "computed", text: `${nameOf(b, r.key)} monthly base rent expiring within 12 months`, value: v.rent_expiring_12m ?? "0", unit: "USD", evidenceIds: r.evidenceIds }));
      parts.push(`${v.rent_expiring_12m_pct}% of rent expires within 12 months`);
    }
    rb.issue({ kind: "risk", severity: s.length >= POLICY.screenMaterialSignals ? "material" : "watch", text: `${nameOf(b, r.key)}: ${parts.join("; ")}.`, evidenceIds: r.evidenceIds, claims }, { properties: [r.key] });
  }
  const single = rows.filter((r) => sigs(r).length === 1).length;
  if (single) rb.issue({ kind: "risk", severity: "info", text: `${single} more properties show one screen signal (see the table); not escalated on a single signal.`, evidenceIds: [] });
  const noiNow = rows.reduce((a, r) => a.add(D(r.values.noi_t3)), ZERO);
  const noiPrior = rows.reduce((a, r) => a.add(D(r.values.noi_t3_prior_year)), ZERO);
  const cNow = rb.claim({ kind: "computed", text: `NOI, T3 (${b.screen.period.split(";")[0]})`, value: money(noiNow), unit: "USD", evidenceIds: [] }, `${key}.noi`);
  const cChg = rb.claim({ kind: "computed", text: "NOI change vs the same T3 a year earlier", value: money(noiNow.subtract(noiPrior)), unit: "USD", evidenceIds: [] }, `${key}.noi_change`);
  const cFlag = rb.claim({ kind: "computed", text: `Properties with ${POLICY.screenWatchSignals}+ screen signals`, value: String(flagged.length), unit: "count", evidenceIds: [] }, `${key}.flagged`);
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Property screen", tiles: [
      { label: "NOI, T3", value: cNow.value!, unit: "USD", claimId: cNow.id },
      { label: "NOI change vs prior year", value: cChg.value!, unit: "USD", tone: noiNow.compare(noiPrior) < 0 ? "watch" : "good", claimId: cChg.id },
      { label: "Properties flagged", value: cFlag.value!, unit: "count", tone: flagged.length ? "watch" : "good", claimId: cFlag.id },
    ] },
    { type: "table", id: `${key}.v2`, title: "Property signals, most first", columns: [{ key: "property", label: "Property" }, { key: "signals", label: "Signals" }, { key: "noi_change", label: "NOI T3 change", unit: "USD" }, { key: "noi_change_pct", label: "NOI %", unit: "pct" }, { key: "ar61", label: "AR 61+", unit: "USD" }, { key: "exp12", label: "Rent expiring 12 mo %", unit: "pct" }, { key: "occ", label: "Occupancy %", unit: "pct" }],
      rows: rows.map((r) => ({ r, n: sigs(r).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n || D(x.r.values.noi_change).compare(D(y.r.values.noi_change))).slice(0, 50).map(({ r }) => ({ property: nameOf(b, r.key), signals: sigs(r).map((s) => SIGNAL_LABEL[s] ?? s).join(", "), noi_change: r.values.noi_change ?? null, noi_change_pct: r.values.noi_change_pct ?? null, ar61: r.values.ar61_now ?? null, exp12: r.values.rent_expiring_12m_pct ?? null, occ: r.values.occupancy_pct ?? null })) },
  ];
  return rb.finish({ ctxId, tool: "property_screen", question: "Which properties are deteriorating?", period: b.screen.period, headline: `${flagged.length} properties show ${POLICY.screenWatchSignals}+ warning signals`, spoken: `${flagged.length} properties show two or more warning signals.`, visuals, followUps: flagged[0] ? [`What's our exposure on ${nameOf(b, flagged[0].r.key)}?`] : [], coverage: { state: "complete", note: `property_screen: ${b.screen.flags.join("; ")}` }, started });
}

/* ----------------------------------------------------------------- leasing */

export function leasingCheck(b: Base, scope: Scope, ctxId: string, key = "leasing"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const occ = b.occ.rows.filter((r) => r.key !== "TOTAL" && inScope(scope, [r.key]));
  const scr = new Map(b.screen.rows.map((r) => [r.key, r]));
  const occSf = occ.reduce((a, r) => a.add(D(r.values.occupied_sf)), ZERO);
  const totSf = occ.reduce((a, r) => a.add(D(r.values.total_sf)), ZERO);
  const rent = occ.reduce((a, r) => a.add(D(r.values.monthly_base_rent)), ZERO);
  const exp12 = occ.reduce((a, r) => a.add(D(scr.get(r.key)?.values.rent_expiring_12m)), ZERO);
  const pct = (n: Decimal, d: Decimal) => (d.isZero() ? null : n.multiply("100").divide(d, { scale: 1, rounding: "half-up" }).toFixed(1));
  const occPct = pct(occSf, totSf);
  const expPct = pct(exp12, rent);
  const cOcc = rb.claim({ kind: "computed", text: `Physical occupancy (${b.occ.period}), occupied ÷ rent-roll area`, value: occPct ?? "", unit: "pct", evidenceIds: [] }, `${key}.occ`);
  const cRent = rb.claim({ kind: "computed", text: "In-place annual base rent (12 × monthly)", value: money(rent.multiply("12")), unit: "USD", evidenceIds: [] }, `${key}.rent`);
  const cExp = rb.claim({ kind: "computed", text: "Share of monthly base rent expiring within 12 months", value: expPct ?? "", unit: "pct", evidenceIds: [] }, `${key}.exp12`);
  for (const r of occ) {
    const s = scr.get(r.key);
    const p = D(s?.values.rent_expiring_12m_pct);
    if (p.compare(D("50")) >= 0) {
      const c = rb.claim({ kind: "computed", text: `${nameOf(b, r.key)} monthly base rent expiring within 12 months`, value: s?.values.rent_expiring_12m ?? "0", unit: "USD", evidenceIds: s?.evidenceIds ?? [] });
      rb.issue({ kind: "risk", severity: "watch", text: `${nameOf(b, r.key)}: ${s?.values.rent_expiring_12m_pct}% of in-place rent (${fmtUsd(c.value!)} a month) expires within 12 months.`, evidenceIds: s?.evidenceIds ?? [], claims: [c] }, { properties: [r.key] });
    }
  }
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Leasing", tiles: [
      { label: "Physical occupancy", value: cOcc.value!, unit: "pct", claimId: cOcc.id },
      { label: "Annual base rent", value: cRent.value!, unit: "USD", claimId: cRent.id },
      { label: "Rent expiring in 12 mo", value: cExp.value!, unit: "pct", tone: "watch", claimId: cExp.id },
    ] },
    { type: "table", id: `${key}.v2`, title: `Occupancy and rollover by property (${b.occ.period})`, columns: [{ key: "property", label: "Property" }, { key: "occ", label: "Occupancy %", unit: "pct" }, { key: "sf", label: "Area (sf)", unit: "sf" }, { key: "rent", label: "Annual base rent", unit: "USD" }, { key: "exp12", label: "Expiring 12 mo %", unit: "pct" }, { key: "exp24", label: "Expiring 24 mo %", unit: "pct" }],
      rows: occ.sort((x, y) => D(x.values.physical_occupancy_pct).compare(D(y.values.physical_occupancy_pct))).map((r) => ({ property: nameOf(b, r.key), occ: r.values.physical_occupancy_pct ?? null, sf: r.values.total_sf ?? null, rent: r.values.annual_base_rent ?? null, exp12: scr.get(r.key)?.values.rent_expiring_12m_pct ?? null, exp24: scr.get(r.key)?.values.rent_expiring_24m_pct ?? null })) },
  ];
  return rb.finish({ ctxId, tool: "leasing_occupancy", question: "How are occupancy and rollover?", period: b.occ.period, headline: `Occupancy ${occPct ?? "n/a"}%; ${expPct ?? "n/a"}% of rent expires within 12 months`, spoken: `Physical occupancy is ${occPct ?? "not available"} percent.`, visuals, followUps: [], coverage: { state: occ.length ? "complete" : "unavailable", note: `occupancy metric (${b.occ.flags.join("; ") || "no flags"}).` }, started });
}

/* --------------------------------------------------------------- freshness */

export function freshnessCheck(b: Base, scope: Scope, ctxId: string, key = "freshness"): CheckOutput {
  const started = performance.now();
  const rb = new RB(b, key);
  const close = b.close.filter((c) => inScope(scope, [c.code]));
  const mode = (xs: (string | null)[]) => {
    const n = new Map<string, number>();
    for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
    return [...n.entries()].sort((a, c) => c[1] - a[1] || c[0].localeCompare(a[0]))[0]?.[0] ?? null;
  };
  const closedThrough = mode(close.map((c) => c.latestClosed));
  const behind = close.filter((c) => closedThrough && (!c.latestClosed || c.latestClosed < closedThrough));
  for (const c of behind) rb.issue({ kind: "stale", severity: "watch", text: `${nameOf(b, c.code)} has closed its books only through ${c.latestClosed ?? "no period"}; the portfolio is closed through ${closedThrough}. Its later figures are missing, not zero.`, evidenceIds: [c.evidenceId] }, { properties: [c.code] });
  const openNext = close.filter((c) => c.open.length);
  if (openNext.length) rb.issue({ kind: "partial", severity: "info", text: `${openNext.length} properties have open periods after their last close (${[...new Set(openNext.flatMap((c) => c.open))].sort().join(", ")}); figures use closed books through ${closedThrough}.`, evidenceIds: [] });
  const rrCodes = [...b.rentRoll.entries()].filter(([c]) => inScope(scope, [c]));
  const rrLatest = rrCodes.map(([, m]) => m).sort().at(-1) ?? null;
  const rrBehind = rrCodes.filter(([, m]) => rrLatest && m < rrLatest);
  for (const [code, m] of rrBehind) rb.issue({ kind: "stale", severity: "watch", text: `${nameOf(b, code)}'s latest rent roll is ${m}; the portfolio's is ${rrLatest}.`, evidenceIds: [] }, { properties: [code] });
  const trkStale = [...b.trackerBalanceAsOf.entries()].filter(([id, d]) => b.loans.some((l) => l.id === id && /active/i.test(l.status) && inScope(scope, l.collateral)) && closedThrough && d.slice(0, 7) < closedThrough);
  if (trkStale.length) rb.issue({ kind: "stale", severity: "info", text: `${trkStale.length} Loan Master balances are older than the last close (${closedThrough}); accounting balances are used.`, evidenceIds: [] });
  const cClosed = rb.claim({ kind: "fact", text: "Books closed through (most properties, close calendar at as_of)", value: closedThrough ?? "", unit: "date", evidenceIds: [] }, `${key}.closed`);
  const cBehind = rb.claim({ kind: "computed", text: "Properties behind on close or rent roll", value: String(new Set([...behind.map((c) => c.code), ...rrBehind.map(([c]) => c)]).size), unit: "count", evidenceIds: [] }, `${key}.behind`);
  const visuals: Visual[] = [
    { type: "kpis", id: `${key}.v1`, title: "Data freshness", tiles: [
      { label: "Books closed through", value: cClosed.value!, unit: "date", claimId: cClosed.id },
      { label: "Properties behind", value: cBehind.value!, unit: "count", tone: cBehind.value !== "0" ? "watch" : "good", claimId: cBehind.id },
      { label: "Latest rent roll", value: rrLatest ?? "", unit: "date" },
      { label: "Latest aging report", value: b.aging.period, unit: "date" },
    ] },
    { type: "table", id: `${key}.v2`, title: "Close status by property", columns: [{ key: "property", label: "Property" }, { key: "closed", label: "Closed through" }, { key: "open", label: "Open" }, { key: "rentRoll", label: "Rent roll" }],
      rows: close.sort((x, y) => (x.latestClosed ?? "").localeCompare(y.latestClosed ?? "") || x.code.localeCompare(y.code)).map((c) => ({ property: nameOf(b, c.code), closed: c.latestClosed, open: c.open.join(", ") || null, rentRoll: b.rentRoll.get(c.code) ?? null })) },
  ];
  return rb.finish({ ctxId, tool: "data_freshness", question: "Are the books and feeds current?", period: b.asOf, headline: `Books closed through ${closedThrough ?? "?"}; ${cBehind.value} properties behind`, spoken: `Books are closed through ${closedThrough ?? "an unknown period"}.`, visuals, followUps: [], coverage: { state: close.length ? "complete" : "unavailable", note: "Close calendar, rent roll and aging dates at as_of." }, started });
}

/* -------------------------------------------------------------- the checks */

export const CHECKS: { key: CheckKey; tool: string; run: (b: Base, scope: Scope, ctxId: string) => CheckOutput }[] = [
  { key: "covenants", tool: "covenant_test", run: (b, s, id) => covenantCheck(b, s, id) },
  { key: "debt", tool: "debt_maturities", run: (b, s, id) => debtCheck(b, s, id) },
  { key: "ar", tool: "receivables_aging", run: (b, s, id) => arCheck(b, s, id, 91) },
  { key: "properties", tool: "property_screen", run: (b, s, id) => propertyCheck(b, s, id) },
  { key: "freshness", tool: "data_freshness", run: (b, s, id) => freshnessCheck(b, s, id) },
];

/** Severity first, then the largest USD figure the issue cites, then kind. */
export function compareIssues(a: { issue: Issue; meta?: IssueMeta | undefined }, c: { issue: Issue; meta?: IssueMeta | undefined }): number {
  const KIND = ["conflict", "risk", "anomaly", "unverified", "stale", "missing", "partial", "ambiguous"];
  const ua = a.meta?.usd ? D(a.meta.usd.value).abs() : null;
  const uc = c.meta?.usd ? D(c.meta.usd.value).abs() : null;
  return SEV[a.issue.severity] - SEV[c.issue.severity] || Number(uc !== null) - Number(ua !== null) || (ua && uc ? uc.compare(ua) : 0) || KIND.indexOf(a.issue.kind) - KIND.indexOf(c.issue.kind);
}

export { sevTone };

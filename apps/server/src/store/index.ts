/**
 * The canonical store: raw sources loaded into an in-memory node:sqlite
 * database with lineage and bitemporal stamps, governed views on top, and a
 * per-query access context (as_of + role) that every view consults through
 * `vera_ok()` / `vera_asof()`. Resolve globally, then authorize.
 */
import { DatabaseSync } from "node:sqlite";
import type { EvidenceRef } from "@vera/investigation";
import { dataRoot, V1_ROOT, V2_ROOT } from "../data-root.js";
import { LID_BASE, type RawLoad, loadRaw } from "./loader.js";
import { cacheEnabled, cacheKey, readCache, writeCache } from "./cache.js";
import { type ViewInfo, buildViewInfo, buildViews } from "./views.js";
import { SqlGuardError } from "./sql.js";

/** node:sqlite (Node ≥ 24.x) image methods, not yet in @types/node. */
interface SerializableDb {
  serialize(): Uint8Array;
  deserialize(image: Uint8Array): void;
}

export type RoleKind = "executive" | "asset_manager" | "analyst";

export interface Access {
  asOf: string;
  role: RoleKind;
  /** Asset manager's name (role asset_manager). */
  person: string | null;
  /** Properties visible to the role; null = all. */
  properties: Set<string> | null;
  executive: boolean;
}

interface Ctx {
  asOf: string;
  /** "resolve" applies as_of only (global resolution); "authorized" also applies the role. */
  mode: "resolve" | "authorized";
  properties: Set<string> | null;
  executive: boolean;
  /**
   * Query guard (store_sql only): a wall-clock deadline (performance.now()) and a cap on per-row
   * function calls. SQLite returns no row until an aggregate over a big join finishes, so the
   * row-by-row deadline in collect() can't stop it; the per-row functions check it instead.
   * Unset for the store's own internal queries.
   */
  guard?: { deadline: number; limitMs: number; maxCalls: number } | undefined;
}

const EXEC_ROLES = /^(exec|executive|cfo|ceo|controller|ic|admin|principal)/i;

export class Store {
  readonly db: DatabaseSync;
  readonly raw: RawLoad;
  readonly views: Map<string, ViewInfo>;
  readonly loadMs: number;
  readonly timings: Record<string, number>;
  private ctx: Ctx;
  /** Per-row function calls under the current guard. */
  private udfCalls = 0;

  constructor(root: string, opts: { cache?: boolean } = {}) {
    const t0 = performance.now();
    this.db = new DatabaseSync(":memory:");
    this.ctx = { asOf: "9999-12-31", mode: "resolve", properties: null, executive: true };
    this.db.function("vera_asof", { deterministic: false }, () => {
      if (this.ctx.guard) this.checkGuard(this.ctx.guard);
      return this.ctx.asOf;
    });
    this.db.function("vera_ok", { deterministic: false }, (known, prop, restricted) => {
      const c = this.ctx;
      if (c.guard) this.checkGuard(c.guard);
      if (known !== null && known !== undefined && String(known).slice(0, 10) > c.asOf) return 0;
      if (c.mode === "resolve") return 1;
      if (Number(restricted) === 1 && !c.executive) return 0;
      if (c.properties && prop !== null && prop !== undefined && prop !== "") {
        if (!String(prop).split(",").some((p) => c.properties!.has(p))) return 0;
      }
      return 1;
    });
    const useCache = opts.cache ?? cacheEnabled();
    const key = useCache ? cacheKey(root) : "";
    const hit = useCache ? readCache(key) : null;
    let cacheMs: Record<string, number> = {};
    if (hit) {
      (this.db as unknown as SerializableDb).deserialize(hit.image);
      this.raw = hit.raw;
      cacheMs = { cacheHit: 1, cacheLoadMs: Math.round(performance.now() - t0) };
      this.views = buildViewInfo(this.db, this.raw);
    } else {
      this.raw = loadRaw(this.db, root);
      buildCovenantDefinitions(this.db);
      buildLoanTermsFromDocuments(this.db);
      const t1 = performance.now();
      this.views = buildViews(this.db, this.raw);
      cacheMs = { cacheHit: 0, viewsMs: Math.round(performance.now() - t1) };
      if (useCache) {
        const tw = performance.now();
        writeCache(key, (this.db as unknown as SerializableDb).serialize(), this.raw);
        cacheMs.cacheWriteMs = Math.round(performance.now() - tw);
      }
    }
    this.timings = { ...(hit ? {} : this.raw.timings), ...cacheMs };
    this.loadMs = Math.round(performance.now() - t0);
    this.timings.totalMs = this.loadMs;
  }

  /** Default as_of: the dataset's stated as-of (manifest), never the wall clock. */
  get asOf(): string {
    return this.raw.asOf;
  }

  /** Resolve a role into the properties and views it may see (resolved at as_of). */
  access(opts: { asOf?: string | undefined; role?: string | undefined; person?: string | undefined } = {}): Access {
    const asOf = (opts.asOf ?? this.asOf).slice(0, 10);
    let roleStr = (opts.role ?? "executive").trim();
    let person = opts.person ?? null;
    const m = /^asset[_ -]?manager\s*[:=]\s*(.+)$/i.exec(roleStr);
    if (m) {
      roleStr = "asset_manager";
      person = m[1]!.trim();
    }
    if (/^asset[_ -]?manager$/i.test(roleStr)) {
      const props = new Set<string>();
      const rows = this.withCtx({ asOf, mode: "resolve", properties: null, executive: true }, () => (this.views.get("property_tracker")?.source.startsWith("NOT") ? [] : this.db.prepare("SELECT property_code, asset_manager FROM property_tracker").all()));
      const names = [...new Set(rows.map((r) => String(r.asset_manager ?? "").trim()).filter(Boolean))].sort();
      // a role without a name (or with an unknown one) would silently see nothing: say so and list who can be named
      if (!person?.trim()) throw new Error(`Role asset_manager needs a name: use asset_manager:<Name>. Asset managers: ${names.join(", ") || "none in the tracker"}.`);
      const want = person.toLowerCase().replace(/\s+/g, " ").trim();
      for (const r of rows) if (String(r.asset_manager ?? "").toLowerCase().replace(/\s+/g, " ").trim() === want && r.property_code) props.add(String(r.property_code));
      if (!props.size && names.length) throw new Error(`No asset manager named "${person}" in the tracker property list. Asset managers: ${names.join(", ")}.`);
      return { asOf, role: "asset_manager", person, properties: props, executive: false };
    }
    if (EXEC_ROLES.test(roleStr)) return { asOf, role: "executive", person, properties: null, executive: true };
    return { asOf, role: "analyst", person, properties: null, executive: false };
  }

  /** Counts a per-row function call; every 1024 calls checks the deadline. Throws past either limit. */
  private checkGuard(g: NonNullable<Ctx["guard"]>): void {
    this.udfCalls += 1;
    if (this.udfCalls > g.maxCalls) throw new SqlGuardError(`Query exceeded the ${g.maxCalls.toLocaleString("en-US")} row-check budget (it scans too many rows).`);
    if ((this.udfCalls & 1023) === 0 && performance.now() > g.deadline) throw new SqlGuardError(`Query exceeded the ${g.limitMs} ms time limit.`);
  }

  /** Run fn with the access context set (synchronous; queries see it through vera_ok). */
  withCtx<T>(ctx: Ctx, fn: () => T): T {
    const prev = this.ctx;
    const prevCalls = this.udfCalls;
    this.ctx = ctx;
    if (ctx.guard) this.udfCalls = 0;
    try {
      return fn();
    } finally {
      this.ctx = prev;
      this.udfCalls = prevCalls;
    }
  }

  resolveCtx(a: Access): Ctx {
    return { asOf: a.asOf, mode: "resolve", properties: null, executive: true };
  }

  authCtx(a: Access): Ctx {
    return { asOf: a.asOf, mode: "authorized", properties: a.properties, executive: a.executive };
  }

  /** Visible governed views for a role (executive-only views hidden). */
  visibleViews(a: Access): ViewInfo[] {
    return [...this.views.values()].filter((v) => a.executive || !v.execOnly);
  }

  /** Lineage id → EvidenceRef (file + row/item/clause locator + excerpt). */
  evidence(lid: number): EvidenceRef | null {
    const fid = Math.floor(lid / LID_BASE);
    const ord = lid % LID_BASE;
    const f = this.raw.files[fid - 1];
    if (!f) return null;
    if (f.system === "accounting") {
      const t = this.raw.tables.get(f.table);
      const row = this.db.prepare(`SELECT * FROM "${f.table}" WHERE _lid = ?`).get(lid) as Record<string, unknown> | undefined;
      if (!t || !row) return null;
      return {
        id: `acc:${f.name}#${ord}`,
        system: "accounting",
        recordType: f.recordType,
        file: f.file,
        locator: `row ${ord}`,
        excerpt: t.columns
          .filter((c) => row[c.name] !== null && row[c.name] !== undefined)
          .map((c) => `${c.source}: ${row[c.name]}`)
          .join(" · "),
        asOf: String(row._known_at ?? f.period ?? this.asOf),
        title: `${f.recordType.replace(/_/g, " ")}${f.period ? ` (${f.name.slice(f.recordType.length + 1)})` : ""}`,
      };
    }
    if (f.system === "tracker") {
      if (f.table === "trk_activity") {
        const r = this.db.prepare("SELECT * FROM trk_activity WHERE _lid = ?").get(lid) as Record<string, unknown> | undefined;
        if (!r) return null;
        return { id: f.evidenceIds[ord] ?? `trk:${f.name}#${ord}`, system: "tracker", recordType: f.recordType, file: f.file, locator: f.locators[ord] ?? `entry ${ord}`, excerpt: `${r.column_title}: ${r.old_value ?? "(empty)"} → ${r.new_value ?? "(empty)"} by ${r.changed_by ?? "unknown"} at ${r.changed_at}`, asOf: String(r._known_at ?? ""), title: `Activity log: ${f.recordType.replace(/_activity_log$/, "")}` };
      }
      const it = this.db.prepare("SELECT * FROM trk_items WHERE _lid = ?").get(lid) as Record<string, unknown> | undefined;
      if (!it) return null;
      const cells = this.db.prepare("SELECT column_title, value FROM trk_cells WHERE board = ? AND item_id = ? AND known_to IS NULL").all(String(it.board), String(it.item_id));
      return { id: f.evidenceIds[ord] ?? `trk:${f.name}#${it.item_id}`, system: "tracker", recordType: f.recordType, file: f.file, locator: f.locators[ord] ?? `item ${it.item_id}`, excerpt: cells.filter((c) => c.value !== null).map((c) => `${c.column_title}: ${c.value}`).join(" · "), asOf: String(it.updated_at ?? "").slice(0, 10), title: `${this.raw.boards.get(f.name)?.title ?? f.name}: ${it.item_name}` };
    }
    const d = this.db.prepare("SELECT doc_id, title, doc_type, executed, signed_date, uploaded_at FROM doc_documents WHERE _lid = ?").get(fid * LID_BASE) as Record<string, unknown> | undefined;
    if (!d) return null;
    const title = `${d.title ?? d.doc_id}${Number(d.executed) === 1 ? "" : " (UNSIGNED)"}`;
    if (ord === 0) return { id: `doc:${d.doc_id}`, system: "documents", recordType: f.recordType, file: f.file, locator: String(d.doc_id), excerpt: `${d.title}. Executed: ${Number(d.executed) === 1 ? `yes, signed ${d.signed_date}` : "NO (unsigned)"}`, asOf: String(d.signed_date ?? d.uploaded_at ?? ""), title };
    const c = this.db.prepare("SELECT ref, text FROM doc_clauses WHERE _lid = ?").get(lid) as Record<string, unknown> | undefined;
    if (!c) return null;
    return { id: f.evidenceIds[ord] ?? `doc:${d.doc_id}#${c.ref}`, system: "documents", recordType: f.recordType, file: f.file, locator: f.locators[ord] ?? String(c.ref), excerpt: String(c.text).slice(0, 600), asOf: String(d.signed_date ?? d.uploaded_at ?? ""), title };
  }
}

/* ---------------------------------------------- contractual metric definitions */

/** NOI window from definition text: t12 | t6_annualized | t3_annualized | t3 | annualized. */
export function parseNoiWindow(t: string): string | null {
  if (/\b(three|3)\s*(\(3\)\s*)?(most recent\s+)?(full\s+)?(calendar\s+)?months?[^.]{0,120}(multiplied by four|annualiz)|\bt3 annualized/.test(t)) return "t3_annualized";
  if (/\b(six|6)\s*(\(6\)\s*)?(most recent\s+)?(full\s+)?(calendar\s+)?months?[^.]{0,120}(multiplied by two|annualiz)|\bt6 annualized/.test(t)) return "t6_annualized";
  if (/trailing (twelve|12)|\bt12\b|twelve \(12\) (full )?(calendar )?months/.test(t)) return "t12";
  if (/annualiz/.test(t)) return "annualized";
  return null;
}

/** Debt-service basis from a "Debt Service" means clause. */
export function parseDebtService(t: string): { basis: string; constantRate: string | null; amortYears: string | null } | null {
  if (!/"debt service"\s*(or "[^"]+")?\s*means/.test(t)) return null;
  const c = /constant rate of\s*(\d+(?:\.\d+)?)%[^.]*?(\w+)\s*\((\d+)\)\s*year/.exec(t);
  if (c || /assumed constant|regardless of the interest actually/.test(t)) return { basis: "constant", constantRate: c?.[1] ?? null, amortYears: c?.[3] ?? null };
  if (/principal and interest/.test(t)) return { basis: "principal_and_interest", constantRate: null, amortYears: null };
  if (/interest/.test(t)) return { basis: "interest_only", constantRate: null, amortYears: null };
  return null;
}

function buildCovenantDefinitions(db: DatabaseSync): void {
  db.exec(`CREATE TABLE covenant_definitions_raw (_lid INTEGER, loan_id TEXT, metric TEXT, threshold TEXT, noi_window TEXT, noi_basis TEXT, reserves TEXT, reserve_psf TEXT, debt_service_basis TEXT, debt_service_window TEXT, constant_rate TEXT, amortization_years TEXT, value_basis TEXT, doc_id TEXT, clause_ref TEXT, threshold_clause_ref TEXT, ds_clause_ref TEXT, executed INTEGER, effective_date TEXT, _known_at TEXT, _prop TEXT)`);
  const rows = db
    .prepare(`SELECT c._lid, c.doc_id, c.ref, c.text, d.loan_id, d.executed, d.effective_date, d._known_at, d._prop FROM doc_clauses c JOIN doc_documents d ON d.doc_id = c.doc_id WHERE d.loan_id IS NOT NULL AND (d.doc_type LIKE '%loan%' OR d.doc_type LIKE '%amend%' OR d.doc_type LIKE '%modif%' OR d.doc_type LIKE '%credit%') AND d.doc_type NOT LIKE '%compliance%' AND d.doc_type NOT LIKE '%payoff%'`)
    .all() as Record<string, string | number | null>[];
  const ins = db.prepare("INSERT INTO covenant_definitions_raw VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  type R = Record<string, string | number | null>;
  const acc = new Map<string, { metric: string; def?: R; thr?: R; thrStrong?: boolean; threshold?: string; f: Record<string, string | null> }>();
  const dsByDoc = new Map<string, { ds: NonNullable<ReturnType<typeof parseDebtService>>; ref: string }>();
  for (const r of rows) {
    const text = String(r.text ?? "").replace(/\*\*/g, "");
    const t = text.toLowerCase();
    const ds = parseDebtService(t);
    if (ds) dsByDoc.set(String(r.doc_id), { ds, ref: String(r.ref) });
    for (const metric of ["dscr", "debt_yield", "ltv"] as const) {
      const isDef = metric === "dscr" ? /"debt service coverage ratio"[^.]{0,30}means|"dscr" means/.test(t) : metric === "debt_yield" ? /"debt yield"\s*(or "[^"]+")?\s*means/.test(t) : /"loan[- ]to[- ]value( ratio)?"\s*(or "[^"]+")?\s*means|"ltv" means/.test(t);
      const name = metric === "dscr" ? /dscr|debt service coverage/ : metric === "debt_yield" ? /debt yield/ : /\bltv\b|loan[- ]to[- ]value/;
      let threshold: string | undefined;
      let strong = false;
      const tm = /(not less than|at least|minimum of|no less than|not (?:to )?exceed|not more than|no greater than|greater than or equal to|≥|>=|≤|<=)\s*(\d+(?:\.\d+)?)\s*(x|%)?/i.exec(text);
      if (!isDef && name.test(t) && tm && /(shall maintain|minimum|maximum|covenant|shall not|must)/i.test(text)) {
        threshold = tm[2]!;
        strong = /shall maintain|^minimum|^maximum/i.test(text.replace(/^[^a-z]*/i, ""));
      }
      if (!isDef && !threshold) continue;
      const key = `${r.loan_id}\u0000${r.doc_id}\u0000${metric}`;
      const e = acc.get(key) ?? { metric, f: {} };
      if (isDef) {
        e.def = r;
        const psf = /reserve of \$?(\d+(?:\.\d+)?) per (rentable )?square foot/.exec(t);
        e.f = {
          noi_window: parseNoiWindow(t),
          noi_basis: /cash basis|actually (received|collected)|cash actually/.test(t) ? "cash" : /accrual/.test(t) ? "accrual" : null,
          reserves: /no deduction for[^.]{0,30}reserve|before[^.]{0,30}reserve|without[^.]{0,30}reserve/.test(t) ? "before_reserves" : /(less|net of|after deduct\w*)[^.]{0,60}reserve/.test(t) ? "net_of_reserves" : null,
          reserve_psf: psf?.[1] ?? null,
          debt_service_window: metric === "dscr" ? (/debt service for the trailing twelve|debt service for the same t12/.test(t) || /trailing (twelve|12)/.test(t) ? "t12" : /debt service for the same/.test(t) ? "same" : null) : null,
          value_basis: metric === "ltv" ? (/appraised|appraisal/.test(t) ? "appraisal" : null) : null,
        };
      }
      if (threshold && (!e.threshold || (strong && !e.thrStrong))) {
        e.threshold = threshold;
        e.thr = r;
        e.thrStrong = strong;
      }
      acc.set(key, e);
    }
  }
  for (const e of acc.values()) {
    const r = (e.def ?? e.thr)!;
    const ds = e.metric === "dscr" ? dsByDoc.get(String(r.doc_id)) : undefined;
    const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
    ins.run(Number(r._lid), String(r.loan_id), e.metric, e.threshold ?? null, e.f.noi_window ?? null, e.f.noi_basis ?? null, e.f.reserves ?? null, e.f.reserve_psf ?? null, ds?.ds.basis ?? null, e.f.debt_service_window ?? null, ds?.ds.constantRate ?? null, ds?.ds.amortYears ?? null, e.f.value_basis ?? null, String(r.doc_id), e.def ? String(e.def.ref) : null, e.thr ? String(e.thr.ref) : null, ds?.ref ?? null, Number(r.executed ?? 0), s(r.effective_date), s(r._known_at), s(r._prop));
  }
}

/** Loan term versions from executed loan documents: base agreement terms, then modifications/extensions (effective vs uploaded). */
function buildLoanTermsFromDocuments(db: DatabaseSync): void {
  db.exec(`CREATE TABLE loan_doc_terms_raw (_lid INTEGER, loan_id TEXT, doc_id TEXT, doc_type TEXT, executed INTEGER, effective_date TEXT, signed_date TEXT, uploaded_at TEXT, field TEXT, value TEXT, previous_value TEXT, clause_ref TEXT, _known_at TEXT, _prop TEXT)`);
  const rows = db
    .prepare(`SELECT c._lid, c.doc_id, c.ref, c.text, d.doc_type, d.loan_id, d.executed, d.effective_date, d.signed_date, d.uploaded_at, d._known_at, d._prop FROM doc_clauses c JOIN doc_documents d ON d.doc_id = c.doc_id WHERE d.loan_id IS NOT NULL AND d.doc_type IN ('loan_agreement','loan_modification','loan_extension','loan_amendment','extension_amendment','payoff_letter','credit_agreement','rate_cap_confirmation') ORDER BY c._lid`)
    .all() as Record<string, string | number | null>[];
  const out: unknown[][] = [];
  const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
  for (const r of rows) {
    const text = String(r.text ?? "").replace(/\*\*/g, "");
    const push = (field: string, value: string, prev: string | null = null, eff: string | null = s(r.effective_date)) => out.push([r._lid, r.loan_id, r.doc_id, r.doc_type, Number(r.executed ?? 0), eff, s(r.signed_date), s(r.uploaded_at), field, value, prev, r.ref, s(r._known_at), s(r._prop)]);
    let m: RegExpExecArray | null;
    if ((m = /maturity date[^.]*?is (\d{4}-\d{2}-\d{2})/i.exec(text)) && r.doc_type !== "loan_extension") push("maturity_date", m[1]!);
    if ((m = /extended from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/i.exec(text)) && /maturity/i.test(text)) push("maturity_date", m[2]!, m[1]!);
    if ((m = /(?:effective (\d{4}-\d{2}-\d{2}), )?the loan bears interest at (?:a )?(fixed rate of (\d+(?:\.\d+)?)%|(?:a )?floating rate[^.]*?plus (\d+(?:\.\d+)?)%|one-month term sofr plus (\d+(?:\.\d+)?)%)[^.(]*(?:\(previously (?:plus )?(\d+(?:\.\d+)?)%\))?/i.exec(text))) {
      const eff = m[1] ?? s(r.effective_date);
      if (m[3]) push("fixed_rate_pct", m[3], m[6] ?? null, eff);
      const spread = m[4] ?? m[5];
      if (spread) push("spread_pct", spread, m[6] ?? null, eff);
    }
    if ((m = /loan of \$([\d,]+(?:\.\d+)?)/i.exec(text))) push("principal", m[1]!.replace(/,/g, ""));
    if ((m = /repay loan \S+ in full on (\d{4}-\d{2}-\d{2}) is \$([\d,]+(?:\.\d+)?)/i.exec(text))) push("payoff", m[2]!.replace(/,/g, ""), null, m[1]!);
    if (/interest-only/i.test(text) && r.doc_type === "loan_agreement") push("amortization", "interest_only");
    if ((m = /(\w+) \((\d+)\)[- ]year amortization/i.exec(text)) && r.doc_type === "loan_agreement" && !/assumed constant/i.test(text)) push("amortization", `${m[2]}_years`);
  }
  if (out.length) {
    const st = db.prepare("INSERT INTO loan_doc_terms_raw VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const r of out) st.run(...(r as never[]));
  }
}

/* -------------------------------------------------------------------- cache */

export { V2_ROOT };

/** The raw root the running app's store reads: the shared data-root setting (data-root.ts). */
export function defaultStoreRoot(): string {
  return dataRoot();
}

const cache = new Map<string, Store>();

export function getStore(root = defaultStoreRoot()): Store {
  let s = cache.get(root);
  if (!s) {
    s = new Store(root);
    cache.set(root, s);
  }
  return s;
}

/** The store for `root` if it is already loaded in this process (never triggers a load). */
export function loadedStore(root = defaultStoreRoot()): Store | null {
  return cache.get(root) ?? null;
}

export { V1_ROOT };

/**
 * Raw layer of the canonical store: every source record loaded faithfully into
 * node:sqlite with lineage (source file + row/item/clause locator) and
 * bitemporal stamps (`_known_at` = when the record was recorded/known).
 * Nothing here interprets the business; governed views are built on top (views.ts).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { splitFrontMatter } from "../engine/frontmatter.js";
import { parseCsvFast } from "./csvfast.js";

/** lid = fid * LID_BASE + ordinal (row number, item ordinal, clause ordinal). */
export const LID_BASE = 10_000_000;

export type System = "accounting" | "tracker" | "documents";

export interface SourceFile {
  fid: number;
  system: System;
  recordType: string;
  /** File stem, e.g. "gl_detail_2026-10" (accounting) or board name. */
  name: string;
  /** Relative to the raw root. */
  file: string;
  /** Period end from the file name, if any. */
  period: string | null;
  table: string;
  /** Non-accounting locators by ordinal (item ids, clause refs). */
  locators: string[];
  /** Evidence ids by ordinal (non-accounting). */
  evidenceIds: string[];
}

export interface RawColumn {
  name: string;
  source: string;
  numeric: boolean;
}

export interface RawTable {
  table: string;
  recordType: string;
  system: System;
  columns: RawColumn[];
  rows: number;
  /** How `_known_at` was derived (documented in the catalog). */
  knownRule: string;
  propColumn: string | null;
  restrictedColumn: string | null;
  files: number[];
}

export interface BoardInfo {
  name: string;
  title: string;
  fid: number;
  logFid: number | null;
  exportedAt: string;
  columns: { id: string; title: string; name: string }[];
  items: number;
  logEntries: number;
}

export interface RawLoad {
  root: string;
  asOf: string;
  company: string;
  files: SourceFile[];
  tables: Map<string, RawTable>;
  boards: Map<string, BoardInfo>;
  propertyCodes: Set<string>;
  documents: number;
  clauses: number;
  timings: Record<string, number>;
  bytes: number;
}

export const sanitize = (s: string): string => {
  let n = s
    .trim()
    .toLowerCase()
    .replace(/%/g, "_pct")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!n) n = "col";
  if (/^\d/.test(n)) n = `c_${n}`;
  return n;
};

const PERIOD_SUFFIX = /_(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/;

export function periodEnd(p: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(p)) return p.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(p)) {
    const [y, m] = p.split("-").map(Number);
    return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
  }
  if (/^\d{4}$/.test(p)) return `${p}-12-31`;
  return p;
}

function walk(dir: string): string[] {
  let out: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out.sort();
}

const RECORDED_COLS = ["prepared_date", "recorded_at", "known_at", "posted_at", "posting_date", "posted_date", "post_date", "entered_at", "entered_date", "recorded_date", "uploaded_at", "created_at"];
const EVENT_COLS = ["date", "entry_date", "txn_date", "transaction_date", "invoice_date", "receipt_date", "report_date", "snapshot_date", "as_of", "as_of_date", "balance_date", "executed_date"];
const MONTH_COLS = ["month", "period", "fiscal_period"];
const PROP_COLS = ["property_code", "property", "prop_code", "property_id"];
const RESTRICTED_COLS = ["restricted", "is_restricted", "confidential", "access", "access_level", "sensitivity", "visibility"];
const TEXT_NAME = /(^|_)(id|ids|code|codes|zip|zipcode|postal_code|ein|tax_id|phone|ssn|ref|reference|number|no|invoice_no|suite|unit)$/;
const NUM_RE = /^-?(0|[1-9]\d*)(\.\d+)?$/;

export const truthyRestricted = (v: unknown): boolean => /^(1|true|yes|y|restricted|confidential|executive|exec|executive[_ -]?only|private)$/i.test(String(v ?? "").trim());

function sigDigits(v: string): number {
  return v.replace(/^-/, "").replace(".", "").replace(/^0+/, "").length;
}

const dateOf = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{4}-\d{2}$/.test(s)) return periodEnd(s);
  return null;
};

/** Insert rows in multi-row batches (fewer JS→native calls). */
function batchInsert(db: DatabaseSync, table: string, cols: string[], rows: unknown[][]): void {
  const B = Math.max(1, Math.min(500, Math.floor(32000 / Math.max(1, cols.length))));
  const ph = `(${cols.map(() => "?").join(",")})`;
  const head = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES `;
  const run = (stmt: ReturnType<DatabaseSync["prepare"]>, from: number, to: number) => {
    const params: unknown[] = new Array((to - from) * cols.length);
    let k = 0;
    for (let i = from; i < to; i++) {
      const r = rows[i]!;
      for (let j = 0; j < r.length; j++) params[k++] = r[j];
    }
    stmt.run(...(params as never[]));
  };
  let i = 0;
  if (rows.length >= B) {
    const full = db.prepare(head + Array(B).fill(ph).join(","));
    for (; i + B <= rows.length; i += B) run(full, i, i + B);
  }
  if (i < rows.length) run(db.prepare(head + Array(rows.length - i).fill(ph).join(",")), i, rows.length);
}

function addIndexes(db: DatabaseSync, table: string, cols: string[], propColumn: string | null): void {
  const period = ["period", "month"].find((c) => cols.includes(c));
  const prop = propColumn ?? (cols.includes("_prop") ? "_prop" : null);
  if (prop && period) db.exec(`CREATE INDEX IF NOT EXISTS "ix_${table}_pp" ON "${table}"("${prop}", "${period}")`);
  else if (prop) db.exec(`CREATE INDEX IF NOT EXISTS "ix_${table}_p" ON "${table}"("${prop}")`);
  for (const c of ["lease_id", "tenant_id", "loan_id", "loan_ref", "account", "job_id"]) {
    if (cols.includes(c)) db.exec(`CREATE INDEX IF NOT EXISTS "ix_${table}_${c}" ON "${table}"("${c}")`);
  }
}

interface Parsed {
  file: SourceFile;
  header: string[];
  data: string[][];
}

export const PHASE_MS: Record<string, number> = { parse: 0, infer: 0, insert: 0, index: 0 };
const tick = (k: string, t: number) => {
  PHASE_MS[k] = (PHASE_MS[k] ?? 0) + performance.now() - t;
  return performance.now();
};

function loadAccountingGroup(db: DatabaseSync, recordType: string, parsed: Parsed[], tables: Map<string, RawTable>): void {
  let t = performance.now();
  const table = `raw_acc_${sanitize(recordType)}`;
  // union of columns (sanitized), first appearance order
  const colIndex = new Map<string, number>();
  const sources: string[] = [];
  for (const p of parsed)
    for (const h of p.header) {
      const n = sanitize(h);
      if (!colIndex.has(n)) {
        colIndex.set(n, colIndex.size);
        sources.push(h);
      }
    }
  const names = [...colIndex.keys()];
  const numeric = names.map((n) => !TEXT_NAME.test(n));
  const seen = names.map(() => false);
  const maps = parsed.map((p) => p.header.map((h) => colIndex.get(sanitize(h))!));
  parsed.forEach((p, pi) => {
    const map = maps[pi]!;
    for (const r of p.data)
      for (let j = 0; j < map.length; j++) {
        const ci = map[j]!;
        if (!numeric[ci]) continue;
        const v = r[j];
        if (v === undefined || v === "") continue;
        seen[ci] = true;
        if (!NUM_RE.test(v) || sigDigits(v) > 15) numeric[ci] = false;
      }
  });
  names.forEach((_, i) => {
    if (!seen[i]) numeric[i] = false;
  });
  t = tick("infer", t);
  const has = (c: string) => colIndex.has(c);
  const recorded = RECORDED_COLS.find(has);
  const event = EVENT_COLS.find(has);
  const month = /budget|forecast|reforecast|plan/.test(recordType) ? undefined : MONTH_COLS.find(has);
  const knownRule = recorded ? `recorded column ${recorded}` : event ? `event date column ${event}` : parsed.some((p) => p.file.period) ? "file period end" : month ? `period end of ${month}` : "unknown (always visible)";
  let propColumn = PROP_COLS.find(has) ?? null;
  if (!propColumn && /^(properties|property_master|property_list)$/.test(recordType) && has("code")) propColumn = "code";
  // "restricted" on chart/cash tables means restricted cash, not an access restriction
  const restrictedColumn = /chart_of_accounts|coa|cash|bank|escrow|reserve/.test(recordType) ? null : (RESTRICTED_COLS.find(has) ?? null);

  const colDefs = names.map((n, i) => `"${n}" ${numeric[i] ? "NUMERIC" : "TEXT"}`);
  db.exec(`CREATE TABLE "${table}" (_lid INTEGER PRIMARY KEY, _period TEXT, _known_at TEXT, _prop TEXT, _restricted INTEGER, ${colDefs.join(", ")})`);
  const insertCols = ["_lid", "_period", "_known_at", "_prop", "_restricted", ...names];
  const iRec = recorded ? colIndex.get(recorded)! : -1;
  const iEvt = event ? colIndex.get(event)! : -1;
  const iMon = month ? colIndex.get(month)! : -1;
  const iProp = propColumn ? colIndex.get(propColumn)! : -1;
  const iRes = restrictedColumn ? colIndex.get(restrictedColumn)! : -1;
  let total = 0;
  parsed.forEach((p, pi) => {
    const map = maps[pi]!;
    const rows: unknown[][] = [];
    const base = p.file.fid * LID_BASE;
    p.data.forEach((r, ri) => {
      const vals: (string | null)[] = new Array(names.length).fill(null);
      for (let j = 0; j < map.length; j++) {
        const v = r[j];
        vals[map[j]!] = v === undefined || v === "" ? null : v;
      }
      const known = (iRec >= 0 ? dateOf(vals[iRec]) : null) ?? (iEvt >= 0 ? dateOf(vals[iEvt]) : null) ?? p.file.period ?? (iMon >= 0 ? dateOf(vals[iMon]) : null);
      const prop = iProp >= 0 ? vals[iProp] : null;
      const restricted = iRes >= 0 && truthyRestricted(vals[iRes]) ? 1 : 0;
      rows.push([base + ri + 1, p.file.period, known, prop, restricted, ...vals]);
    });
    batchInsert(db, table, insertCols, rows);
    total += rows.length;
  });
  t = tick("insert", t);
  addIndexes(db, table, names, propColumn);
  tick("index", t);
  tables.set(table, {
    table,
    recordType,
    system: "accounting",
    columns: names.map((n, i) => ({ name: n, source: sources[i]!, numeric: numeric[i]! })),
    rows: total,
    knownRule,
    propColumn,
    restrictedColumn,
    files: parsed.map((p) => p.file.fid),
  });
}

/* ------------------------------------------------------------------ tracker */

type Json = Record<string, unknown>;
const pick = (o: Json, keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};
const textOf = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    const o = v as Json;
    const t = pick(o, ["text", "label", "name", "value", "date"]);
    if (t !== undefined) return textOf(t);
    return JSON.stringify(v);
  }
  return String(v);
};

export const splitCodes = (s: string | null | undefined): string[] =>
  String(s ?? "")
    .split(/[,;&|\s]+|\band\b/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Review snapshot packages (KPIs, top risks, per-property rows as reported then): one row per reported value. */
function loadSnapshot(root: string, path: string, raw: Json, files: SourceFile[], rows: unknown[][]): void {
  const fid = files.length + 1;
  const name = sanitize(basename(path, ".json"));
  const file: SourceFile = { fid, system: "tracker", recordType: "review_snapshot", name, file: relative(root, path), period: null, table: "review_snapshot_raw", locators: [""], evidenceIds: [""] };
  files.push(file);
  const period = String(raw.period ?? "");
  const known = dateOf(raw.prepared_date) ?? dateOf(raw.exported_at) ?? null;
  const pkg = String(raw.package ?? name);
  const push = (section: string, key: string, prop: string | null, field: string, value: unknown, loc: string) => {
    const n = file.locators.length;
    file.locators.push(loc);
    file.evidenceIds.push(`trk:${name}#${loc.replace(/\s+/g, "-")}`);
    rows.push([fid * LID_BASE + n, pkg, period, known, section, key, prop, field, textOf(value), known, prop]);
  };
  for (const [k, v] of Object.entries((raw.portfolio_kpis ?? {}) as Json)) push("kpi", "portfolio", null, k, v, `portfolio_kpis.${k}`);
  for (const r of (raw.top_risks ?? []) as Json[]) {
    const rank = String(r.rank ?? "");
    for (const [k, v] of Object.entries(r)) if (k !== "rank") push("top_risk", `rank ${rank}`, textOf(r.property_code), k, v, `top_risks[rank ${rank}].${k}`);
  }
  for (const r of (raw.properties ?? []) as Json[]) {
    const pc = textOf(r.property_code);
    for (const [k, v] of Object.entries(r)) if (k !== "property_code") push("property", String(pc), pc, k, v, `properties[${pc}].${k}`);
  }
  ((raw.notes ?? []) as unknown[]).forEach((v, i) => push("note", `note ${i + 1}`, null, "note", v, `notes[${i}]`));
}

function loadBoard(db: DatabaseSync, root: string, path: string, files: SourceFile[], boards: Map<string, BoardInfo>, propertyCodes: Set<string>, snapRows: unknown[][]): void {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Json;
  if (!Array.isArray(raw.items) && (raw.portfolio_kpis || raw.top_risks || raw.properties)) {
    loadSnapshot(root, path, raw, files, snapRows);
    return;
  }
  const name = sanitize(basename(path, ".json"));
  const rel = relative(root, path);
  const board = (raw.board ?? {}) as Json;
  const cols = ((raw.columns ?? board.columns ?? []) as Json[]).map((c) => ({ id: String(c.id), title: String(c.title ?? c.id) }));
  const used = new Set(["item_id", "item_name", "item_group", "created_at", "updated_at", "known_at"]);
  const columns = cols.map((c) => {
    let n = sanitize(c.title);
    while (used.has(n)) n = `${n}_`;
    used.add(n);
    return { ...c, name: n };
  });
  const titles = new Map(columns.map((c) => [c.id, c.title]));
  const fid = files.length + 1;
  const file: SourceFile = { fid, system: "tracker", recordType: name, name, file: rel, period: null, table: "trk_items", locators: [""], evidenceIds: [""] };
  files.push(file);
  const items = (raw.items ?? []) as Json[];
  const itemRows: unknown[][] = [];
  const cellRows: unknown[][] = [];
  const current = new Map<string, Map<string, string | null>>();
  const propOfItem = new Map<string, string | null>();
  const itemLid = new Map<string, number>();
  const createdOf = new Map<string, string | null>();
  items.forEach((it, k) => {
    const id = String(it.id);
    const lid = fid * LID_BASE + k + 1;
    const values = new Map<string, string | null>();
    for (const cv of (it.column_values ?? []) as Json[]) {
      const t = textOf(cv.text ?? null);
      values.set(String(cv.id), t === "" ? null : t);
    }
    if (Array.isArray(it.column_values) === false && it.values && typeof it.values === "object")
      for (const [k2, v] of Object.entries(it.values as Json)) values.set(k2, textOf(v));
    current.set(id, values);
    const codes: string[] = [];
    for (const c of columns) {
      if (!/property|collateral|^code$/i.test(`${c.id} ${c.title}`) || /name/i.test(c.title)) continue;
      for (const tok of splitCodes(values.get(c.id))) if (propertyCodes.has(tok)) codes.push(tok);
    }
    const prop = codes.length ? [...new Set(codes)].join(",") : null;
    propOfItem.set(id, prop);
    const restricted = columns.some((c) => RESTRICTED_COLS.includes(sanitize(c.title)) && truthyRestricted(values.get(c.id))) || truthyRestricted(it.restricted) ? 1 : 0;
    const created = dateOf(pick(it, ["created_at", "createdAt"]));
    createdOf.set(id, created);
    const group = it.group;
    itemRows.push([lid, name, id, String(it.name ?? ""), typeof group === "string" ? group : textOf((group as Json | undefined)?.title ?? null), created, String(it.updated_at ?? "") || null, prop, restricted]);
    itemLid.set(id, lid);
    file.locators.push(`item ${id} (“${String(it.name ?? "")}”)`);
    file.evidenceIds.push(`trk:${name}#${id}`);
  });
  // activity log -> past cell values
  const logRaw = (raw.activity_log ?? raw.activity_logs ?? raw.activity ?? []) as Json[];
  const logRows: unknown[][] = [];
  let logFid: number | null = null;
  const changes = new Map<string, { at: string; old: string | null; neu: string | null; lid: number }[]>();
  if (logRaw.length) {
    logFid = files.length + 1;
    const lf: SourceFile = { fid: logFid, system: "tracker", recordType: `${name}_activity_log`, name: `${name}#activity_log`, file: rel, period: null, table: "trk_activity", locators: [""], evidenceIds: [""] };
    files.push(lf);
    logRaw.forEach((e, k) => {
      const lid = logFid! * LID_BASE + k + 1;
      const itemId = String(pick(e, ["item_id", "itemId", "pulse_id", "item"]) ?? "");
      const colId = String(pick(e, ["column_id", "columnId", "column", "field"]) ?? "");
      const colTitle = textOf(pick(e, ["column_title", "columnTitle", "field_title"])) ?? titles.get(colId) ?? colId;
      const old = textOf(pick(e, ["previous_value", "old_value", "old", "from", "previous", "before"]));
      const neu = textOf(pick(e, ["value", "new_value", "new", "to", "after", "current_value"]));
      const at = String(pick(e, ["changed_at", "created_at", "at", "timestamp", "date", "time"]) ?? "");
      const by = textOf(pick(e, ["changed_by", "user", "by", "actor", "user_name"]));
      const eid = String(pick(e, ["id", "event_id"]) ?? k + 1);
      if (colId === "__created") {
        const d = dateOf(at);
        if (d && (!createdOf.get(itemId) || d < createdOf.get(itemId)!)) createdOf.set(itemId, d);
      }
      logRows.push([lid, name, itemId, colId, colTitle, old === "" ? null : old, neu === "" ? null : neu, at || null, dateOf(at), by, propOfItem.get(itemId) ?? null]);
      lf.locators.push(`activity_log entry ${eid} (item ${itemId}, ${colTitle})`);
      lf.evidenceIds.push(`trk:${name}#log-${eid}`);
      if (colId === "__created") return;
      const key = `${itemId}\u0000${colId}`;
      if (!changes.has(key)) changes.set(key, []);
      changes.get(key)!.push({ at: dateOf(at) ?? "", old: old === "" ? null : old, neu: neu === "" ? null : neu, lid });
    });
  }
  for (const r of itemRows) r[5] = createdOf.get(String(r[2])) ?? r[5];
  // cells: current value from the item; earlier values reconstructed from the log
  for (const [itemId, values] of current) {
    const lid = itemLid.get(itemId)!;
    const cids = new Set([...values.keys(), ...[...changes.keys()].filter((k) => k.startsWith(`${itemId}\u0000`)).map((k) => k.split("\u0000")[1]!)]);
    for (const colId of cids) {
      const title = titles.get(colId) ?? colId;
      const ch = (changes.get(`${itemId}\u0000${colId}`) ?? []).sort((a, b) => a.at.localeCompare(b.at));
      let to: string | null = null;
      let value = values.get(colId) ?? null;
      let srcLid = lid;
      for (let i = ch.length - 1; i >= 0; i--) {
        const c = ch[i]!;
        cellRows.push([name, itemId, colId, title, value, c.at, to, srcLid]);
        to = c.at;
        value = c.old;
        srcLid = c.lid;
      }
      cellRows.push([name, itemId, colId, title, value, createdOf.get(itemId) ?? null, to, srcLid]);
    }
  }
  batchInsert(db, "trk_items", ["_lid", "board", "item_id", "item_name", "item_group", "created_at", "updated_at", "_prop", "_restricted"], itemRows);
  if (cellRows.length) batchInsert(db, "trk_cells", ["board", "item_id", "column_id", "column_title", "value", "known_from", "known_to", "_lid"], cellRows);
  if (logRows.length) batchInsert(db, "trk_activity", ["_lid", "board", "item_id", "column_id", "column_title", "old_value", "new_value", "changed_at", "_known_at", "changed_by", "_prop"], logRows);
  boards.set(name, {
    name,
    title: String(board.name ?? name),
    fid,
    logFid,
    exportedAt: String(raw.exported_at ?? board.updated_at ?? ""),
    columns,
    items: items.length,
    logEntries: logRows.length,
  });
}

/* ---------------------------------------------------------------- documents */

const SECTION_RE = /^\s*(?:#+\s*)?(?:\*\*)?(§\s?\d+(?:\.\d+)*)(?:\*\*)?\.?\s+(.*)$/;

function loadDocument(root: string, path: string, files: SourceFile[], ids: { props: Set<string>; loans: Set<string>; tenants: Set<string> }, docRows: unknown[][], clauseRows: unknown[][]): number {
  const text = readFileSync(path, "utf8");
  const { meta, body, bodyStartLine } = splitFrontMatter(text);
  const rel = relative(root, path);
  const fid = files.length + 1;
  const docId = String(meta.id ?? rel);
  const file: SourceFile = { fid, system: "documents", recordType: String(meta.doc_type ?? "document"), name: docId, file: rel, period: null, table: "doc_documents", locators: [docId], evidenceIds: [`doc:${docId}`] };
  files.push(file);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v === null || v === undefined || v === "" ? [] : String(v).split(/,\s*/));
  const related = list(meta.related);
  const s = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
  const firstOf = (key: string, set: Set<string>) => s(meta[key]) ?? related.find((r) => set.has(r)) ?? null;
  const props = new Set<string>([...list(meta.property_code), ...list(meta.property_codes), ...related.filter((r) => ids.props.has(r))]);
  const loanId = firstOf("loan_id", ids.loans);
  const tenantId = firstOf("tenant_id", ids.tenants);
  const uploaded = dateOf(meta.uploaded_at) ?? dateOf(meta.modified) ?? dateOf(meta.signed_date);
  const restricted = truthyRestricted(meta.restricted) || truthyRestricted(meta.confidential) || truthyRestricted(meta.access) ? 1 : 0;
  const executed = meta.executed === true || String(meta.executed).toLowerCase() === "true" ? 1 : 0;
  const prop = props.size ? [...props].join(",") : null;
  const docLid = fid * LID_BASE;
  docRows.push([docLid, docId, s(meta.title), s(meta.doc_type) ?? "document", s(meta.version), executed, s(meta.signed_date), s(meta.effective_date) ?? s(meta.signed_date), uploaded, s(meta.supersedes), related.join(","), prop, loanId, tenantId, rel, JSON.stringify(meta), uploaded, prop, restricted, body]);
  // clauses: from a § heading to the next one
  const lines = body.split(/\r?\n/);
  let cur: { ref: string; heading: string; line: number; text: string[] } | null = null;
  let n = 0;
  const flush = () => {
    if (!cur) return;
    n++;
    clauseRows.push([docLid + n, docId, cur.ref, cur.heading, cur.text.join("\n").trim(), cur.line, uploaded, prop, restricted]);
    file.locators.push(`${cur.ref} (line ${cur.line})`);
    file.evidenceIds.push(`doc:${docId}#${cur.ref}`);
  };
  lines.forEach((line, i) => {
    const m = SECTION_RE.exec(line);
    if (m) {
      flush();
      cur = { ref: m[1]!.replace(/\s/g, ""), heading: m[2]!.trim(), line: bodyStartLine + i, text: [line.trim()] };
    } else if (cur && /^#{1,3}\s/.test(line)) {
      flush();
      cur = null;
    } else if (cur) cur.text.push(line);
  });
  flush();
  return n;
}

function raw_tables_with_codes(tables: Map<string, RawTable>): { table: string; recordType: string; loanCol: string; codesCol: string }[] {
  const out: { table: string; recordType: string; loanCol: string; codesCol: string }[] = [];
  for (const t of tables.values()) {
    const loanCol = t.columns.find((c) => /^(loan_id|loan_ref)$/.test(c.name))?.name;
    const codesCol = t.columns.find((c) => /^(collateral_codes|collateral|collateral_properties)$/.test(c.name))?.name;
    if (loanCol && codesCol) out.push({ table: t.table, recordType: t.recordType, loanCol, codesCol });
  }
  return out;
}

/* ------------------------------------------------------------------- driver */

const INTERNAL_DDL = `
CREATE TABLE trk_items (_lid INTEGER PRIMARY KEY, board TEXT, item_id TEXT, item_name TEXT, item_group TEXT, created_at TEXT, updated_at TEXT, _prop TEXT, _restricted INTEGER);
CREATE TABLE trk_cells (board TEXT, item_id TEXT, column_id TEXT, column_title TEXT, value TEXT, known_from TEXT, known_to TEXT, _lid INTEGER);
CREATE TABLE trk_activity (_lid INTEGER PRIMARY KEY, board TEXT, item_id TEXT, column_id TEXT, column_title TEXT, old_value TEXT, new_value TEXT, changed_at TEXT, _known_at TEXT, changed_by TEXT, _prop TEXT);
CREATE TABLE doc_documents (_lid INTEGER PRIMARY KEY, doc_id TEXT, title TEXT, doc_type TEXT, version TEXT, executed INTEGER, signed_date TEXT, effective_date TEXT, uploaded_at TEXT, supersedes TEXT, related TEXT, property_code TEXT, loan_id TEXT, tenant_id TEXT, file TEXT, meta_json TEXT, _known_at TEXT, _prop TEXT, _restricted INTEGER, body TEXT);
CREATE TABLE doc_clauses (_lid INTEGER PRIMARY KEY, doc_id TEXT, ref TEXT, heading TEXT, text TEXT, line INTEGER, _known_at TEXT, _prop TEXT, _restricted INTEGER);
CREATE TABLE review_snapshot_raw (_lid INTEGER PRIMARY KEY, package TEXT, period TEXT, prepared_date TEXT, section TEXT, item_key TEXT, property_code TEXT, field TEXT, value TEXT, _known_at TEXT, _prop TEXT);
CREATE TABLE loan_collateral_raw (_lid INTEGER, loan_id TEXT, property_code TEXT, source TEXT, _known_at TEXT, _prop TEXT);
`;

export function loadRaw(db: DatabaseSync, root: string): RawLoad {
  const t0 = performance.now();
  const timings: Record<string, number> = {};
  let manifest: { as_of?: string; company?: string; today?: string } = {};
  try {
    manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  } catch {
    manifest = {};
  }
  db.exec(INTERNAL_DDL);
  const files: SourceFile[] = [];
  const tables = new Map<string, RawTable>();
  const boards = new Map<string, BoardInfo>();
  let bytes = 0;

  // accounting: group CSVs by record type (month suffix stripped)
  const groups = new Map<string, string[]>();
  for (const path of walk(join(root, "accounting"))) {
    if (!path.endsWith(".csv")) continue;
    const stem = basename(path, ".csv");
    const rt = stem.replace(PERIOD_SUFFIX, "");
    if (!groups.has(rt)) groups.set(rt, []);
    groups.get(rt)!.push(path);
  }
  db.exec("BEGIN");
  for (const [rt, paths] of groups) {
    const parsed: Parsed[] = paths.map((path) => {
      const text = readFileSync(path, "utf8");
      bytes += text.length;
      const stem = basename(path, ".csv");
      const m = PERIOD_SUFFIX.exec(stem);
      const fid = files.length + 1;
      const file: SourceFile = { fid, system: "accounting", recordType: rt, name: stem, file: relative(root, path), period: m ? periodEnd(m[1]!) : null, table: `raw_acc_${sanitize(rt)}`, locators: [], evidenceIds: [] };
      files.push(file);
      const tp = performance.now();
      const [header = [], ...data] = parseCsvFast(text);
      tick("parse", tp);
      return { file, header, data };
    });
    loadAccountingGroup(db, rt, parsed, tables);
  }
  db.exec("COMMIT");
  timings.accountingMs = Math.round(performance.now() - t0);

  const propertyCodes = new Set<string>();
  for (const t of tables.values()) {
    if (!t.propColumn) continue;
    for (const r of db.prepare(`SELECT DISTINCT "${t.propColumn}" AS p FROM "${t.table}" WHERE "${t.propColumn}" IS NOT NULL`).all()) propertyCodes.add(String(r.p));
  }

  const t1 = performance.now();
  db.exec("BEGIN");
  const snapRows: unknown[][] = [];
  for (const path of walk(join(root, "tracker"))) {
    if (!path.endsWith(".json")) continue;
    bytes += statSync(path).size;
    loadBoard(db, root, path, files, boards, propertyCodes, snapRows);
  }
  if (snapRows.length) batchInsert(db, "review_snapshot_raw", ["_lid", "package", "period", "prepared_date", "section", "item_key", "property_code", "field", "value", "_known_at", "_prop"], snapRows);
  db.exec("CREATE INDEX ix_trk_cells ON trk_cells(board, item_id, column_id)");
  db.exec("CREATE INDEX ix_trk_items_board ON trk_items(board)");
  db.exec("CREATE INDEX ix_trk_activity ON trk_activity(board, item_id)");
  db.exec("COMMIT");
  timings.trackerMs = Math.round(performance.now() - t1);

  // loan collateral (tracker loan boards + accounting loan tables), needed to scope loan documents
  const t2 = performance.now();
  db.exec("BEGIN");
  const collRows: unknown[][] = [];
  const loanIds = new Set<string>();
  for (const b of boards.values()) {
    if (!/loan/.test(b.name) || /history|log|draw|calendar|report/.test(b.name)) continue;
    const coll = b.columns.filter((c) => /collateral|property/i.test(c.title) && !/name/i.test(c.title));
    const idCol = b.columns.find((c) => /^loan[ _]?(id|number|no)?$/i.test(c.title.trim()));
    const items = db.prepare("SELECT _lid, item_id, item_name, created_at FROM trk_items WHERE board = ?").all(b.name) as { _lid: number; item_id: string; item_name: string; created_at: string | null }[];
    for (const it of items) {
      let loanId = it.item_name;
      if (idCol) {
        const v = db.prepare("SELECT value FROM trk_cells WHERE board=? AND item_id=? AND column_id=? AND known_to IS NULL").get(b.name, it.item_id, idCol.id) as { value: string | null } | undefined;
        if (v?.value) loanId = v.value;
      }
      loanIds.add(loanId);
      for (const c of coll) {
        const v = db.prepare("SELECT value FROM trk_cells WHERE board=? AND item_id=? AND column_id=? AND known_to IS NULL").get(b.name, it.item_id, c.id) as { value: string | null } | undefined;
        for (const code of splitCodes(v?.value)) collRows.push([it._lid, loanId, code, `tracker:${b.name}`, it.created_at, code]);
      }
    }
  }
  for (const t of tables.values()) {
    const loanCol = t.columns.find((c) => /^(loan_id|loan_ref|loan)$/.test(c.name))?.name;
    if (!loanCol || !t.propColumn || !/loan|note|debt/.test(t.recordType)) continue;
    for (const r of db.prepare(`SELECT MIN(_lid) AS lid, "${loanCol}" AS loan, "${t.propColumn}" AS prop, MIN(_known_at) AS k FROM "${t.table}" WHERE "${loanCol}" IS NOT NULL AND "${t.propColumn}" IS NOT NULL GROUP BY 2, 3`).all()) {
      loanIds.add(String(r.loan));
      collRows.push([r.lid, String(r.loan), String(r.prop), `accounting:${t.recordType}`, r.k, String(r.prop)]);
    }
  }
  for (const t of raw_tables_with_codes(tables)) {
    for (const r of db.prepare(`SELECT _lid AS lid, "${t.loanCol}" AS loan, "${t.codesCol}" AS codes, _known_at AS k FROM "${t.table}" WHERE "${t.loanCol}" IS NOT NULL`).all()) {
      loanIds.add(String(r.loan));
      for (const code of splitCodes(String(r.codes ?? ""))) collRows.push([r.lid, String(r.loan), code, `accounting:${t.recordType}`, r.k, code]);
    }
  }
  if (collRows.length) batchInsert(db, "loan_collateral_raw", ["_lid", "loan_id", "property_code", "source", "_known_at", "_prop"], collRows);
  // accounting loan rows without a property column take their loan's collateral as scope
  for (const t of tables.values()) {
    const loanCol = t.columns.find((c) => /^(loan_id|loan_ref)$/.test(c.name))?.name;
    if (!loanCol || t.propColumn) continue;
    db.exec(`UPDATE "${t.table}" SET _prop = (SELECT group_concat(DISTINCT c.property_code) FROM loan_collateral_raw c WHERE c.loan_id = "${t.table}"."${loanCol}") WHERE _prop IS NULL`);
  }
  // tracker loan items take the collateral scope as their property scope
  db.exec(`UPDATE trk_items SET _prop = (SELECT group_concat(DISTINCT property_code) FROM loan_collateral_raw c WHERE c._lid = trk_items._lid) WHERE _prop IS NULL AND _lid IN (SELECT _lid FROM loan_collateral_raw)`);
  db.exec("COMMIT");

  const tenantIds = new Set<string>();
  for (const t of tables.values()) {
    if (!t.columns.some((c) => c.name === "tenant_id")) continue;
    for (const r of db.prepare(`SELECT DISTINCT tenant_id AS t FROM "${t.table}" WHERE tenant_id IS NOT NULL`).all()) tenantIds.add(String(r.t));
  }
  const collOf = new Map<string, string[]>();
  for (const r of db.prepare("SELECT DISTINCT loan_id, property_code FROM loan_collateral_raw").all() as { loan_id: string; property_code: string }[]) {
    if (!collOf.has(r.loan_id)) collOf.set(r.loan_id, []);
    collOf.get(r.loan_id)!.push(r.property_code);
  }
  timings.collateralMs = Math.round(performance.now() - t2);

  const t3 = performance.now();
  db.exec("BEGIN");
  const docRows: unknown[][] = [];
  const clauseRows: unknown[][] = [];
  let clauses = 0;
  for (const path of walk(join(root, "documents"))) {
    if (!path.endsWith(".md") || path.endsWith("INDEX.md")) continue;
    bytes += statSync(path).size;
    clauses += loadDocument(root, path, files, { props: propertyCodes, loans: loanIds, tenants: tenantIds }, docRows, clauseRows);
  }
  // loan documents are scoped to the loan's collateral
  for (const r of docRows) {
    const loan = r[12] as string | null;
    if (loan && collOf.has(loan)) {
      const props = new Set([...(r[17] ? String(r[17]).split(",") : []), ...collOf.get(loan)!]);
      r[17] = [...props].join(",");
    }
  }
  const propByDoc = new Map(docRows.map((r) => [r[1] as string, r[17]]));
  for (const c of clauseRows) c[7] = propByDoc.get(c[1] as string) ?? c[7];
  if (docRows.length) batchInsert(db, "doc_documents", ["_lid", "doc_id", "title", "doc_type", "version", "executed", "signed_date", "effective_date", "uploaded_at", "supersedes", "related", "property_code", "loan_id", "tenant_id", "file", "meta_json", "_known_at", "_prop", "_restricted", "body"], docRows);
  if (clauseRows.length) batchInsert(db, "doc_clauses", ["_lid", "doc_id", "ref", "heading", "text", "line", "_known_at", "_prop", "_restricted"], clauseRows);
  db.exec("CREATE INDEX ix_doc_clauses_doc ON doc_clauses(doc_id)");
  db.exec("COMMIT");
  timings.documentsMs = Math.round(performance.now() - t3);
  timings.rawTotalMs = Math.round(performance.now() - t0);

  return {
    root,
    asOf: String(manifest.as_of ?? manifest.today ?? "2026-11-30"),
    company: String(manifest.company ?? "Synthetic company"),
    files,
    tables,
    boards,
    propertyCodes,
    documents: docRows.length,
    clauses,
    timings,
    bytes,
  };
}

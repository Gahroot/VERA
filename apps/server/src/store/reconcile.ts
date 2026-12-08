/**
 * Generic two- or three-source reconciliation over governed views: each source names a view,
 * its key columns, the fields to compare (logical name → column), optional equality filters and
 * how to collapse several rows per key. Values are compared per key and field (numbers exactly
 * within a tolerance, dates by day, text case/space-insensitively); every mismatch lists every
 * source's value with evidence, the governing source by authority policy and a remediation item.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { toDec } from "./decimal.js";
import type { Access, Store } from "./index.js";
import { Reader, type Row } from "./reader.js";

export interface ReconcileSource {
  label?: string | undefined;
  view: string;
  key: string[];
  fields: Record<string, string>;
  where?: Record<string, string | number> | undefined;
  /** Several rows per key: first (default; flags disagreement), sum (numbers), latest (by order_by). */
  aggregate?: "first" | "sum" | "latest" | undefined;
  order_by?: string | undefined;
}

export interface ReconcileArgs {
  sources: ReconcileSource[];
  /** Source labels, most authoritative first. Default: documents > accounting > tracker > derived. */
  authority?: string[] | undefined;
  /** Absolute tolerance for numbers (default 0.005). */
  tolerance?: number | string | undefined;
  limit?: number | undefined;
}

export interface SourceValue {
  source: string;
  value: string | null;
  rows: number;
  evidenceIds: string[];
}
export interface Mismatch {
  key: string;
  field: string;
  kind: "value_mismatch" | "missing_in_source" | "ambiguous_in_source";
  values: SourceValue[];
  governing: string | null;
  governingValue: string | null;
  difference: string | null;
  remediation: string;
}
export interface ReconcileResult {
  asOf: string;
  sources: { label: string; view: string; system: string; keys: number; withheldCount: number }[];
  authority: string[];
  compared: { keys: number; fields: number; matched: number };
  mismatches: Mismatch[];
  truncated: boolean;
  evidence: EvidenceRef[];
  note?: string;
}

const SYSTEM_RANK = ["documents", "accounting", "tracker", "derived"];
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const numOf = (v: string | null): Decimal | null => (v === null ? null : /^\s*[-+($]?[\d,]+(\.\d+)?\)?\s*%?\s*$/.test(v) ? toDec(v.replace(/%\s*$/, "")) : null);
const dateOf = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const textOf = (v: string | null) => (v === null ? null : v.toLowerCase().replace(/\s+/g, " ").trim());
const normKey = (vals: unknown[]) => vals.map((v) => String(v ?? "").trim().toUpperCase()).join(" | ");

export function runReconcile(store: Store, access: Access, args: ReconcileArgs): ReconcileResult {
  const r = new Reader(store, access);
  if (!Array.isArray(args.sources) || args.sources.length < 2 || args.sources.length > 3) throw new Error("reconcile needs two or three sources.");
  const tol = toDec(args.tolerance ?? "0.005") ?? toDec("0.005")!;
  const limit = Math.max(1, Math.min(500, Math.floor(args.limit ?? 100)));
  const fieldNames = [...new Set(args.sources.flatMap((s) => Object.keys(s.fields ?? {})))];
  const read = args.sources.map((s, i) => {
    const label = s.label?.trim() || `${s.view}${args.sources.filter((x) => x.view === s.view).length > 1 ? `#${i + 1}` : ""}`;
    if (!r.has(s.view)) throw new Error(`View "${s.view}" is not available (see catalog).`);
    const cols = r.columns(s.view);
    const used = [...s.key, ...Object.values(s.fields ?? {}), ...Object.keys(s.where ?? {}), ...(s.order_by ? [s.order_by] : [])];
    for (const c of used) if (!IDENT.test(c) || !cols.has(c)) throw new Error(`Column "${c}" is not in view ${s.view} (see catalog).`);
    if (!s.key.length) throw new Error(`Source ${label} needs key columns.`);
    const where = Object.keys(s.where ?? {});
    const sql = `SELECT _lid, ${[...new Set([...s.key, ...Object.values(s.fields), ...(s.order_by ? [s.order_by] : [])])].map((c) => `"${c}"`).join(", ")} FROM "${s.view}"${where.length ? ` WHERE ${where.map((c) => `"${c}" = ?`).join(" AND ")}` : ""}${s.order_by ? ` ORDER BY "${s.order_by}" DESC` : ""}`;
    const params = where.map((c) => s.where![c]!);
    const rows = r.q(sql, ...params);
    const globalKeys = new Set(r.qAll(sql, ...params).map((x) => normKey(s.key.map((k) => x[k]))));
    const byKey = new Map<string, Row[]>();
    for (const x of rows) {
      const k = normKey(s.key.map((c) => x[c]));
      byKey.set(k, [...(byKey.get(k) ?? []), x]);
    }
    const system = store.views.get(s.view)?.system ?? "derived";
    return { s, label, system, byKey, withheld: [...globalKeys].filter((k) => !byKey.has(k)).length };
  });
  const authority = args.authority?.length ? args.authority : [...read].sort((a, b) => SYSTEM_RANK.indexOf(a.system) - SYSTEM_RANK.indexOf(b.system)).map((x) => x.label);

  const valueOf = (src: (typeof read)[number], rows: Row[] | undefined, field: string): { v: SourceValue; ambiguous: boolean } | null => {
    const col = src.s.fields[field];
    if (!col) return null;
    if (!rows?.length) return { v: { source: src.label, value: null, rows: 0, evidenceIds: [] }, ambiguous: false };
    const ev = r.cite(rows.map((x) => x._lid), 6);
    const agg = src.s.aggregate ?? "first";
    if (agg === "sum") {
      const nums = rows.map((x) => toDec(x[col]));
      const vals = nums.filter((n): n is Decimal => n !== null);
      return { v: { source: src.label, value: vals.length ? vals.reduce((a, b) => a.add(b)).toString() : null, rows: rows.length, evidenceIds: ev }, ambiguous: vals.length < nums.filter((_, i) => rows[i]![col] !== null).length };
    }
    const first = rows[0]![col];
    const distinct = new Set(rows.map((x) => textOf(x[col] === null ? null : String(x[col]))));
    return { v: { source: src.label, value: first === null || first === undefined ? null : String(first), rows: rows.length, evidenceIds: agg === "latest" ? ev.slice(0, 1) : ev }, ambiguous: agg === "first" && distinct.size > 1 };
  };
  const same = (a: string | null, b: string | null): boolean => {
    if (a === null || b === null) return a === b;
    const na = numOf(a);
    const nb = numOf(b);
    if (na && nb) return na.subtract(nb).abs().compare(tol) <= 0;
    const da = dateOf(a);
    const db = dateOf(b);
    if (da && db) return da === db;
    return textOf(a) === textOf(b);
  };

  const keys = [...new Set(read.flatMap((x) => [...x.byKey.keys()]))].sort();
  const mismatches: Mismatch[] = [];
  let matched = 0;
  let comparedFields = 0;
  for (const key of keys) {
    const present = read.filter((x) => x.byKey.has(key));
    if (present.length < read.length) {
      const missing = read.filter((x) => !x.byKey.has(key)).map((x) => x.label);
      const gov = authority.find((a) => present.some((p) => p.label === a)) ?? present[0]!.label;
      mismatches.push({ key, field: "(record)", kind: "missing_in_source", values: read.map((x) => ({ source: x.label, value: x.byKey.has(key) ? "present" : null, rows: x.byKey.get(key)?.length ?? 0, evidenceIds: r.cite((x.byKey.get(key) ?? []).map((y) => y._lid), 3) })), governing: gov, governingValue: "present", difference: null, remediation: `Record ${key} is missing in ${missing.join(", ")}: add it or confirm it should not exist (present in ${present.map((p) => p.label).join(", ")}).` });
    }
    for (const field of fieldNames) {
      const vals = read.map((x) => ({ src: x, got: valueOf(x, x.byKey.get(key), field) })).filter((x) => x.got && x.src.byKey.has(key));
      if (vals.length < 2) continue;
      comparedFields++;
      const ambiguous = vals.filter((x) => x.got!.ambiguous).map((x) => x.src.label);
      const allSame = vals.every((x) => same(x.got!.v.value, vals[0]!.got!.v.value));
      if (allSame && !ambiguous.length) {
        matched++;
        continue;
      }
      const govLabel = authority.find((a) => vals.some((x) => x.src.label === a && x.got!.v.value !== null)) ?? null;
      const gv = vals.find((x) => x.src.label === govLabel)?.got!.v.value ?? null;
      const gnum = numOf(gv);
      const others = vals.filter((x) => x.src.label !== govLabel && !same(x.got!.v.value, gv));
      const diff = gnum && others.length === 1 && numOf(others[0]!.got!.v.value) ? numOf(others[0]!.got!.v.value)!.subtract(gnum).toString() : null;
      mismatches.push({
        key,
        field,
        kind: allSame ? "ambiguous_in_source" : "value_mismatch",
        values: vals.map((x) => x.got!.v),
        governing: govLabel,
        governingValue: gv,
        difference: diff,
        remediation: allSame ? `${ambiguous.join(", ")} has several different ${field} values for ${key}: pick the record that governs.` : `Set ${field} for ${key} in ${others.map((o) => o.src.label).join(", ")} to ${gv ?? "the governing value"} (governing: ${govLabel ?? "none recorded"}), or document why it differs.`,
      });
    }
  }
  const shown = mismatches.slice(0, limit);
  const used = new Set(shown.flatMap((m) => m.values.flatMap((v) => v.evidenceIds)));
  return {
    asOf: access.asOf,
    sources: read.map((x) => ({ label: x.label, view: x.s.view, system: x.system, keys: x.byKey.size, withheldCount: x.withheld })),
    authority,
    compared: { keys: keys.length, fields: comparedFields, matched },
    mismatches: shown,
    truncated: mismatches.length > limit,
    evidence: r.evidence().filter((e) => used.has(e.id)),
    ...(keys.length ? {} : { note: "No rows in any source at this as_of and role." }),
  };
}

/**
 * History: what was known at date X vs Y. Tracker cells are replayed from the
 * activity log; governed views are re-read with as_of = X and as_of = Y and
 * diffed by key (previous value, current value, effective/recorded dates,
 * evidence); review snapshots are compared item by item.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { Access, Store } from "./index.js";

export interface HistoryArgs {
  mode: "field" | "diff" | "changes" | "snapshots";
  date_a: string;
  date_b: string;
  /** field: board name (e.g. loan_master) and item (id or name) and column (id or title). */
  board?: string | undefined;
  item?: string | undefined;
  column?: string | undefined;
  /** diff: governed view, equality filter, key columns. */
  view?: string | undefined;
  where?: Record<string, string | number> | undefined;
  key?: string[] | undefined;
  property?: string | undefined;
  /** snapshots: snapshot labels (group names or values of a period column), defaults date_a/date_b months. */
  limit?: number | undefined;
}

export interface Change {
  key: string;
  field: string;
  previous: string | null;
  current: string | null;
  effectiveDate: string | null;
  recordedDate: string | null;
  evidenceIds: string[];
  kind: "changed" | "added" | "removed";
}

export interface HistoryResult {
  mode: HistoryArgs["mode"];
  dateA: string;
  dateB: string;
  valueA?: string | null;
  valueB?: string | null;
  changes: Change[];
  truncated: boolean;
  withheldCount: number;
  evidence: EvidenceRef[];
  note?: string;
}

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function runHistory(store: Store, access: Access, args: HistoryArgs): HistoryResult {
  const a = args.date_a.slice(0, 10);
  const b = args.date_b.slice(0, 10);
  const evidence = new Map<string, EvidenceRef>();
  const cite = (lid: unknown): string[] => {
    const e = typeof lid === "number" || typeof lid === "bigint" ? store.evidence(Number(lid)) : null;
    if (!e) return [];
    evidence.set(e.id, e);
    return [e.id];
  };
  const at = (d: string) => store.authCtx({ ...access, asOf: d });
  const limit = Math.min(args.limit ?? 200, 2000);
  const done = (r: Omit<HistoryResult, "evidence" | "mode" | "dateA" | "dateB">): HistoryResult => ({ mode: args.mode, dateA: a, dateB: b, ...r, evidence: [...evidence.values()] });

  if (args.mode === "field") {
    const board = String(args.board ?? "");
    const item = store.withCtx(at(b), () => store.db.prepare("SELECT _lid, item_id, item_name, _prop, _restricted FROM trk_items WHERE board = ? AND (item_id = ? OR item_name = ?)").get(board, String(args.item), String(args.item))) as Row | undefined;
    if (!item) return done({ changes: [], truncated: false, withheldCount: 0, note: "item not found on board" });
    const ok = store.withCtx(at(b), () => (store.db.prepare("SELECT vera_ok(NULL, ?, ?) AS ok").get(s(item._prop), Number(item._restricted)) as Row).ok);
    if (!ok) return done({ changes: [], truncated: false, withheldCount: 1, note: "withheld for this role" });
    const cells = store.db.prepare("SELECT column_id, column_title, value, known_from, known_to, _lid FROM trk_cells WHERE board = ? AND item_id = ? AND (column_id = ? OR column_title = ?) ORDER BY known_from").all(board, String(item.item_id), String(args.column), String(args.column)) as Row[];
    const valueAt = (d: string) => cells.find((c) => (c.known_from === null || String(c.known_from) <= d) && (c.known_to === null || String(c.known_to) > d));
    const va = valueAt(a);
    const vb = valueAt(b);
    const log = store.db.prepare("SELECT _lid, column_title, old_value, new_value, changed_at, changed_by, _known_at FROM trk_activity WHERE board = ? AND item_id = ? AND (column_id = ? OR column_title = ?) AND _known_at > ? AND _known_at <= ? ORDER BY changed_at").all(board, String(item.item_id), String(args.column), String(args.column), a, b) as Row[];
    cite(item._lid);
    return done({
      valueA: s(va?.value),
      valueB: s(vb?.value),
      changes: log.map((l) => ({ key: String(item.item_name), field: String(l.column_title), previous: s(l.old_value), current: s(l.new_value), effectiveDate: null, recordedDate: s(l.changed_at), evidenceIds: cite(l._lid), kind: "changed" as const })),
      truncated: false,
      withheldCount: 0,
      ...(log.length || !cells.some((c) => c.known_from !== null) ? {} : { note: "no activity-log entries in the window" }),
    });
  }

  if (args.mode === "diff") {
    const v = store.visibleViews(access).find((x) => x.name === args.view);
    if (!v || v.source.startsWith("NOT")) return done({ changes: [], truncated: false, withheldCount: 0, note: `view ${args.view} not available` });
    const cols = new Set(v.columns.map((c) => c.name));
    const where = Object.entries(args.where ?? {}).filter(([k]) => cols.has(k));
    const key = (args.key ?? []).filter((k) => cols.has(k));
    const sql = `SELECT * FROM "${v.name}"${where.length ? ` WHERE ${where.map(([k]) => `"${k}" = ?`).join(" AND ")}` : ""} LIMIT 20000`;
    const params = where.map(([, x]) => x);
    const read = (d: string) => store.withCtx(at(d), () => store.db.prepare(sql).all(...params) as Row[]);
    const ra = read(a);
    const rb = read(b);
    const kOf = (r: Row) => (key.length ? key.map((k) => String(r[k])).join("|") : String(r._lid));
    const ma = new Map(ra.map((r) => [kOf(r), r]));
    const mb = new Map(rb.map((r) => [kOf(r), r]));
    const eff = v.columns.find((c) => /effective|valid_from|from_date/.test(c.name))?.name;
    const changes: Change[] = [];
    for (const [k, rB] of mb) {
      const rA = ma.get(k);
      if (!rA) {
        changes.push({ key: k, field: "*", previous: null, current: "row present", effectiveDate: eff ? s(rB[eff]) : null, recordedDate: s(rB.known_at), evidenceIds: cite(rB._lid), kind: "added" });
        continue;
      }
      for (const c of Object.keys(rB)) {
        if (c === "_lid" || c === "_rn" || c === "known_at") continue;
        if (s(rA[c]) !== s(rB[c])) changes.push({ key: k, field: c, previous: s(rA[c]), current: s(rB[c]), effectiveDate: eff ? s(rB[eff]) : null, recordedDate: s(rB.known_at), evidenceIds: [...cite(rA._lid), ...cite(rB._lid)], kind: "changed" });
      }
    }
    for (const [k, rA] of ma) if (!mb.has(k)) changes.push({ key: k, field: "*", previous: "row present", current: null, effectiveDate: null, recordedDate: null, evidenceIds: cite(rA._lid), kind: "removed" });
    return done({ changes: changes.slice(0, limit), truncated: changes.length > limit, withheldCount: 0, ...(key.length ? {} : { note: "no key given: rows matched by lineage id" }) });
  }

  if (args.mode === "changes") {
    const prop = args.property ?? null;
    const changes: Change[] = [];
    const log = store.withCtx(at(b), () => store.db.prepare("SELECT a._lid, a.board, a.item_id, i.item_name, a.column_title, a.old_value, a.new_value, a.changed_at FROM activity_log a LEFT JOIN trk_items i ON i.board = a.board AND i.item_id = a.item_id WHERE a.known_at > ? AND (? IS NULL OR i._prop LIKE '%' || ? || '%') ORDER BY a.changed_at").all(a, prop, prop) as Row[]);
    for (const l of log) changes.push({ key: `${l.board}:${l.item_name ?? l.item_id}`, field: String(l.column_title), previous: s(l.old_value), current: s(l.new_value), effectiveDate: null, recordedDate: s(l.changed_at), evidenceIds: cite(l._lid), kind: "changed" });
    const docs = store.withCtx(at(b), () => store.db.prepare("SELECT _lid, doc_id, title, doc_type, executed, effective_date, uploaded_at, supersedes FROM documents WHERE (known_at > ? OR effective_date > ?) AND (? IS NULL OR property_code LIKE '%' || ? || '%') ORDER BY uploaded_at").all(a, a, prop, prop) as Row[]);
    for (const d of docs) changes.push({ key: `document:${d.doc_id}`, field: String(d.doc_type), previous: s(d.supersedes), current: `${d.title}${Number(d.executed) ? "" : " (unexecuted)"}`, effectiveDate: s(d.effective_date), recordedDate: s(d.uploaded_at), evidenceIds: cite(d._lid), kind: "added" });
    for (const hv of [...store.views.values()].filter((x) => x.kind === "history" && (access.executive || !x.execOnly))) {
      const rows = store.withCtx(at(b), () => store.db.prepare(`SELECT * FROM "${hv.name}" WHERE known_at > ?`).all(a) as Row[]);
      const eff = hv.columns.find((c) => /effective/.test(c.name))?.name;
      for (const r of rows) changes.push({ key: `${hv.name}:${r.loan_id ?? r.child_id ?? r._lid}`, field: "version", previous: null, current: "new version recorded", effectiveDate: eff ? s(r[eff]) : null, recordedDate: s(r.known_at), evidenceIds: cite(r._lid), kind: "added" });
    }
    const all = store.withCtx(store.resolveCtx({ ...access, asOf: b }), () => Number((store.db.prepare("SELECT count(*) AS n FROM activity_log WHERE known_at > ?").get(a) as Row).n));
    const mine = store.withCtx(at(b), () => Number((store.db.prepare("SELECT count(*) AS n FROM activity_log WHERE known_at > ?").get(a) as Row).n));
    return done({ changes: changes.slice(0, limit), truncated: changes.length > limit, withheldCount: Math.max(0, all - mine) });
  }

  const changes: Change[] = [];
  // snapshots: review packages (review_snapshots), period A vs period B, keyed by section/item/field
  // (top risks keyed by property so a re-ranking shows as a rank change, not a different risk)
  let packages = 0;
  const pv = store.views.get("review_snapshots");
  if (pv && !pv.source.startsWith("NOT")) {
    // dates may be package periods ("2026-10"): read packages as known at the full date, else at the access as_of
    const knownAt = b.length >= 10 ? b : access.asOf;
    const rows = store.withCtx(at(knownAt), () => store.db.prepare("SELECT _lid, package, period, prepared_date, section, item_key, property_code, field, value FROM review_snapshots WHERE period IN (?, ?)").all(a.slice(0, 7), b.slice(0, 7)) as Row[]);
    const keyOf = (r: Row) => (r.section === "top_risk" ? `top_risk|${r.property_code}|${r.field}` : `${r.section}|${r.item_key}|${r.field}`);
    const side = (p: string) => new Map(rows.filter((r) => r.period === p).map((r) => [keyOf(r), r]));
    const A = side(a.slice(0, 7));
    const B = side(b.slice(0, 7));
    packages = (A.size ? 1 : 0) + (B.size ? 1 : 0);
    const rankOf = (m: Map<string, Row>, r: Row) => [...m.values()].find((x) => x.section === "top_risk" && x.property_code === r.property_code)?.item_key ?? null;
    for (const [k, rb] of B) {
      const ra = A.get(k);
      const [section, item, field] = k.split("|");
      if (s(ra?.value) === s(rb.value)) continue;
      if (section === "top_risk" && field === "property_code") continue;
      changes.push({ key: `review:${section}:${item}`, field: section === "top_risk" && !ra ? `${field} (new top risk at ${rankOf(B, rb)})` : field!, previous: ra ? s(ra.value) : null, current: s(rb.value), effectiveDate: s(rb.period), recordedDate: s(rb.prepared_date), evidenceIds: [...(ra ? cite(ra._lid) : []), ...cite(rb._lid)], kind: ra ? "changed" : "added" });
    }
    for (const [k, ra] of A) {
      if (B.has(k)) continue;
      const [section, item, field] = k.split("|");
      if (section === "top_risk" && field !== "issue") continue;
      changes.push({ key: `review:${section}:${item}`, field: section === "top_risk" ? `dropped from top risks (was ${rankOf(A, ra)})` : field!, previous: s(ra.value), current: null, effectiveDate: s(ra.period), recordedDate: null, evidenceIds: cite(ra._lid), kind: "removed" });
    }
    for (const [k, rb] of B) {
      const [section, item, field] = k.split("|");
      if (section !== "top_risk" || field !== "issue" || !A.has(k)) continue;
      const ra = A.get(k)!;
      const rka = rankOf(A, ra);
      const rkb = rankOf(B, rb);
      if (rka !== rkb) changes.push({ key: `review:top_risk:${item}`, field: "rank", previous: s(rka), current: s(rkb), effectiveDate: s(rb.period), recordedDate: s(rb.prepared_date), evidenceIds: [...cite(ra._lid), ...cite(rb._lid)], kind: "changed" });
    }
    const order = (c: Change) => ["review:kpi", "review:top_risk", "review:note", "review:property"].findIndex((p) => c.key.startsWith(p));
    changes.sort((x, y) => order(x) - order(y));
    if (packages < 2) return done({ changes, truncated: false, withheldCount: 0, note: `review package missing for ${!A.size ? a.slice(0, 7) : b.slice(0, 7)} (or not prepared yet at ${b})` });
  }
  // review boards, items keyed by name, compared between two snapshot labels
  const boards = [...store.raw.boards.values()].filter((x) => /review|snapshot/.test(x.name) && !packages);
  for (const bd of boards) {
    const rows = store.withCtx(at(b), () => store.db.prepare("SELECT item_name, column_title, value, item_group, _lid FROM tracker_items WHERE board = ?").all(bd.name) as Row[]);
    const labelOf = (r: Row, all: Row[]) => {
      const p = all.find((x) => x._lid === r._lid && /period|snapshot|month|as of|review/i.test(String(x.column_title)));
      return String(p?.value ?? r.item_group ?? "");
    };
    const la = a.slice(0, 7);
    const lb = b.slice(0, 7);
    const side = (lab: string) => {
      const m = new Map<string, Row[]>();
      for (const r of rows) if (labelOf(r, rows).includes(lab)) m.set(`${r.item_name}|${r.column_title}`, [...(m.get(`${r.item_name}|${r.column_title}`) ?? []), r]);
      return m;
    };
    const A = side(la);
    const B = side(lb);
    for (const [k, rb] of B) {
      const ra = A.get(k);
      const [item, col] = k.split("|");
      if (/period|snapshot|month/i.test(col!)) continue;
      const vb = s(rb[0]!.value);
      const va = ra ? s(ra[0]!.value) : null;
      if (va !== vb) changes.push({ key: `${bd.name}:${item}`, field: col!, previous: va, current: vb, effectiveDate: null, recordedDate: null, evidenceIds: [...(ra ? cite(ra[0]!._lid) : []), ...cite(rb[0]!._lid)], kind: ra ? "changed" : "added" });
    }
    for (const [k, ra] of A) if (!B.has(k) && !/period|snapshot|month/i.test(k.split("|")[1]!)) changes.push({ key: `${bd.name}:${k.split("|")[0]}`, field: k.split("|")[1]!, previous: s(ra[0]!.value), current: null, effectiveDate: null, recordedDate: null, evidenceIds: cite(ra[0]!._lid), kind: "removed" });
  }
  return done({ changes: changes.slice(0, limit), truncated: changes.length > limit, withheldCount: 0, ...(boards.length || packages ? {} : { note: "no review snapshots in this dataset" }) });
}

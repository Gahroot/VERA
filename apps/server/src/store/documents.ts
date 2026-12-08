/**
 * Document search and clause lookup over the governed `documents` and `clauses` views. Every hit
 * carries its executed status, signed/effective date (legal effect) and uploaded date (when it was
 * known), so the agent can separate what binds from drafts and what was known when.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { Access, Store } from "./index.js";
import { Reader, type Row, str } from "./reader.js";

export interface DocumentsArgs {
  mode: "search" | "clause" | "versions";
  /** search: words (all must appear) or a "quoted phrase". */
  query?: string | undefined;
  doc_id?: string | undefined;
  ref?: string | undefined;
  doc_type?: string | undefined;
  property?: string | undefined;
  loan_id?: string | undefined;
  tenant_id?: string | undefined;
  /** Any linked id (lease id, loan, tenant, property) in the document's related list. */
  related?: string | undefined;
  executed_only?: boolean | undefined;
  limit?: number | undefined;
}

export interface DocMeta {
  doc_id: string;
  title: string | null;
  doc_type: string | null;
  executed: boolean;
  signed_date: string | null;
  effective_date: string | null;
  uploaded_at: string | null;
  supersedes: string | null;
  superseded_by: string | null;
  related: string | null;
  status: string;
  flags: string[];
  evidenceIds: string[];
}

export interface ClauseHit extends DocMeta {
  ref: string;
  heading: string | null;
  text: string;
  clauseEvidenceId: string | null;
}

export interface DocumentsResult {
  mode: DocumentsArgs["mode"];
  asOf: string;
  documents: DocMeta[];
  clauses: ClauseHit[];
  count: number;
  truncated: boolean;
  withheldCount: number;
  evidence: EvidenceRef[];
  note?: string;
}

const DOC_COLS = "d._lid AS d_lid, d.doc_id, d.title, d.doc_type, d.executed, d.signed_date, d.effective_date, d.uploaded_at, d.supersedes, d.related, d.property_code, d.loan_id, d.tenant_id";

function filters(args: DocumentsArgs): { where: string[]; params: string[] } {
  const where: string[] = [];
  const params: string[] = [];
  const like = (col: string, v: string) => {
    where.push(`(',' || replace(COALESCE(${col}, ''), ' ', '') || ',') LIKE ?`);
    params.push(`%,${v.replace(/\s+/g, "")},%`);
  };
  if (args.doc_id) (where.push("d.doc_id = ?"), params.push(args.doc_id));
  if (args.doc_type) (where.push("lower(d.doc_type) LIKE ?"), params.push(`%${args.doc_type.toLowerCase()}%`));
  if (args.property) like("d.related", args.property);
  if (args.loan_id) like("d.related", args.loan_id);
  if (args.tenant_id) like("d.related", args.tenant_id);
  if (args.related) like("d.related", args.related);
  if (args.executed_only) where.push("d.executed = 1");
  return { where, params };
}

function terms(query: string): string[] {
  const phrases = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1]!.toLowerCase());
  const rest = query.replace(/"[^"]+"/g, " ").toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  return [...phrases, ...rest];
}

function snippet(text: string, words: string[]): string {
  const t = text.toLowerCase();
  const at = Math.max(0, ...words.map((w) => t.indexOf(w)).filter((i) => i >= 0).slice(0, 1));
  const start = Math.max(0, at - 120);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 420)}${start + 420 < text.length ? "…" : ""}`;
}

export function runDocuments(store: Store, access: Access, args: DocumentsArgs): DocumentsResult {
  const r = new Reader(store, access);
  const limit = Math.max(1, Math.min(100, Math.floor(args.limit ?? 25)));
  const { where, params } = filters(args);
  const supersededBy = new Map<string, string>();
  for (const x of r.q("SELECT doc_id, supersedes FROM documents WHERE supersedes IS NOT NULL AND supersedes != ''")) for (const s of String(x.supersedes).split(/[,\s]+/).filter(Boolean)) supersededBy.set(s, String(x.doc_id));

  const meta = (d: Row): DocMeta => {
    const executed = Number(d.executed) === 1;
    const flags: string[] = [];
    if (!executed) flags.push("not_executed: draft/unsigned, not binding");
    const eff = str(d.effective_date) ?? str(d.signed_date);
    const up = str(d.uploaded_at);
    if (eff && up && up.slice(0, 10) > eff.slice(0, 10)) flags.push(`recorded_after_effective: effective ${eff.slice(0, 10)}, uploaded ${up.slice(0, 10)}`);
    if (eff && eff.slice(0, 10) > access.asOf) flags.push(`not_yet_effective_at_as_of:${eff.slice(0, 10)}`);
    const by = supersededBy.get(String(d.doc_id));
    if (by) flags.push(`superseded_by:${by}`);
    return {
      doc_id: String(d.doc_id),
      title: str(d.title),
      doc_type: str(d.doc_type),
      executed,
      signed_date: str(d.signed_date),
      effective_date: str(d.effective_date),
      uploaded_at: str(d.uploaded_at),
      supersedes: str(d.supersedes),
      superseded_by: by ?? null,
      related: str(d.related),
      status: !executed ? "unexecuted" : by ? "superseded" : "executed",
      flags,
      evidenceIds: r.cite([d.d_lid]),
    };
  };

  if (args.mode === "versions") {
    const sql = `SELECT ${DOC_COLS} FROM documents d${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(d.effective_date, d.signed_date, d.uploaded_at), d.doc_id`;
    const rows = r.q(sql, ...params);
    const all = r.qAll(sql, ...params).length;
    const docs = rows.slice(0, limit).map(meta);
    return { mode: args.mode, asOf: access.asOf, documents: docs, clauses: [], count: rows.length, truncated: rows.length > limit, withheldCount: Math.max(0, all - rows.length), evidence: r.evidence(), ...(rows.length ? {} : { note: "No document matches at this as_of (missing is not absence of an agreement)." }) };
  }

  const cw = [...where];
  const cp: string[] = [...params];
  let words: string[] = [];
  if (args.mode === "clause") {
    if (!args.doc_id) throw new Error("documents mode=clause needs doc_id (and ref, e.g. §2.1; omit ref for every clause).");
    if (args.ref) (cw.push("c.ref = ?"), cp.push(args.ref.startsWith("§") ? args.ref : `§${args.ref}`));
  } else {
    words = terms(args.query ?? "");
    if (!words.length) throw new Error("documents mode=search needs a query.");
    for (const w of words) (cw.push("instr(lower(c.text), ?) > 0"), cp.push(w));
  }
  const sql = `SELECT ${DOC_COLS}, c._lid AS c_lid, c.ref, c.heading, c.text, c.line FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE ${cw.length ? cw.join(" AND ") : "1"} ORDER BY d.executed DESC, COALESCE(d.effective_date, d.uploaded_at) DESC, d.doc_id, c.line`;
  const rows = r.q(sql, ...cp);
  const all = r.qAll(sql, ...cp).length;
  const metas = new Map<string, DocMeta>();
  const clauses: ClauseHit[] = rows.slice(0, args.mode === "clause" ? Math.max(limit, 60) : limit).map((row) => {
    const m = metas.get(String(row.doc_id)) ?? meta(row);
    metas.set(m.doc_id, m);
    const cev = r.cite([row.c_lid])[0] ?? null;
    return { ...m, ref: String(row.ref), heading: str(row.heading), text: args.mode === "clause" ? String(row.text ?? "") : snippet(String(row.text ?? ""), words), clauseEvidenceId: cev };
  });
  const shown = args.mode === "clause" ? Math.max(limit, 60) : limit;
  return {
    mode: args.mode,
    asOf: access.asOf,
    documents: [...metas.values()],
    clauses,
    count: rows.length,
    truncated: rows.length > shown,
    withheldCount: Math.max(0, all - rows.length),
    evidence: r.evidence(),
    ...(rows.length ? {} : { note: args.mode === "clause" ? "Clause not found at this as_of." : "No clause matches; try fewer or other words. No match is not proof the term is absent from unloaded documents." }),
  };
}

/** Documents linked to any of these ids (for other tools). */
export function docsLinked(r: Reader, ids: string[]): Row[] {
  if (!ids.length) return [];
  return r.q(`SELECT ${DOC_COLS} FROM documents d WHERE ${ids.map(() => "(',' || replace(COALESCE(d.related, ''), ' ', '') || ',') LIKE ?").join(" OR ")}`, ...ids.map((i) => `%,${i},%`));
}

/**
 * Resolving what the executive named ("the Dallas property", "Corvane",
 * "the Harborline loan") to record ids. Matching here only finds candidates;
 * every later join uses ids, never names. Ambiguity is reported, not guessed.
 */
import { type Dataset, rowsOf } from "./dataset.js";

export type EntityKind = "property" | "tenant" | "loan" | "lender";
export interface EntityHit {
  kind: EntityKind;
  id: string;
  label: string;
  score: number;
  detail: string;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\b(the|our|property|building|center|centre|inc|llc|lp|l p|co|company|tenant|loan|group)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function score(query: string, fields: string[]): number {
  const q = norm(query);
  if (!q) return 0;
  let best = 0;
  for (const f of fields) {
    const v = norm(f);
    if (!v) continue;
    if (v === q) best = Math.max(best, 1);
    else if (v.includes(q) || q.includes(v)) best = Math.max(best, 0.85);
    else {
      const qt = q.split(" ");
      const vt = new Set(v.split(" "));
      const hit = qt.filter((t) => t.length > 1 && vt.has(t)).length;
      if (hit) best = Math.max(best, 0.5 + 0.3 * (hit / qt.length));
    }
  }
  return best;
}

export function allEntities(ds: Dataset): Omit<EntityHit, "score">[] {
  const out: Omit<EntityHit, "score">[] = [];
  for (const p of rowsOf(ds, "properties")) out.push({ kind: "property", id: String(p.code), label: String(p.name), detail: `${p.type} · ${p.city}, ${p.state}` });
  for (const t of rowsOf(ds, "tenants")) out.push({ kind: "tenant", id: String(t.tenant_id), label: String(t.legal_name), detail: String(t.dba ?? "") });
  const loans = ds.boards.get("loan_master");
  const lenders = new Set<string>();
  for (const it of loans?.items ?? []) {
    out.push({ kind: "loan", id: it.name, label: `${it.name} (${it.values.Lender ?? ""})`, detail: `collateral ${it.values.Collateral ?? ""}` });
    if (it.values.Lender) lenders.add(it.values.Lender);
  }
  for (const l of lenders) out.push({ kind: "lender", id: l, label: l, detail: "lender" });
  return out;
}

/** Candidates for a name, best first. Searches ids, names, DBAs, cities and property types. */
export function resolveEntities(ds: Dataset, query: string, kinds?: EntityKind[]): EntityHit[] {
  const props = new Map(rowsOf(ds, "properties").map((p) => [String(p.code), p]));
  const tenants = new Map(rowsOf(ds, "tenants").map((t) => [String(t.tenant_id), t]));
  const hits: EntityHit[] = [];
  for (const e of allEntities(ds)) {
    if (kinds && !kinds.includes(e.kind)) continue;
    const fields = [e.id, e.label];
    if (e.kind === "property") {
      const p = props.get(e.id)!;
      fields.push(String(p.city), `${p.city} ${p.type}`, String(p.type));
    }
    if (e.kind === "tenant") fields.push(String(tenants.get(e.id)?.dba ?? ""));
    const s = score(query, fields);
    if (s >= 0.5) hits.push({ ...e, score: s });
  }
  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

export type Resolution<T extends EntityKind = EntityKind> =
  | { state: "resolved"; hit: EntityHit & { kind: T } }
  | { state: "ambiguous"; candidates: EntityHit[] }
  | { state: "not_found"; query: string };

/** One entity of a kind, or an honest ambiguous / not_found. */
export function resolveOne<T extends EntityKind>(ds: Dataset, query: string, kind: T): Resolution<T> {
  const hits = resolveEntities(ds, query, [kind]);
  if (!hits.length) return { state: "not_found", query };
  const top = hits.filter((h) => h.score === hits[0]!.score);
  if (top.length > 1) return { state: "ambiguous", candidates: top };
  return { state: "resolved", hit: hits[0] as EntityHit & { kind: T } };
}

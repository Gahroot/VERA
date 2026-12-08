/**
 * Shared parts of the v2 voice tools: thin wrappers over the canonical store (store/) that return the
 * same InvestigationResult shapes and visuals as the v1 engine tools, so the web renders them
 * unchanged. Every figure comes from a store metric or governed view; evidence ids are the store's
 * lineage evidence.
 */
import type { CalcTrace, Claim, ClaimKind, EvidenceRef, InvestigationResult, Issue, IssueKind, Visual } from "@vera/investigation";
import { getStore, type Store } from "../../store/index.js";
import type { Access } from "../../store/index.js";
import { runSql } from "../../store/sql.js";
import { sqlStr } from "../../store/views.js";
import type { ToolContext } from "../registry.js";

export type Row = Record<string, unknown>;
export { sqlStr };

export class V2Builder {
  readonly store: Store;
  readonly access: Access;
  private claims: Claim[] = [];
  private calcs: CalcTrace[] = [];
  private issues: Issue[] = [];
  private visuals: Visual[] = [];
  private ev = new Map<string, EvidenceRef>();
  private n = 0;
  private started = performance.now();

  constructor(
    readonly tool: string,
    readonly ctx: ToolContext,
    store: Store = getStore(),
  ) {
    this.store = store;
    this.access = store.access();
  }

  get asOf(): string {
    return this.access.asOf;
  }

  private id(prefix: string): string {
    return `${prefix}${++this.n}`;
  }

  /** Keep evidence refs (from a metric, sql or other store result) for the result's evidence list. */
  evidence(refs: readonly EvidenceRef[]): void {
    for (const r of refs) if (!this.ev.has(r.id)) this.ev.set(r.id, r);
  }

  claim(kind: ClaimKind, text: string, opts: { value?: string; unit?: Claim["unit"]; evidenceIds?: string[]; calcId?: string } = {}): string {
    const id = this.id("c");
    this.claims.push({ id, kind, text, evidenceIds: opts.evidenceIds ?? [], ...(opts.value !== undefined ? { value: opts.value } : {}), ...(opts.unit ? { unit: opts.unit } : {}), ...(opts.calcId ? { calcId: opts.calcId } : {}) });
    return id;
  }

  calc(trace: Omit<CalcTrace, "id">): string {
    const id = this.id("k");
    this.calcs.push({ id, ...trace });
    return id;
  }

  computed(text: string, trace: Omit<CalcTrace, "id">, kind: ClaimKind = "computed"): string {
    const calcId = this.calc(trace);
    const evidenceIds = [...new Set(trace.inputs.flatMap((i) => i.evidenceIds))];
    return this.claim(kind, text, { value: trace.result, ...(trace.unit ? { unit: trace.unit } : {}), evidenceIds, calcId });
  }

  issue(kind: IssueKind, severity: Issue["severity"], text: string, evidenceIds: string[] = [], claimIds?: string[]): string {
    const id = this.id("i");
    this.issues.push({ id, kind, severity, text, evidenceIds, ...(claimIds ? { claimIds } : {}) });
    return id;
  }

  visual(v: Visual): void {
    this.visuals.push(v);
  }

  vid(): string {
    return this.id("v");
  }

  /** Rows of a governed view query at the dataset as-of, with each row's evidence ids. */
  sql(sql: string, limit = 2000): { rows: Row[]; ev: string[][] } {
    const r = runSql(this.store, { sql, limit, evidence: true });
    this.evidence(r.evidence);
    return { rows: r.rows, ev: r.rowEvidence };
  }

  finish(r: { question: string; entities: { id: string; label: string; kind: string }[]; period: string; headline: string; spoken: string; followUps: string[]; coverage?: InvestigationResult["coverage"] | undefined }): InvestigationResult {
    const known = this.ev;
    // drop evidence ids nobody can open (keeps every cited id resolvable)
    const ok = (ids: string[]) => ids.filter((id) => known.has(id));
    return {
      investigationId: this.ctx.investigationId,
      tool: this.tool,
      interpreted: { question: r.question, entities: r.entities, period: r.period, asOf: this.asOf },
      headline: r.headline,
      spoken: r.spoken,
      claims: this.claims.map((c) => ({ ...c, evidenceIds: ok(c.evidenceIds) })),
      calcs: this.calcs.map((k) => ({ ...k, inputs: k.inputs.map((i) => ({ ...i, evidenceIds: ok(i.evidenceIds) })) })),
      evidence: [...known.values()],
      issues: this.issues.map((i) => ({ ...i, evidenceIds: ok(i.evidenceIds) })),
      visuals: this.visuals,
      followUps: r.followUps,
      coverage: r.coverage ?? (this.issues.some((i) => i.kind === "missing" || i.kind === "partial") ? { state: "partial", note: "Some inputs were missing; see the issues." } : { state: "complete", note: "Read from the canonical store at the dataset as-of." }),
      elapsedMs: Math.round(performance.now() - this.started),
    };
  }
}

export const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
export const strArg = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export interface PropertyHit {
  code: string;
  name: string;
  city: string;
  type: string;
  ev: string[];
}

/** Properties from the governed view (one row per property at as-of). */
export function properties(b: V2Builder): PropertyHit[] {
  const { rows, ev } = b.sql("SELECT property_code, name, city, state, property_type FROM properties ORDER BY property_code");
  const seen = new Set<string>();
  const out: PropertyHit[] = [];
  rows.forEach((r, i) => {
    const code = s(r.property_code);
    if (!code || seen.has(code)) return;
    seen.add(code);
    out.push({ code, name: s(r.name), city: s(r.city), type: s(r.property_type), ev: ev[i] ?? [] });
  });
  return out;
}

const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Resolve what the executive said (code, name, city) to properties: exact code, then name, then city. */
export function matchProperties(all: PropertyHit[], query: string): PropertyHit[] {
  const q = norm(query);
  if (!q) return [];
  const code = all.filter((p) => norm(p.code) === q);
  if (code.length) return code;
  const name = all.filter((p) => norm(p.name) === q);
  if (name.length) return name;
  const words = q.split(" ").filter((w) => w.length > 2);
  const partial = all.filter((p) => {
    const hay = norm(`${p.name} ${p.code}`);
    return words.length > 0 && words.every((w) => hay.includes(w));
  });
  if (partial.length) return partial;
  return all.filter((p) => norm(p.city) === q);
}

export type PropertyPick = { state: "all" } | { state: "one"; p: PropertyHit } | { state: "many"; ps: PropertyHit[] } | { state: "not_found"; query: string };

export function pickProperty(b: V2Builder, query: string): PropertyPick {
  if (!query) return { state: "all" };
  const hits = matchProperties(properties(b), query);
  if (!hits.length) return { state: "not_found", query };
  return hits.length === 1 ? { state: "one", p: hits[0]! } : { state: "many", ps: hits };
}

/** The bounded answer when a property can't be pinned to one (same shape as v1's). */
export function propertyNotPinned(b: V2Builder, question: string, pick: Extract<PropertyPick, { state: "many" | "not_found" }>, what = "property"): InvestigationResult {
  const cands = pick.state === "many" ? pick.ps : [];
  const c = b.claim("fact", pick.state === "many" ? `${cands.length} ${what} records match` : `No ${what} matches “${pick.query}”`, { value: String(cands.length), unit: "count", evidenceIds: cands.flatMap((p) => p.ev) });
  b.visual({ type: "kpis", id: b.vid(), title: "Matching records", tiles: [{ label: "Candidates", value: String(cands.length), unit: "count", tone: "watch", claimId: c }] });
  b.visual({ type: "table", id: b.vid(), title: "Which property did you mean?", columns: [{ key: "code", label: "Code" }, { key: "name", label: "Property" }, { key: "city", label: "City" }], rows: (cands.length ? cands : properties(b).slice(0, 25)).map((p) => ({ code: p.code, name: p.name, city: p.city })) });
  b.issue(pick.state === "many" ? "ambiguous" : "missing", "watch", pick.state === "many" ? `Several ${what}s match; name one.` : `Nothing in the property list matches “${pick.query}”.`);
  return b.finish({
    question,
    entities: cands.map((p) => ({ id: p.code, label: p.name, kind: "property" })),
    period: b.asOf,
    headline: pick.state === "many" ? `${cands.length} properties match; which one?` : `No property matches “${pick.query}”`,
    spoken: pick.state === "many" ? `Several properties match: ${cands.slice(0, 4).map((p) => p.name).join(", ")}. Which one?` : `I couldn't find a property called ${pick.query}.`,
    coverage: { state: "unavailable", note: "The property could not be resolved to one record." },
    followUps: cands.slice(0, 3).map((p) => p.name),
  });
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
export const inSql = (xs: string[]) => `(${xs.map(sqlStr).join(",")})`;

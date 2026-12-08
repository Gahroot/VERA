/**
 * Shared helpers for the operations tools: argument parsing, property
 * resolution, dates and money wording. Nothing here knows the story; every
 * value comes from the records passed in.
 */
import type { Decimal } from "@vera/metric-engine";
import type { InvestigationResult, Tone } from "@vera/investigation";
import type { Dataset, Doc } from "../../engine/dataset.js";
import { rowsOf } from "../../engine/dataset.js";
import { resolveOne } from "../../engine/entities.js";
import type { ResultBuilder } from "../../engine/result.js";
import { D, usd } from "../../engine/money.js";

export const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
export const num = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** "$1,234,567.89" from an exact decimal (sign kept). */
export function fmtUsd(v: Decimal | string): string {
  const s = usd(D(v as string));
  const neg = s.startsWith("-");
  const [i, f] = (neg ? s.slice(1) : s).split(".");
  return `${neg ? "-" : ""}$${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
}
export const fmtInt = (v: Decimal | string | number): string => String(v).replace(/\.0+$/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export const isNeg = (d: Decimal) => d.compare("0") < 0;
export const isPos = (d: Decimal) => d.compare("0") > 0;
export const maxD = (a: Decimal, b: Decimal) => (a.compare(b) >= 0 ? a : b);

export const propertyName = (ds: Dataset, code: string): string => String(rowsOf(ds, "properties").find((p) => p.code === code)?.name ?? code);
export const tenantName = (ds: Dataset, id: string): string => {
  const t = rowsOf(ds, "tenants").find((r) => r.tenant_id === id);
  return t ? String(t.legal_name) : `unnamed tenant (${id})`;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (ym: string): string => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
export const dateLabel = (d: string): string => `${Number(d.slice(8, 10))} ${monthLabel(d.slice(0, 7))}`;
export const monthEnd = (ym: string): string => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};
export const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const monthsBetweenInclusive = (from: string, to: string): string[] => {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
};

export type PropertyPick = { state: "all" } | { state: "one"; code: string; label: string } | { state: "unresolved"; query: string; candidates: { id: string; label: string }[] };

export function pickProperty(ds: Dataset, query: string | undefined): PropertyPick {
  if (!query) return { state: "all" };
  const r = resolveOne(ds, query, "property");
  if (r.state === "resolved") return { state: "one", code: r.hit.id, label: r.hit.label };
  if (r.state === "ambiguous") return { state: "unresolved", query, candidates: r.candidates.map((c) => ({ id: c.id, label: `${c.label} · ${c.detail}` })) };
  return { state: "unresolved", query, candidates: rowsOf(ds, "properties").map((p) => ({ id: String(p.code), label: `${p.name} · ${p.city}, ${p.state}` })) };
}

/** An honest "which property?" answer: nothing computed, the choices shown. */
export function unresolvedProperty(b: ResultBuilder, question: string, pick: Extract<PropertyPick, { state: "unresolved" }>): InvestigationResult {
  const ambiguous = pick.candidates.length < rowsOf(b.ds, "properties").length;
  const n = b.claim("fact", `${pick.candidates.length} properties could match “${pick.query}”.`, { value: String(pick.candidates.length), unit: "count" });
  b.issue(ambiguous ? "ambiguous" : "missing", "material", ambiguous ? `“${pick.query}” matches several properties; VERA will not pick one.` : `No property matches “${pick.query}”.`, [], [n]);
  b.visual({ type: "kpis", id: b.vid(), title: "Property not resolved", tiles: [{ label: "Candidates", value: String(pick.candidates.length), unit: "count", tone: "watch", claimId: n }] });
  b.visual({ type: "table", id: b.vid(), title: "Which property did you mean?", columns: [{ key: "code", label: "Code" }, { key: "name", label: "Property" }], rows: pick.candidates.map((c) => ({ code: c.id, name: c.label })) });
  b.visual({ type: "explainer", id: b.vid(), title: "Why VERA is asking", steps: [{ label: `Looked up “${pick.query}” in the property register`, op: "start" }, { label: ambiguous ? "Several properties match equally well" : "No property matched", op: "note" }, { label: "Name one property (or ask for the whole portfolio)", op: "result" }] });
  return b.finish({
    question,
    entities: [],
    period: "n/a",
    headline: ambiguous ? `Which property: ${pick.candidates.map((c) => c.id).join(", ")}?` : `No property called “${pick.query}”`,
    spoken: ambiguous ? `“${pick.query}” could mean ${pick.candidates.length} properties. Which one did you mean?` : `I couldn't find a property called “${pick.query}”. Which property did you mean?`,
    followUps: pick.candidates.slice(0, 4).map((c) => c.label),
    coverage: { state: "unavailable", note: "The property could not be resolved, so nothing was computed." },
  });
}

/** Documents whose front-matter links them to any of the ids (lease, tenant, property). */
export const docsRelated = (ds: Dataset, ids: string[]): Doc[] => ds.documents.filter((d) => d.related.some((r) => ids.includes(r)));

/** Money amounts written in a text ("$112,291.67" -> "112291.67"). */
export const amountsIn = (text: string): string[] => [...text.matchAll(/\$\s?([\d,]+\.\d{2})/g)].map((m) => m[1]!.replace(/,/g, ""));

/** The section of a document whose text contains a needle (first match). */
export const sectionWith = (doc: Doc, test: (t: string) => boolean) => doc.sections.find((s) => test(`${s.ref} ${s.text}`));

export const tone = (t: Tone | undefined): { tone?: Tone } => (t ? { tone: t } : {});

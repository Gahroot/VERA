/**
 * Small helpers shared by the debt tools: speech rounding, bounded answers
 * (ambiguous / not found), and the tool context type.
 */
import type { InvestigationResult } from "@vera/investigation";
import type { Dataset } from "../../engine/dataset.js";
import type { EntityHit } from "../../engine/entities.js";
import { D } from "../../engine/money.js";
import type { ResultBuilder } from "../../engine/result.js";
import { latestTable, str } from "./common.js";

/** Money for speech, e.g. "$48.5 million", "$96 thousand". The claim keeps the exact figure. */
export function speakUsd(v: string): string {
  const n = Number(v);
  const a = Math.abs(n);
  const s = n < 0 ? "minus " : "";
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2).replace(/\.?0+$/, "")} million`;
  if (a >= 1e3) return `${s}$${Math.round(a / 1e3)} thousand`;
  return `${s}$${a.toFixed(0)}`;
}
export const speakPct = (p: string) => `${Math.round(Number(p))}%`;

export function months(ds: Dataset, month: string): string {
  void ds;
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
export function speakDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Debt per property per the balance sheet (account 2500), for bounded answers. */
function debtByProperty(rb: ResultBuilder, code: string): { value: string; evs: string[] } | null {
  const bs = latestTable(rb.ds, "balance_sheet");
  let total = D("0");
  const evs: string[] = [];
  for (const r of bs?.rows ?? []) {
    if (r.property !== code || !str(r.loan_ref)) continue;
    total = total.add(D(str(r.amount)));
    evs.push(rb.rx.row(bs!, r, ["property", "as_of", "account_name", "classification", "amount", "loan_ref"]));
  }
  return evs.length ? { value: total.toFixed(2), evs } : null;
}

/** An honest clarifying answer: several records match, or none does. */
export function boundedPropertyAnswer(rb: ResultBuilder, question: string, query: string, candidates: EntityHit[], state: "ambiguous" | "not_found", what = "property"): InvestigationResult {
  const props = new Map((rb.ds.tables.get("properties")?.rows ?? []).map((p) => [str(p.code), p]));
  const list = state === "ambiguous" ? candidates : [...props.keys()].map((code) => ({ kind: "property" as const, id: code, label: str(props.get(code)!.name), score: 0, detail: "" }));
  const pt = rb.ds.tables.get("properties");
  const rows: Record<string, string | null>[] = [];
  const bars: { label: string; value: string; claimId?: string }[] = [];
  for (const c of list) {
    const p = props.get(c.id);
    const ev = p && pt ? [rb.rx.row(pt, p)] : [];
    const debt = debtByProperty(rb, c.id);
    rows.push({ code: c.id, name: c.label, city: p ? `${str(p.city)}, ${str(p.state)}` : null, type: p ? str(p.type) : null, debt: debt?.value ?? null });
    if (debt) {
      const cid = rb.claim("fact", `${c.label} (${c.id}) carries ${debt.value} of notes payable on the balance sheet`, { value: debt.value, unit: "USD", evidenceIds: [...ev, ...debt.evs] });
      bars.push({ label: c.label, value: debt.value, claimId: cid });
    }
  }
  const countClaim = rb.claim("fact", state === "ambiguous" ? `${list.length} ${what} records match “${query}”` : `No ${what} matches “${query}”; the register has ${list.length} properties`, { value: String(list.length), unit: "count", evidenceIds: [] });
  if (state === "ambiguous") rb.issue("ambiguous", "watch", `“${query}” matches ${list.length} ${what} records: ${list.map((c) => `${c.label} (${c.id})`).join("; ")}. VERA does not pick one.`, [], [countClaim]);
  else rb.issue("missing", "info", `No ${what} named “${query}” was found in the property register or the tracker.`, [], [countClaim]);
  rb.visual({ type: "kpis", id: rb.vid(), title: state === "ambiguous" ? "Matching records" : "Search result", tiles: [{ label: state === "ambiguous" ? "Candidates" : "Matches", value: state === "ambiguous" ? String(list.length) : "0", unit: "count", tone: "watch", claimId: countClaim }] });
  rb.visual({ type: "table", id: rb.vid(), title: state === "ambiguous" ? `Which “${query}”?` : "Properties in the register", columns: [{ key: "code", label: "Code" }, { key: "name", label: "Property" }, { key: "city", label: "City" }, { key: "type", label: "Type" }, { key: "debt", label: "Notes payable", unit: "USD" }], rows });
  if (bars.length) rb.visual({ type: "bars", id: rb.vid(), title: "Debt on the balance sheet", unit: "USD", bars });
  const names = list.slice(0, 4).map((c) => c.label);
  return rb.finish({
    question,
    entities: list.map((c) => ({ id: c.id, label: c.label, kind: "property" })),
    period: "n/a",
    headline: state === "ambiguous" ? `“${query}” matches ${list.length} properties: which one?` : `No property matches “${query}”`,
    spoken: state === "ambiguous" ? `“${query}” matches ${list.length} properties: ${names.join(" and ")}. Which one do you mean?` : `I couldn't find a property called “${query}” in the property register. Which property do you mean?`,
    followUps: state === "ambiguous" ? names.map((n) => `What's our exposure on ${n}?`) : names.map((n) => `What's our exposure on ${n}?`),
    coverage: { state: state === "ambiguous" ? "partial" : "unavailable", note: state === "ambiguous" ? "Several records match; waiting for the executive to choose." : `Nothing named “${query}” in the records.` },
  });
}

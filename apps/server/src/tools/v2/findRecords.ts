/** find_records on v2: search the accounting masters, tracker boards and document library through the governed views. */
import type { InvestigationResult, SourceSystem } from "@vera/investigation";
import { runDocuments } from "../../store/documents.js";
import type { ToolContext } from "../registry.js";
import { s, sqlStr, strArg, V2Builder } from "./common.js";

interface Hit {
  system: SourceSystem;
  label: string;
  where: string;
  excerpt: string;
  ev: string[];
  doc?: { title: string; evidenceId: string; highlight: string };
}

/** Accounting masters searched by id and name (view, id column, label columns). */
const ACCOUNTING: [string, string, string[]][] = [
  ["properties", "property_code", ["name", "city"]],
  ["tenants", "tenant_id", ["legal_name", "dba", "parent_name"]],
  ["leases", "lease_id", ["tenant_id", "property_code", "suite"]],
  ["loans", "loan_id", ["loan_name", "lender"]],
  ["invoices", "invoice_id", ["tenant_id", "property_code"]],
  ["vendors", "vendor_id", ["name", "category"]],
];

export async function runFindRecordsV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("find_records", ctx);
  const query = strArg(args.query);
  const only = (["accounting", "tracker", "documents"] as const).find((x) => x === args.system);
  const want = (x: SourceSystem) => !only || only === x;
  const question = strArg(args.question) || query;
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 6);
  const hits: Hit[] = [];
  if (words.length) {
    const like = (cols: string[]) => words.map((w) => `(${cols.map((c) => `lower(COALESCE(${c}, '')) LIKE ${sqlStr(`%${w}%`)}`).join(" OR ")})`).join(" AND ");
    if (want("accounting")) {
      ctx.emitStep("Searching the accounting masters", "accounting");
      for (const [view, id, cols] of ACCOUNTING) {
        try {
          const r = b.sql(`SELECT _lid, ${id}, ${cols.join(", ")} FROM ${view} WHERE ${like([id, ...cols])} LIMIT 25`, 25);
          r.rows.forEach((row, i) => hits.push({ system: "accounting", label: `${s(row[id])} ${cols.map((c) => s(row[c])).filter(Boolean).join(" · ")}`.trim(), where: view, excerpt: cols.map((c) => `${c}: ${s(row[c])}`).join(" · "), ev: r.ev[i] ?? [] }));
        } catch {
          /* view not exported in this dataset */
        }
      }
    }
    if (want("tracker")) {
      ctx.emitStep("Searching the tracker boards", "tracker");
      const r = b.sql(`SELECT min(_lid) AS _lid, board, item_id, item_name, group_concat(column_title || ': ' || value, ' · ') AS cells FROM tracker_items WHERE value IS NOT NULL GROUP BY board, item_id HAVING ${like(["item_name", "cells"])} LIMIT 25`, 25);
      r.rows.forEach((row, i) => hits.push({ system: "tracker", label: s(row.item_name), where: `board ${s(row.board)} · item ${s(row.item_id)}`, excerpt: s(row.cells), ev: r.ev[i] ?? [] }));
    }
    if (want("documents")) {
      ctx.emitStep("Searching the document library clause by clause", "documents");
      const d = runDocuments(b.store, b.access, { mode: "search", query, limit: 25 });
      b.evidence(d.evidence);
      for (const c of d.clauses) hits.push({ system: "documents", label: `${c.title ?? c.doc_id} ${c.ref}`, where: c.doc_id, excerpt: c.text, ev: [c.clauseEvidenceId, ...c.evidenceIds].filter((x): x is string => !!x), ...(c.clauseEvidenceId ? { doc: { title: `${c.title ?? c.doc_id}${c.executed ? "" : " (UNSIGNED)"}`, evidenceId: c.clauseEvidenceId, highlight: c.text.slice(0, 160) } } : {}) });
      if (!d.clauses.length) for (const m of d.documents) hits.push({ system: "documents", label: m.title ?? m.doc_id, where: m.doc_id, excerpt: `${m.doc_type ?? "document"}${m.executed ? `, signed ${m.signed_date ?? ""}` : ", unsigned"}`, ev: m.evidenceIds });
    }
  }
  const shown = hits.slice(0, 24);
  const count = (x: SourceSystem) => shown.filter((h) => h.system === x).length;
  const totalId = b.claim("fact", `${shown.length} record(s) match “${query}”.`, { value: String(shown.length), unit: "count", evidenceIds: shown.flatMap((h) => h.ev.slice(0, 1)) });
  const perSystem = (["documents", "tracker", "accounting"] as const).filter(want).map((x) => ({ x, n: count(x), id: b.claim("fact", `${count(x)} match(es) in the ${x === "documents" ? "document library" : x === "tracker" ? "project tracker" : "accounting system"}.`, { value: String(count(x)), unit: "count", evidenceIds: shown.filter((h) => h.system === x).flatMap((h) => h.ev.slice(0, 1)) }) }));
  for (const h of shown.slice(0, 8)) b.claim("fact", `${h.label}: ${h.excerpt.slice(0, 200)}`, { evidenceIds: h.ev.slice(0, 2) });
  if (hits.length > shown.length) b.issue("partial", "info", `${hits.length} records matched; the ${shown.length} best are shown.`);
  if (!shown.length) b.issue("missing", "watch", `Nothing matching “${query}” was found in the ${only ?? "accounting system, project tracker or document library"}. Not found is not the same as doesn't exist.`);
  b.visual({ type: "kpis", id: b.vid(), title: `Search: “${query}”`, tiles: [{ label: "Matches", value: String(shown.length), unit: "count", tone: shown.length ? "neutral" : "watch", claimId: totalId }, ...perSystem.map((p) => ({ label: p.x === "documents" ? "Documents" : p.x === "tracker" ? "Tracker items" : "Accounting records", value: String(p.n), unit: "count" as const, claimId: p.id }))] });
  b.visual({ type: "table", id: b.vid(), title: "What was found", columns: [{ key: "system", label: "Source" }, { key: "record", label: "Record" }, { key: "where", label: "Where" }, { key: "excerpt", label: "Excerpt" }], rows: shown.map((h) => ({ system: h.system, record: h.label, where: h.where, excerpt: h.excerpt.slice(0, 240) })) });
  for (const h of shown.filter((x) => x.doc).slice(0, 2)) b.visual({ type: "document", id: b.vid(), title: h.doc!.title, evidenceId: h.doc!.evidenceId, highlight: h.doc!.highlight });
  return b.finish({
    question,
    entities: [],
    period: "Records as exported",
    headline: shown.length ? `${shown.length} record(s) for “${query}”` : `Nothing found for “${query}”`,
    spoken: shown.length ? `I found ${shown.length} record${shown.length > 1 ? "s" : ""}: ${perSystem.filter((p) => p.n).map((p) => `${p.n} in the ${p.x === "documents" ? "documents" : p.x === "tracker" ? "tracker" : "accounting system"}`).join(", ")}.` : `I found nothing for ${query || "that"}. Not found isn't the same as doesn't exist.`,
    coverage: { state: "complete", note: "Searched the governed views at the dataset as-of." },
    followUps: shown.slice(0, 2).map((h) => `Tell me more about ${h.label.split(" · ")[0]}`),
  });
}

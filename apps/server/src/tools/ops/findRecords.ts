/**
 * find_records: a plain search for unexpected questions. Resolves named
 * entities, matches keywords against document sections, tracker items and a
 * few accounting registers, and returns what it found as evidence. It never
 * answers beyond the matches.
 */
import type { SourceSystem } from "@vera/investigation";
import type { CsvRow } from "../../engine/csv.js";
import { activeDataset, type Board, type BoardItem, type Doc, type DocSection, periodTables, type Table } from "../../engine/dataset.js";
import { resolveEntities } from "../../engine/entities.js";
import { ResultBuilder } from "../../engine/result.js";
import type { VeraTool } from "../registry.js";
import { str } from "./common.js";

const STOP = new Set(["the", "and", "for", "with", "our", "what", "who", "which", "does", "did", "have", "has", "any", "about", "from", "that", "this", "there", "show", "find", "tell", "are", "was", "were", "how", "much", "many", "all", "into", "its", "their", "they", "them", "can", "you", "me"]);
const MAX = 12;

interface Hit {
  system: SourceSystem;
  score: number;
  label: string;
  where: string;
  excerpt: string;
  evidence: string;
  doc?: { evidenceId: string; highlight: string; title: string };
}

export const findRecords: VeraTool = {
  name: "find_records",
  description:
    "Search the company's records when no other tool fits: looks up properties, tenants, loans and lenders by name, searches document clauses (leases, amendments, loan agreements, contracts, memos, reports) by keyword, tracker board items, and accounting registers (lease register, payables, general-ledger references). Returns the matching records as evidence; it does not compute or infer beyond what it found. Use for unexpected questions like 'Do we have anything on roof warranties?' or 'Find the guaranty for Dallas'.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "What to look for: names, ids, invoice numbers or a few keywords (e.g. 'Corvane guaranty', 'SR-24417', 'renewal option')." },
      system: { type: "string", enum: ["accounting", "tracker", "documents"], description: "Optional: limit the search to one source system." },
      question: { type: "string", description: "The executive's question, in their words." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const ds = activeDataset();
    const b = new ResultBuilder(ds, "find_records", ctx.investigationId);
    const query = str(args.query) ?? "";
    const question = str(args.question) ?? query;
    const only = (["accounting", "tracker", "documents"] as const).find((s) => s === args.system);
    const want = (s: SourceSystem) => !only || only === s;
    const lower = query.toLowerCase();
    const terms = [...new Set(lower.split(/[^a-z0-9§.-]+/).map((t) => t.replace(/^[.-]+|[.-]+$/g, "")).filter((t) => t.length >= 3 && !STOP.has(t)))];
    const scoreText = (text: string): number => {
      const t = text.toLowerCase();
      if (lower.length >= 4 && t.includes(lower)) return 1;
      if (!terms.length) return 0;
      const hit = terms.filter((x) => t.includes(x)).length;
      return hit / terms.length;
    };
    const minScore = terms.length <= 1 ? 1 : 0.5;
    const hits: Hit[] = [];

    // Entities.
    const entities = query ? resolveEntities(ds, query) : [];
    if (want("accounting")) {
      ctx.emitStep(`Looking up “${query}” among properties, tenants, loans and lenders`, "accounting");
      const props = ds.tables.get("properties");
      const tenants = ds.tables.get("tenants");
      const leases = ds.tables.get("leases");
      for (const e of entities.slice(0, 6)) {
        if (e.kind === "property" && props) {
          const row = props.rows.find((r) => r.code === e.id)!;
          hits.push(rowHit(b, props, row, e.score, `${e.label} (${e.id})`, "Property register"));
        }
        if (e.kind === "tenant" && tenants) {
          const row = tenants.rows.find((r) => r.tenant_id === e.id)!;
          hits.push(rowHit(b, tenants, row, e.score, `${e.label} (${e.id})`, "Tenant register"));
          for (const l of leases?.rows.filter((r) => r.tenant_id === e.id) ?? []) hits.push(rowHit(b, leases!, l, e.score * 0.95, `Lease ${l.lease_id} (${l.property})`, "Lease register"));
        }
      }
      // Payables and GL references / vendors.
      if (lower.length >= 4) {
        const pay = periodTables(ds, "payables_open").at(-1);
        for (const r of pay?.rows ?? []) {
          const s = scoreText(`${r.vendor} ${r.invoice_no} ${r.description}`);
          if (s >= minScore) hits.push(rowHit(b, pay!, r, s, `${r.vendor} · ${r.invoice_no} (${r.property})`, "Payables register"));
        }
        let gl = 0;
        for (const t of periodTables(ds, "gl_detail")) {
          for (const r of t.rows) {
            if (gl >= MAX) break;
            const byRef = String(r.reference).toLowerCase() === lower;
            const byVendor = String(r.account).startsWith("5") && String(r.vendor_tenant).toLowerCase().includes(lower);
            if (byRef || byVendor) {
              hits.push(rowHit(b, t, r, 0.9, `${r.journal_id} · ${r.account_name} (${r.property})`, "General ledger"));
              gl++;
            }
          }
        }
      }
    }
    if (want("tracker")) {
      ctx.emitStep(`Searching ${ds.boards.size} tracker boards`, "tracker");
      for (const board of ds.boards.values()) for (const it of board.items) {
        const s = Math.max(scoreText(`${it.name} ${Object.values(it.values).join(" ")}`), ...entities.filter((e) => Object.values(it.values).includes(e.id) || it.name.includes(e.id)).map((e) => e.score * 0.9));
        if (s >= minScore) hits.push(itemHit(b, board, it, s));
      }
    }
    if (want("documents")) {
      ctx.emitStep(`Searching ${ds.documents.length} documents clause by clause`, "documents");
      const entityIds = entities.filter((e) => e.score >= 0.85).map((e) => e.id);
      for (const doc of ds.documents) {
        const related = doc.related.some((r) => entityIds.includes(r));
        let best: { s: number; sec?: DocSection } = { s: 0 };
        for (const sec of doc.sections) {
          const s = scoreText(`${doc.title} ${sec.text}`) * 0.5 + scoreText(sec.text) * 0.5 + (related ? 0.25 : 0);
          if (s > best.s) best = { s, sec };
        }
        const titleScore = scoreText(doc.title) + (related ? 0.25 : 0);
        if (titleScore > best.s) best = { s: titleScore };
        if (best.s >= minScore) hits.push(docHit(b, doc, Math.min(1, best.s), best.sec));
      }
    }

    hits.sort((a, c) => c.score - a.score || a.label.localeCompare(c.label));
    const shown = hits.slice(0, 24);
    const count = (s: SourceSystem) => shown.filter((h) => h.system === s).length;
    const totalId = b.claim("fact", `${shown.length} record(s) match “${query}”.`, { value: String(shown.length), unit: "count", evidenceIds: shown.map((h) => h.evidence) });
    const perSystem = (["documents", "tracker", "accounting"] as const).filter(want).map((s) => ({ s, n: count(s), id: b.claim("fact", `${count(s)} match(es) in the ${s === "documents" ? "document library" : s === "tracker" ? "project tracker" : "accounting system"}.`, { value: String(count(s)), unit: "count", evidenceIds: shown.filter((h) => h.system === s).map((h) => h.evidence) }) }));
    for (const h of shown.slice(0, 8)) b.claim("fact", `${h.label}: ${h.excerpt.slice(0, 200)}`, { evidenceIds: [h.evidence] });
    if (hits.length > shown.length) b.issue("partial", "info", `${hits.length} records matched; the ${shown.length} best are shown.`);
    if (!shown.length) b.issue("missing", "watch", `Nothing matching “${query}” was found in the ${only ? only : "accounting system, project tracker or document library"}. Not found is not the same as doesn't exist.`);
    const ambiguous = entities.filter((e) => e.score === entities[0]?.score && e.kind === entities[0]?.kind);
    if (ambiguous.length > 1) b.issue("ambiguous", "watch", `“${query}” matches ${ambiguous.length} ${ambiguous[0]!.kind}s equally: ${ambiguous.map((e) => `${e.label} (${e.id})`).join("; ")}. They are different records.`);

    b.visual({ type: "kpis", id: b.vid(), title: `Search: “${query}”`, tiles: [{ label: "Matches", value: String(shown.length), unit: "count", tone: shown.length ? "neutral" : "watch", claimId: totalId }, ...perSystem.map((p) => ({ label: p.s === "documents" ? "Documents" : p.s === "tracker" ? "Tracker items" : "Accounting records", value: String(p.n), unit: "count" as const, claimId: p.id }))] });
    b.visual({ type: "table", id: b.vid(), title: "What was found", columns: [{ key: "system", label: "Source" }, { key: "record", label: "Record" }, { key: "where", label: "Where" }, { key: "excerpt", label: "Excerpt" }], rows: shown.map((h) => ({ system: h.system, record: h.label, where: h.where, excerpt: h.excerpt.slice(0, 240) })) });
    for (const h of shown.filter((x) => x.doc).slice(0, 2)) b.visual({ type: "document", id: b.vid(), title: h.doc!.title, evidenceId: h.doc!.evidenceId, highlight: h.doc!.highlight });
    b.visual({
      type: "explainer",
      id: b.vid(),
      title: "How VERA searched",
      steps: [
        { label: `Query “${query}”${terms.length ? `, terms: ${terms.join(", ")}` : ""}`, op: "start" },
        { label: entities.length ? `Name lookup: ${entities.slice(0, 3).map((e) => `${e.label} (${e.kind})`).join("; ")}` : "Name lookup: no property, tenant, loan or lender matched", op: "note" },
        ...perSystem.map((p) => ({ label: `${p.s}: ${p.n} match(es)`, value: String(p.n), unit: "count" as const, op: "add" as const, claimId: p.id })),
        { label: "Matches shown as evidence; nothing beyond them is asserted", value: String(shown.length), unit: "count", op: "result", claimId: totalId },
      ],
    });

    const top = shown[0];
    const where = (p: { s: SourceSystem; n: number }) => `${p.n} in the ${p.s === "documents" ? "document library" : p.s === "tracker" ? "tracker" : "accounting system"}`;
    const spoken = shown.length
      ? `I found ${shown.length} matching records${perSystem.length > 1 ? `: ${perSystem.filter((p) => p.n).map(where).join(", ")}` : ""}. The closest match is first on screen; I haven't drawn conclusions beyond them.`
      : `I didn't find anything matching that in the ${only ?? "records"}. That means not found, not that it doesn't exist.`;
    return b.finish({
      question,
      entities: entities.slice(0, 5).map((e) => ({ id: e.id, label: e.label, kind: e.kind })),
      period: "Records as exported",
      headline: shown.length ? `${shown.length} record(s) match “${query}”` : `Nothing found for “${query}”`,
      spoken,
      followUps: shown.length ? [`Open ${top!.label}`, "Search only the document library", "Search only the tracker"] : ["Try a different name or an id", "Search the document library only"],
      coverage: { state: "complete", note: `Searched ${only ?? "accounting, tracker and documents"}.` },
    });
  },
};

function rowHit(b: ResultBuilder, table: Table, row: CsvRow, score: number, label: string, where: string): Hit {
  const ev = b.rx.row(table, row);
  return { system: "accounting", score, label, where: `${where} · ${table.file} row ${row.__row}`, excerpt: table.header.map((h) => `${h}: ${row[h]}`).join(" · "), evidence: ev };
}

function itemHit(b: ResultBuilder, board: Board, it: BoardItem, score: number): Hit {
  const ev = b.rx.item(board, it);
  return { system: "tracker", score, label: it.name, where: `${board.title} · item ${it.id}`, excerpt: Object.entries(it.values).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" · "), evidence: ev };
}

function docHit(b: ResultBuilder, doc: Doc, score: number, sec?: DocSection): Hit {
  const ev = b.rx.clause(doc, sec?.ref);
  const text = sec ? `${sec.ref} ${sec.text.replace(/\*\*/g, "")}` : `${doc.title}${doc.executed ? ` (signed ${doc.signedDate})` : " (UNSIGNED)"}`;
  return { system: "documents", score, label: `${doc.title}${doc.executed ? "" : " (unsigned)"}`, where: `${doc.file}${sec ? ` ${sec.ref} (line ${sec.line})` : ""}`, excerpt: text, evidence: ev, doc: { evidenceId: ev, highlight: sec ? sec.text.replace(/\*\*/g, "") : doc.title, title: doc.title } };
}

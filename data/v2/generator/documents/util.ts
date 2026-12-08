/** Shared document-writing helpers: front matter, money text, deterministic upload lag, the doc registry. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, csv } from "../lib.ts";
import type { Model } from "../model.ts";

export interface DocMeta {
  id: string; title: string; doc_type: string; version?: string;
  executed: boolean; signed_date: string | null; effective_date: string | null; uploaded_at: string;
  supersedes?: string | null; parties?: string[]; related: string[];
  property_codes?: string[]; loan_id?: string | null; tenant_id?: string | null; restricted?: boolean;
}
/** A document fact worth knowing for the answer key (unsigned, uploaded late, ...). */
export interface DocFact { doc_id: string; kind: string; detail: string }

export class DocWriter {
  rows: Record<string, unknown>[] = [];
  facts: DocFact[] = [];
  bytes = 0;
  constructor(readonly m: Model, readonly root: string) {}
  /** path relative to raw/documents. */
  write(path: string, meta: DocMeta, body: string): void {
    const q = (v: string) => `"${v.replace(/"/g, '\\"')}"`;
    const fm: string[] = ["---", `id: ${q(meta.id)}`, `title: ${q(meta.title)}`, `doc_type: ${q(meta.doc_type)}`, `version: ${q(meta.version ?? "1")}`, `executed: ${meta.executed}`,
      `signed_date: ${meta.signed_date ? q(meta.signed_date) : "null"}`, `effective_date: ${meta.effective_date ? q(meta.effective_date) : "null"}`,
      `uploaded_at: ${q(meta.uploaded_at)}`, `modified: ${q(meta.uploaded_at)}`, `supersedes: ${meta.supersedes ? q(meta.supersedes) : "null"}`];
    const list = (k: string, v: string[] | undefined) => { if (v && v.length) fm.push(`${k}:`, ...v.map((x) => `  - ${q(x)}`)); };
    list("parties", meta.parties);
    list("related", meta.related);
    list("property_codes", meta.property_codes);
    if (meta.loan_id) fm.push(`loan_id: ${q(meta.loan_id)}`);
    if (meta.tenant_id) fm.push(`tenant_id: ${q(meta.tenant_id)}`);
    if (meta.restricted) fm.push("restricted: true");
    fm.push(`sharepoint_path: ${q(`/sites/HPRP-DocumentLibrary/Shared Documents/${path}`)}`, "synthetic: true", "---", "");
    const text = fm.join("\n") + body.trim() + "\n";
    const abs = join(this.root, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
    this.bytes += Buffer.byteLength(text);
    this.rows.push({ doc_id: meta.id, type: meta.doc_type, entity_ids: meta.related.join(";"), effective_date: meta.effective_date ?? "", uploaded_date: meta.uploaded_at, signed: meta.executed ? "true" : "false", path });
  }
  fact(doc_id: string, kind: string, detail: string): void { this.facts.push({ doc_id, kind, detail }); }
  finish(): void {
    writeFileSync(join(this.root, "index.csv"), csv(["doc_id", "type", "entity_ids", "effective_date", "uploaded_date", "signed", "path"], this.rows));
    // answer-key input for the ground-truth builder: kept out of raw/ (data/v2/answer-key/<variant>/)
    const key = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "answer-key", this.m.variant.name);
    mkdirSync(key, { recursive: true });
    writeFileSync(join(key, "documents-facts.json"), JSON.stringify({ variant: this.m.variant.name, today: this.m.today, facts: this.facts }, null, 1) + "\n");
  }
}

export function resetDir(root: string): void {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
}

/** $1,234,567.89 */
export function usd(c: number): string {
  const neg = c < 0; const a = Math.abs(Math.round(c));
  const d = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${d}.${String(a % 100).padStart(2, "0")}`;
}
export const pct = (r: number, dp = 2): string => `${(r * 100).toFixed(dp)}%`;
export const xr = (r: number): string => `${r.toFixed(2)}x`;
/** Normal upload lag after signing: 0-9 days, never after today. */
export function uploadAfter(m: Model, label: string, date: string, min = 0, max = 9): string {
  const d = addDays(date, m.rng(`docs:upload:${label}`).int(min, max));
  return d > m.today ? m.today : d;
}
export const safe = (s: string): string => s.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
export const BANNER = "> SYNTHETIC DOCUMENT: fictional parties and terms prepared for demonstration only.";
export const ENTITY_STATE: Record<string, string> = { DE: "a Delaware", TX: "a Texas" };

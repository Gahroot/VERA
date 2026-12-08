/**
 * Limitations the server can state for itself, from what the run's reads reported: incomplete
 * coverage, rows withheld for the role, open (unclosed) periods, failed reads and figures left
 * unverified. The model's own limitations come first; these fill in what it left out.
 */
import type { RunLedger } from "./ledger.js";

const GAP = /withheld|not closed|open period|period[^.]{0,30}\bopen\b|unclosed|stale|missing|unavailable|incomplete|partial|lack|no (?:executed|aging|rent roll|close)/i;
const MAX_SERVER = 4;

const clean = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
const key = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, " ").trim().slice(0, 60);

export function serverLimitations(ledger: RunLedger, unverified: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (text: string) => {
    const t = clean(text);
    const k = key(t);
    if (!t || seen.has(k)) return;
    seen.add(k);
    out.push(`${t}.`);
  };
  for (const e of ledger.entries) {
    if (e.tool === "calc") continue;
    if (!e.ok) {
      add(`${e.label} could not be read (${clean(e.error ?? "failed").slice(0, 140)})`);
      continue;
    }
    const r = e.result;
    if (!r) continue;
    if (r.coverage.state !== "complete" && r.coverage.note) add(`${e.label}: ${r.coverage.note.slice(0, 180)}`);
    for (const i of r.issues) if ((i.kind === "partial" || i.kind === "stale" || i.kind === "missing") && GAP.test(i.text)) add(`${e.label}: ${i.text.slice(0, 180)}`);
  }
  const picked = out.slice(0, MAX_SERVER);
  if (out.length > MAX_SERVER) picked.push(`${out.length - MAX_SERVER} more source gaps are listed in the methodology reads.`);
  if (unverified) picked.push(`${unverified} figure${unverified === 1 ? "" : "s"} could not be traced to a source and ${unverified === 1 ? "is" : "are"} marked unverified.`);
  return picked;
}

/** The model's limitations, then the server's (deduplicated); never empty. */
export function mergeLimitations(own: readonly string[], server: readonly string[], asOf: string): string[] {
  const seen = new Set(own.map(key));
  const merged = [...own, ...server.filter((s) => !seen.has(key(s)))];
  return merged.length ? merged : [`No source gaps were reported by the reads${asOf ? ` (data as of ${asOf})` : ""}; findings rest only on the records cited.`];
}

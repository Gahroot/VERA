/**
 * Post-validation touches that make a validated report name what it already cites:
 * - the record ids behind each finding's and alsoFound item's cited evidence ("Records: …");
 * - timing items and data-gap notes moved out of issues (to cleared / limitations);
 * - the role scope stated when results were limited to an asset manager's properties.
 * Every id appended comes from a record the item cites, so nothing new is asserted.
 */
import type { EvidenceRef } from "@vera/investigation";
import { idsIn, mentions } from "./exceptions.js";
import type { RunLedger } from "./ledger.js";
import type { RawReport } from "./report.js";

export const MAX_RECORD_IDS = 12;
export const MAX_COUNT_IDS = 25;

/** Property codes (DAL-TCO): context, not the specific record. */
const PROPERTY = /^[A-Z]{3}-[A-Z]{2,4}$/;
/** Tokens that look like ids but aren't records (section anchors, units, ISO-like codes). */
const NOT_RECORD = /^(?:T12|T3|YTD|USD|NOI|DSCR|LTV|CAM|GL|AR|AP|IC|AM|PM|SF|COVID-\d+)$/;

/**
 * Record ids of one evidence row, most specific first: ids in the evidence id and locator (the
 * record itself: "doc:DOC-LNA-LN-61#§2.5", item “LN-61”), then ids named in its excerpt/title
 * (lease, tenant, loan, entity, document, invoice, journal, project, fund…). Property codes last.
 */
export function recordIdsOf(e: EvidenceRef): string[] {
  const own = [...idsIn(e.id.replace(/^[a-z]+:/, "")), ...idsIn(e.locator ?? "")];
  const named = [...idsIn(e.excerpt ?? ""), ...idsIn(e.title ?? "")];
  const all = [...new Set([...own, ...named])].filter((id) => !NOT_RECORD.test(id));
  return [...all.filter((id) => !PROPERTY.test(id)), ...all.filter((id) => PROPERTY.test(id))];
}

/** Evidence rows behind a list of receipts (evidence ids directly; claims and calcs through their evidence). */
function evidenceOf(ids: readonly string[], ledger: RunLedger): EvidenceRef[] {
  const out: EvidenceRef[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const ev = ledger.evidence.get(id);
    if (ev) out.push(ev);
  };
  for (const id of ids) {
    const r = ledger.resolve(id);
    if (!r) continue;
    if (r.kind === "evidence") {
      add(id);
      continue;
    }
    const o = r as unknown as { claim?: { evidenceIds?: string[] }; calc?: { inputs?: { evidenceIds: string[] }[] }; evidenceIds?: string[]; inputs?: { evidenceIds: string[] }[] };
    for (const e of o.claim?.evidenceIds ?? o.evidenceIds ?? []) add(e);
    for (const i of o.calc?.inputs ?? o.inputs ?? []) for (const e of i.evidenceIds) add(e);
  }
  return out;
}

/** "11 leases", "4 loans": the text states a count of records. */
const COUNT = /\b\d+\s+(?:of\s+(?:the\s+)?\d+\s+)?(?:[a-z-]+\s+)?(?:leases?|tenants?|loans?|documents?|invoices?|journals?|entries|projects?|jobs?|draws?|receipts?|transfers?|properties|assets?|entities|items?|charges?|records?|write-?offs?|funds?)\b/i;

/** The record ids an item cites and its text doesn't name yet, deduped and capped. */
export function citedRecordIds(text: string, evidence: readonly string[], ledger: RunLedger): string[] {
  const cap = COUNT.test(text) ? MAX_COUNT_IDS : MAX_RECORD_IDS;
  const ids: string[] = [];
  const rows = evidenceOf(evidence, ledger);
  // Specific ids from every row first, then property codes, so a property never crowds out a lease.
  for (const pass of [false, true])
    for (const e of rows)
      for (const id of recordIdsOf(e)) if (PROPERTY.test(id) === pass && !ids.includes(id) && !mentions(text, id)) ids.push(id);
  return ids.slice(0, cap);
}

const withRecords = (text: string, ids: readonly string[]) => (ids.length ? `${text.trimEnd()}${/[.!?]$/.test(text.trimEnd()) ? "" : "."} Records: ${ids.join(", ")}.` : text);

/** Appends "Records: …" to each finding and alsoFound item. Returns how many items changed. */
export function appendRecordIds(report: RawReport, ledger: RunLedger): number {
  let n = 0;
  for (const f of report.findings) {
    const ids = citedRecordIds(`${f.title}\n${f.text}`, f.evidence, ledger);
    if (ids.length) (f.text = withRecords(f.text, ids)), (n += 1);
  }
  for (const x of report.alsoFound) {
    const ids = citedRecordIds(`${x.title}\n${x.text}`, x.evidence, ledger);
    if (ids.length) (x.text = withRecords(x.text, ids)), (n += 1);
  }
  return n;
}

/* ------------------------------------------------------- timing and data gaps */

/** Timing, not a problem: open-period accruals, current-month journals, unapplied cash or variances that are only timing. */
export const TIMING = /\b(?:(?:only|just|a|due to|explained by|reflects?)\s+(?:a\s+)?timing(?:\s+difference)?|timing (?:difference|item|only)|open[- ]period accruals?|accruals? (?:in|for) (?:the|an) open (?:period|month)|(?:reverses?|reversed|will reverse) (?:in|on) (?:the )?(?:next|following) (?:period|month)|not yet (?:closed|posted|applied) (?:at|as of) (?:period|month)-?end|in-?transit)\b/i;

/** A note about the data, not the business: a read that returned nothing, a missing join. */
export const DATA_GAP = /\b(?:(?:query|join|lookup|read|calendar)[^.]{0,40}returned no (?:rows?|records?|data)|returned (?:no|zero|0) rows?|no rows? (?:returned|found)|could not (?:be )?(?:joined|read|resolved)|not available in (?:the )?(?:store|data)|data (?:gap|not available)|column [^ ]+ (?:is )?(?:missing|absent))\b/i;

/** Moves timing items to cleared and data-gap notes to limitations. Returns how many moved. */
export function moveTimingAndGaps(report: RawReport): number {
  let moved = 0;
  report.issues = report.issues.filter((x) => {
    if (x.kind === "conflict") return true;
    if (DATA_GAP.test(x.text) || x.kind === "partial" || x.kind === "unverified") {
      if (DATA_GAP.test(x.text)) {
        if (!report.confidence.limitations.includes(x.text)) report.confidence.limitations.push(x.text);
        moved += 1;
        return false;
      }
      return true;
    }
    if (TIMING.test(x.text) && x.severity !== "material") {
      report.cleared.push({ title: "Timing", text: x.text, evidence: x.evidence });
      moved += 1;
      return false;
    }
    return true;
  });
  report.alsoFound = report.alsoFound.filter((x) => {
    if (!TIMING.test(`${x.title}\n${x.text}`) || x.severity === "material") return true;
    report.cleared.push({ title: x.title, text: x.text, evidence: x.evidence });
    moved += 1;
    return false;
  });
  return moved;
}

/* --------------------------------------------------------------- role scope */

/** Rows or properties withheld for the role in this run's reads (largest count any read reported). */
export function withheldCount(ledger: RunLedger): number {
  let max = 0;
  for (const e of ledger.entries) {
    const r = e.result as { coverage?: { note?: string }; issues?: { text: string }[]; data?: { withheld?: unknown } } | undefined;
    if (!r) continue;
    if (Array.isArray(r.data?.withheld)) max = Math.max(max, r.data!.withheld.length);
    for (const t of [r.coverage?.note ?? "", ...(r.issues ?? []).map((i) => i.text)]) for (const m of t.matchAll(/(\d+)\s+(?:rows?|properties|loans?)?\s*withheld/gi)) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** The asset manager a role names ("asset_manager:Ana Ruiz" → "Ana Ruiz"), or undefined. */
export const roleManager = (role: string | undefined): string | undefined => (role ? /^asset[_ -]?managers?\s*[:=]\s*(.+)$/i.exec(role.trim())?.[1]?.trim() : undefined);

/** States the role scope in the summary and first finding when the run was limited to an AM's properties. */
export function stateRoleScope(report: RawReport, role: string | undefined, ledger: RunLedger): boolean {
  const am = roleManager(role);
  if (!am) return false;
  const n = withheldCount(ledger);
  const line = `Limited to ${am}'s assigned properties${n ? `; ${n} withheld` : ""}.`;
  if (/limited to [^.]*assigned properties/i.test(report.executiveSummary)) return false;
  report.executiveSummary = `${report.executiveSummary.trimEnd()} ${line}`;
  const f = report.findings[0];
  if (f && !/limited to [^.]*assigned properties/i.test(f.text)) f.text = `${f.text.trimEnd()} ${line}`;
  return true;
}

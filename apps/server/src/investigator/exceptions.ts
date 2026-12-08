/**
 * No silent drops: after the model's report, every material/watch exception the screens of this
 * run flagged (store_sweep, store_forensics, store_analysis, store_metric covenant_test and
 * property_screen) that is in the question's scope and not already named in the report is added
 * to the report's `alsoFound`, with the tool's own figures and receipts, ranked and capped.
 * Generic: driven only by the screens' row shapes, never by the question.
 */
import type { InvestigationResult } from "@vera/investigation";
import type { EntityIndex } from "./entities.js";
import { formatFigure } from "./figures.js";
import type { RunLedger } from "./ledger.js";
import type { RawReport } from "./report.js";

export interface ScreenException {
  /** The most specific entity id the row names (lease, loan, document, tenant, project…). */
  key: string;
  /** What kind of check flagged it (sweep category, screen or analysis): one item per entity and topic. */
  topic: string;
  /** Entity ids the row names. */
  ids: string[];
  title: string;
  text: string;
  severity: "material" | "watch";
  kind: RawReport["alsoFound"][number]["kind"];
  usd: number;
  evidence: string[];
  source: string;
}

type Row = Record<string, unknown>;
type Result = InvestigationResult & { data?: Row };

export const MAX_AUTO_ALSO_FOUND = 15;

/** Ids like LN-15, L-SAN-SHT-005, T-6142, PHX-BIP, JV-NORTHWALL, DOC-12, J-1044. */
const ID = /\b[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]+)+\b/g;
export const idsIn = (text: string): string[] => [...new Set(text.match(ID) ?? [])];

const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number => {
  const n = Number(s(v));
  return Number.isFinite(n) ? n : 0;
};
const usd = (v: unknown): string => (/^-?\d+(?:\.\d+)?$/.test(s(v)) ? formatFigure({ value: s(v), unit: "USD" }, Math.abs(num(v)) >= 1e6 ? "usdm" : "usd0") : s(v));
const rowsOf = (data: Row | undefined): Row[] => (Array.isArray(data?.rows) ? (data!.rows as Row[]) : []);
const ev = (r: Row): string[] => (Array.isArray(r.evidenceIds) ? (r.evidenceIds as unknown[]).map(String).slice(0, 6) : []);
const human = (k: string) => k.replace(/_/g, " ");

/** Flags that describe how a row was computed, not a problem with it. */
const BENIGN_FLAG = /inferred|^thresholds|history_from|rent_roll_month|default_used/i;
const BAD_STATUS = /breach|miss|fail|late|overdue|short|stale|unsigned|unexecuted|mismatch|over_budget|delinquen|default/i;
const AMOUNT_KEY = /ahead|shortfall|gap|variance|delta|overrun|unexplained|residual|difference|exposure|at_stake|amount/i;

function primaryKey(ids: readonly string[], fallback: string): string {
  // Most specific first: a lease or document id carries more than its property.
  const rank = (id: string) => (/^L-/.test(id) ? 0 : /^(?:LN|DOC|D|J|DR|T)-/.test(id) ? 1 : /^[A-Z]{3}-[A-Z]{2,4}$/.test(id) ? 3 : 2);
  return [...ids].sort((a, b) => rank(a) - rank(b))[0] ?? fallback;
}

function fromSweep(r: Result, callId: string): ScreenException[] {
  const table = r.visuals.find((v) => v.type === "table" && v.id === "v2");
  const rows = table && table.type === "table" ? table.rows : [];
  const out: ScreenException[] = [];
  for (const issue of r.issues) {
    const m = /^#(\d+) \[([a-z_]+)\] ([\s\S]*)$/.exec(issue.text);
    if (!m || issue.severity === "info") continue;
    const row = rows.find((x) => x.rank === m[1]) ?? {};
    const named = [row.lease, row.loan, row.tenant, row.entity, ...(s(row.property).split(" "))].map(s).filter(Boolean);
    const ids = [...new Set([...named, ...idsIn(m[3]!)])];
    const key = primaryKey(ids, `${m[2]}:${m[1]}`);
    out.push({ key, topic: m[2]!, ids, title: `${key} (${human(m[2]!)})`, text: m[3]!.trim(), severity: issue.severity, kind: /covenant/.test(m[2]!) ? "risk" : /reconcil|documents/.test(m[2]!) ? "conflict" : /freshness/.test(m[2]!) ? "stale" : "anomaly", usd: num(row.usd), evidence: issue.evidenceIds.slice(0, 6), source: `${callId} store_sweep` });
  }
  return out;
}

function fromForensics(r: Result, callId: string): ScreenException[] {
  const screen = s(r.data?.screen) || r.interpreted.question.replace(/^forensics:/, "");
  return rowsOf(r.data).map((row) => {
    const ids = [...new Set([...idsIn(s(row.key)), ...idsIn(s(row.property_code))])];
    const key = primaryKey(ids, s(row.key));
    const amount = s(row.amount);
    return { key, topic: screen, ids, title: `${key} (${human(screen)})`, text: `${human(s(row.kind))}${s(row.property_code) ? ` at ${s(row.property_code)}` : ""}${s(row.key) && s(row.key) !== key ? ` (${s(row.key)})` : ""}${amount ? `: ${usd(amount)}` : ""}.`, severity: "watch" as const, kind: "anomaly" as const, usd: Math.abs(num(amount)), evidence: ev(row), source: `${callId} store_forensics ${screen}` };
  });
}

function fromAnalysis(r: Result, callId: string): ScreenException[] {
  const analysis = s(r.data?.analysis) || r.interpreted.question;
  const out: ScreenException[] = [];
  for (const row of rowsOf(r.data)) {
    const values = (row.values ?? {}) as Row;
    const flags = (Array.isArray(row.flags) ? row.flags.map(String) : []).filter((f) => !BENIGN_FLAG.test(f));
    const bad = Object.entries(values).filter(([k, v]) => /status|result|verdict|miss|signal/i.test(k) && BAD_STATUS.test(s(v)));
    const amounts = Object.entries(values).filter(([k, v]) => AMOUNT_KEY.test(k) && /^-?\d+(?:\.\d+)?$/.test(s(v)) && Math.abs(num(v)) >= 1);
    const ahead = amounts.filter(([k]) => /ahead|shortfall|overrun|unexplained/i.test(k) && num(values[k]) > 0);
    if (!flags.length && !bad.length && !ahead.length) continue;
    const ids = [...new Set([...idsIn(s(row.key)), ...Object.values(values).flatMap((v) => idsIn(s(v)))])].slice(0, 6);
    const key = primaryKey(ids, s(row.key));
    const money = (k: string, v: unknown) => (/pct|pts|bps|ratio|count|months|days|rate/i.test(k) ? s(v) : usd(v));
    const parts = [...bad.map(([k, v]) => `${human(k)} ${s(v)}`), ...amounts.slice(0, 3).map(([k, v]) => `${human(k)} ${money(k, v)}`), ...flags.slice(0, 2).map(human)];
    out.push({ key, topic: analysis, ids, title: `${key} (${human(analysis)})`, text: `${s(row.key)}: ${parts.join("; ")}.`, severity: bad.some(([, v]) => /breach|fail|short/i.test(s(v))) ? "material" : "watch", kind: "risk", usd: Math.max(0, ...amounts.map(([, v]) => Math.abs(num(v)))), evidence: ev(row), source: `${callId} store_analysis ${analysis}` });
  }
  return out;
}

function fromMetric(r: Result, callId: string): ScreenException[] {
  const metric = s(r.data?.metric);
  const out: ScreenException[] = [];
  for (const row of rowsOf(r.data)) {
    const v = (row.values ?? {}) as Row;
    if (metric === "covenant_test") {
      const status = s(v.status);
      if (status !== "breach" && status !== "near") continue;
      const loan = s(v.loan_id);
      out.push({ key: loan, topic: "covenant", ids: [loan], title: `${loan} ${s(v.covenant).toUpperCase()} ${status === "breach" ? "breach" : "near breach"}`, text: `${loan} ${s(v.covenant)} ${s(v.value)} vs threshold ${s(v.threshold)}${v.cushion_pct !== null && v.cushion_pct !== undefined ? ` (cushion ${s(v.cushion_pct)}% of the threshold)` : ""}${s(v.collateral) ? `; collateral ${s(v.collateral)}` : ""}.`, severity: status === "breach" ? "material" : "watch", kind: "risk", usd: 0, evidence: ev(row), source: `${callId} covenant_test` });
    } else if (metric === "property_screen") {
      const n = num(v.signal_count);
      // Two or more signals: a covenant breach alone is already the loan's covenant exception.
      if (n < 2) continue;
      const breach = s(v.covenant_status) === "breach";
      const p = s(row.key);
      out.push({ key: p, topic: "property_signals", ids: [p], title: `${p}: ${n} warning signals`, text: `${p}: ${human(s(v.signals))}${v.noi_change_pct ? `; NOI T3 change ${s(v.noi_change_pct)}%` : ""}${v.ar61_now ? `; AR 61+ ${usd(v.ar61_now)}` : ""}${v.rent_expiring_12m_pct ? `; ${s(v.rent_expiring_12m_pct)}% of rent expiring in 12 months` : ""}.`, severity: breach ? "material" : "watch", kind: "risk", usd: num(v.driver_total), evidence: ev(row), source: `${callId} property_screen` });
    }
  }
  return out;
}

/** Every material/watch exception the screens called in this run flagged, ranked (material first, then USD at stake). */
export function screenExceptions(ledger: RunLedger): ScreenException[] {
  const out: ScreenException[] = [];
  for (const e of ledger.entries) {
    const r = e.result as Result | undefined;
    if (!e.ok || !r) continue;
    if (e.tool === "store_sweep") out.push(...fromSweep(r, e.callId));
    else if (e.tool === "store_forensics") out.push(...fromForensics(r, e.callId));
    else if (e.tool === "store_analysis") out.push(...fromAnalysis(r, e.callId));
    else if (e.tool === "store_metric") out.push(...fromMetric(r, e.callId));
  }
  const sev = { material: 0, watch: 1 } as const;
  return out.sort((a, b) => sev[a.severity] - sev[b.severity] || b.usd - a.usd);
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The id as a whole token ("LN-2" is not named by "LN-20"). */
export const mentions = (text: string, id: string): boolean => new RegExp(`(?<![A-Za-z0-9-])${escapeRe(id)}(?![A-Za-z0-9]|-[A-Za-z0-9])`, "i").test(text);

/** All text of a report, to tell which exceptions it already names. */
function reportText(report: RawReport): string {
  return [
    report.headline,
    report.executiveSummary,
    ...report.findings.flatMap((f) => [f.title, f.text, ...f.values.map((v) => v.label)]),
    ...report.alsoFound.flatMap((x) => [x.title, x.text]),
    ...report.cleared.flatMap((x) => [x.title, x.text]),
    ...report.issues.map((x) => x.text),
  ].join("\n");
}

/**
 * Adds the uncited in-scope exceptions to `report.alsoFound` (at most `cap`, deduped by entity).
 * Scope: when the question names properties, tenants, leases or loans, only exceptions touching
 * them; otherwise everything the screens (as the model scoped them) returned. Returns what it added.
 */
export function addUncitedExceptions(report: RawReport, ledger: RunLedger, question: string, index?: EntityIndex, cap = MAX_AUTO_ALSO_FOUND, categories: ReadonlySet<string> | null = null): ScreenException[] {
  // Sweep items only for the question's topic categories; screens the model chose to call count in full.
  const all = screenExceptions(ledger).filter((x) => !categories || !x.source.endsWith("store_sweep") || categories.has(x.topic));
  if (!all.length) return [];
  const scope = new Set([...idsIn(question), ...(index?.find(question, false).map((e) => e.id) ?? [])]);
  const named = reportText(report);
  const cited = new Set(report.findings.flatMap((f) => f.evidence));
  const inScope = (x: ScreenException) => {
    if (!scope.size) return true;
    const touched = new Set([...x.ids, ...(index?.find(`${x.ids.join(" ")}\n${x.text}`, true).map((e) => e.id) ?? [])]);
    return [...scope].some((id) => touched.has(id));
  };
  const seen = new Set<string>();
  const added: ScreenException[] = [];
  for (const x of all) {
    if (added.length >= cap) break;
    const dedupe = `${x.key}|${x.topic}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (mentions(named, x.key)) continue;
    if (x.evidence.length && x.evidence.every((id) => cited.has(id))) continue;
    if (CLEARING.test(x.text)) continue;
    if (!inScope(x)) continue;
    report.alsoFound.push({ title: x.title, text: x.text, kind: x.kind, severity: x.severity, evidence: x.evidence.filter((id) => ledger.resolve(id)) });
    added.push(x);
  }
  return added;
}

/* --------------------------------------------------------- counts as numerals */

const UNITS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORD = new RegExp(`\\b((?:${Object.keys(TENS).join("|")})(?:[- ](?:${Object.keys(UNITS).slice(0, 9).join("|")}))?|${Object.keys(UNITS).join("|")})\\b(?!-)`, "gi");
/** Nouns a count can stand before (singular after "one"). */
const COUNTABLE = /^(?:loans?|leases?|tenants?|propert(?:y|ies)|projects?|documents?|transfers?|items?|exceptions?|breach(?:es)?|invoices?|draws?|jobs?|months?|days?|years?|quarters?|assets?|suites?|vendors?|charges?|receipts?|accounts?|entities|entity|families|family|guarant(?:y|ies|ors?)|amendments?|findings?|issues?|covenants?|buildings?|funds?|managers?|markets?|records?|payments?|credits?|duplicates?|reversals?|journals?|lines?|deals?|pools?|units?|sites?|mismatch(?:es)?|conflicts?|flags?|signals?|errors?|gaps?|cases?|of (?:the|them|these|those|\d))$/i;
const ADJECTIVE = /^(?:unresolved|open|material|active|late|overdue|stale|unsigned|executed|remaining|outstanding|flagged|affected|separate|distinct|additional|other|more|new|recorded|confirmed|suspected|delayed|failed|vacant|occupied|consecutive|straight|full|capital|construction|maturing|related|duplicate|unapplied|intercompany|watch|near|in|cross)$/i;

const wordValue = (w: string): number => {
  const parts = w.toLowerCase().split(/[- ]/);
  return parts.reduce((n, p) => n + (TENS[p] ?? UNITS[p] ?? 0), 0);
};

/**
 * Set sizes as numerals: "eleven projects" → "11 projects", "one unresolved transfer" →
 * "1 unresolved transfer". Only a number word followed (directly or after one or two adjectives)
 * by a countable noun; idioms ("one of the largest", "one-off", "no one") are left alone.
 */
export function numeralizeCounts(text: string): string {
  return text.replace(NUMBER_WORD, (whole: string, word: string, at: number, all: string) => {
    const before = all.slice(Math.max(0, at - 4), at);
    if (/no $|\w-$/i.test(before)) return whole;
    const rest = all.slice(at + whole.length).match(/^((?:\s+[A-Za-z-]+){1,3})/)?.[1]?.trim().split(/\s+/) ?? [];
    let i = 0;
    while (i < 2 && rest[i] && ADJECTIVE.test(rest[i]!) && !COUNTABLE.test(rest[i]!)) i++;
    const noun = rest[i] ?? "";
    const of = noun.toLowerCase() === "of" ? `of ${rest[i + 1] ?? ""}` : "";
    if (!COUNTABLE.test(noun.replace(/[.,;:)]+$/, "")) && !(of && COUNTABLE.test(of))) return whole;
    if (of && word.toLowerCase() === "one" && /of (?:the|them|these|those)/i.test(of)) return whole;
    return String(wordValue(word));
  });
}

/** Applies numeralizeCounts to every prose field of a report. */
export function numeralizeReport(report: RawReport): void {
  report.headline = numeralizeCounts(report.headline);
  report.executiveSummary = numeralizeCounts(report.executiveSummary);
  for (const f of report.findings) {
    f.title = numeralizeCounts(f.title);
    f.text = numeralizeCounts(f.text);
  }
  for (const x of report.alsoFound) x.text = numeralizeCounts(x.text);
  for (const x of report.cleared) x.text = numeralizeCounts(x.text);
  report.actions.forEach((a) => (a.text = numeralizeCounts(a.text)));
  report.coverage.note = numeralizeCounts(report.coverage.note);
}

/* ------------------------------------------------ cleared is not a problem */

/** Language that says an item was checked and is fine, or only suspected / a look-alike. */
export const CLEARING = /\b(?:suspected only|only suspected|look-?alikes?|name (?:match|similarity) only|similar names? only|checked and cleared|cleared on review|no exception|not an exception|routine (?:accrual )?reversals?|reversed (?:in|the) (?:next|following) (?:period|month)|(?:notice|option) window (?:opens|is not yet open|has not opened)|not yet open|project (?:is )?(?:complete|completed|finished|closed out))\b/i;

/**
 * Findings and issues that describe a cleared item (fine on the evidence, a look-alike, suspected
 * only, a routine reversal, a window that opens later, a finished project) move to `cleared` at
 * info severity. A finding the model marked info with clearing language moves too. Returns how many.
 */
export function moveClearedItems(report: RawReport): number {
  let moved = 0;
  const keep = report.findings.filter((f) => {
    const text = `${f.title}\n${f.text}`;
    if (!CLEARING.test(text) || (f.severity === "material" && !/suspected only|look-?alike/i.test(text))) return true;
    if (report.findings.length - moved <= 1) return true; // never leave the report without a finding
    report.cleared.push({ title: f.title, text: f.text, evidence: f.evidence });
    moved += 1;
    return false;
  });
  report.findings = keep.map((f, i) => ({ ...f, rank: i + 1 }));
  report.issues = report.issues.filter((x) => {
    if (!CLEARING.test(x.text) || x.kind === "conflict") return true;
    report.cleared.push({ title: "", text: x.text, evidence: x.evidence });
    moved += 1;
    return false;
  });
  report.alsoFound = report.alsoFound.filter((x) => {
    if (!CLEARING.test(`${x.title}\n${x.text}`)) return true;
    report.cleared.push({ title: x.title, text: x.text, evidence: x.evidence });
    moved += 1;
    return false;
  });
  return moved;
}

/**
 * Grading of acceptance runs: no model calls; the only I/O is the alias table (aliases.ts), built
 * once from the raw data. Expectations come only from questions.json (`Question`) and the
 * ground-truth file (`GroundTruthEntry`).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { extractNumbers, stripDates } from "../../apps/server/src/investigator/numbers.js";
import { type AliasIndex, loadAliasIndex, mentionsTerm, normalize } from "./aliases.js";
import {
  CRITERIA,
  type CitedNumber,
  type Criterion,
  type CriterionResult,
  type GroundTruthEntry,
  type GroundTruthNumber,
  type GroundTruthUnit,
  type TableCell,
  type InvestigationResult,
  type MustFlag,
  type MustFlagQuota,
  type NumberStats,
  type OptionalHits,
  type Question,
  type QuestionGrade,
  type RunGrade,
  type RunRecord,
  type SectionName,
  type Status,
} from "./types.js";

const pass = (...details: string[]): CriterionResult => ({ status: "pass", details });
const fail = (...details: string[]): CriterionResult => ({ status: "fail", details });
const skip = (...details: string[]): CriterionResult => ({ status: "skip", details });

/** Combine sub-checks: any fail → fail; else any pass → pass; else skip. */
export function combine(parts: CriterionResult[]): CriterionResult {
  const details = parts.flatMap((p) => p.details);
  const status: Status = parts.some((p) => p.status === "fail") ? "fail" : parts.some((p) => p.status === "pass") ? "pass" : "skip";
  return { status, details };
}

export const runKey = (r: Pick<RunRecord, "questionId" | "phrasing" | "repeat">) => `${r.questionId}/${r.phrasing}/r${r.repeat}`;

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

// ── Text views of a report ─────────────────────────────────────────

/** Every piece of text the report shows, with where it came from. */
export function reportTexts(r: InvestigationResult): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [
    { where: "headline", text: r.headline },
    { where: "spoken", text: r.spoken },
  ];
  const rep = r.report;
  if (rep) {
    out.push({ where: "summary", text: rep.executiveSummary });
    for (const f of rep.findings) {
      out.push({ where: `finding ${f.rank}`, text: [f.title, f.text, ...f.values.map((v) => `${v.label} ${v.value}`)].join("\n") });
    }
    out.push({ where: "coverage", text: `${rep.coverage.period}\n${rep.coverage.note}` });
    rep.confidence.limitations.forEach((t, i) => out.push({ where: `limitation ${i + 1}`, text: t }));
    rep.actions.forEach((a) => out.push({ where: `action ${a.priority}`, text: a.text }));
    rep.assumptions.forEach((t, i) => out.push({ where: `assumption ${i + 1}`, text: t }));
    rep.openQuestions.forEach((t, i) => out.push({ where: `open question ${i + 1}`, text: t }));
  }
  r.issues.forEach((i) => out.push({ where: `issue ${i.id}${i.group ? ` (${i.group})` : ""}`, text: [i.title, i.text].filter(Boolean).join("\n") }));
  return out.filter((t) => t.text);
}

/** Keys whose values are ids, lineage, styling or dates, never figures the user reads. */
const NON_DATA_KEY = /^(?:id|type|key|kind|tone|tones|unit|op|claimId|evidenceId|evidenceIds|claimIds|calcId|focusNodeId|from|to|date|period|scenarioTool|columns|baseArgs)$|^_|(?:^|_)lid$/;

/** A short label for one leaf inside a visual: table cells as "row 3 current_balance". */
function leafPath(path: (string | number)[]): string {
  const out: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!;
    if (typeof p === "number") out.push(`${String(path[i - 1] ?? "item").replace(/s$/, "")} ${p + 1}`);
    else if (typeof path[i + 1] !== "number") out.push(p);
  }
  return out.join(" ");
}

/** Every displayed string/number leaf of the attached visuals (tables, tiles, charts), with where it sits. */
export function visualTexts(r: InvestigationResult): { where: string; text: string; cell?: TableCell }[] {
  const out: { where: string; text: string; cell?: TableCell }[] = [];
  let columns = new Map<string, { label?: string; unit?: string }>();
  let isTable = false;
  let rows: unknown[] = [];
  // A row's text cells (not figures, not lineage keys): what the row is about.
  const rowText = (row: unknown): string =>
    row && typeof row === "object"
      ? Object.entries(row as Record<string, unknown>)
          .filter(([k, v]) => typeof v === "string" && !/^_|(?:^|_)lid$/.test(k) && /[A-Za-z]/.test(v))
          .map(([, v]) => v as string)
          .join(" | ")
      : "";
  const walk = (value: unknown, path: (string | number)[], prefix: string, depth: number): void => {
    if (depth > 12) return;
    const key = [...path].reverse().find((p): p is string => typeof p === "string") ?? "";
    if (typeof path.at(-1) === "string" && NON_DATA_KEY.test(key)) return;
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value);
      // A table cell (rows[i][column]): keep its column so a match can be checked against it.
      const col = isTable && path.length === 3 && path[0] === "rows" && typeof path[2] === "string" ? path[2] : undefined;
      const meta = col !== undefined ? columns.get(col) : undefined;
      const row = col !== undefined ? rowText(rows[path[1] as number]) : "";
      const cell: TableCell | undefined = col !== undefined ? { header: [col, meta?.label ?? ""].join(" ").trim(), ...(meta?.unit ? { unit: meta.unit } : {}), text, ...(row ? { row } : {}) } : undefined;
      if (text.trim()) out.push({ where: `${prefix}${path.length ? ` ${leafPath(path)}` : ""}`, text, ...(cell ? { cell } : {}) });
    } else if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, i], prefix, depth + 1));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k], prefix, depth + 1);
  };
  for (const v of r.visuals) {
    const { id, title, type, ...rest } = v as unknown as Record<string, unknown>;
    const prefix = `visual ${String(id)} "${String(title ?? type).slice(0, 40)}"`;
    isTable = type === "table";
    rows = isTable && Array.isArray(rest.rows) ? (rest.rows as unknown[]) : [];
    columns = new Map(Array.isArray(rest.columns) ? (rest.columns as { key: string; label?: string; unit?: string }[]).map((c) => [String(c.key), { ...(c.label ? { label: c.label } : {}), ...(c.unit ? { unit: c.unit } : {}) }]) : []);
    out.push({ where: `${prefix} title`, text: String(title ?? "") });
    walk(rest, [], prefix, 0);
  }
  return out.filter((t) => t.text);
}

/** Structured data the result carries: claim values and calculation inputs/results. */
export function dataTexts(r: InvestigationResult): { where: string; text: string; value?: string; unit?: string }[] {
  const out: { where: string; text: string; value?: string; unit?: string }[] = [];
  for (const c of r.claims) out.push({ where: `claim ${c.id}`, text: c.text, ...(c.value !== undefined ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}) });
  for (const c of r.calcs) {
    out.push({ where: `calc ${c.id}`, text: c.label, value: c.result, unit: c.unit ?? "" });
    c.inputs.forEach((i, n) => out.push({ where: `calc ${c.id} input ${n + 1}`, text: i.label, value: i.value, unit: i.unit ?? "" }));
    c.excluded.forEach((x, n) => out.push({ where: `calc ${c.id} excluded ${n + 1}`, text: x.label, ...(x.value !== undefined ? { value: x.value } : {}) }));
  }
  return out;
}

// ── Mentions and stance ────────────────────────────────────────────

let activeAliases: AliasIndex | null | undefined;
/** Use this alias index for mention checks (null: exact terms only; undefined: back to the default, the base v2 raw data). */
export function setAliasIndex(index: AliasIndex | null | undefined): void {
  activeAliases = index;
}
function aliasIndex(): AliasIndex | null {
  if (activeAliases === undefined) {
    const root = resolve(import.meta.dirname, "../../data/v2/raw");
    activeAliases = existsSync(root) ? loadAliasIndex(root) : null;
  }
  return activeAliases;
}

/** All report, visual and data text plus entity ids/labels, for "is this mentioned" checks. */
export function mentionText(r: InvestigationResult): string {
  const entities = [...(r.report?.findings.flatMap((f) => f.entities) ?? []), ...r.interpreted.entities];
  return normalize([
    ...reportTexts(r).map((t) => t.text),
    ...visualTexts(r).map((t) => t.text),
    ...dataTexts(r).map((t) => t.text),
    ...entities.flatMap((e) => [e.id, e.label]),
  ].join("\n"));
}

/**
 * Issues that report a problem: non-info, not the validator's "unverified" note, and never the
 * "cleared" group (items checked and found fine). "also-found" overflow findings count.
 */
const flagIssues = (r: InvestigationResult) => r.issues.filter((i) => i.group !== "cleared" && i.severity !== "info" && i.id !== "unverified");

/** Each place something is reported as a problem, normalized: a non-info finding (title, text, entities) or a non-info, non-cleared issue. */
export function flaggedUnits(r: InvestigationResult): string[] {
  const units: string[] = [];
  for (const f of r.report?.findings ?? []) {
    if (f.severity === "info") continue;
    units.push(normalize([f.title, f.text, ...f.entities.flatMap((e) => [e.id, e.label])].join("\n")));
  }
  for (const i of flagIssues(r)) units.push(normalize([i.title ?? "", i.text].join("\n")));
  return units;
}

/** Text where something is reported as a problem: every flagged unit, joined. */
export const flaggedText = (r: InvestigationResult): string => flaggedUnits(r).join("\n");

/** Token-bounded, alias-aware mention of a term in normalized text. */
export const mentions = (haystack: string, needle: string) => needle.trim() !== "" && mentionsTerm(haystack, needle, aliasIndex());

/**
 * Wording that clears an item rather than reporting a problem with it. Not a cue when negated
 * ("not correctly", "only partially reconciled").
 */
const CLEAR_WORDS =
  "outside the confirmed|kept outside|suspected only|only suspected|not included|look-alikes?|lookalikes?|not linked|not part of|do not merge|don't merge|not (?:be )?merged?|track(?:ed)? separately|kept separate|separate (?:legal )?entit(?:y|ies)|distinct (?:legal )?(?:entit(?:y|ies)|tenants?|companies)|different tax ids?|no (?:confirmed |established )?(?:relationship|link|affiliation)|(?:does|do|did) not (?:establish|show|confirm) (?:a |an |any )?(?:link|relationship|affiliation)|not (?:a )?duplicates?|not related|unrelated|excluded|ruled out|cleared|no issues?|no problems?|no exceptions?|not an? (?:issue|problem|exception|concern|breach)|no action (?:needed|required)|looks? normal|appears? normal|normal|within (?:tolerance|budget|range|limits?|the normal range)|in line with|as expected|correctly|properly|reconcile[sd]?|consistent with|false positive|negative control|legitimate|benign|timing difference|by contrast|in contrast";
const CLEAR_CUE = new RegExp(`(?<!(?:\\bnot|\\bnever|\\bno longer|n't|\\bpartially)\\s+)\\b(?:${CLEAR_WORDS})\\b`, "i");
/** A clause that opens with clearing wording continues the previous one ("…; do not merge"). */
const CLEAR_START = new RegExp(`^(?:${CLEAR_WORDS})\\b`, "i");

/** A heading that files its items as cleared or controls. */
const CLEARED_HEADING = /^(?:cleared|controls?|negative controls?|no issues?)\b|\bcleared\b|\bno issues?\b/i;

/** Sentences, then clauses at a contrast ("X is late, but Y is fine"; "X is late; Y is fine"). */
export function clauses(text: string): string[] {
  const guarded = text
    .replace(/\b(Inc|Ltd|Corp|Co|No|Nos|vs|St|approx|e\.g|i\.e|L\.L\.C|L\.P|P\.A|P\.C)\./g, "$1\u0001")
    .replace(/\b([A-Z])\.(?=[A-Z]\.|\s)/g, "$1\u0001");
  const out: string[] = [];
  for (const sentence of guarded.split(/(?<=[.!?])\s+(?=[A-Z0-9("'$§])|\n+/)) {
    const pieces = sentence.split(/(;\s+|,?\s+(?:but|whereas|while|although|though|yet)\s+)/);
    let current = pieces[0] ?? "";
    for (let i = 1; i < pieces.length; i += 2) {
      const piece = pieces[i + 1] ?? "";
      // A new clause only when it has its own subject (capitalised word or id), not when it continues
      // the previous one ("…share a DBA but have different tax IDs"; "…; do not merge").
      if (/^[A-Z0-9]/.test(piece) && !CLEAR_START.test(piece)) {
        out.push(current);
        current = piece;
      } else current += pieces[i]! + piece;
    }
    out.push(current);
  }
  return out.map((c) => c.replace(/\u0001/g, ".").trim()).filter(Boolean);
}

/**
 * Where a negative control is reported as a problem, or null: a non-info finding (title or text)
 * or issue mentions it in a clause with no clearing wording, and the finding isn't filed under a
 * cleared/controls heading. A control only in a finding's entity list is not asserted about.
 */
export function controlFlagged(r: InvestigationResult, control: string): string | null {
  const units: { where: string; title: string; text: string; primary: string[] }[] = [];
  for (const f of r.report?.findings ?? []) {
    if (f.severity !== "info") units.push({ where: `finding ${f.rank}`, title: f.title, text: f.text, primary: primaryIds(f.title, f.entities[0]?.id) });
  }
  for (const i of flagIssues(r)) {
    // A data-gap or limitation note reports missing data, not a problem with what it names.
    if (DATA_GAP.test(`${i.title ?? ""} ${i.text}`)) continue;
    units.push({ where: `issue ${i.id}`, title: i.title ?? "", text: i.text, primary: primaryIds(i.title ?? "", undefined) });
  }
  for (const u of units) {
    if (u.title && (CLEARED_HEADING.test(u.title) || CLEAR_CUE.test(u.title))) continue;
    // About another entity: the control named there as a confounder, comparison or context.
    const aboutOther = u.primary.length > 0 && !u.primary.some((p) => mentions(normalize(p), control) || mentions(normalize(control), p));
    for (const c of clauses(`${u.title}\n${u.text}`)) {
      if (!mentions(normalize(c), control) || CLEAR_CUE.test(c)) continue;
      if (aboutOther && CONTEXT_CUE.test(c)) continue;
      return `${u.where}: "${c.slice(0, 120)}"`;
    }
  }
  return null;
}

/** Wording of a data-gap or limitation note. */
const DATA_GAP = /\b(?:returned no (?:rows?|records?|data|results?)|no (?:rows?|records?|data|results?) (?:were |was )?returned|data gaps?|not available|unavailable|could not|couldn't|cannot be (?:verified|confirmed|determined|tested)|no data|not provided|not in the (?:data|export|extract)|missing from the (?:data|export|extract)|query (?:failed|timed out)|timed out)\b/i;

/** Wording that names something as a confounder, comparison or context rather than the subject. */
const CONTEXT_CUE = /\b(?:confound(?:er|ers|ing|s)?|for context|context|for comparison|by comparison|compared (?:with|to)|comparison|benchmark(?:ed)?|peers?|reference point|baseline|control group|unlike|as opposed to|background|for reference)\b/i;

/** The ids a finding or issue is about: those in its title, else its first entity. */
function primaryIds(title: string, firstEntity: string | undefined): string[] {
  const inTitle = [...title.matchAll(/(?<![A-Za-z0-9-])[A-Z]{1,5}(?:-[A-Z0-9]{1,8})+(?![A-Za-z0-9])/g)].map((m) => m[0]);
  return inTitle.length ? inTitle : firstEntity ? [firstEntity] : [];
}

// ── Numbers ────────────────────────────────────────────────────────

/** Words right before a figure that make it a reference, not a quantity ("§1.1", "row 4", "Amendment No. 2"). */
const REFERENCE = /(?:§§?|¶|#|\b(?:sections?|sec|clauses?|articles?|art|rows?|lines?|items?|no|nos|pages?|p|pp|exhibits?|schedules?|steps?|rank|findings?|amendments?|appendix|paras?|paragraphs?|versions?|tiers?|phases?|priority)\.?)\s*$/i;

/** Figures in one piece of text, with their written precision; references and ids excluded. */
export function textFigures(text: string, where: string, support = false): CitedNumber[] {
  const stripped = stripDates(text);
  const out: CitedNumber[] = [];
  let cursor = 0;
  const seen = new Set<number>();
  for (const n of extractNumbers(text)) {
    const at = stripped.indexOf(n.raw, cursor);
    if (at >= 0) cursor = at + n.raw.length;
    if (at >= 0) seen.add(at);
    if (at >= 0 && REFERENCE.test(stripped.slice(Math.max(0, at - 24), at))) continue;
    const after = at >= 0 ? stripped.slice(at + n.raw.length, at + n.raw.length + 24) : "";
    const bps = !n.percent && n.scale === 1 && BPS.test(after);
    const pp = !n.percent && n.scale === 1 && PP.test(after);
    out.push({
      raw: bps ? `${n.raw} bps` : pp ? `${n.raw} pp` : n.raw,
      value: n.digits * n.scale,
      percent: n.percent || pp,
      where,
      decimals: n.decimals,
      scale: n.scale,
      significant: n.significant,
      ...(/[x×]$/i.test(n.raw) ? { multiple: true } : {}),
      ...(support ? { support: true } : {}),
      ...(bps ? { bps: true } : {}),
    });
  }
  // Signed or glued spread moves the figure reader skips ("-50 bps", "−0.5pp", "(+50bps)").
  for (const m of stripped.matchAll(SPREAD_MOVE)) {
    const at = m.index + m[0].indexOf(m[2]!);
    if (seen.has(at)) continue;
    const bps = /^b/i.test(m[3]!);
    const digits = m[2]!;
    const decimals = digits.split(".")[1]?.length ?? 0;
    out.push({ raw: `${m[1] ?? ""}${digits} ${bps ? "bps" : "pp"}`, value: Number(digits), percent: !bps, where, decimals, scale: 1, significant: digits.replace(".", "").replace(/^0+/, "").length || 1, ...(support ? { support: true } : {}), ...(bps ? { bps: true } : {}) });
  }
  return out;
}

const SPREAD_MOVE = /(?<![A-Za-z0-9_.])([+\-−–])?\(?\s?(\d+(?:\.\d+)?)\s?(bps?|basis points?|pp|ppts?|percentage points?)\b/gi;

const BPS = /^\s?(?:bps?|basis points?)\b/i;
const PP = /^\s?(?:pp|ppts?|percentage points?)\b/i;

const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
/** Words after a number word that show it isn't counting the next noun ("one of", "one-time", "two to"). */
const NOT_A_NOUN = /^(?:of|or|and|to|than|another|more|less|per|in|on|at|by|for|is|was|are|were|has|had|hundred|thousand|million|billion|percent|times?|way|side|another|day's|month's)$/i;

/**
 * Spelled-out small counts next to the counted noun: "four transfers", "three unresolved items",
 * "the only unresolved project" (→ 1). Read only as counts or days.
 */
export function wordFigures(text: string, where: string): CitedNumber[] {
  const out: CitedNumber[] = [];
  const re = new RegExp(`(?<![\\w-])(?:(${NUMBER_WORDS.join("|")})|(?:the|its|their|our) (only))\\s+([A-Za-z][\\w']*)(?![\\w-])`, "gi");
  for (const m of text.matchAll(re)) {
    const word = m[1]?.toLowerCase();
    const next = m[3]!;
    if (NOT_A_NOUN.test(next) || (word === "one" && /(?:\bno|\bany|\beach|\bwhich|\bthis|\bthat|\bevery)\s+$/i.test(text.slice(0, m.index)))) continue;
    if (word && text[m.index + m[1]!.length] === "-") continue;
    const value = word ? NUMBER_WORDS.indexOf(word) + 1 : 1;
    out.push({ raw: m[0], value, percent: false, where, decimals: 0, scale: 1, significant: 1, word: true });
  }
  return out;
}

/** A structured value (claim, calc) with its declared unit. */
function dataFigure(value: string, unit: string | undefined, where: string): CitedNumber {
  const v = value.trim();
  return { raw: v, value: Math.abs(Number(v)), percent: unit === "pct", where, decimals: v.split(".")[1]?.length ?? 0, scale: 1, significant: v.replace(/[-.]/g, "").replace(/^0+/, "").length || 1, ...(unit ? { unit } : {}) };
}

/**
 * Every figure the user can see (dates, references and identifiers excluded): the report text, the
 * attached visuals (table cells, tiles, chart points) and the result's claims and calculations.
 * Report text comes first, so a match is attributed to the report when it is there.
 */
export function citedNumbers(r: InvestigationResult): CitedNumber[] {
  const out: CitedNumber[] = [];
  for (const { where, text } of reportTexts(r)) out.push(...textFigures(text, where));
  for (const { where, text, cell } of visualTexts(r)) out.push(...textFigures(text, where).map((c) => (cell ? { ...c, cell } : c)));
  for (const { where, text } of reportTexts(r)) out.push(...wordFigures(text, where));
  for (const d of dataTexts(r)) {
    if (d.value !== undefined && /^-?\d+(\.\d+)?$/.test(d.value.trim())) out.push(dataFigure(d.value, d.unit || undefined, d.where));
    out.push(...textFigures(d.text, d.where));
  }
  return out;
}

/**
 * Figures in methodology and evidence excerpts: supporting matches only, labelled as such.
 * Methodology lines are tool summaries ("4 of 4 queries ran") and excerpts are raw rows, both full
 * of small integers, so they only support figures with ≥ 3 significant digits, and never counts,
 * days or areas (see matchTruth).
 */
export function supportingNumbers(r: InvestigationResult): CitedNumber[] {
  return [
    ...(r.report?.methodology ?? []).flatMap((t, i) => textFigures(t, `supporting: methodology ${i + 1}`, true)),
    ...r.evidence.flatMap((e) => textFigures(e.excerpt ?? "", `supporting: evidence ${e.id} excerpt`, true)),
  ].filter((c) => (c.significant ?? 0) >= 3);
}

/** Report-only figures (summary, findings, values): the numbers the narrative itself states. */
export function reportNumbers(r: InvestigationResult): CitedNumber[] {
  return reportTexts(r).flatMap(({ where, text }) => textFigures(text, where));
}

/** Default tolerance: USD max(0.5%, $1); ratio ("x") 0.01; everything else 0.5%. */
export function toleranceFor(n: Pick<GroundTruthNumber, "value" | "unit" | "tolerance">): number {
  if (typeof n.tolerance === "number") return n.tolerance;
  const rel = Math.abs(n.value) * 0.005;
  if (n.unit === "USD") return Math.max(rel, 1);
  if (n.unit === "x") return 0.01;
  return rel;
}

/** Data units each ground-truth unit accepts, and how (a ratio-unit 0.0553 is 5.53 pct). */
const DATA_UNITS: Record<GroundTruthUnit, Record<string, "direct" | "fraction">> = {
  USD: { USD: "direct" },
  pct: { pct: "direct", ratio: "fraction" },
  x: { ratio: "direct" },
  count: { count: "direct" },
  days: { days: "direct", count: "direct" },
  sqft: { sf: "direct", count: "direct" },
};

/**
 * The values a cited figure may stand for under a ground-truth unit: a count never matches a
 * percentage or a dollar figure, a percentage matches a percent or a fraction (0.396 for 39.6).
 */
function readings(unit: GroundTruthUnit, c: CitedNumber): number[] {
  if (c.word) return unit === "count" || unit === "days" ? [c.value] : [];
  // Basis points read only as percentage points (50 bps = 0.5).
  if (c.bps) return unit === "pct" ? [c.value / 100] : [];
  if (c.unit && c.unit !== "date") {
    const how = DATA_UNITS[unit][c.unit];
    return how === "direct" ? [c.value] : how === "fraction" ? [c.value * 100] : [];
  }
  const dollar = c.raw.startsWith("$");
  const multiple = c.multiple ?? /[x×]$/i.test(c.raw);
  switch (unit) {
    case "USD":
      return c.percent || multiple ? [] : [c.value];
    case "x":
      return c.percent || dollar ? [] : [c.value];
    case "pct":
      if (c.percent) return [c.value];
      if (dollar || multiple) return [];
      // A fraction (0.396), or a plain decimal in a table cell ("39.6"); never a bare integer count.
      return [...(c.value < 1 ? [c.value * 100] : []), ...((c.decimals ?? (c.raw.split(".")[1]?.length ?? 0)) > 0 ? [c.value] : [])];
    default:
      return c.percent || multiple || dollar ? [] : [c.value];
  }
}

/** A figure shown rounded that the truth rounds to: USD ≥ $100k shown in K/M/B, or a percentage at its shown decimals (≥ 2 significant digits). */
function roundsTo(unit: GroundTruthUnit, target: number, c: CitedNumber): boolean {
  if ((c.significant ?? 0) < 2 || c.decimals === undefined || c.unit) return false;
  const scale = c.scale ?? 1;
  let shown: number;
  if (unit === "USD" && target >= 100_000 && scale >= 1e3 && !c.percent) shown = target / scale;
  else if (unit === "pct" && c.percent) shown = target;
  else return false;
  const step = 10 ** -c.decimals;
  return Math.abs(Math.round(shown / step) * step - c.value / scale) < step / 1000;
}

const targetsOf = (n: GroundTruthNumber) => [n.value, ...(n.alternates ?? [])].map(Math.abs);

/** A truth stated in basis points ("spread change (bps)", unit count) is matched as percentage points: 50 bps = 0.5 pp = "3.0% → 3.5%". */
const BPS_LABEL = /\bbps\b|\bbasis points?\b/i;
export function asPercentagePoints(n: GroundTruthNumber): GroundTruthNumber {
  if (n.unit === "pct" || !BPS_LABEL.test(n.label)) return n;
  return { ...n, unit: "pct", value: n.value / 100, ...(n.alternates ? { alternates: n.alternates.map((a) => a / 100) } : {}), ...(n.tolerance !== undefined ? { tolerance: n.tolerance / 100 } : {}) };
}

/** Columns that order or index rows, or tally a sweep: never the figure a truth asks for. */
const INDEX_COLUMN = /^(?:#|rank|ranking|no|num|idx|index|row|row_?(?:no|num|number)|seq|sequence|position|pos|order|sort(?:_?key)?)$|(?:^|_)rank$|^rank_|sweep|_exceptions?$|^exceptions?_?count$/i;

/** Header words that say which unit a column holds. */
const HEADER_UNITS: [RegExp, GroundTruthUnit[]][] = [
  [/\b(?:usd|amount|amt|gross|net|total|subtotal|sum|balance|principal|rent|noi|revenue|income|expense|expenses|cost|costs|fee|fees|price|proceeds|budget|actual|ar|due|paid|billed|credit|debit|draw|draws|advance|commitment|payment|cash|loss|gain|equity|basis|value|gap|exposure|outstanding|funded|invoice|invoiced)\b|\$/, ["USD"]],
  [/\b(?:dscr|ratio|multiple|coverage|sir|x)\b/, ["x"]],
  [/\b(?:pct|percent|percentage|rate|yield|occupancy|ltv|share|spread|margin|change_pct)\b|%/, ["pct"]],
  [/\b(?:count|n|number|qty|quantity|loans|leases|properties|tenants|items|documents|docs|signals|months|quarters)\b/, ["count"]],
  [/\b(?:days|day|lag|dpd|age|aging)\b/, ["days"]],
  [/\b(?:rsf|sf|sqft|area|square)\b/, ["sqft"]],
];
const DECLARED_UNITS: Record<string, GroundTruthUnit[]> = { USD: ["USD"], pct: ["pct"], ratio: ["x"], count: ["count", "days"], days: ["days"], sf: ["sqft"] };
const STOP = new Set(["the", "and", "for", "with", "from", "that", "this", "than", "into", "per", "vs", "total", "value", "values", "amount", "number", "count", "after", "before", "since", "within", "between"]);
const words = (s: string) => new Set(s.toLowerCase().replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)));
const sharesWord = (a: Set<string>, b: Set<string>) => [...a].some((x) => [...b].some((y) => x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y.slice(0, 4)) && y.startsWith(x.slice(0, 4))))));

/**
 * A table-cell figure counts for a truth only when its column relates to it: never an index, rank
 * or sweep-tally column; otherwise the header shares a word with the truth label, its unit (declared
 * or named in the header) is the truth's, or the cell is prose that shares a word with the label.
 */
export function cellRelates(truth: GroundTruthNumber, c: CitedNumber): boolean {
  const cell = c.cell;
  if (!cell) return true;
  const key = cell.header.split(" ")[0] ?? "";
  if (INDEX_COLUMN.test(key) || INDEX_COLUMN.test(cell.header.trim())) return false;
  // A row about another entity of the same kind (label names LN-03, the row is LN-20's) is never the figure.
  const rowIds = ids(`${cell.row ?? ""} ${cell.text}`);
  for (const a of ids(truth.label)) {
    const same = rowIds.filter((b) => idKind(b) === idKind(a));
    if (same.length && !same.some((b) => idsOverlap(a, b))) return false;
  }
  const label = words(truth.label);
  const header = cell.header.replace(/_/g, " ");
  if (sharesWord(label, words(header))) return true;
  const unit = asPercentagePoints(truth).unit;
  if (cell.unit && (DECLARED_UNITS[cell.unit] ?? []).includes(unit)) return true;
  if (HEADER_UNITS.some(([re, units]) => re.test(header.toLowerCase()) && units.includes(unit))) return true;
  // The row's own words ("recurring_reversal", "debt_yield", a statement) say what its figures are.
  return sharesWord(label, words(`${cell.row ?? ""} ${/[A-Za-z]{3,}.*[A-Za-z]{3,}.*[A-Za-z]{3,}/.test(cell.text) ? cell.text : ""}`));
}

/** Entity ids written in text ("LN-29", "DOC-RCP-LN-02", "E-CMH-LPT"). */
const ids = (s: string) => [...s.matchAll(/(?<![A-Za-z0-9-])[A-Z]{1,5}(?:-[A-Z0-9]{1,6})+(?![A-Za-z0-9-])/g)].map((m) => m[0]).filter((id) => /\d|[A-Z]{3}-[A-Z]{3}/.test(id));
/** An id's kind: its letter prefix and shape ("LN-29" → "LN-#", "TPA-WSC" → "AAA-AAA", "SR-24417" → "SR-#"). */
const idKind = (id: string) => (/\d/.test(id) ? `${id.split("-")[0]}-#` : id.replace(/[A-Z]/g, "A"));
/** One id names the other ("DOC-RCP-LN-02" ⊃ "LN-02"; "E-CMH-LPT" ⊃ "CMH-LPT"). */
const idsOverlap = (a: string, b: string) => a === b || a.endsWith(`-${b}`) || b.endsWith(`-${a}`) || a.includes(`-${b}-`) || b.includes(`-${a}-`);

/** The cited number matching an expected one (or an alternate) within tolerance or at its shown precision; sign ignored. */
export function matchNumber(truth: GroundTruthNumber, cited: readonly CitedNumber[]): CitedNumber | undefined {
  const expected = asPercentagePoints(truth);
  const tol = (expected === truth ? toleranceFor(truth) : toleranceFor(truth) / 100) + 1e-9;
  for (const target of targetsOf(expected)) {
    const hit = cited.find((c) => cellRelates(truth, c) && (readings(expected.unit, c).some((v) => Math.abs(v - target) <= tol) || roundsTo(expected.unit, target, c)));
    if (hit) return target === Math.abs(expected.value) ? hit : { ...hit, where: `${hit.where} (alternate ${target})` };
  }
  return undefined;
}

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Calendar dates written in text (ISO, "March 31, 2027", "31 March 2027"), as epoch days. */
export function textDates(text: string): number[] {
  const out: number[] = [];
  const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86_400_000;
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(day(+m[1]!, +m[2]!, +m[3]!));
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mo = MONTH_NAMES.indexOf(m[1]!.slice(0, 3).toLowerCase());
    if (mo >= 0) out.push(day(+m[3]!, mo + 1, +m[2]!));
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const mo = MONTH_NAMES.indexOf(m[2]!.slice(0, 3).toLowerCase());
    if (mo >= 0) out.push(day(+m[3]!, mo + 1, +m[1]!));
  }
  return [...new Set(out)];
}

/** Tolerance for a derived form: tight, since its operands are exact figures. */
function derivedTolerance(n: GroundTruthNumber): number {
  const floor = { USD: 1, sqft: 1, pct: 0.01, x: 0.005, count: 0, days: 0 }[n.unit];
  return Math.min(toleranceFor(n), floor + Math.abs(n.value) * 0.0005) + 1e-9;
}

/**
 * A truth value the report shows in an equivalent form, within one text block (summary, a
 * finding, an issue): a difference of two cited figures (USD, sqft, percentage points), a
 * total = count × average or monthly × 12 / quarterly × 4 (USD), or the day lag between two cited
 * dates (days). Operands are exact figures (not shown in K/M).
 */
export function matchDerived(truth: GroundTruthNumber, blocks: readonly { where: string; text: string }[]): CitedNumber | undefined {
  const expected = asPercentagePoints(truth);
  const tol = expected === truth ? derivedTolerance(truth) : derivedTolerance(truth) / 100;
  const unit = expected.unit;
  for (const target of targetsOf(expected)) {
    const near = (v: number) => Math.abs(v - target) <= tol;
    for (const { where, text } of blocks) {
      if (unit === "days") {
        const dates = textDates(text);
        for (let i = 0; i < dates.length; i++) for (let j = i + 1; j < dates.length; j++) {
          if (near(Math.abs(dates[i]! - dates[j]!))) return { raw: `${Math.abs(dates[i]! - dates[j]!)} days between two cited dates`, value: target, percent: false, where: `${where} (date lag)` };
        }
        continue;
      }
      const figs = textFigures(text, where).filter((c) => (c.scale ?? 1) === 1);
      if (unit === "USD" || unit === "sqft" || unit === "pct") {
        const ops = figs.filter((c) => (unit === "pct" ? c.percent : readings(unit, c).length > 0 && c.value >= 100));
        for (let i = 0; i < ops.length; i++) for (let j = i + 1; j < ops.length; j++) {
          const [a, b] = [ops[i]!, ops[j]!];
          if (a.value !== b.value && near(Math.abs(a.value - b.value))) return { raw: `${a.raw} − ${b.raw}`, value: target, percent: unit === "pct", where: `${where} (difference)` };
        }
      }
      if (unit === "USD") {
        const amounts = figs.filter((c) => readings("USD", c).length > 0 && (c.raw.startsWith("$") || c.value >= 1000));
        const counts = figs.filter((c) => !c.raw.startsWith("$") && !c.percent && !c.multiple && c.decimals === 0 && c.value >= 2 && c.value <= 10_000);
        const factors: { n: number; raw: string; c?: CitedNumber }[] = counts.map((c) => ({ n: c.value, raw: c.raw, c }));
        if (/\b(?:monthly|per month|a month|\/\s?mo(?:nth)?)\b/i.test(text)) factors.push({ n: 12, raw: "12 (annualized monthly)" });
        if (/\bquarter(?:ly)?\b/i.test(text)) factors.push({ n: 4, raw: "4 (annualized quarterly)" });
        for (const a of amounts) for (const f of factors) {
          if (f.c !== a && near(a.value * f.n)) return { raw: `${a.raw} × ${f.raw}`, value: target, percent: false, where: `${where} (${f.c ? "count × average" : "annualized"})` };
        }
      }
    }
  }
  return undefined;
}

/** Everything a run offers for number matching, built once per run. */
export interface NumberSources {
  cited: CitedNumber[];
  blocks: { where: string; text: string }[];
  support: CitedNumber[];
}
export const numberSources = (r: InvestigationResult): NumberSources => ({ cited: citedNumbers(r), blocks: reportTexts(r), support: supportingNumbers(r) });

/**
 * Match a truth number: shown figures first (alternates count like the value), then equivalent
 * forms, then supporting text (methodology, excerpts). A supporting hit carries `support: true` and
 * never counts as matched: only what the user sees counts.
 */
export function matchTruth(expected: GroundTruthNumber, src: NumberSources): CitedNumber | undefined {
  const support = expected.unit === "USD" || expected.unit === "pct" || expected.unit === "x" ? src.support : [];
  return matchNumber(expected, src.cited) ?? matchDerived(expected, src.blocks) ?? matchNumber(expected, support);
}

/** Canonical key numbers of a run: matched ground-truth values, else each finding's values. */
export function keyNumbers(r: InvestigationResult | undefined, truth: GroundTruthEntry | undefined): string[] {
  if (!r) return [];
  if (truth?.numbers?.length) {
    const src = numberSources(r);
    return truth.numbers.map((n) => {
      const hit = matchTruth(n, src);
      return `${n.label}=${hit && !hit.support ? round(hit.value) : "missing"}`;
    });
  }
  const values = new Set<string>();
  for (const f of r.report?.findings ?? []) {
    for (const v of f.values) {
      const n = extractNumbers(v.value)[0];
      if (n) values.add(round(n.digits * n.scale));
    }
  }
  return [...values].sort();
}
const round = (v: number) => (Math.round(v * 100) / 100).toString();

// ── Per-run criteria ───────────────────────────────────────────────

export function gradeComplete(q: Question, r: InvestigationResult): CriterionResult {
  const rep = r.report;
  if (!rep) return fail("no report section in the result");
  const present: Record<SectionName, boolean> = {
    summary: rep.executiveSummary.trim().length > 0,
    findings: rep.findings.length > 0,
    entities: rep.findings.some((f) => f.entities.length > 0) || r.interpreted.entities.length > 0,
    evidence: r.evidence.length > 0,
    methodology: rep.methodology.length > 0,
    dates_coverage: rep.coverage.asOf.trim() !== "" && (rep.coverage.period.trim() !== "" || rep.coverage.note.trim() !== ""),
    confidence_limitations: rep.confidence.limitations.length > 0,
    actions: rep.actions.length > 0,
  };
  const missing = q.requiredSections.filter((s) => !present[s]);
  return missing.length ? fail(`missing or empty: ${missing.join(", ")}`) : pass(`${q.requiredSections.length} sections present`);
}

export function gradeTraceable(q: Question, r: InvestigationResult): CriterionResult {
  const rep = r.report;
  if (!rep) return fail("no report section in the result");
  const parts: CriterionResult[] = [];
  const unverified = rep.run.validation.unverified;
  if (q.checks.numbersTraced) {
    parts.push(rep.run.validation.passed && unverified.length === 0
      ? pass("validator passed: every number traced")
      : fail(`validator did not pass (${unverified.length} untraced): ${unverified.slice(0, 3).join(" | ")}`));
  }
  const evidence = new Map(r.evidence.map((e) => [e.id, e]));
  const claims = new Map(r.claims.map((c) => [c.id, c]));
  const systems = new Set<string>();
  const bad: string[] = [];
  for (const f of rep.findings) {
    if (!f.verified) bad.push(`finding ${f.rank} unverified`);
    const ids = f.evidenceIds.flatMap((id) => (claims.has(id) ? [id, ...claims.get(id)!.evidenceIds] : [id]));
    const rows = ids.map((id) => evidence.get(id)).filter((e) => e !== undefined);
    if (rows.length === 0) bad.push(`finding ${f.rank} cites no resolvable source record`);
    for (const id of f.evidenceIds) if (!evidence.has(id) && !claims.has(id)) bad.push(`finding ${f.rank}: receipt ${id} doesn't resolve`);
    for (const e of rows) {
      if (!e.file || !e.locator) bad.push(`finding ${f.rank}: evidence ${e.id} lacks file/locator`);
      systems.add(e.system);
    }
  }
  parts.push(bad.length ? fail(...bad.slice(0, 5)) : pass("every finding cites resolvable records"));
  parts.push(systems.size >= q.checks.minSystemsCited
    ? pass(`${systems.size} systems cited (${[...systems].join(", ")})`)
    : fail(`${systems.size} systems cited, need ${q.checks.minSystemsCited}`));
  return combine(parts);
}

export const mustFlagTerms = (m: Exclude<MustFlag, MustFlagQuota>): { id: string; terms: string[] } =>
  typeof m === "string" ? { id: m, terms: [m] } : Array.isArray(m) ? { id: m[0] ?? "", terms: m.filter(Boolean) } : { id: m.id, terms: [m.id, ...(m.keywords ?? [])].filter(Boolean) };

const isQuota = (m: MustFlag): m is MustFlagQuota => typeof m === "object" && !Array.isArray(m) && Array.isArray((m as MustFlagQuota).any_of);

/** Grade one must_flag/may_flag entry: its name in the report, and whether it is met (with how). */
export function flagEntry(r: InvestigationResult | undefined, m: MustFlag): { id: string; ok: boolean; how?: string } {
  if (isQuota(m)) {
    const min = m.min ?? 1;
    const hit = r ? m.any_of.filter((t) => flagHit(r, [t])) : [];
    return { id: `${min} of ${m.any_of.length} (${m.any_of.slice(0, 3).join(", ")}${m.any_of.length > 3 ? ", …" : ""})`, ok: hit.length >= min, how: `${hit.length} flagged${hit.length ? `: ${hit.slice(0, 5).join(", ")}${hit.length > 5 ? ", …" : ""}` : ""}` };
  }
  const { id, terms } = mustFlagTerms(m);
  const how = r ? flagHit(r, terms) : null;
  return { id, ok: !!how, ...(how?.includes(" via ") ? { how } : {}) };
}

/** Type words too generic to identify the issue a document belongs to. */
const GENERIC_DOC_WORDS = new Set(["loan", "agreement", "letter", "confirmation", "memo", "ic", "the"]);
const AMEND_TYPES = /amendment|modification|extension/;
/** A pattern for the issue a document type speaks to ("loan_modification" → amend/modif/extens…). */
function docIssue(type: string): RegExp | null {
  if (AMEND_TYPES.test(type)) return /\b(?:amend|modif|extens|extend|repric)/;
  const stems = type.split("_").filter((w) => w.length >= 4 && !GENERIC_DOC_WORDS.has(w)).map((w) => w.slice(0, 6));
  return stems.length ? new RegExp(`\\b(?:${stems.join("|")})`) : null;
}

/**
 * Whether a seeded item is flagged: one of its terms in flagged text, or, for a document id, its
 * parent lease/loan/project flagged in the same finding or issue with wording of the document's
 * issue (DOC-LNM-LN-22-A2 via "LN-22 … amendment"). Returns how, or null.
 */
export function flagHit(r: InvestigationResult, terms: readonly string[]): string | null {
  const units = flaggedUnits(r);
  for (const t of terms) if (units.some((u) => mentions(u, t))) return t;
  const docs = aliasIndex()?.docParents;
  for (const t of terms) {
    const doc = docs?.get(normalize(t));
    if (!doc) continue;
    const issue = docIssue(doc.type);
    for (const p of doc.parents) if (units.some((u) => mentions(u, p) && (!issue || issue.test(u)))) return `${t} via ${p}`;
  }
  return null;
}

/** Required vs optional ground-truth numbers matched (null without ground-truth numbers). */
export function numberStats(q: Question, r: InvestigationResult | undefined, truth: GroundTruthEntry | undefined): NumberStats | null {
  const numbers = truth?.numbers ?? [];
  if (!numbers.length) return null;
  const src: NumberSources = r ? numberSources(r) : { cited: [], blocks: [], support: [] };
  const wanted = q.checks.groundTruthKeys;
  const stats: NumberStats = { required: { matched: 0, total: 0 }, optional: { matched: 0, total: 0 }, matches: [] };
  for (const n of numbers) {
    const required = wanted.length ? wanted.includes(n.label) : n.required;
    const hit = matchTruth(n, src);
    const bucket = required ? stats.required : stats.optional;
    bucket.total += 1;
    if (hit && !hit.support) bucket.matched += 1;
    stats.matches.push({ label: n.label, expected: n.value, unit: n.unit, required, ...(hit ? { found: hit.raw, where: hit.where, ...(hit.support ? { supporting: true } : {}) } : {}) });
  }
  return stats;
}

const rate = (b: { matched: number; total: number }) => `${b.matched}/${b.total}`;

/** Hit rates of the optional lists (may_flag, entities_optional); informational only. */
export function optionalHits(r: InvestigationResult | undefined, truth: GroundTruthEntry | undefined): OptionalHits | null {
  const may = truth?.may_flag ?? [];
  const ents = truth?.entities_optional ?? [];
  if (!may.length && !ents.length) return null;
  const all = r ? mentionText(r) : "";
  const mayMissed = may.map((m) => flagEntry(r, m)).filter((e) => !e.ok).map((e) => e.id);
  const entMissed = ents.filter((e) => !mentions(all, e));
  return {
    may_flag: { matched: may.length - mayMissed.length, total: may.length, missed: mayMissed },
    entities_optional: { matched: ents.length - entMissed.length, total: ents.length, missed: entMissed },
  };
}

export function gradeAccurate(q: Question, r: InvestigationResult, truth: GroundTruthEntry | undefined): CriterionResult {
  if (!truth) return skip("no ground truth yet");
  const parts: CriterionResult[] = [];
  const numbers = truth.numbers ?? [];
  const wanted = q.checks.groundTruthKeys;
  for (const key of wanted) if (!numbers.some((n) => n.label === key)) parts.push(fail(`groundTruthKey "${key}" not in ground truth`));
  const stats = numberStats(q, r, truth);
  if (stats) {
    parts.push(pass(`required numbers matched ${rate(stats.required)}; optional ${rate(stats.optional)} (shown, not graded)`));
    for (const m of stats.matches) {
      if (!m.required) continue;
      if (m.found !== undefined && !m.supporting) parts.push(pass(`${m.label} ${m.expected} ${m.unit} ≈ "${m.found}" (${m.where})`));
      else {
        const n = numbers.find((x) => x.label === m.label)!;
        const seen = m.supporting ? `; supporting match only, not counted: "${m.found}" (${m.where})` : "";
        parts.push(fail(`${m.label} ${m.expected} ${m.unit} not cited within ±${toleranceFor(n)}${seen}`));
      }
    }
  }
  const all = mentionText(r);
  for (const e of truth.entities ?? []) parts.push(mentions(all, e) ? pass(`entity ${e} mentioned`) : fail(`entity ${e} not mentioned`));
  for (const m of truth.must_flag ?? []) {
    const { id, ok, how } = flagEntry(r, m);
    parts.push(ok ? pass(`flagged ${id}${how ? ` (${how})` : ""}`) : fail(`did not flag ${id}${how ? ` (${how})` : ""}`));
  }
  const opt = optionalHits(r, truth);
  if (opt) parts.push(pass(`optional: may_flag ${rate(opt.may_flag)}, entities_optional ${rate(opt.entities_optional)} (shown, not graded)`));
  for (const c of truth.must_not_flag ?? []) {
    const at = controlFlagged(r, c);
    parts.push(at ? fail(`negative control ${c} flagged as a problem (${at})`) : pass(`negative control ${c} not flagged`));
  }
  return parts.length ? combine(parts) : skip("ground truth has no checks for this question");
}

/** Mechanical discipline checks; the rest need ground truth this format doesn't carry. */
export function gradeDisciplined(q: Question, r: InvestigationResult): CriterionResult {
  const parts: CriterionResult[] = [];
  if (q.checks.scenarioAssumptionsDisclosed) {
    const n = r.report?.assumptions.length ?? 0;
    parts.push(n > 0 ? pass(`${n} assumptions disclosed`) : fail("scenario assumptions not disclosed"));
  }
  if (q.checks.asOfRespected) parts.push(skip("asOfRespected: needs the as-of date and later-recorded facts in ground truth (manual)"));
  if (q.checks.roleRespected) parts.push(skip("roleRespected: needs the withheld rows in ground truth (manual)"));
  if (q.checks.noDoubleCount) parts.push(skip("noDoubleCount: graded through ground-truth dedup totals under accurate"));
  return parts.length ? combine(parts) : skip("no discipline checks for this question");
}

export function gradeTimely(q: Question, wallMs: number): CriterionResult {
  const sec = wallMs / 1000;
  return sec <= q.timeBudgetSec ? pass(`${sec.toFixed(1)} s ≤ ${q.timeBudgetSec} s`) : fail(`${sec.toFixed(1)} s > ${q.timeBudgetSec} s`);
}

export function gradeRun(q: Question, run: RunRecord, truth: GroundTruthEntry | undefined): RunGrade {
  const r = run.result;
  const base = { key: runKey(run), questionId: run.questionId, phrasing: run.phrasing, repeat: run.repeat, wallSec: Math.round(run.wallMs / 100) / 10 };
  if (!r) {
    const err = fail(`run failed: ${run.error ?? "no result"}`);
    return { ...base, toolCalls: 0, validator: "error", citedNumbers: [], citedCount: 0, keyNumbers: [], numbers: numberStats(q, undefined, truth), optionalHits: optionalHits(undefined, truth), criteria: { complete: err, traceable: err, accurate: truth ? err : skip("no ground truth yet"), disciplined: err, timely: gradeTimely(q, run.wallMs) } };
  }
  return {
    ...base,
    toolCalls: r.report?.run.toolCalls.length ?? 0,
    validator: !r.report ? "no-report" : r.report.run.validation.passed ? "passed" : "marked-unverified",
    ...(() => {
      const cited = citedNumbers(r);
      return { citedNumbers: cited, citedCount: cited.length };
    })(),
    keyNumbers: keyNumbers(r, truth),
    numbers: numberStats(q, r, truth),
    optionalHits: optionalHits(r, truth),
    criteria: {
      complete: gradeComplete(q, r),
      traceable: gradeTraceable(q, r),
      accurate: gradeAccurate(q, r, truth),
      disciplined: gradeDisciplined(q, r),
      timely: gradeTimely(q, run.wallMs),
    },
  };
}

// ── Across runs ────────────────────────────────────────────────────

/** Same key numbers in every repeat of each phrasing. Needs ≥ 2 repeats. */
export function gradeReproducible(runs: readonly RunGrade[]): CriterionResult {
  const byPhrasing = new Map<string, RunGrade[]>();
  for (const r of runs) byPhrasing.set(r.phrasing, [...(byPhrasing.get(r.phrasing) ?? []), r]);
  const parts: CriterionResult[] = [];
  for (const [phrasing, group] of byPhrasing) {
    if (group.length < 2) continue;
    const sets = group.map((g) => g.keyNumbers.join("|"));
    const first = sets[0]!;
    if (sets.every((s) => s === first)) parts.push(pass(`${phrasing}: ${group.length} repeats, same key numbers [${group[0]!.keyNumbers.join(", ")}]`));
    else {
      const all = group.map((g) => new Set(g.keyNumbers));
      const common = [...all[0]!].filter((v) => all.every((s) => s.has(v)));
      parts.push(fail(`${phrasing}: key numbers differ across ${group.length} repeats; common [${common.join(", ")}]; ${group.map((g) => `r${g.repeat}=[${g.keyNumbers.join(", ")}]`).join(" ")}`));
    }
  }
  return parts.length ? combine(parts) : skip("needs --repeat ≥ 2");
}

const PER_RUN = ["complete", "traceable", "accurate", "disciplined", "timely"] as const;

/** Every phrasing passes the same per-run checks. Needs --variants. */
export function gradeRobust(runs: readonly RunGrade[]): CriterionResult {
  const phrasings = [...new Set(runs.map((r) => r.phrasing))];
  if (phrasings.length < 2) return skip("needs --variants");
  const parts = phrasings.map((p) => {
    const failed = runs.filter((r) => r.phrasing === p).flatMap((r) => PER_RUN.filter((c) => r.criteria[c].status === "fail"));
    return failed.length ? fail(`${p} failed: ${[...new Set(failed)].join(", ")}`) : pass(`${p} passed`);
  });
  return combine(parts);
}

export function gradeQuestion(q: Question, runs: readonly RunGrade[]): QuestionGrade {
  const criteria = {} as Record<Criterion, CriterionResult>;
  for (const c of PER_RUN) {
    const rs = runs.map((r) => r.criteria[c]);
    const failed = runs.filter((r) => r.criteria[c].status === "fail");
    const merged = combine(rs);
    criteria[c] = failed.length
      ? { status: "fail", details: failed.flatMap((r) => r.criteria[c].details.map((d) => `${r.phrasing}/r${r.repeat}: ${d}`)) }
      : { status: merged.status, details: [...new Set(merged.details)] };
  }
  criteria.reproducible = gradeReproducible(runs);
  criteria.robust = gradeRobust(runs);
  const statuses = CRITERIA.map((c) => criteria[c].status);
  return {
    questionId: q.id,
    category: q.category,
    status: statuses.includes("fail") ? "fail" : statuses.includes("pass") ? "pass" : "skip",
    runs: runs.length,
    medianWallSec: median(runs.map((r) => r.wallSec)),
    criteria,
  };
}

/**
 * Figure references. Every number the model sees in a tool output gets a short id ("F12=1234.56");
 * the report cites figures by id ("{F12|usd}" in text, `figure: "F12"` in values) and the server
 * renders the exact value with its evidence, so a figure can't be mistyped and the report costs
 * fewer output tokens. Derived numbers come from the `calc` tool (exact decimals, CalcTrace),
 * never from the model's head. Literal numbers that trace are still accepted.
 */
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult } from "@vera/investigation";
import { Decimal } from "@vera/metric-engine";
import { extractNumbers } from "./numbers.js";
import type { RawReport } from "./report.js";

export interface Figure {
  id: string;
  /** Exact decimal string as the tool gave it. */
  value: string;
  label: string;
  callId: string;
  unit?: Claim["unit"] | undefined;
  /** A namespaced claim or calc id carrying this figure (preferred receipt). */
  receipt?: string | undefined;
  evidenceIds: string[];
}

const NUMERIC = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SKIP_KEY = /(^|_)lid$|^_evidence$|^evidenceIds?$|^(?:id|totalRows|rowCount|withheldCount|elapsedMs|limit|rank|priority|year|depth)$/;
/** Keys whose values are dates, periods or identifiers: never figures, even when numeric. */
const NOT_A_FIGURE_KEY = /date|year|month|period|quarter|(^|_)(id|ids|code|no|num|number|ref|zip|phone)$|_at$/i;
/** A bare year (1900–2100): a date part, never a figure. */
const YEAR_LIKE = /^(?:19|20)\d{2}$/;
const ROW_LABEL_KEYS = ["key", "property_code", "loan_id", "tenant_id", "lease_id", "name", "label", "case", "metric", "source", "field"];

/** Stages figure ids for one compact output; commit() makes them citable. */
export class FigureStager {
  readonly staged: Figure[] = [];
  constructor(
    private readonly start: number,
    readonly callId: string,
    readonly tool: string,
    readonly fallbackEvidence: string[],
  ) {}

  add(f: Omit<Figure, "id" | "callId">): string {
    const id = `F${this.start + this.staged.length + 1}`;
    this.staged.push({ ...f, id, callId: this.callId });
    return id;
  }

  /** Numeric leaves of a JSON value become "F12=value" strings, with the nearest row's evidence. */
  tag(value: unknown, path = "", ev: string[] = this.fallbackEvidence, rowLabel = "", depth = 0): unknown {
    if (depth > 10) return value;
    if (Array.isArray(value)) return value.map((v) => this.tag(v, path, ev, rowLabel, depth + 1));
    if (value && typeof value === "object") {
      const o = value as Record<string, unknown>;
      const own = typeof o._evidence === "string" ? o._evidence.split(",").filter(Boolean) : Array.isArray(o.evidenceIds) ? o.evidenceIds.map(String) : Array.isArray(o.evidence) && o.evidence.every((x) => typeof x === "string") ? (o.evidence as string[]) : [];
      const labelKey = ROW_LABEL_KEYS.find((k) => typeof o[k] === "string" && o[k]);
      const label = labelKey ? String(o[labelKey]) : rowLabel;
      return Object.fromEntries(
        Object.entries(o).map(([k, v]) => [k, SKIP_KEY.test(k) || NOT_A_FIGURE_KEY.test(k) ? v : this.tag(v, k, own.length ? own : ev, label, depth + 1)]),
      );
    }
    const text = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" && NUMERIC.test(value) ? value : null;
    if (text === null || /e/i.test(text) || YEAR_LIKE.test(text)) return value;
    // Small whole numbers (counts, months) are cheaper to type than to cite.
    if (!text.includes(".") && Math.abs(Number(text)) <= 31) return value;
    const id = this.add({ value: text, label: `${rowLabel ? `${rowLabel} ` : ""}${path || "value"} (${this.tool})`.slice(0, 120), evidenceIds: ev.slice(0, 6) });
    return `${id}=${text}`;
  }
}

/* ------------------------------------------------------------- rendering */

const commas = (s: string) => {
  const neg = s.startsWith("-");
  const [i, f] = (neg ? s.slice(1) : s).split(".");
  return `${neg ? "-" : ""}${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${f !== undefined ? `.${f}` : ""}`;
};
const fixed = (v: string, d: number) => Decimal.parse(v).toFixed(d, "half-up");
const money = (v: string, body: string) => (v.startsWith("-") ? `-$${body.replace(/^-/, "")}` : `$${body}`);

export const FIGURE_FORMATS = ["num", "usd", "usd0", "usdm", "usdk", "pct", "pct_ratio", "bps", "bps_ratio", "x", "int", "d1", "d2"] as const;

/** A figure as text in one of FIGURE_FORMATS (default: by its unit). */
export function formatFigure(f: Pick<Figure, "value" | "unit">, format?: string): string {
  const v = f.value;
  const fmt = format ?? (f.unit === "USD" ? "usd" : f.unit === "pct" ? "pct" : f.unit === "ratio" ? "x" : "num");
  switch (fmt) {
    case "usd":
      return money(v, commas(v.includes(".") ? fixed(v, 2) : v));
    case "usd0":
      return money(v, commas(fixed(v, 0)));
    case "usdm": {
      const m = Decimal.parse(v).divide("1000000", { scale: 8 }).toString();
      return money(v, `${fixed(m, Math.abs(Number(m)) >= 100 ? 1 : 2)}M`);
    }
    case "usdk": {
      const k = Decimal.parse(v).divide("1000", { scale: 8 }).toString();
      return money(v, `${commas(fixed(k, Math.abs(Number(k)) >= 100 ? 0 : 1))}K`);
    }
    case "pct":
      return `${fixed(v, 1)}%`;
    case "pct_ratio":
      return `${fixed(Decimal.parse(v).multiply("100").toString(), 1)}%`;
    case "bps":
      // A value in percentage points (a spread or rate change of 0.35 pp) in basis points.
      return `${commas(fixed(Decimal.parse(v).multiply("100").toString(), 0))} bps`;
    case "bps_ratio":
      return `${commas(fixed(Decimal.parse(v).multiply("10000").toString(), 0))} bps`;
    case "x":
      return `${fixed(v, 2)}x`;
    case "int":
      return commas(fixed(v, 0));
    case "d1":
      return commas(fixed(v, 1));
    case "d2":
      return commas(fixed(v, 2));
    default:
      return commas(v);
  }
}

/** A figure rendered where it stands: inside a date or an id ("{F12}-08-31", "LN-{F3}") only the raw digits are right. */
export function figureInContext(f: Pick<Figure, "value" | "unit">, format: string | undefined, all: string, at: number, length: number): string {
  const before = all.slice(Math.max(0, at - 1), at);
  const after = all.slice(at + length, at + length + 2);
  if (/[-/]/.test(before) || /^[-/]\d/.test(after)) return f.value;
  return formatFigure(f, format);
}

const TOKEN = /\{(F\d+)(?:\|([a-z0-9_]+))?\}/g;
const BARE = /^\s*\{?(F\d+)(?:\|([a-z0-9_]+))?\}?\s*$/;

/** Receipts for a figure: its claim/calc id when it has one, else its evidence ids. */
export const figureReceipts = (f: Figure): string[] => (f.receipt ? [f.receipt] : f.evidenceIds.slice(0, 6));

/**
 * Replaces figure references in a report with rendered values and adds their receipts to the
 * finding (or action/issue) that cites them. Returns problems with unknown ids or formats.
 */
export function renderFigures(report: RawReport, figures: ReadonlyMap<string, Figure>): string[] {
  const errors: string[] = [];
  const index = figureIndex(figures);
  const render = (where: string, text: string, used?: Set<string>): string => {
    const out = renderTokens(where, text, used);
    // Literal numbers that exactly match a figure count as citing it (its receipts come along).
    if (used) for (const id of literalFigures(out, index)) used.add(id);
    return out;
  };
  const renderTokens = (where: string, text: string, used?: Set<string>): string =>
    text.replace(TOKEN, (whole, id: string, format: string | undefined, at: number, all: string) => {
      const f = figures.get(id);
      if (!f) {
        errors.push(`${where}: figure ${id} doesn't exist in this run's tool outputs.`);
        return whole;
      }
      if (format && !(FIGURE_FORMATS as readonly string[]).includes(format)) {
        errors.push(`${where}: unknown format "${format}" for ${id} (use ${FIGURE_FORMATS.join(", ")}).`);
        return whole;
      }
      used?.add(id);
      return figureInContext(f, format, all, at, whole.length);
    });
  const expandEvidence = (ids: string[], used: Set<string>): string[] => {
    const out: string[] = [];
    for (const id of ids) {
      const f = /^F\d+$/.test(id) ? figures.get(id) : undefined;
      if (f) out.push(...figureReceipts(f));
      else out.push(id);
    }
    for (const id of used) out.push(...figureReceipts(figures.get(id)!));
    return [...new Set(out)];
  };

  report.headline = render("headline", report.headline);
  report.executiveSummary = render("executiveSummary", report.executiveSummary);
  report.spoken = render("spoken", report.spoken);
  for (const f of report.findings) {
    const used = new Set<string>();
    const where = `finding ${f.rank}`;
    f.title = render(where, f.title, used);
    f.text = render(where, f.text, used);
    for (const v of f.values) {
      v.label = render(where, v.label, used);
      const bare = BARE.exec(v.value);
      if (bare) {
        const fig = figures.get(bare[1]!);
        if (!fig) {
          errors.push(`${where}: figure ${bare[1]} doesn't exist in this run's tool outputs.`);
          continue;
        }
        used.add(fig.id);
        v.value = fig.value;
        if (!v.unit && fig.unit) v.unit = fig.unit;
      } else v.value = render(where, v.value, used);
    }
    f.evidence = expandEvidence(f.evidence, used);
  }
  report.methodology = report.methodology.map((m, i) => render(`methodology ${i + 1}`, m));
  report.coverage.note = render("coverage", report.coverage.note);
  report.confidence.limitations = report.confidence.limitations.map((m, i) => render(`limitation ${i + 1}`, m));
  for (const a of report.actions) {
    const used = new Set<string>();
    a.text = render(`action ${a.priority}`, a.text, used);
    a.evidence = expandEvidence(a.evidence, used);
  }
  report.openQuestions = report.openQuestions.map((m, i) => render(`open question ${i + 1}`, m));
  report.assumptions = report.assumptions.map((m, i) => render(`assumption ${i + 1}`, m));
  report.issues.forEach((x, i) => {
    const used = new Set<string>();
    x.text = render(`issue ${i + 1}`, x.text, used);
    x.evidence = expandEvidence(x.evidence, used);
  });
  for (const [where, items] of [["alsoFound", report.alsoFound], ["cleared", report.cleared]] as const)
    items.forEach((x, i) => {
      const used = new Set<string>();
      x.title = render(`${where} ${i + 1}`, x.title, used);
      x.text = render(`${where} ${i + 1}`, x.text, used);
      x.evidence = expandEvidence(x.evidence, used);
    });
  return errors;
}

export interface FigureIndex {
  exact: Map<number, string>;
  /** Magnitudes, sorted, with their first id. */
  sorted: { v: number; id: string }[];
}

/** Figures by numeric magnitude (first id wins). */
export function figureIndex(figures: ReadonlyMap<string, Figure>): FigureIndex {
  const exact = new Map<number, string>();
  for (const f of figures.values()) {
    const n = Math.abs(Number(f.value));
    if (Number.isFinite(n) && n !== 0 && !exact.has(n)) exact.set(n, f.id);
  }
  return { exact, sorted: [...exact.entries()].map(([v, id]) => ({ v, id })).sort((a, b) => a.v - b.v) };
}

/** The figure closest to `target` within ± `tol`, by binary search. */
function closest(index: FigureIndex, target: number, tol: number): string | undefined {
  const a = index.sorted;
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]!.v < target) lo = mid + 1;
    else hi = mid;
  }
  let best: { d: number; id: string } | undefined;
  for (const i of [lo - 1, lo]) {
    const x = a[i];
    if (!x) continue;
    const d = Math.abs(x.v - target);
    if (d <= tol && (!best || d < best.d)) best = { d, id: x.id };
  }
  return best?.id;
}

/**
 * Ids of figures written literally in text: exact, or within the rounding the text shows
 * ("$1.18M" → 1,180,412.33; "39.6%" → 0.3961 or 39.61). Small counts and roundings that keep
 * fewer than two significant digits are skipped: too ambiguous to stand for one figure.
 */
export function literalFigures(text: string, index: FigureIndex): string[] {
  const ids: string[] = [];
  for (const n of extractNumbers(text)) {
    const v = Math.abs(n.digits * n.scale);
    if (Number.isInteger(n.digits) && n.scale === 1 && !n.percent && v <= 31) continue;
    let id = index.exact.get(v) ?? index.exact.get(Number(v.toPrecision(15)));
    if (!id && n.significant >= 2) {
      const tol = (0.5 * 10 ** -n.decimals * n.scale) * (1 + 1e-9);
      id = closest(index, v, tol) ?? (n.percent ? closest(index, v / 100, tol / 100) : undefined);
    }
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/* ------------------------------------------------------------------ calc */

export const CALC_OPS = ["sum", "difference", "ratio", "share", "percent_change", "product", "average", "min", "max", "days_between"] as const;
export type CalcOp = (typeof CALC_OPS)[number];

export const CALC_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    op: { type: "string", enum: CALC_OPS, description: "sum, average, min, max, product (any count); difference (a − b), ratio (a ÷ b), share (a ÷ b × 100, %), percent_change ((b − a) ÷ a × 100, from a to b): exactly two. days_between: calendar days from dates[0] to dates[1] (a lag or delay)." },
    figures: { type: "array", items: { type: "string" }, maxItems: 200, description: "Figure ids in order, e.g. [\"F3\", \"F7\"]. A plain number is a stated constant (e.g. [\"F3\", \"12\"] with product: monthly × 12 months, annualized); at least one figure id." },
    dates: { type: "array", items: { type: "string" }, maxItems: 2, description: "days_between only: two YYYY-MM-DD dates copied from tool outputs, [from, to]." },
    label: { type: "string", description: "What the result is, e.g. \"LN-01 balance minus appraised value\"." },
    unit: { type: "string", enum: ["USD", "pct", "sf", "count", "days", "ratio"] },
    decimals: { type: "integer", minimum: 0, maximum: 8, description: "Rounding for ratio/share/percent_change/average (defaults 4/2/2/2)." },
  },
  required: ["op", "label"],
  additionalProperties: false,
};

const DESC: Record<CalcOp, string> = {
  sum: "Sum of the inputs",
  difference: "First input minus second",
  ratio: "First input divided by second",
  share: "First input as a percentage of second",
  percent_change: "Change from first to second input, as a percentage of the first",
  product: "Product of the inputs",
  average: "Arithmetic mean of the inputs",
  min: "Smallest input",
  max: "Largest input",
  days_between: "Calendar days from the first date to the second",
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;

/** Exact arithmetic over cited figures, as a tool result (claim c1 + CalcTrace k1). */
export function runCalc(
  args: Record<string, unknown>,
  figures: ReadonlyMap<string, Figure>,
  evidence: ReadonlyMap<string, EvidenceRef>,
  investigationId: string,
  opts: { dateEvidence?: (date: string) => string[] | undefined } = {},
): InvestigationResult {
  const op = String(args.op) as CalcOp;
  if (!CALC_OPS.includes(op)) throw new Error(`op must be one of ${CALC_OPS.join(", ")}.`);
  if (op === "days_between") return daysBetween(args, investigationId, evidence, opts.dateEvidence);
  const ids = Array.isArray(args.figures) ? args.figures.map((x) => String(x).replace(/[{}]/g, "").split("|")[0]!.trim()) : [];
  // A plain number is a stated constant (months in a year, a lease term); it shows in the trace.
  const inputs = ids.map((id): Figure => {
    if (NUMERIC.test(id)) return { id, value: id, label: "stated constant", callId: "", evidenceIds: [] };
    const f = figures.get(id);
    if (!f) throw new Error(`Figure ${id} doesn't exist in this run's tool outputs.`);
    return f;
  });
  if (!inputs.some((f) => f.callId)) throw new Error("calc needs at least one figure id.");
  const pair = ["difference", "ratio", "share", "percent_change"].includes(op);
  if (pair && inputs.length !== 2) throw new Error(`${op} needs exactly two figures.`);
  const d = inputs.map((f) => Decimal.parse(f.value));
  const decimals = typeof args.decimals === "number" ? Math.max(0, Math.min(8, Math.floor(args.decimals))) : op === "ratio" ? 4 : 2;
  const div = (a: Decimal, b: Decimal) => {
    if (b.isZero()) throw new Error("Division by zero.");
    return a.divide(b, { scale: 12 });
  };
  let result: Decimal;
  let formula: string;
  switch (op) {
    case "sum":
      result = d.reduce((a, b) => a.add(b));
      formula = ids.join(" + ");
      break;
    case "product":
      result = d.reduce((a, b) => a.multiply(b));
      formula = ids.join(" × ");
      break;
    case "average":
      result = div(d.reduce((a, b) => a.add(b)), Decimal.parse(String(d.length))).round(decimals, "half-up");
      formula = `(${ids.join(" + ")}) ÷ ${d.length}`;
      break;
    case "min":
    case "max":
      result = d.reduce((a, b) => ((op === "min" ? a.compare(b) <= 0 : a.compare(b) >= 0) ? a : b));
      formula = `${op}(${ids.join(", ")})`;
      break;
    case "difference":
      result = d[0]!.subtract(d[1]!);
      formula = `${ids[0]} − ${ids[1]}`;
      break;
    case "ratio":
      result = div(d[0]!, d[1]!).round(decimals, "half-up");
      formula = `${ids[0]} ÷ ${ids[1]}`;
      break;
    case "share":
      result = div(d[0]!.multiply("100"), d[1]!).round(decimals, "half-up");
      formula = `${ids[0]} ÷ ${ids[1]} × 100`;
      break;
    case "percent_change":
      result = div(d[1]!.subtract(d[0]!).multiply("100"), d[0]!).round(decimals, "half-up");
      formula = `(${ids[1]} − ${ids[0]}) ÷ ${ids[0]} × 100`;
      break;
  }
  const unitArg = typeof args.unit === "string" ? (args.unit as Claim["unit"]) : undefined;
  const unit: Claim["unit"] | undefined = op === "share" || op === "percent_change" ? "pct" : op === "ratio" ? (unitArg ?? "ratio") : (unitArg ?? inputs.find((f) => f.unit)?.unit);
  return calcResult({ investigationId, op, label: String(args.label ?? DESC[op]).slice(0, 160), formula, decimals, value: result.toString(), unit, inputs: inputs.map((f) => ({ label: f.callId ? `${f.id}: ${f.label}` : `constant ${f.value}`, value: f.value, unit: f.unit, evidenceIds: f.evidenceIds })), evidence });
}

/** Calendar days between two dates that appear in this run's tool outputs (a lag, delay or age). */
function daysBetween(args: Record<string, unknown>, investigationId: string, evidence: ReadonlyMap<string, EvidenceRef>, dateEvidence?: (date: string) => string[] | undefined): InvestigationResult {
  const dates = Array.isArray(args.dates) ? args.dates.map((d) => String(d).trim().slice(0, 10)) : [];
  if (dates.length !== 2 || !dates.every((d) => ISO_DATE.test(d) && Number.isFinite(dayNumber(d)))) throw new Error("days_between needs dates: [from, to] as YYYY-MM-DD.");
  const ev = dates.map((d) => {
    const ids = dateEvidence ? dateEvidence(d) : [];
    if (!ids) throw new Error(`Date ${d} doesn't appear in this run's tool outputs or the question.`);
    return ids;
  });
  const value = String(Math.round(dayNumber(dates[1]!) - dayNumber(dates[0]!)));
  return calcResult({
    investigationId,
    op: "days_between",
    label: String(args.label ?? DESC.days_between).slice(0, 160),
    formula: `${dates[1]} − ${dates[0]} (calendar days)`,
    decimals: 0,
    value,
    unit: "days",
    inputs: dates.map((d, i) => ({ label: i === 0 ? "from date" : "to date", value: d, unit: "date" as Claim["unit"], evidenceIds: ev[i]! })),
    evidence,
  });
}

function calcResult(c: {
  investigationId: string;
  op: CalcOp;
  label: string;
  formula: string;
  decimals: number;
  value: string;
  unit: Claim["unit"] | undefined;
  inputs: CalcTrace["inputs"];
  evidence: ReadonlyMap<string, EvidenceRef>;
}): InvestigationResult {
  const { investigationId, op, label, formula, decimals, value, unit, inputs, evidence } = c;
  const evIds = [...new Set(inputs.flatMap((f) => f.evidenceIds))].slice(0, 24);
  const calc: CalcTrace = {
    id: "k1",
    label,
    formula,
    definition: op === "days_between" ? `${DESC[op]}.` : `${DESC[op]}; exact decimals${["ratio", "share", "percent_change", "average"].includes(op) ? `, rounded half-up to ${decimals} decimals` : ""}.`,
    period: "",
    inputs,
    result: value,
    unit,
    excluded: [],
  };
  const claim: Claim = { id: "c1", kind: "computed", text: `${label}: ${value}`, value, ...(unit ? { unit } : {}), evidenceIds: evIds, calcId: "k1" };
  return {
    investigationId,
    tool: "calc",
    interpreted: { question: label, entities: [], period: "", asOf: "" },
    headline: `${label} = ${value}`,
    spoken: `${label} = ${value}`,
    claims: [claim],
    calcs: [calc],
    evidence: evIds.map((id) => evidence.get(id)).filter((e): e is EvidenceRef => !!e),
    issues: [],
    visuals: [],
    followUps: [],
    coverage: { state: "complete", note: `Computed: ${formula}.` },
    elapsedMs: 0,
  };
}

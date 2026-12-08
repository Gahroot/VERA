/**
 * Number tracing: every figure in the investigator's report must come from a tool output of the
 * same run, exactly or as a declared rounding of one ("$1.7M" for 1,712,345.67; "39.6%" for
 * 39.62). Dates and identifiers are not figures. Software checks this; the model can't vouch for
 * its own numbers.
 */

export interface FoundNumber {
  /** As written, e.g. "$1.7M", "39.6%", "1,234". */
  raw: string;
  /** The written digits as a number, before scale ("1.7" for "$1.7M"). */
  digits: number;
  /** Decimal places written. */
  decimals: number;
  /** Multiplier the suffix declares (1e6 for "M", "million"). */
  scale: number;
  percent: boolean;
  /** Significant digits written. */
  significant: number;
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/** Date shapes, blanked before numbers are read. Order matters: longest shapes first. */
const DATE_PATTERNS: readonly RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?\b/g,
  /\b\d{4}-\d{2}\b/g,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, "gi"),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+\\d{4}\\b`, "gi"),
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, "gi"),
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{4}\\b`, "gi"),
  /\b(?:Q[1-4]|H[12])\s?['’]?\d{2,4}\b/gi,
  /\bFY\s?['’]?\d{2,4}\b/gi,
  // A bare year (1900–2100) not part of a larger figure.
  /(?<![\d,.$])\b(?:19|20)\d{2}\b(?![\d,]|\.\d)/g,
];

const SCALES: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  mm: 1e6,
  mn: 1e6,
  million: 1e6,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
};

/**
 * A figure: optional sign or "(", optional "$", digits with optional thousands commas and
 * decimals, optional scale/percent/multiple suffix. Not part of an identifier: no letter, digit,
 * "_", "-", "." or "/" right before it ("LN-01", "t3.c1", "Q3"), no letter right after it ("3rd").
 */
const NUMBER =
  /(?<![A-Za-z0-9_\-./:#])(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(%|x|×|k|K|mm|MM|mn|M|bn|B|thousand|million|billion)(?![A-Za-z]))?(?![A-Za-z0-9_])/g;

export function stripDates(text: string): string {
  let out = text;
  for (const pattern of DATE_PATTERNS) out = out.replace(pattern, (m) => " ".repeat(m.length));
  return out;
}

function significantDigits(intPart: string, frac: string): number {
  const all = (intPart.replace(/,/g, "") + frac).replace(/^0+/, "");
  return Math.max(1, all.length);
}

/** Every figure in free text (dates and identifiers skipped). */
export function extractNumbers(text: string): FoundNumber[] {
  const found: FoundNumber[] = [];
  for (const match of stripDates(text).matchAll(NUMBER)) {
    const [raw, , intPart = "", fracPart = "", suffixRaw] = match;
    const frac = fracPart.slice(1);
    const suffix = suffixRaw?.toLowerCase();
    found.push({
      raw: raw.trim(),
      digits: Number(intPart.replace(/,/g, "") + (frac ? `.${frac}` : "")),
      decimals: frac.length,
      scale: suffix && SCALES[suffix] ? SCALES[suffix] : 1,
      percent: suffix === "%",
      significant: significantDigits(intPart, frac),
    });
  }
  return found;
}

/** Every figure a tool output carries, as plain magnitudes (sign ignored). */
export class NumberPool {
  private readonly values = new Set<number>();

  add(value: number): void {
    if (Number.isFinite(value)) this.values.add(Math.abs(value));
  }

  addText(text: string): void {
    for (const n of extractNumbers(text)) {
      this.add(n.digits * n.scale);
      // "39.6%" in an output also stands for the ratio 0.396.
      if (n.percent) this.add((n.digits * n.scale) / 100);
    }
  }

  /** Walks any JSON value: numbers, every number inside strings, and numbers in keys (bucket labels). */
  addValue(value: unknown, depth = 0): void {
    if (depth > 40) return;
    if (typeof value === "number") this.add(value);
    else if (typeof value === "string") this.addText(value);
    else if (Array.isArray(value)) for (const item of value) this.addValue(item, depth + 1);
    else if (value && typeof value === "object")
      for (const [k, item] of Object.entries(value)) {
        // Labels the tools report in their keys ("days_61_90", "over_90") may be repeated.
        if (/\d/.test(k) && !/^\d+$/.test(k) && !/(^|_)lid$/.test(k)) this.addText(k.replace(/_/g, " ").replace(/([a-z])(\d)/gi, "$1 $2"));
        this.addValue(item, depth + 1);
      }
  }

  get size(): number {
    return this.values.size;
  }

  /** How a written figure traces to the pool, or null when it doesn't. */
  trace(n: FoundNumber): "exact" | "rounded" | null {
    const targets = [n.digits * n.scale];
    if (n.percent) targets.push((n.digits * n.scale) / 100);
    for (const target of targets) if (this.hasExact(target)) return "exact";
    // A rounding must keep at least two significant digits ("1.7M", "40%"), or it proves nothing.
    if (n.significant < 2) return null;
    const step = 10 ** -n.decimals;
    for (const value of this.values) {
      for (const candidate of n.percent ? [value, value * 100] : [value]) {
        const shown = candidate / n.scale;
        if (Math.abs(roundTo(shown, n.decimals) - n.digits) < step / 1000) return "rounded";
      }
    }
    return null;
  }

  /** Pool figures closest to a written one (within 5%), for the correction message. */
  nearest(n: FoundNumber, k = 3): number[] {
    const target = n.digits * n.scale;
    const out: { v: number; d: number }[] = [];
    for (const value of this.values) {
      for (const candidate of n.percent ? [value, value * 100] : [value]) {
        if (target === 0 || candidate === 0) continue;
        const d = Math.abs(candidate - target) / Math.abs(target);
        if (d <= 0.05) out.push({ v: candidate, d });
      }
    }
    return [...new Set(out.sort((a, b) => a.d - b.d).map((x) => x.v))].slice(0, k);
  }

  private hasExact(target: number): boolean {
    if (this.values.has(target)) return true;
    for (const value of this.values) if (Math.abs(value - target) <= Math.max(1e-9, Math.abs(target) * 1e-12)) return true;
    return false;
  }
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor + Number.EPSILON * Math.sign(value)) / factor;
}

const fmt = (v: number) => (Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 6 }));

/** Untraced figures with a hint: the closest figures the tools did return, if any. */
export function untracedWithHints(text: string, pool: NumberPool): { raw: string; hint: string }[] {
  return extractNumbers(text)
    .filter((n) => pool.trace(n) === null)
    .map((n) => {
      const near = pool.nearest(n);
      return { raw: n.raw, hint: near.length ? `closest tool figures: ${near.map(fmt).join(", ")}; copy one exactly or remove it` : "no tool figure is close: remove it, or read it with a tool (don't compute it yourself)" };
    });
}

/** Figures in `text` that trace to nothing in the pool. */
export function untracedNumbers(text: string, pool: NumberPool): string[] {
  return extractNumbers(text)
    .filter((n) => pool.trace(n) === null)
    .map((n) => n.raw);
}

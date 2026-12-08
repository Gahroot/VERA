import type { Claim, ClaimKind, IssueKind, SourceSystem, Tone } from "@vera/investigation";

export type Unit = Claim["unit"];

const MINUS = "\u2212";

function groupInt(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Exact grouping of a decimal string, no float rounding ("1234567.8" -> "1,234,567.80" for money). */
function exactDecimal(value: string, minFraction: number): string {
  const neg = value.trim().startsWith("-");
  const clean = value.trim().replace(/^[-+]/, "");
  const [int = "0", frac = ""] = clean.split(".");
  const f = frac.padEnd(minFraction, "0");
  return `${neg ? MINUS : ""}${groupInt(int)}${f ? `.${f}` : ""}`;
}

function compactMoney(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? MINUS : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e7) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e5) return `${sign}$${Math.round(a / 1e3)}K`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-30" -> "Nov 30, 2026"; "2026-11" -> "Nov 2026"; anything else passes through. */
export function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1] ?? m[2];
  return m[3] ? `${month} ${Number(m[3])}, ${m[1]}` : `${month} ${m[1]}`;
}

/**
 * Display a contract value. "compact" is for big figures on the stage,
 * "full" is the exact engine figure (used in receipts).
 * pct values are percentage points ("39.6" = 39.6%).
 */
export function formatValue(value: string | null | undefined, unit: Unit, mode: "compact" | "full" = "compact"): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  switch (unit) {
    case "USD":
      if (!Number.isFinite(n)) return value;
      if (mode === "full") {
        const s = exactDecimal(value, 2);
        return s.startsWith(MINUS) ? `${MINUS}$${s.slice(1)}` : `$${s}`;
      }
      return compactMoney(n);
    case "pct":
      return Number.isFinite(n) ? `${mode === "full" ? value.replace("-", MINUS) : n.toFixed(1).replace("-", MINUS)}%` : value;
    case "ratio":
      return Number.isFinite(n) ? `${mode === "full" ? value : n.toFixed(2)}×` : value;
    case "days":
      return Number.isFinite(n) ? `${exactDecimal(value, 0)} ${n === 1 ? "day" : "days"}` : value;
    case "sf":
      return Number.isFinite(n) ? `${exactDecimal(value, 0)} sf` : value;
    case "count":
      return Number.isFinite(n) ? exactDecimal(value, 0) : value;
    case "date":
      return formatDate(value);
    default:
      return Number.isFinite(n) ? exactDecimal(value, 0) : value;
  }
}

/** Short axis labels for charts. */
export function formatAxis(n: number, unit: Unit): string {
  if (unit === "USD") return compactMoney(n).replace(/\.0(?=[KMB])/, "");
  if (unit === "pct") return `${Math.round(n)}%`;
  if (unit === "ratio") return `${n.toFixed(1)}×`;
  return Math.round(n).toLocaleString("en-US");
}

export const SYSTEM_NAME: Record<SourceSystem, string> = {
  accounting: "Accounting",
  tracker: "Project tracker",
  documents: "Document library",
};

export const KIND_META: Record<ClaimKind, { label: string; plain: string }> = {
  fact: { label: "Fact", plain: "Stated directly in the source records." },
  computed: { label: "Computed", plain: "Calculated by VERA's software from the source records, not by the AI." },
  interpretation: { label: "Interpretation", plain: "VERA's reading of what the records mean. Check it against the sources below." },
  estimate: { label: "Estimate", plain: "A conditional estimate. It depends on the assumptions shown, not on recorded facts." },
  assumption: { label: "Assumption", plain: "An assumption you can change. It is not a recorded fact." },
  recommendation: { label: "Recommendation", plain: "A suggested next step. The decision stays with you." },
};

export const ISSUE_META: Record<IssueKind, string> = {
  conflict: "Sources disagree",
  risk: "Risk",
  anomaly: "Anomaly",
  stale: "Out of date",
  missing: "Missing",
  partial: "Partial coverage",
  ambiguous: "Ambiguous",
  unverified: "Not verified",
};

export function severityTone(sev: "info" | "watch" | "material"): Tone {
  return sev === "material" ? "risk" : sev === "watch" ? "watch" : "neutral";
}

/** "property_exposure" -> "Property exposure" */
export function humanize(tool: string): string {
  const s = tool.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Question topics → exception-sweep categories, in one table. The runtime pre-reads the sweep for
 * the question's categories (so the model knows what exceptions exist) and the report keeps every
 * uncited exception of those categories in alsoFound. Broad questions (board packs, "everything",
 * risks) and follow-ups get every category. Generic: keyed by words, never by question id.
 */
import type { InvestigationResult, Visual } from "@vera/investigation";

export interface Topic {
  key: string;
  triggers: RegExp;
  /** Sweep categories (or screen/analysis names) this topic covers; names the sweep lacks are ignored. */
  categories: readonly string[];
}

export const TOPIC_CATEGORIES: readonly Topic[] = [
  { key: "billing", triggers: /\b(?:bill\w*|invoic\w*|rent (?:roll|escalat\w*|step)|escalat\w*|abatement|free rent|burn-?off|concession\w*|duplicat\w*|charges?|cam|recover\w*|reconciliation|gross-?up|pro-?rata)\b/i, categories: ["billing_vs_lease", "occupancy_vs_billing", "duplicates", "recovery_pool"] },
  { key: "accounts", triggers: /\b(?:accounts?|accounting|noi|opex|operating expenses?|expenses?|basis|close|closing|month-?end|ledger|gl|journal|reversals?|capitali[sz]\w*|intercompany|budget|variance|deteriorat\w*)\b/i, categories: ["gl_classification", "intercompany", "budget_variance"] },
  { key: "debt", triggers: /\b(?:loans?|debt|covenants?|dscr|ltv|debt yield|lenders?|maturit\w*|refinanc\w*|extension|amendments?|mortgage)\b/i, categories: ["covenant", "loan_reconciliation", "documents"] },
  { key: "capital", triggers: /\b(?:capex|capital|projects?|construction|draws?|completion|milestones?|ic memo|underwrit\w*|acquisitions?)\b/i, categories: ["project_status", "draw_eligibility", "ic_vs_actual"] },
  // `tenants` holds write-offs (write_off_after_default); write_offs is declared too.
  { key: "tenants", triggers: /\b(?:tenants?|arrears|receivables?|owe[sd]?|aged|aging|delinquen\w*|unapplied|cash receipts?|credits?|write-?offs?|bad debt|guarant\w*|famil(?:y|ies)|affiliat\w*|exposure)\b/i, categories: ["unapplied_cash", "tenant_credits", "tenants", "write_offs"] },
  // data_freshness holds missing_rent_roll, tracker_property_status and tracker_project_status.
  { key: "data", triggers: /\b(?:data quality|stale|freshness|out of date|tracker|source of truth|disagree\w*|conflict\w*|mismatch\w*|missing)\b/i, categories: ["data_freshness", "loan_reconciliation", "documents"] },
  // documents holds pipeline_unsupported_renewal (renewals in the pipeline no document supports).
  { key: "leasing", triggers: /\b(?:watch ?list|warning signs?|signals?|occupan\w*|vacan\w*|rollover|expir\w*|leasing|renewals?|pipeline|rent rolls?)\b/i, categories: ["property_signals", "documents", "data_freshness"] },
];

/** Questions that want the whole picture. */
const BROAD = /\b(?:board|everything|all (?:issues|exceptions|problems|risks)|overall|portfolio (?:review|health)|what should i (?:worry|know)|worr\w*|risks?|blind spots?|red flags?|exceptions?|anything (?:else|wrong))\b/i;

/** The sweep categories a question is about; null = every category. */
export function questionCategories(question: string, opts: { followUp?: boolean } = {}): Set<string> | null {
  if (opts.followUp || BROAD.test(question)) return null;
  const hit = TOPIC_CATEGORIES.filter((t) => t.triggers.test(question));
  if (!hit.length) return null;
  return new Set(hit.flatMap((t) => t.categories));
}

/** Names of the topics a question touches (for logs and the digest title). */
export const questionTopics = (question: string): string[] => TOPIC_CATEGORIES.filter((t) => t.triggers.test(question)).map((t) => t.key);

export const DIGEST_PER_CATEGORY = 6;
export const DIGEST_MAX_ROWS = 40;

/**
 * The sweep result trimmed to a digest for the model: the category totals (of the question's
 * categories) and the top items of each category, ranked as the sweep ranked them.
 */
export function sweepDigest(result: InvestigationResult, categories: ReadonlySet<string> | null): InvestigationResult {
  const want = (c: unknown) => !categories || categories.has(String(c));
  const visuals = result.visuals.map((v): Visual => {
    if (v.type !== "table") return v;
    if (v.id === "v1") return { ...v, rows: v.rows.filter((r) => want(r.category)) };
    if (v.id !== "v2") return v;
    const per = new Map<string, number>();
    const rows = v.rows.filter((r) => {
      if (!want(r.category) || r.severity === "info") return false;
      const n = per.get(String(r.category)) ?? 0;
      per.set(String(r.category), n + 1);
      return n < DIGEST_PER_CATEGORY;
    });
    return { ...v, title: "Top exceptions per category (severity, then USD at stake)", rows: rows.slice(0, DIGEST_MAX_ROWS) };
  });
  const issues = result.issues.filter((i) => {
    const m = /^#\d+ \[([a-z_]+)\]/.exec(i.text);
    return m ? want(m[1]) : true;
  });
  // The rows go to the model through the table visuals (each figure gets an id); no raw data.
  const { data: _data, ...rest } = result as InvestigationResult & { data?: unknown };
  return { ...rest, issues, visuals };
}

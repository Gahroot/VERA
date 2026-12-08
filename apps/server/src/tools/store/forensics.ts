/**
 * store_forensics: the generic forensic screens (store/forensics.ts) as one tool with a `screen`
 * parameter. Returns an InvestigationResult: a computed headline claim with its CalcTrace, one
 * anomaly issue per top-ranked finding (with evidence), the ranked table and compact JSON under `data`.
 */
import type { Claim, InvestigationResult, Issue } from "@vera/investigation";
import { getStore } from "../../store/index.js";
import { FORENSIC_SCREENS, type ForensicArgs, runForensics } from "../../store/forensics.js";
import type { ToolContext, VeraTool } from "../registry.js";

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const forensicsParameters = {
  type: "object",
  properties: {
    screen: { type: "string", enum: FORENSIC_SCREENS.map((s) => s.screen) },
    properties: { type: "array", items: { type: "string" }, description: "Property codes (default: all visible)." },
    limit: { type: "integer", minimum: 1, maximum: 500, description: "Ranked rows returned (default 50; totals cover all findings)." },
    tolerance: { type: "number", description: "billing_vs_lease / recovery_pool: $ tolerance (default 1.00); intercompany (default 0.01)." },
    min_months: { type: "integer", description: "billing_vs_lease / occupancy_vs_billing: minimum streak length (default 1)." },
    min_amount: { type: "number", description: "duplicates / gl_classification / unapplied_cash: $ floor (default 0)." },
    kinds: { type: "array", items: { type: "string" }, description: "billing_vs_lease: only these kinds (unbilled_escalation, missed_burn_off, concession_not_applied, not_billed, underbilled, overbilled, billed_outside_term)." },
    cross_property: { type: "boolean", description: "duplicates: match vendor invoices across properties (default false)." },
    capital_keywords: { type: "array", items: { type: "string" }, description: "gl_classification: words that read as capital work." },
    opex_keywords: { type: "array", items: { type: "string" }, description: "gl_classification: words that read as routine opex." },
    min_reversal_months: { type: "integer", description: "gl_classification: months a reversal must recur (default 3)." },
    month_end_days: { type: "integer", description: "gl_classification: last N days of a period counted as period end (default 3)." },
    include_prepayments: { type: "boolean", description: "unapplied_cash: also list tenant prepayments, outside the headline (default false)." },
    include_credit_balances: { type: "boolean", description: "unapplied_cash: also list tenant credit balances and prepayments not held in unapplied cash, outside the headline (default false)." },
    year: { type: "integer", description: "recovery_pool: reconciliation year (default all reconciled years)." },
    budget_tolerance_pct: { type: "number", description: "project_status: % over approved budget tolerated (default 0)." },
    late_days: { type: "integer", description: "project_status: days past scheduled completion tolerated (default 0)." },
    advance_rate: { type: "number", description: "project_status: loan advance rate (0.62 or 62); default observed funded ÷ eligible cost." },
    base_year_source: { type: "string", enum: ["terms", "actuals"], description: "recovery_pool: base-year amount from the terms export (default) or recomputed from base-year actuals." },
    as_of: { type: "string", description: "Known-at date (YYYY-MM-DD). Default: the dataset as-of." },
    role: { type: "string", description: "executive (default) | analyst | asset_manager:<Name>. Applied server-side." },
  },
  required: ["screen"],
  additionalProperties: false,
} as const;

export const forensicsTool: VeraTool = {
  name: "store_forensics",
  description: `Generic forensic screens over the full history as of a date, by property or portfolio; ranked rows with exact totals and evidence. ${FORENSIC_SCREENS.map((s) => `${s.screen}: ${s.definition} Params: ${s.params}.`).join(" ")}`,
  parameters: forensicsParameters,
  async run(args, ctx: ToolContext): Promise<InvestigationResult> {
    const started = performance.now();
    const store = getStore();
    const access = store.access({ asOf: str(args.as_of), role: str(args.role) });
    ctx.emitStep(`Running forensic screen ${String(args.screen)}`);
    const r = runForensics(store, access, args as unknown as ForensicArgs);
    const evidenceIds = [...new Set(r.rows.flatMap((x) => x.evidenceIds))];
    const claim: Claim = { id: "c1", kind: "computed", text: `${r.valueLabel}: ${r.value} across ${r.findings} findings`, value: r.value, unit: "USD", evidenceIds: evidenceIds.slice(0, 20), calcId: r.trace.id };
    const issues: Issue[] = [
      ...r.rows.slice(0, 10).map((x, i) => ({ id: `a${i + 1}`, kind: "anomaly" as const, severity: "watch" as const, text: `#${x.rank} ${x.kind} ${x.key} (${x.property_code}): ${x.amount}`, evidenceIds: x.evidenceIds })),
      ...r.flags.map((f, i) => ({ id: `f${i + 1}`, kind: /withheld|unavailable|not_screened|without/.test(f) ? ("partial" as const) : ("unverified" as const), severity: "info" as const, text: f, evidenceIds: [] })),
    ];
    const keys = ["rank", "property_code", "kind", "key", "amount", ...new Set(r.rows.flatMap((x) => Object.keys(x.values)))];
    const rows = r.rows.slice(0, 100).map((x) => {
      const flat: Record<string, unknown> = { rank: x.rank, property_code: x.property_code, kind: x.kind, key: x.key, amount: x.amount, ...x.values };
      return Object.fromEntries(keys.map((k) => [k, flat[k] === null || flat[k] === undefined ? null : String(flat[k])]));
    });
    const partial = r.withheld.length ? `${r.withheld.length} properties withheld for this role.` : undefined;
    return {
      investigationId: ctx.investigationId,
      tool: "store_forensics",
      interpreted: { question: `forensics:${r.screen}`, entities: [], period: r.period || r.asOf, asOf: r.asOf },
      headline: claim.text,
      spoken: claim.text,
      claims: [claim],
      calcs: [r.trace],
      evidence: r.evidence,
      issues,
      visuals: [{ type: "table", id: "v1", title: `Forensics: ${r.screen}`, columns: keys.map((k) => ({ key: k, label: k })), rows }],
      followUps: [],
      coverage: partial ? { state: "partial", note: partial } : { state: "complete", note: "Read from the canonical store with as_of and role applied." },
      elapsedMs: Math.round(performance.now() - started),
      data: { ...r, evidence: r.evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator })), trace: undefined },
    } as InvestigationResult & { data: Record<string, unknown> };
  },
};

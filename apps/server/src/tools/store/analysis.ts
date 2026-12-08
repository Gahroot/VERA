/**
 * store_analysis: generic analysis screens (store/analysis.ts) as one tool. Each run returns ranked
 * rows with exact totals, a CalcTrace and evidence, wrapped in an InvestigationResult.
 */
import type { Claim, InvestigationResult, Issue, Visual } from "@vera/investigation";
import { ANALYSES, type AnalysisArgs, runAnalysis } from "../../store/analysis.js";
import { getStore } from "../../store/index.js";
import type { VeraTool } from "../registry.js";

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const ANALYSIS_DESCRIPTION =
  "Generic analysis screens with ranked rows, exact totals, a CalcTrace and evidence. analysis=ic_vs_actual (executed IC memo underwriting vs actuals per acquisition: T12 NOI vs the hold-year NOI, occupancy vs stabilized, latest cap vs exit cap, capex spent vs budget, basis vs price; pass/miss and deltas; defaults: NOI miss < noi_floor_pct 90% of underwritten, occupancy miss > occupancy_tolerance_pts 5 below, cap miss when the latest appraisal cap > exit cap + cap_tolerance_bps 0, capex miss > capex_ceiling_pct 110% of budget; TI/LC tracked separately unless capex_includes_ti_lc), draw_eligibility (construction draws vs incremental eligible cost × advance_rate, default the median rate of the loan's draw history, flagged inferred; draws ahead of eligible cost; funding gap = remaining cost − undrawn commitment from the executed loan agreement, the advance-rate shortfall and equity needed; on-hold projects with unspent commitments), budget_variance (NOI actual vs the latest budget version in effect per property-month (reforecast if present, else original; or version), closed vs open months as of as_of; open months with fewer expense lines than usual or opex under budget by more than open_gap_pct are flagged as missing invoices, not savings), debt_by_property (each loan counted once, pool loans allocated or flagged, naive sum and double count avoided, maturity from executed documents only), revenue_bridge (T3 vs the same T3 last year by default (window_months, compare_months_back, period_a/period_b window ends) per property; a change is explained only by a lease event (start, expiration, move-out, sale) or a contract term (lease rent schedule escalation, executed concession/abatement, recovery re-estimate under a recovery clause, reconciliation billing with an executed reconciliation); everything else is unexplained, material when ≥ max(materiality_abs $25k, materiality_pct 2% of prior revenue)), snapshot_diff (numeric deltas between two review packages period_a/period_b, KPIs reconciled to per-property sums; or a governed view at two as-of dates with view + key), document_links (tenant families from executed guaranties, lease clauses and recitals: confirmed vs recorded vs suspected, with linked AR and rent; tenant to focus), recovery_detail (per lease-year CAM/tax/insurance recovery from the executed lease's Article 3 and actual pools: pro-rata share, base year, cap and cap per sf, gross-up, admin fee, computed vs billed, vs any executed reconciliation; year or years), refinance_sizing (every loan: max proceeds under DSCR min_dscr 1.25, debt yield min_debt_yield_pct 8, LTV max_ltv_pct 65 at index (index_rate_pct, else implied by floating loans) + the loan's spread, or rate_pct; binding constraint and gap vs current balance), rent_at_risk (rent lost over horizons 3/6/12 months if a tenant stops paying, from the month after the latest rent roll or start_month: executed lease schedule, amendment-modified rent and abatements applied, nothing after expiration; base only and with recoveries; tenant or leases), basis_vs_noi (basis ledger additions since acquisition or from start_month vs the T12 NOI change; flags basis up with NOI flat or down; noi_flat_pct, min_basis_increase), rate_ratio (indirect standardisation by property type × age band: observed vs expected and ratio per group_by pm_firm | property_manager | asset_manager | market | property_type | vendor; age_bands, categories, start_date, end_date, min_cost for vendor).";

export const ANALYSIS_PARAMETERS: Json = {
  type: "object",
  properties: {
    analysis: { type: "string", enum: [...ANALYSES] },
    properties: { type: "array", items: { type: "string" } },
    loans: { type: "array", items: { type: "string" } },
    end_month: { type: "string", description: "YYYY-MM: T12 end / window end / register month." },
    start_month: { type: "string", description: "budget_variance window start (default January)." },
    version: { type: "string", description: "budget_variance budget version (default latest covering the window)." },
    noi_floor_pct: { type: "number", description: "ic_vs_actual: NOI miss below this % of underwritten (default 90)." },
    occupancy_tolerance_pts: { type: "number" },
    cap_tolerance_bps: { type: "number" },
    capex_ceiling_pct: { type: "number", description: "ic_vs_actual: capex miss above this % of budget (default 110)." },
    capex_includes_ti_lc: { type: "boolean" },
    window_months: { type: "integer", minimum: 1, maximum: 12 },
    window: { type: "string", description: "revenue_bridge: T3 | T6 | T12 (default T3: last 3 closed months vs the same months a year earlier)." },
    months_b: { type: "array", items: { type: "string" }, description: "revenue_bridge: explicit months YYYY-MM for period B." },
    months_a: { type: "array", items: { type: "string" }, description: "revenue_bridge: explicit months for period A (default B − 12 months)." },
    year: { type: "integer" },
    leases: { type: "array", items: { type: "string" } },
    horizons: { type: "array", items: { type: "integer" } },
    noi_flat_pct: { type: "number" },
    min_basis_increase: { type: "number" },
    years: { type: "array", items: { type: "integer" } },
    variable_groups: { type: "array", items: { type: "string" } },
    rate_pct: { type: "number" },
    index_rate_pct: { type: "number" },
    spread_bps: { type: "number" },
    amortization_years: { type: "number" },
    min_dscr: { type: "number" },
    min_debt_yield_pct: { type: "number" },
    max_ltv_pct: { type: "number" },
    compare_months_back: { type: "integer", minimum: 1 },
    materiality_abs: { type: "number" },
    materiality_pct: { type: "number" },
    estimate_reset_month: { type: "integer", minimum: 1, maximum: 12 },
    period_a: { type: "string" },
    period_b: { type: "string" },
    view: { type: "string" },
    key: { type: "array", items: { type: "string" } },
    fields: { type: "array", items: { type: "string" } },
    min_abs_delta: { type: "number" },
    tenant: { type: "string" },
    include_suspected: { type: "boolean" },
    group_by: { type: "string", enum: ["pm_firm", "property_manager", "asset_manager", "market", "property_type", "vendor"] },
    categories: { type: "array", items: { type: "string" } },
    age_bands: { type: "array", items: { type: "number" } },
    start_date: { type: "string" },
    end_date: { type: "string" },
    min_cost: { type: "number" },
    advance_rate: { type: "number", description: "draw_eligibility advance rate (0.62 or 62)." },
    tolerance: { type: "number", description: "draw_eligibility $ tolerance per draw (default 1)." },
    open_gap_pct: { type: "number", description: "budget_variance open-month opex shortfall % that flags incomplete expenses (default 20)." },
    limit: { type: "integer", minimum: 1, maximum: 500 },
    as_of: { type: "string", description: "Known-at date (YYYY-MM-DD)." },
    role: { type: "string", description: "executive (default) | analyst | asset_manager:<Name>." },
  },
  required: ["analysis"],
  additionalProperties: false,
};

const accessOf = (args: Json) => getStore().access({ asOf: str(args.as_of), role: str(args.role) });

/** Typed JSON for the investigator agent. */
export function analysisJson(args: Json): Json {
  const r = runAnalysis(getStore(), accessOf(args), args as unknown as AnalysisArgs);
  return { ...r, evidence: r.evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator })) } as unknown as Json;
}

export const storeAnalysisTool: VeraTool = {
  name: "store_analysis",
  description: ANALYSIS_DESCRIPTION,
  parameters: ANALYSIS_PARAMETERS,
  async run(args, ctx) {
    const started = performance.now();
    ctx.emitStep(`Running the ${String(args.analysis)} analysis on the canonical store`);
    const r = runAnalysis(getStore(), accessOf(args), args as unknown as AnalysisArgs);
    const ev = [...new Set(r.trace.inputs.flatMap((i) => i.evidenceIds))].slice(0, 12);
    const claims: Claim[] = Object.entries(r.totals)
      .filter(([, v]) => v !== null && /^-?\d+(\.\d+)?$/.test(v))
      .map(([k, v], i) => ({ id: `t${i + 1}`, kind: "computed" as const, text: `${k.replace(/_/g, " ")}: ${v}`, value: v!, unit: /\.\d{2}$/.test(v!) ? ("USD" as const) : ("count" as const), evidenceIds: ev, calcId: r.trace.id }));
    const issues: Issue[] = [
      ...r.flags.map((f, i) => ({ id: `f${i + 1}`, kind: /missing|unavailable|excluded|no_/.test(f) ? ("partial" as const) : ("unverified" as const), severity: "watch" as const, text: f, evidenceIds: [] })),
      ...r.rows.filter((x) => x.flags.length).slice(0, 20).map((x, i) => ({ id: `r${i + 1}`, kind: "risk" as const, severity: "info" as const, text: `${x.key}: ${x.flags.join("; ")}`, evidenceIds: x.evidenceIds })),
    ];
    // long free-text columns (member lists, lease detail) stay in data, not in the table
    const LONG = new Set(["members", "documents", "suspected_reasons", "lease_detail", "top_unexplained_leases", "loans"]);
    const keys = ["rank", "key", ...new Set(r.rows.flatMap((x) => Object.keys(x.values)).filter((k) => !LONG.has(k)))];
    const visual: Visual = { type: "table", id: "v1", title: r.trace.label, columns: keys.map((k) => ({ key: k, label: k })), rows: r.rows.map((x) => Object.fromEntries(keys.map((k) => [k, k === "rank" ? String(x.rank) : k === "key" ? x.key : (x.values[k] ?? null)]))) };
    const headline = `${r.trace.label}: ${r.trace.result}`;
    const out: InvestigationResult & { data: Json } = {
      investigationId: ctx.investigationId,
      tool: "store_analysis",
      interpreted: { question: String(args.analysis), entities: [], period: r.period, asOf: r.asOf },
      headline,
      spoken: headline,
      claims,
      calcs: [r.trace],
      evidence: r.evidence,
      issues,
      visuals: [visual],
      followUps: [],
      coverage: r.truncated ? { state: "partial", note: `Top ${r.rows.length} of ${r.rowCount} rows shown; totals cover all.` } : { state: "complete", note: "Read from the canonical store with as_of and role applied." },
      elapsedMs: Math.round(performance.now() - started),
      data: { analysis: r.analysis, period: r.period, definition: r.definition, parameters: r.parameters, totals: r.totals, rowCount: r.rowCount, rows: r.rows, flags: r.flags, ...(r.detail ? { detail: r.detail } : {}), ...(r.leaseDetail ? { leaseDetail: r.leaseDetail } : {}) },
    };
    return out;
  },
};

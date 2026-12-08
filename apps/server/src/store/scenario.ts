/**
 * What-if recompute over the governed metrics: start from the governed base (NOI, DSCR or debt
 * yield, per contract), apply stated shocks (revenue/rent %, opex %, named tenants' rent lost,
 * rate change on the loan balance) and recompute with exact decimals. Every shock is an
 * assumption listed in the result; the stressed figures are estimates with a CalcTrace.
 */
import type { CalcTrace, EvidenceRef } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { money, toDec } from "./decimal.js";
import type { Access, Store } from "./index.js";
import { runMetric } from "./metrics.js";
import { inList, Reader } from "./reader.js";

export interface ScenarioArgs {
  metric: "noi" | "dscr" | "debt_yield";
  properties?: string[] | undefined;
  loan_id?: string | undefined;
  window?: "month" | "t3" | "t3_annualized" | "t12" | "ytd" | undefined;
  end_month?: string | undefined;
  /** Change in NOI revenue, percent (e.g. -10 = rents down 10%). */
  revenue_change_pct?: number | string | undefined;
  /** Change in operating expenses, percent (e.g. 5 = opex inflation 5%). */
  opex_change_pct?: number | string | undefined;
  /** Tenants whose in-place rent and recoveries are lost (default / nonrenewal), by tenant id. */
  lose_tenants?: string[] | undefined;
  /** Rate shock on the loan, basis points (+200 = rates up 2%), applied to the loan balance. */
  rate_change_bps?: number | string | undefined;
  /** Alternative: the new all-in rate, percent. */
  new_rate_pct?: number | string | undefined;
}

export interface ScenarioResult {
  metric: ScenarioArgs["metric"];
  scope: string;
  period: string;
  asOf: string;
  unit: CalcTrace["unit"];
  base: Record<string, string | null>;
  stressed: Record<string, string | null>;
  change: string | null;
  assumptions: string[];
  flags: string[];
  lostTenants: { tenant_id: string; property_code: string; unit: string | null; monthly_rent: string; monthly_recoveries: string; evidenceIds: string[] }[];
  trace: CalcTrace;
  evidence: EvidenceRef[];
}

const ZERO = toDec("0")!;
const dec = (v: unknown): Decimal | null => toDec(typeof v === "string" ? v.replace(/%$/, "").trim() : v);
const D = (v: unknown): Decimal => dec(v) ?? ZERO;

/** Months of rent in the metric's window (annualized windows count 12). */
function windowMonths(period: string): number {
  if (/^T12|annualized/i.test(period)) return 12;
  if (/^T3 /.test(period)) return 3;
  const ytd = /^YTD \d{4} through \d{4}-(\d{2})/.exec(period);
  if (ytd) return Number(ytd[1]);
  return 1;
}
const windowOf = (period: string): ScenarioArgs["window"] => (/annualized/i.test(period) ? "t3_annualized" : /^T3 /.test(period) ? "t3" : /^YTD/.test(period) ? "ytd" : /^T12/.test(period) ? "t12" : "month");

export function runScenario(store: Store, access: Access, args: ScenarioArgs): ScenarioResult {
  const r = new Reader(store, access);
  const flags: string[] = [];
  const assumptions: string[] = [];
  const inputs: CalcTrace["inputs"] = [];
  const isDebt = args.metric === "dscr" || args.metric === "debt_yield";
  if (isDebt && !args.loan_id) throw new Error(`scenario ${args.metric} needs loan_id.`);
  const base = runMetric(store, access, { metric: args.metric, properties: args.properties, loan_id: args.loan_id, window: args.window, end_month: args.end_month });
  for (const e of base.evidence) r.ev.set(e.id, e);
  flags.push(...base.flags);
  const end = args.end_month ?? base.trace.id.split(":").pop()!;
  const months = windowMonths(base.period);

  // scope and base NOI on the metric's own definition
  let props: string[];
  let baseNoi: Decimal | null;
  let noiEv: string[];
  const loanRow = isDebt ? base.rows.find((x) => x.key === args.loan_id) : undefined;
  if (isDebt) {
    props = (loanRow?.values.collateral ?? "").split(",").filter(Boolean);
    baseNoi = dec(loanRow?.values.noi);
    noiEv = base.rows.filter((x) => props.includes(x.key)).flatMap((x) => x.evidenceIds).slice(0, 8);
  } else {
    props = base.rows.filter((x) => x.values.noi !== null).map((x) => x.key);
    baseNoi = dec(base.value);
    noiEv = base.rows.flatMap((x) => x.evidenceIds).slice(0, 8);
  }
  const unavailable = (why: string): ScenarioResult => ({ metric: args.metric, scope: isDebt ? `${args.loan_id}` : props.join(","), period: base.period, asOf: access.asOf, unit: base.unit, base: { value: base.value }, stressed: { value: null }, change: null, assumptions, flags: [...flags, why], lostTenants: [], trace: { id: `scenario:${args.metric}:${args.loan_id ?? "portfolio"}:${end}`, label: `Scenario ${args.metric}`, formula: "", definition: base.definition, period: base.period, inputs: [], result: "unavailable", unit: base.unit, excluded: [] }, evidence: r.evidence() });
  if (baseNoi === null) return unavailable("base_noi_unavailable: the governed base is missing inputs (missing is not zero)");
  inputs.push({ label: `Base NOI (${base.period}${isDebt ? `, per ${base.definitionSource} definition` : ""})`, value: money(baseNoi), unit: "USD", evidenceIds: noiEv });

  // revenue / opex components on the same window (accrual GL)
  let dRev = ZERO;
  let dOpex = ZERO;
  const revPct = dec(args.revenue_change_pct);
  const opexPct = dec(args.opex_change_pct);
  if ((revPct && !revPct.isZero()) || (opexPct && !opexPct.isZero())) {
    const comp = runMetric(store, access, { metric: "noi", properties: props, window: windowOf(base.period), end_month: end });
    for (const e of comp.evidence) r.ev.set(e.id, e);
    const rows = comp.rows.filter((x) => x.values.noi !== null);
    const rev = rows.reduce((s, x) => s.add(D(x.values.revenue)), ZERO);
    const opex = rows.reduce((s, x) => s.add(D(x.values.operating_expenses)), ZERO);
    const ev = rows.flatMap((x) => x.evidenceIds).slice(0, 8);
    if (revPct && !revPct.isZero()) {
      dRev = rev.multiply(revPct).divide("100", { scale: 12 });
      inputs.push({ label: `Revenue ${comp.period} ${money(rev)} × ${revPct}%`, value: money(dRev), unit: "USD", evidenceIds: ev });
      assumptions.push(`Revenue changes by ${revPct}% on the ${comp.period} base, all else equal.`);
    }
    if (opexPct && !opexPct.isZero()) {
      dOpex = opex.multiply(opexPct).divide("100", { scale: 12 });
      inputs.push({ label: `Operating expenses ${comp.period} ${money(opex)} × ${opexPct}%`, value: money(dOpex), unit: "USD", evidenceIds: ev });
      assumptions.push(`Operating expenses change by ${opexPct}% on the ${comp.period} base, with no added recoveries.`);
    }
    if (base.definitionSource === "contract" && /cash/.test(base.definition)) flags.push("shocks_on_accrual_components:contract NOI is cash basis");
  }

  // named tenants' rent lost (latest rent roll at or before as_of, in scope)
  let lost = ZERO;
  const lostTenants: ScenarioResult["lostTenants"] = [];
  if (args.lose_tenants?.length && props.length) {
    const ids = args.lose_tenants;
    const rows = r.q(`SELECT rr._lid, rr.tenant_id, rr.property_code, rr.unit, rr.monthly_base_rent, rr.monthly_recoveries FROM rent_roll rr WHERE rr.tenant_id IN ${inList(ids)} AND rr.property_code IN ${inList(props)} AND rr.month = (SELECT max(month) FROM rent_roll x WHERE x.property_code = rr.property_code AND x.month <= ?)`, ...ids, ...props, end);
    for (const x of rows) {
      const m = D(x.monthly_base_rent).add(D(x.monthly_recoveries));
      lost = lost.add(m.multiply(String(months)));
      lostTenants.push({ tenant_id: String(x.tenant_id), property_code: String(x.property_code), unit: x.unit === null ? null : String(x.unit), monthly_rent: money(D(x.monthly_base_rent)), monthly_recoveries: money(D(x.monthly_recoveries)), evidenceIds: r.cite([x._lid]) });
    }
    const missing = ids.filter((t) => !rows.some((x) => x.tenant_id === t));
    if (missing.length) flags.push(`tenants_not_in_scope_rent_roll:${missing.join(",")}`);
    if (rows.length) inputs.push({ label: `Rent + recoveries lost × ${months} months (${lostTenants.map((t) => `${t.tenant_id}@${t.property_code}`).join(", ")})`, value: money(lost), unit: "USD", evidenceIds: lostTenants.flatMap((t) => t.evidenceIds) });
    assumptions.push(`Tenants ${ids.join(", ")} pay nothing for the full window (${months} months) and their space is not re-let; recoveries are lost with the rent.`);
  }

  const stressedNoi = baseNoi.add(dRev).subtract(dOpex).subtract(lost);
  const base0: Record<string, string | null> = { noi: money(baseNoi) };
  const out: Record<string, string | null> = { noi: money(stressedNoi) };
  let formula = "Stressed NOI = base NOI + Δrevenue − Δopex − lost tenant rent";
  let unit: CalcTrace["unit"] = "USD";
  let change: string | null = money(stressedNoi.subtract(baseNoi));
  let result = money(stressedNoi);

  if (isDebt) {
    const loan = r.q("SELECT _lid, current_balance, all_in_rate, fixed_rate FROM loans WHERE loan_id = ?", args.loan_id!)[0];
    const loanEv = loan ? r.cite([loan._lid]) : [];
    const balIn = base.trace.inputs.find((i) => /balance \(/.test(i.label));
    const balance = dec(balIn?.value) ?? dec(loan?.current_balance);
    // percent; the accounting register stores fixed_rate as a fraction (0.0535), the tracker as percent text ("6.800%")
    const fixed = dec(loan?.fixed_rate);
    const rate = dec(loan?.all_in_rate) ?? (fixed && fixed.compare("1") < 0 ? fixed.multiply("100") : fixed);
    let bps = dec(args.rate_change_bps);
    const newRate = dec(args.new_rate_pct);
    if (newRate) {
      if (rate) bps = newRate.subtract(rate).multiply("100");
      else flags.push("current_rate_not_recorded:new_rate_pct_not_applied");
    }
    let dInt = ZERO;
    if (bps && !bps.isZero()) {
      if (!balance) return unavailable("loan_balance_unavailable: rate shock needs the balance");
      dInt = balance.multiply(bps).divide("10000", { scale: 12 }).multiply(String(months)).divide("12", { scale: 12 });
      inputs.push({ label: `Interest change: balance ${money(balance)} × ${bps} bps × ${months}/12`, value: money(dInt), unit: "USD", evidenceIds: [...(balIn?.evidenceIds ?? []), ...loanEv] });
      assumptions.push(`${args.loan_id} rate ${rate ? `${rate}%` : "(not recorded)"} changes by ${bps} bps for the whole window on the current balance; no hedge or cap payout is credited.`);
    }
    if (args.metric === "dscr") {
      const dsIn = base.trace.inputs.filter((i) => /interest posted|principal paid/.test(i.label));
      if (!dsIn.length || base.value === null) return unavailable("debt_service_unavailable: the base DSCR could not be computed");
      const ds = dsIn.reduce((s, i) => s.add(D(i.value)), ZERO);
      const ds2 = ds.add(dInt);
      inputs.push({ label: `Base debt service (${base.period})`, value: money(ds), unit: "USD", evidenceIds: dsIn.flatMap((i) => i.evidenceIds).slice(0, 8) });
      unit = "ratio";
      const v0 = baseNoi.divide(ds, { scale: 12 });
      const v1 = ds2.isZero() ? null : stressedNoi.divide(ds2, { scale: 12 });
      base0.debt_service = money(ds);
      base0.value = v0.toFixed(2, "half-up");
      out.debt_service = money(ds2);
      out.value = v1?.toFixed(2, "half-up") ?? null;
      const thr = dec(loanRow?.values.threshold);
      if (thr) {
        base0.threshold = thr.toString();
        out.threshold = thr.toString();
        out.status = v1 === null ? null : v1.compare(thr) < 0 ? "breach" : "pass";
        base0.status = v0.compare(thr) < 0 ? "breach" : "pass";
        const cushion = stressedNoi.subtract(thr.multiply(ds2));
        out.noi_cushion_to_threshold = money(cushion);
      }
      change = v1 === null ? null : v1.subtract(v0).toFixed(2, "half-up");
      result = out.value ?? "unavailable";
      formula = `Stressed DSCR = (base NOI + Δrevenue − Δopex − lost rent) ÷ (base debt service + Δinterest); cushion = stressed NOI − threshold × stressed debt service`;
    } else {
      if (!balance || balance.isZero()) return unavailable("loan_balance_unavailable");
      unit = "pct";
      const v0 = baseNoi.multiply("100").divide(balance, { scale: 12 });
      const v1 = stressedNoi.multiply("100").divide(balance, { scale: 12 });
      base0.balance = money(balance);
      base0.value = v0.toFixed(2, "half-up");
      out.balance = money(balance);
      out.value = v1.toFixed(2, "half-up");
      change = v1.subtract(v0).toFixed(2, "half-up");
      result = out.value;
      formula = "Stressed debt yield = stressed NOI ÷ loan balance × 100 (rate changes do not affect debt yield)";
      if (bps && !bps.isZero()) flags.push("rate_shock_ignored:debt_yield does not depend on the rate");
    }
  } else if (args.rate_change_bps !== undefined || args.new_rate_pct !== undefined) flags.push("rate_shock_ignored:NOI is before debt service");

  if (!assumptions.length) assumptions.push("No shock given: the stressed value equals the governed base.");
  assumptions.push("Shocks apply to the governed base as computed; outputs are estimates, not forecasts.");
  const scope = isDebt ? `${args.loan_id} (collateral ${props.join("+")})` : props.join(",");
  return {
    metric: args.metric,
    scope,
    period: base.period,
    asOf: access.asOf,
    unit,
    base: base0,
    stressed: out,
    change,
    assumptions,
    flags,
    lostTenants,
    trace: { id: `scenario:${args.metric}:${args.loan_id ?? "portfolio"}:${end}`, label: `Scenario ${args.metric.toUpperCase()} ${scope}`.slice(0, 120), formula, definition: base.definition, period: base.period, inputs, result, unit, excluded: base.trace.excluded },
    evidence: r.evidence(),
  };
}

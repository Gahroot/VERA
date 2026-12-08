/**
 * scenario_analysis: conditional, reproducible DSCR estimates per loan under
 * an occupancy drop and/or a rate rise. Occupancy drop removes that share of
 * T12 base rent + recoveries; a rate rise adds balance × bps to the T12 debt
 * service of floating loans and of fixed loans maturing within 12 months
 * (they must refinance). Every assumption is stated as a claim.
 */
import type { InvestigationResult, ScenarioOutput, Visual } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { type Dataset, activeDataset } from "../../engine/dataset.js";
import { resolveOne } from "../../engine/entities.js";
import { D, ZERO, usd } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { type LoanFile, addMonths, allLoans, isFloating, loanCoverage, propertyName, str, toneFor } from "./common.js";
import { dscrClaims, scenarioDscr } from "./dscr.js";
import { boundedPropertyAnswer } from "./shared.js";

const clampNum = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

export interface ScenarioArgs {
  occupancyDropPct?: number;
  rateIncreaseBps?: number;
  property?: string;
}

export async function runScenarioAnalysis(args: ScenarioArgs, ctx: ToolContext, ds: Dataset = activeDataset()): Promise<InvestigationResult> {
  const occ = clampNum(args.occupancyDropPct, 0, 100, 0);
  const bps = Math.round(clampNum(args.rateIncreaseBps, 0, 1000, 0));
  const rb = new ResultBuilder(ds, "scenario_analysis", ctx.investigationId);
  const rx = rb.rx;
  const asOf = ds.asOf;
  const prop = args.property?.trim() || undefined;
  const question = `What happens to DSCR if occupancy drops ${occ}% and rates rise ${bps} bps${prop ? ` at ${prop}` : ""}?`;
  let code: string | null = null;
  if (prop) {
    ctx.emitStep(`Finding “${prop}” in the property register`, "accounting");
    const res = resolveOne(ds, prop, "property");
    if (res.state === "ambiguous") return boundedPropertyAnswer(rb, question, prop, res.candidates, "ambiguous");
    if (res.state === "not_found") return boundedPropertyAnswer(rb, question, prop, [], "not_found");
    code = res.hit.id;
  }
  ctx.emitStep("Reading the Loan Master and executed loan agreements", "documents");
  let loans: LoanFile[] = allLoans(ds, rx);
  if (code) loans = loans.filter((l) => l.collateral.includes(code!));
  ctx.emitStep(`Reading the income statement: T12 NOI and debt service for ${loans.length} loans`, "accounting");
  const refiBy = addMonths(asOf, 12);

  const occClaim = rb.claim("assumption", `Occupancy drop of ${occ}% removes ${occ}% of each loan's T12 base rent and expense recoveries, pro rata; parking, other income and operating expenses unchanged.`, { value: String(occ), unit: "pct" });
  const bpsClaim = rb.claim("assumption", `Rate rise of ${bps} bps, applied for a full year to the balance-sheet balance of floating-rate loans and of fixed-rate loans maturing by ${refiBy} (they must refinance); other fixed loans unchanged.`, { value: String(bps), unit: "count" });
  rb.claim("assumption", "Basis: each loan's T12 NOI and T12 Debt Service per its agreement's definition; no re-leasing, rate caps or hedges, no amortization change.", {});

  const rows: Record<string, string | null>[] = [];
  const barsBase: Extract<Visual, { type: "bars" }>["bars"] = [];
  const barsScen: Extract<Visual, { type: "bars" }>["bars"] = [];
  const heat: { label: string; cells: (string | null)[]; tones: ("good" | "watch" | "risk" | "neutral" | null)[] }[] = [];
  const outputs: ScenarioOutput[] = [];
  const breaches: { id: string; dscr: string; min: string }[] = [];
  const HEAT_OCC = [0, 5, 10, 20];
  const HEAT_BPS = [0, 100, 200];
  for (const l of loans) {
    const cov = loanCoverage(ds, rx, l);
    const dc = dscrClaims(rb, l, cov);
    if (!dc.dscr) continue;
    const rateExposed = isFloating(l) || Boolean(l.maturity.date && l.maturity.date <= refiBy);
    const bal = l.accounting.balance ?? ZERO;
    const lost = (o: number) => cov.rentAndRecoveries.multiply(String(o)).divide("100", { scale: 2, rounding: "half-up" });
    const added = (b: number): Decimal => (rateExposed ? bal.multiply(String(b)).divide("10000", { scale: 2, rounding: "half-up" }) : ZERO);
    const removed = occ > 0 ? [{ label: `${occ}% of T12 base rent + recoveries (${usd(cov.rentAndRecoveries)})`, value: lost(occ), evidenceIds: cov.noiEvs }] : [];
    const extra = bps > 0 && rateExposed ? { label: `${bps} bps × balance ${usd(bal)}`, value: added(bps), evidenceIds: l.accounting.evs } : null;
    const sc = scenarioDscr(rb, l, cov, removed, `ESTIMATE: ${l.id} DSCR with occupancy −${occ}% and rates +${bps} bps${rateExposed ? "" : " (fixed, not refinancing: rate rise not applied)"}`, extra);
    const breach = Boolean(dc.min && D(sc.dscr).compare(D(dc.min)) < 0);
    if (breach) breaches.push({ id: l.id, dscr: sc.dscr, min: dc.min! });
    const where = l.collateral.map((c) => propertyName(ds, c)).join(", ");
    rows.push({ loan: l.id, collateral: where, rate: rateExposed ? (isFloating(l) ? "floating" : "fixed, refinancing ≤12 mo") : "fixed", now: dc.dscr, scenario: sc.dscr, covenant: dc.min, status: breach ? "BREACH" : dc.min && toneFor(sc.dscr, dc.min) === "watch" ? "watch" : "ok" });
    barsBase.push({ label: `${l.id} now`, value: dc.dscr, tone: toneFor(dc.dscr, dc.min), ...(dc.dscrClaim ? { claimId: dc.dscrClaim } : {}) });
    barsScen.push({ label: `${l.id} scenario (covenant ${dc.min ?? "n/a"}x)`, value: sc.dscr, tone: toneFor(sc.dscr, dc.min), claimId: sc.claim });
    outputs.push({ label: `${l.id} DSCR`, value: sc.dscr, unit: "ratio", tone: toneFor(sc.dscr, dc.min), claimId: sc.claim });
    // Sensitivity grid: same arithmetic over a fixed grid (no claims; derived from the claim inputs).
    for (const b of HEAT_BPS) {
      const cells = HEAT_OCC.map((o) => {
        const ds2 = cov.debtService.add(added(b));
        return ds2.isZero() ? null : cov.noi.subtract(lost(o)).divide(ds2, { scale: 12 }).toFixed(2, "half-up");
      });
      heat.push({ label: `${l.id} +${b}bps`, cells, tones: cells.map((c) => (c ? toneFor(c, dc.min) : null)) });
    }
  }
  rb.claim("fact", `${rows.length} loans in scope with T12 debt service`, { value: String(rows.length), unit: "count", evidenceIds: loans.map((l) => l.trackerEv) });
  const nBreach = rb.claim("estimate", `${breaches.length} of ${rows.length} loans would breach their DSCR covenant under this scenario`, { value: String(breaches.length), unit: "count", evidenceIds: loans.flatMap((l) => (l.minDscr ? [l.minDscr.ev] : [])) });
  outputs.unshift({ label: "Covenant breaches", value: String(breaches.length), unit: "count", tone: breaches.length ? "risk" : "good", claimId: nBreach });
  for (const b of breaches) rb.issue("risk", "material", `ESTIMATE: ${b.id} would fall to ${b.dscr}x, below its ${b.min}x covenant, under occupancy −${occ}% and rates +${bps} bps.`, [], []);

  rb.visual({ type: "scenario", id: rb.vid(), title: "Stress test: move the sliders", assumptions: [
    { key: "occupancyDropPct", label: "Occupancy drop", value: String(occ), unit: "pct", min: "0", max: "50", step: "1" },
    { key: "rateIncreaseBps", label: "Rate rise (bps)", value: String(bps), unit: "count", min: "0", max: "500", step: "25" },
  ], outputs, scenarioTool: "scenario_analysis", baseArgs: code ? { property: code } : {} });
  rb.visual({ type: "bars", id: rb.vid(), title: `DSCR under the scenario (occupancy −${occ}%, +${bps} bps)`, unit: "ratio", bars: barsScen });
  rb.visual({ type: "bars", id: rb.vid(), title: "DSCR today (T12)", unit: "ratio", bars: barsBase });
  rb.visual({ type: "heatmap", id: rb.vid(), title: "DSCR sensitivity: occupancy drop × rate rise", unit: "ratio", rows: heat.map((h) => h.label), columns: HEAT_OCC.map((o) => `−${o}% occ.`), cells: heat.map((h) => h.cells), tones: heat.map((h) => h.tones) });
  rb.visual({ type: "table", id: rb.vid(), title: "Loans under the scenario", columns: [{ key: "loan", label: "Loan" }, { key: "collateral", label: "Collateral" }, { key: "rate", label: "Rate exposure" }, { key: "now", label: "DSCR now", unit: "ratio" }, { key: "scenario", label: "DSCR scenario", unit: "ratio" }, { key: "covenant", label: "Covenant", unit: "ratio" }, { key: "status", label: "Status" }], rows });
  rb.visual({ type: "kpis", id: rb.vid(), title: "Scenario", tiles: [{ label: "Occupancy drop", value: String(occ), unit: "pct", claimId: occClaim }, { label: "Rate rise (bps)", value: String(bps), unit: "count", claimId: bpsClaim }, { label: "Covenant breaches", value: String(breaches.length), unit: "count", tone: breaches.length ? "risk" : "good", claimId: nBreach }] });

  const worst = [...rows].sort((a, b) => Number(a.scenario) - Number(b.scenario))[0];
  const scope = code ? propertyName(ds, code) : "the portfolio";
  return rb.finish({
    question,
    entities: [...(code ? [{ id: code, label: propertyName(ds, code), kind: "property" }] : []), ...loans.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" }))],
    period: rows.length ? "T12 to the latest closed month, stressed" : "n/a",
    headline: `Occupancy −${occ}%, rates +${bps} bps: ${breaches.length} of ${rows.length} loans below covenant${worst ? `; weakest ${worst.loan} at ${worst.scenario}x` : ""}`,
    spoken: `This is an estimate: with occupancy down ${occ}% and rates up ${bps} basis points, ${breaches.length} of ${rows.length} loans${code ? ` on ${scope}` : ""} would fall below covenant${worst ? `, and the weakest is ${worst.loan} at ${worst.scenario}x` : ""}.`,
    followUps: [...breaches.slice(0, 1).map((b) => `Which tenants drive ${b.id}'s coverage?`), "Which loans mature in the next 12 months?", `What if rates rise ${bps + 100} bps instead?`],
    coverage: rows.length === loans.length ? { state: "complete", note: `All ${loans.length} loans in scope were stressed on their T12 figures.` } : { state: "partial", note: "Some loans had no T12 debt service; see the issues." },
  });
}

export const scenarioAnalysis: VeraTool = {
  name: "scenario_analysis",
  description:
    "Stress test loan coverage: DSCR per loan (or for one property's loans) if occupancy drops and/or interest rates rise, versus each covenant. Reproducible estimate with stated assumptions. Use for 'What if occupancy falls 10%?' or 'What if rates go up 200 basis points?'.",
  parameters: {
    type: "object",
    properties: {
      occupancyDropPct: { type: "number", description: "Occupancy drop in percent of base rent + recoveries (e.g. 10 for 10%). Default 0." },
      rateIncreaseBps: { type: "number", description: "Interest rate rise in basis points (100 = 1%). Applies to floating loans and fixed loans that must refinance within 12 months. Default 0." },
      property: { type: "string", description: "Optional property (name, city or code) to limit the test to its loans. Omit for the whole portfolio." },
    },
    additionalProperties: false,
  },
  run: (args, ctx) =>
    runScenarioAnalysis(
      {
        ...(args.occupancyDropPct !== undefined ? { occupancyDropPct: Number(args.occupancyDropPct) } : {}),
        ...(args.rateIncreaseBps !== undefined ? { rateIncreaseBps: Number(args.rateIncreaseBps) } : {}),
        ...(typeof args.property === "string" && args.property.trim() ? { property: str(args.property) } : {}),
      },
      ctx,
    ),
};

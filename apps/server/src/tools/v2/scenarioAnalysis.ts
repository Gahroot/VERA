/** scenario_analysis on v2: occupancy drop × rate rise on each loan's contract DSCR, from the store. */
import type { InvestigationResult, ScenarioOutput, Tone, Visual } from "@vera/investigation";
import { D } from "../../engine/money.js";
import type { ToolContext } from "../registry.js";
import { addMonths, pickProperty, properties, propertyNotPinned, strArg, V2Builder } from "./common.js";
import { v2Loans } from "./loans.js";
import { loanStress, stressedDscr } from "./scenario.js";

const tone = (v: string, min: string | null): Tone => (!min ? "neutral" : D(v).compare(D(min)) < 0 ? "risk" : D(v).compare(D(min).add(D("0.10"))) <= 0 ? "watch" : "good");

export async function runScenarioAnalysisV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("scenario_analysis", ctx);
  const clamp = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const occ = clamp(args.occupancyDropPct, 100);
  const bps = clamp(args.rateIncreaseBps, 1000);
  const question = `What happens to DSCR if occupancy drops ${occ}% and rates rise ${bps} bps?`;
  const pick = pickProperty(b, strArg(args.property));
  if (pick.state === "many" || pick.state === "not_found") return propertyNotPinned(b, question, pick);
  const code = pick.state === "one" ? pick.p.code : null;
  const names = new Map(properties(b).map((p) => [p.code, p.name]));
  ctx.emitStep("Reading the loans and their executed DSCR definitions", "documents");
  const refiBy = addMonths(b.asOf, 12);
  const loans = v2Loans(b).filter((l) => (code ? l.collateral.includes(code) : l.covenants.some((c) => c.covenant === "dscr")));
  ctx.emitStep(`Stressing ${loans.length} loans on their contract NOI and debt service`, "accounting");
  const occClaim = b.claim("assumption", `Occupancy drop: ${occ}% of NOI revenue lost, expenses unchanged`, { value: String(occ), unit: "pct" });
  const bpsClaim = b.claim("assumption", `Rate rise: ${bps} bps on the balance, applied to floating loans and fixed loans maturing by ${refiBy}`, { value: String(bps), unit: "count" });
  const HEAT_OCC = [0, 5, 10, 20];
  const HEAT_BPS = [0, 100, 200];
  const rows: Record<string, string | null>[] = [];
  const barsBase: Extract<Visual, { type: "bars" }>["bars"] = [];
  const barsScen: Extract<Visual, { type: "bars" }>["bars"] = [];
  const heat: { label: string; cells: (string | null)[]; tones: (Tone | null)[] }[] = [];
  const outputs: ScenarioOutput[] = [];
  const breaches: { id: string; dscr: string; min: string }[] = [];
  for (const l of loans) {
    const st = loanStress(b, l.id);
    if (!st) {
      b.issue("missing", "watch", `${l.id}: the store could not compute its DSCR (debt service or NOI unavailable), so it isn't stressed.`, l.acc.evs);
      continue;
    }
    const exposed = l.floating || Boolean(l.maturity.date && l.maturity.date <= refiBy);
    const sc = stressedDscr(st, occ, bps, exposed, l.acc.balance);
    const nowId = b.computed(`${l.id} DSCR now (${st.period}, contract definition)`, { label: `${l.id} DSCR`, formula: "NOI ÷ debt service", definition: "Per the loan's executed DSCR definition (store metric).", period: st.period, inputs: [{ label: "NOI", value: st.noi, unit: "USD", evidenceIds: st.evs }, { label: "Debt service", value: st.debtService, unit: "USD", evidenceIds: st.evs }], result: st.dscr, unit: "ratio", excluded: [] });
    const scId = b.computed(`ESTIMATE: ${l.id} DSCR with occupancy −${occ}% and rates +${bps} bps${exposed ? "" : " (fixed, not refinancing: rate rise not applied)"}`, { label: `${l.id} DSCR scenario`, formula: "(NOI − revenue lost) ÷ (debt service + added interest)", definition: "Revenue lost = occ% × collateral T12 NOI revenue; added interest = bps × accounting balance (floating, or fixed refinancing within 12 months).", period: st.period, inputs: [{ label: "NOI", value: st.noi, unit: "USD", evidenceIds: st.evs }, { label: "Revenue lost", value: D(st.noi).subtract(D(sc.noi)).toFixed(2), unit: "USD", evidenceIds: [] }, { label: "Debt service (stressed)", value: sc.ds, unit: "USD", evidenceIds: [] }], result: sc.dscr, unit: "ratio", excluded: [] }, "estimate");
    const breach = Boolean(st.threshold && D(sc.dscr).compare(D(st.threshold)) < 0);
    if (breach) breaches.push({ id: l.id, dscr: sc.dscr, min: st.threshold! });
    rows.push({ loan: l.id, collateral: l.collateral.map((c) => names.get(c) ?? c).join(", "), rate: exposed ? (l.floating ? "floating" : "fixed, refinancing ≤12 mo") : "fixed", now: st.dscr, scenario: sc.dscr, covenant: st.threshold, status: breach ? "BREACH" : tone(sc.dscr, st.threshold) === "watch" ? "watch" : "ok" });
    barsBase.push({ label: `${l.id} now`, value: st.dscr, tone: tone(st.dscr, st.threshold), claimId: nowId });
    barsScen.push({ label: `${l.id} scenario (covenant ${st.threshold ?? "n/a"}x)`, value: sc.dscr, tone: tone(sc.dscr, st.threshold), claimId: scId });
    outputs.push({ label: `${l.id} DSCR`, value: sc.dscr, unit: "ratio", tone: tone(sc.dscr, st.threshold), claimId: scId });
    if (heat.length < 45) for (const hb of HEAT_BPS) {
      const cells = HEAT_OCC.map((o) => stressedDscr(st, o, hb, exposed, l.acc.balance).dscr);
      heat.push({ label: `${l.id} +${hb}bps`, cells, tones: cells.map((c) => tone(c, st.threshold)) });
    }
  }
  const nBreach = b.claim("estimate", `${breaches.length} of ${rows.length} loans would breach their DSCR covenant under this scenario`, { value: String(breaches.length), unit: "count" });
  outputs.unshift({ label: "Covenant breaches", value: String(breaches.length), unit: "count", tone: breaches.length ? "risk" : "good", claimId: nBreach });
  for (const x of breaches.slice(0, 20)) b.issue("risk", "material", `ESTIMATE: ${x.id} would fall to ${x.dscr}x, below its ${x.min}x covenant, under occupancy −${occ}% and rates +${bps} bps.`);
  b.visual({ type: "scenario", id: b.vid(), title: "Stress test: move the sliders", assumptions: [{ key: "occupancyDropPct", label: "Occupancy drop", value: String(occ), unit: "pct", min: "0", max: "50", step: "1" }, { key: "rateIncreaseBps", label: "Rate rise (bps)", value: String(bps), unit: "count", min: "0", max: "500", step: "25" }], outputs: outputs.slice(0, 25), scenarioTool: "scenario_analysis", baseArgs: code ? { property: code } : {} });
  const order = (xs: typeof barsScen) => [...xs].sort((a, c) => Number(a.value) - Number(c.value)).slice(0, 25);
  b.visual({ type: "bars", id: b.vid(), title: `DSCR under the scenario (occupancy −${occ}%, +${bps} bps)`, unit: "ratio", bars: order(barsScen) });
  b.visual({ type: "bars", id: b.vid(), title: "DSCR today (contract definition)", unit: "ratio", bars: order(barsBase) });
  b.visual({ type: "heatmap", id: b.vid(), title: "DSCR sensitivity: occupancy drop × rate rise", unit: "ratio", rows: heat.map((h) => h.label), columns: HEAT_OCC.map((o) => `−${o}% occ.`), cells: heat.map((h) => h.cells), tones: heat.map((h) => h.tones) });
  b.visual({ type: "table", id: b.vid(), title: "Loans under the scenario", columns: [{ key: "loan", label: "Loan" }, { key: "collateral", label: "Collateral" }, { key: "rate", label: "Rate exposure" }, { key: "now", label: "DSCR now", unit: "ratio" }, { key: "scenario", label: "DSCR scenario", unit: "ratio" }, { key: "covenant", label: "Covenant", unit: "ratio" }, { key: "status", label: "Status" }], rows });
  b.visual({ type: "kpis", id: b.vid(), title: "Scenario", tiles: [{ label: "Occupancy drop", value: String(occ), unit: "pct", claimId: occClaim }, { label: "Rate rise (bps)", value: String(bps), unit: "count", claimId: bpsClaim }, { label: "Covenant breaches", value: String(breaches.length), unit: "count", tone: breaches.length ? "risk" : "good", claimId: nBreach }] });
  const worst = [...rows].sort((a, c) => Number(a.scenario) - Number(c.scenario))[0];
  const scope = code ? names.get(code) ?? code : "the portfolio";
  return b.finish({
    question,
    entities: [...(code ? [{ id: code, label: scope, kind: "property" }] : []), ...loans.slice(0, 20).map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" }))],
    period: rows.length ? "Contract DSCR window to the latest closed month, stressed" : "n/a",
    headline: `Occupancy −${occ}%, rates +${bps} bps: ${breaches.length} of ${rows.length} loans below covenant${worst ? `; weakest ${worst.loan} at ${worst.scenario}x` : ""}`,
    spoken: `This is an estimate: with occupancy down ${occ}% and rates up ${bps} basis points, ${breaches.length} of ${rows.length} loans${code ? ` on ${scope}` : ""} would fall below covenant${worst ? `, and the weakest is ${worst.loan} at ${worst.scenario}x` : ""}.`,
    followUps: [...breaches.slice(0, 1).map((x) => `Which tenants drive ${x.id}'s coverage?`), "Which loans mature in the next 12 months?", `What if rates rise ${bps + 100} bps instead?`],
    coverage: rows.length === loans.length ? { state: "complete", note: `All ${loans.length} loans in scope were stressed on their contract DSCR.` } : { state: "partial", note: "Some loans had no computable DSCR; see the issues." },
  });
}

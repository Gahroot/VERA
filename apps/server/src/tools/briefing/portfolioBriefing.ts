/**
 * "What should I be worried about today?" Runs VERA's standing checks as
 * sub-tasks (each one a real investigation with its own step lane), then ranks
 * what they found. It adds no new figures: every number shown comes from a
 * sub-investigation's own claims, carried over with its receipts.
 */
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult, Issue, Visual } from "@vera/investigation";
import { debtMaturities } from "../debt/debtMaturities.js";
import { costAnomalies } from "../ops/costAnomalies.js";
import { leasingOccupancy } from "../ops/leasingOccupancy.js";
import { receivablesAging } from "../ops/receivablesAging.js";
import { reconcileRentRollToGl } from "../ops/reconcileRentRoll.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { isV2Root } from "../../data-root.js";
import { portfolioBriefingV2 } from "./v2/briefing.js";

interface Check {
  key: string;
  area: string;
  tool: VeraTool;
  args: Record<string, unknown>;
}

const CHECKS: Check[] = [
  { key: "debt", area: "Debt maturities", tool: debtMaturities, args: { months: 12 } },
  { key: "ar", area: "Receivables", tool: receivablesAging, args: { minDaysOverdue: 91 } },
  { key: "leasing", area: "Leasing & occupancy", tool: leasingOccupancy, args: {} },
  { key: "costs", area: "Unusual expenses", tool: costAnomalies, args: {} },
  { key: "recon", area: "Rent roll vs ledger", tool: reconcileRentRollToGl, args: {} },
];

const RANK = { material: 0, watch: 1, info: 2 } as const;

/** Re-key one sub-result so its receipts can live beside the others'. */
export function prefixResult(r: InvestigationResult, p: string) {
  const k = (id: string) => `${p}.${id}`;
  const claims: Claim[] = r.claims.map((c) => ({ ...c, id: k(c.id), evidenceIds: c.evidenceIds.map(k), ...(c.calcId ? { calcId: k(c.calcId) } : {}) }));
  const calcs: CalcTrace[] = r.calcs.map((c) => ({ ...c, id: k(c.id), inputs: c.inputs.map((i) => ({ ...i, evidenceIds: i.evidenceIds.map(k) })) }));
  const evidence: EvidenceRef[] = r.evidence.map((e) => ({ ...e, id: k(e.id) }));
  const issues: Issue[] = r.issues.map((i) => ({ ...i, id: k(i.id), evidenceIds: i.evidenceIds.map(k), ...(i.claimIds ? { claimIds: i.claimIds.map(k) } : {}) }));
  return { claims, calcs, evidence, issues };
}

function mermaidLabel(s: string): string {
  return s.replace(/["[\]{}()<>|#;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export const portfolioBriefing: VeraTool = {
  name: "portfolio_briefing",
  description:
    "The executive briefing: runs VERA's standing checks across the whole portfolio (debt maturities, receivables, leasing and occupancy, unusual expenses, rent roll vs ledger) and ranks what needs attention. Call for 'what should I be worried about', 'how are we doing', 'give me the overview', or a morning briefing.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async run(_args, ctx) {
    // v2 enterprise: the same briefing built on the canonical store's generic screens.
    if (isV2Root()) return portfolioBriefingV2.run(_args, ctx);
    const started = performance.now();
    ctx.emitStep("Planning today's briefing: five standing checks");
    // Open every sub-task first (they are queued and visible), then run each for real.
    const tasks = CHECKS.map((c) => ({ check: c, task: ctx.startTask?.(c.key, c.area, c.tool.name) }));
    const outcomes: { check: Check; result?: InvestigationResult; error?: string }[] = [];
    await Promise.all(
      tasks.map(async ({ check, task }, i) => {
        await new Promise((r) => setTimeout(r, i * 5));
        const sub: ToolContext = task?.ctx ?? { investigationId: ctx.investigationId, emitStep: () => {} };
        try {
          const result = await check.tool.run(check.args, sub);
          task?.done(true, `${check.area}: ${result.headline}`);
          outcomes[i] = { check, result };
        } catch (e) {
          const error = e instanceof Error ? e.message : "failed";
          task?.done(false, `${check.area}: couldn't finish (${error})`);
          outcomes[i] = { check, error };
        }
      }),
    );
    ctx.emitStep("Ranking what needs your attention");

    const claims: Claim[] = [];
    const calcs: CalcTrace[] = [];
    const evidence: EvidenceRef[] = [];
    const issues: Issue[] = [];
    const concerns: { area: string; issue: Issue }[] = [];
    for (const o of outcomes) {
      if (!o.result) {
        issues.push({ id: `${o.check.key}.failed`, kind: "missing", severity: "material", text: `${o.check.area}: the check couldn't finish (${o.error}). Nothing from it is included.`, evidenceIds: [] });
        continue;
      }
      const p = prefixResult(o.result, o.check.key);
      claims.push(...p.claims);
      calcs.push(...p.calcs);
      evidence.push(...p.evidence);
      issues.push(...p.issues);
      for (const i of p.issues) if (i.severity !== "info") concerns.push({ area: o.check.area, issue: i });
    }
    concerns.sort((a, b) => RANK[a.issue.severity] - RANK[b.issue.severity]);
    const material = concerns.filter((c) => c.issue.severity === "material");
    const watch = concerns.filter((c) => c.issue.severity === "watch");
    const ok = outcomes.filter((o) => o.result).length;

    const nChecks = { id: "b.checks", kind: "fact" as const, text: "Standing checks completed", value: String(ok), unit: "count" as const, evidenceIds: [] };
    const nMaterial = { id: "b.material", kind: "computed" as const, text: "Material issues found across the checks", value: String(material.length), unit: "count" as const, evidenceIds: [...new Set(material.flatMap((c) => c.issue.evidenceIds))] };
    const nWatch = { id: "b.watch", kind: "computed" as const, text: "Items to watch", value: String(watch.length), unit: "count" as const, evidenceIds: [] };
    claims.unshift(nChecks, nMaterial, nWatch);

    const perArea = CHECKS.map((c) => ({
      label: c.area,
      value: String(concerns.filter((x) => x.area === c.area && x.issue.severity === "material").length),
      tone: concerns.some((x) => x.area === c.area && x.issue.severity === "material") ? ("risk" as const) : concerns.some((x) => x.area === c.area) ? ("watch" as const) : ("good" as const),
    }));

    const visuals: Visual[] = [
      { type: "kpis", id: "b.v1", title: "Today's briefing", tiles: [
        { label: "Checks run", value: nChecks.value, unit: "count", claimId: nChecks.id },
        { label: "Material issues", value: nMaterial.value, unit: "count", tone: material.length ? "risk" : "good", claimId: nMaterial.id },
        { label: "To watch", value: nWatch.value, unit: "count", tone: watch.length ? "watch" : "good", claimId: nWatch.id },
      ] },
      { type: "table", id: "b.v4", title: "The headline from each check", columns: [{ key: "area", label: "Check" }, { key: "headline", label: "Finding" }, { key: "coverage", label: "Coverage" }],
        rows: outcomes.map((o) => ({ area: o.check.area, headline: o.result?.headline ?? `Couldn't finish: ${o.error}`, coverage: o.result?.coverage.state ?? "unavailable" })) },
      { type: "table", id: "b.v2", title: "What needs your attention, most serious first", columns: [
        { key: "rank", label: "#" }, { key: "area", label: "Area" }, { key: "severity", label: "Severity" }, { key: "concern", label: "Finding" },
      ], rows: concerns.slice(0, 10).map((c, i) => ({ rank: String(i + 1), area: c.area, severity: c.issue.severity === "material" ? "Material" : "Watch", concern: c.issue.text })) },
      { type: "bars", id: "b.v3", title: "Material issues by area", unit: "count", bars: perArea },
      { type: "diagram", id: "b.v5", title: "How this briefing was put together", caption: "Each check is a full investigation with its own receipts; the briefing only ranks what they found.",
        mermaid: ["flowchart LR", "  B([Briefing])", ...outcomes.map((o, i) => `  B --> C${i}[${mermaidLabel(o.check.area)}]`),
          ...outcomes.map((o, i) => {
            const m = concerns.filter((x) => x.area === o.check.area && x.issue.severity === "material").length;
            return `  C${i} --> R${i}([${o.result ? `${m} material` : "not finished"}])`;
          }),
          ...outcomes.map((o, i) => {
            const m = concerns.filter((x) => x.area === o.check.area && x.issue.severity === "material").length;
            return `  class R${i} ${!o.result ? "watch" : m ? "risk" : "good"}`;
          })].join("\n") },
    ];

    const top = material[0] ?? watch[0];
    const leadAreas = perArea
      .filter((a) => a.value !== "0")
      .sort((x, y) => Number(y.value) - Number(x.value))
      .slice(0, 2)
      .map((a) => a.label.toLowerCase())
      .join(" and ");
    const spoken = !top
      ? `I ran ${ok} checks across the portfolio and nothing needs your attention today.`
      : `I ran ${ok} checks and found ${material.length} material issues, mostly in ${leadAreas}. Each check's headline is on screen, and every figure has its receipts.`;
    const headline = material.length ? `${material.length} things need your attention today` : watch.length ? `Nothing urgent; ${watch.length} items to watch` : "All clear across the portfolio today";
    const asOf = outcomes.find((o) => o.result)?.result?.interpreted.asOf ?? "";
    return {
      investigationId: ctx.investigationId,
      tool: "portfolio_briefing",
      interpreted: { question: "What should I be worried about today?", entities: [], period: "Latest close", asOf },
      headline,
      spoken,
      claims,
      calcs,
      evidence,
      issues,
      visuals,
      followUps: [...new Set(outcomes.flatMap((o) => o.result?.followUps.slice(0, 1) ?? []))].slice(0, 5),
      coverage: ok === CHECKS.length
        ? outcomes.some((o) => o.result?.coverage.state === "partial") ? { state: "partial", note: "Every check ran; some had gaps in their sources (see issues)." } : { state: "complete", note: "Every check ran on complete sources." }
        : { state: "partial", note: `${CHECKS.length - ok} of ${CHECKS.length} checks couldn't finish.` },
      elapsedMs: Math.round(performance.now() - started),
    };
  },
};

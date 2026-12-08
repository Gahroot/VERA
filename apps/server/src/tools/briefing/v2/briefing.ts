/**
 * The portfolio briefing and the risk register on the v2 enterprise: the standing checks in
 * checks.ts (generic store screens) run as sub-tasks, their issues are ranked by severity, then the
 * largest USD figure each issue cites, and assigned to asset and property managers from the
 * Project tracker's property list as of the date. Nothing here computes a new figure beyond counts.
 */
import type { Claim, EvidenceRef, InvestigationResult, Issue, Visual } from "@vera/investigation";
import { getStore } from "../../../store/index.js";
import type { ToolContext, VeraTool } from "../../registry.js";
import { type Base, type Scope, CHECK_AREAS, CHECKS, type CheckKey, type IssueMeta, type Owner, compareIssues, v2Base } from "./checks.js";

export interface RankedIssue {
  issue: Issue;
  meta: IssueMeta | undefined;
  key: CheckKey;
  area: string;
  tool: string;
}

export interface V2Briefing {
  result: InvestigationResult;
  ranked: RankedIssue[];
  areas: { key: string; label: string; tool: string }[];
  base: Base;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function mermaidLabel(s: string): string {
  return s.replace(/["[\]{}()<>|#;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Run every standing check on the store (as_of and role applied) and rank what they found. */
export async function runV2Briefing(args: Record<string, unknown>, ctx: ToolContext, scope: Scope = null): Promise<V2Briefing> {
  const started = performance.now();
  const store = getStore();
  const access = store.access({ asOf: str(args.as_of), role: str(args.role) });
  ctx.emitStep(`Planning today's briefing: ${CHECKS.length} standing checks on the canonical store`);
  const tasks = CHECKS.map((c) => ({ check: c, task: ctx.startTask?.(c.key, CHECK_AREAS[c.key], c.tool) }));
  ctx.emitStep("Reading covenants, property screen, aging, occupancy, loans and the close calendar", "accounting");
  await new Promise((r) => setTimeout(r, 0));
  const base = v2Base(store, access);
  const outcomes: { key: CheckKey; area: string; tool: string; result?: InvestigationResult; meta?: Map<string, IssueMeta>; error?: string }[] = [];
  for (const { check, task } of tasks) {
    const area = CHECK_AREAS[check.key];
    task?.ctx.emitStep(`Running ${check.tool} at ${access.asOf}`, "accounting");
    try {
      const o = check.run(base, scope, ctx.investigationId);
      task?.done(true, `${area}: ${o.result.headline}`);
      outcomes.push({ key: check.key, area, tool: check.tool, result: o.result, meta: o.meta });
    } catch (e) {
      const error = e instanceof Error ? e.message : "failed";
      task?.done(false, `${area}: couldn't finish (${error})`);
      outcomes.push({ key: check.key, area, tool: check.tool, error });
    }
  }
  ctx.emitStep("Ranking by severity, then the largest dollar figure each finding cites");

  const claims: Claim[] = [];
  const evidence = new Map<string, EvidenceRef>();
  const issues: Issue[] = [];
  const ranked: RankedIssue[] = [];
  for (const o of outcomes) {
    if (!o.result) {
      const issue: Issue = { id: `${o.key}.failed`, kind: "missing", severity: "material", text: `${o.area}: the check couldn't finish (${o.error}). Nothing from it is included.`, evidenceIds: [] };
      issues.push(issue);
      ranked.push({ issue, meta: undefined, key: o.key, area: o.area, tool: o.tool });
      continue;
    }
    claims.push(...o.result.claims);
    for (const e of o.result.evidence) evidence.set(e.id, e);
    for (const i of o.result.issues) {
      issues.push(i);
      ranked.push({ issue: i, meta: o.meta!.get(i.id), key: o.key, area: o.area, tool: o.tool });
    }
  }
  ranked.sort(compareIssues);
  const concerns = ranked.filter((r) => r.issue.severity !== "info");
  const material = concerns.filter((r) => r.issue.severity === "material");
  const watch = concerns.filter((r) => r.issue.severity === "watch");
  const ok = outcomes.filter((o) => o.result).length;

  const nChecks: Claim = { id: "b.checks", kind: "fact", text: "Standing checks completed", value: String(ok), unit: "count", evidenceIds: [] };
  const nMaterial: Claim = { id: "b.material", kind: "computed", text: "Material issues found across the checks", value: String(material.length), unit: "count", evidenceIds: [...new Set(material.flatMap((c) => c.issue.evidenceIds))].slice(0, 50) };
  const nWatch: Claim = { id: "b.watch", kind: "computed", text: "Items to watch", value: String(watch.length), unit: "count", evidenceIds: [] };
  claims.unshift(nChecks, nMaterial, nWatch);
  const perArea = outcomes.map((o) => {
    const m = material.filter((x) => x.key === o.key).length;
    return { label: o.area, value: String(m), tone: m ? ("risk" as const) : concerns.some((x) => x.key === o.key) ? ("watch" as const) : ("good" as const) };
  });
  const visuals: Visual[] = [
    { type: "kpis", id: "b.v1", title: "Today's briefing", tiles: [
      { label: "Checks run", value: nChecks.value!, unit: "count", claimId: nChecks.id },
      { label: "Material issues", value: nMaterial.value!, unit: "count", tone: material.length ? "risk" : "good", claimId: nMaterial.id },
      { label: "To watch", value: nWatch.value!, unit: "count", tone: watch.length ? "watch" : "good", claimId: nWatch.id },
    ] },
    { type: "table", id: "b.v4", title: "The headline from each check", columns: [{ key: "area", label: "Check" }, { key: "headline", label: "Finding" }, { key: "coverage", label: "Coverage" }],
      rows: outcomes.map((o) => ({ area: o.area, headline: o.result?.headline ?? `Couldn't finish: ${o.error}`, coverage: o.result?.coverage.state ?? "unavailable" })) },
    { type: "table", id: "b.v2", title: "What needs your attention, most serious first", columns: [{ key: "rank", label: "#" }, { key: "area", label: "Area" }, { key: "severity", label: "Severity" }, { key: "concern", label: "Finding" }, { key: "figure", label: "Largest cited figure", unit: "USD" }],
      rows: concerns.slice(0, 10).map((c, i) => ({ rank: String(i + 1), area: c.area, severity: c.issue.severity === "material" ? "Material" : "Watch", concern: c.issue.text, figure: c.meta?.usd?.value ?? null })) },
    { type: "bars", id: "b.v3", title: "Material issues by area", unit: "count", bars: perArea },
    { type: "diagram", id: "b.v5", title: "How this briefing was put together", caption: "Each check is a generic store screen with its own receipts; the briefing only ranks what they found.",
      mermaid: ["flowchart LR", "  B([Briefing])", ...outcomes.map((o, i) => `  B --> C${i}[${mermaidLabel(o.area)}]`),
        ...outcomes.map((o, i) => `  C${i} --> R${i}([${o.result ? `${material.filter((x) => x.key === o.key).length} material` : "not finished"}])`)].join("\n") },
  ];
  const leadAreas = perArea.filter((a) => a.value !== "0").sort((x, y) => Number(y.value) - Number(x.value)).slice(0, 2).map((a) => a.label.toLowerCase()).join(" and ");
  const top = material[0] ?? watch[0];
  const spoken = !top
    ? `I ran ${ok} checks across the portfolio and nothing needs your attention today.`
    : `I ran ${ok} checks and found ${material.length} material issues, mostly in ${leadAreas}. Each check's headline is on screen, and every figure has its receipts.`;
  const headline = material.length ? `${material.length} things need your attention today` : watch.length ? `Nothing urgent; ${watch.length} items to watch` : "All clear across the portfolio today";
  const result: InvestigationResult = {
    investigationId: ctx.investigationId,
    tool: "portfolio_briefing",
    interpreted: { question: "What should I be worried about today?", entities: [], period: "Latest close", asOf: access.asOf },
    headline,
    spoken,
    claims,
    calcs: outcomes.flatMap((o) => o.result?.calcs ?? []),
    evidence: [...evidence.values()],
    issues: ranked.map((r) => r.issue),
    visuals,
    followUps: ["What are our top 10 risks and who owns them?", ...outcomes.flatMap((o) => o.result?.followUps.slice(0, 1) ?? [])].slice(0, 5),
    coverage: ok === CHECKS.length
      ? outcomes.some((o) => o.result?.coverage.state !== "complete") ? { state: "partial", note: "Every check ran; some had gaps in their sources (see issues)." } : { state: "complete", note: "Every check ran on complete sources." }
      : { state: "partial", note: `${CHECKS.length - ok} of ${CHECKS.length} checks couldn't finish.` },
    elapsedMs: Math.round(performance.now() - started),
  };
  return { result, ranked, areas: outcomes.map((o) => ({ key: o.key, label: o.area, tool: o.tool })), base };
}

export const portfolioBriefingV2: Pick<VeraTool, "run"> = {
  async run(args, ctx) {
    return (await runV2Briefing(args, ctx)).result;
  },
};

/* ------------------------------------------------------------- risk register */

const SEV_LABEL = { material: "Material", watch: "Watch", info: "Info" } as const;
const SEV = { material: 0, watch: 1, info: 2 } as const;
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function mermaidSafe(s: string): string {
  return s.replace(/["[\]{}()<>|#;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
}

export const portfolioRisksV2: Pick<VeraTool, "run"> = {
  async run(args, ctx) {
    const started = performance.now();
    const limit = Math.max(1, Math.min(50, Number(args.limit ?? 10) || 10));
    const wantAm = norm(args.assetManager);
    const wantPm = norm(args.propertyManager);
    const wantProp = norm(args.property);
    const minSev = (args.minSeverity as keyof typeof SEV | undefined) ?? "info";
    const brief = await runV2Briefing(args, ctx);
    ctx.emitStep("Matching every finding to its property, asset manager and property manager", "tracker");
    const owners = brief.base.owners;
    const propsOf = (r: RankedIssue): Owner[] => [...new Set(r.meta?.properties ?? [])].map((c) => owners.get(c)).filter((o): o is Owner => !!o);
    const ranked = brief.ranked
      .filter((r) => SEV[r.issue.severity] <= SEV[minSev])
      .map((r) => ({ ...r, props: propsOf(r) }))
      .filter((r) => {
        if (wantAm && !r.props.some((p) => norm(p.assetManager).includes(wantAm))) return false;
        if (wantPm && !r.props.some((p) => norm(p.propertyManager).includes(wantPm))) return false;
        if (wantProp && !r.props.some((p) => norm(p.name).includes(wantProp) || norm(p.code) === wantProp || norm(p.market).includes(wantProp))) return false;
        return true;
      });
    const shown = ranked.slice(0, limit);
    const evById = new Map(brief.result.evidence.map((e) => [e.id, e]));
    const evidence = [...brief.result.evidence];
    const claims: Claim[] = [];
    const ownerEv = new Map<string, string>();
    for (const p of new Set(shown.flatMap((r) => r.props))) {
      if (!p.evidenceId || ownerEv.has(p.code)) continue;
      const e = brief.base.ev.get(p.evidenceId);
      if (!e) continue;
      if (!evById.has(e.id)) {
        evidence.push(e);
        evById.set(e.id, e);
      }
      ownerEv.set(p.code, e.id);
      claims.push({ id: `own.${p.code}`, kind: "fact", text: `${p.name}: asset manager ${p.assetManager || "not recorded"}, property manager ${p.propertyManager || "not recorded"}`, evidenceIds: [e.id] });
    }
    const UNASSIGNED = "Portfolio-wide (no single property)";
    const amOf = (r: (typeof shown)[number]) => [...new Set(r.props.map((p) => p.assetManager || "Not recorded"))];
    const pmOf = (r: (typeof shown)[number]) => [...new Set(r.props.map((p) => p.propertyManager || "Not recorded"))];
    const amKeys = (r: (typeof shown)[number]) => (r.props.length ? amOf(r) : [UNASSIGNED]);
    const total = ranked.length;
    const material = shown.filter((r) => r.issue.severity === "material").length;
    const amCounts = new Map<string, { all: number; material: number }>();
    for (const r of shown)
      for (const am of amKeys(r)) {
        const c = amCounts.get(am) ?? { all: 0, material: 0 };
        c.all++;
        if (r.issue.severity === "material") c.material++;
        amCounts.set(am, c);
      }
    const amRank = [...amCounts.entries()].filter(([k]) => k !== UNASSIGNED).sort((a, b) => b[1].material - a[1].material || b[1].all - a[1].all);
    const top = amRank[0];
    const scope = [wantAm && `asset manager “${args.assetManager}”`, wantPm && `property manager “${args.propertyManager}”`, wantProp && `property “${args.property}”`, minSev !== "info" && `${minSev} and above`].filter(Boolean).join(", ");
    claims.unshift(
      { id: "r.total", kind: "computed", text: `Findings flagged by the standing checks${scope ? ` (${scope})` : ""}`, value: String(total), unit: "count", evidenceIds: [] },
      { id: "r.shown", kind: "computed", text: "Risks shown, ranked", value: String(shown.length), unit: "count", evidenceIds: [] },
      { id: "r.material", kind: "computed", text: "Material risks among those shown", value: String(material), unit: "count", evidenceIds: [] },
      { id: "r.owners", kind: "computed", text: "Asset managers with at least one risk shown", value: String(amRank.length), unit: "count", evidenceIds: [...ownerEv.values()] },
    );
    for (const [am, c] of amRank) claims.push({ id: `r.am.${norm(am).replace(/ /g, "-")}`, kind: "computed", text: `Material risks on ${am}'s properties (among those shown)`, value: String(c.material), unit: "count", evidenceIds: [...new Set(shown.filter((r) => amOf(r).includes(am)).flatMap((r) => r.props.map((p) => ownerEv.get(p.code)!).filter(Boolean)))] });
    shown.forEach((r, i) => claims.push({ id: `r.item.${i + 1}`, kind: "fact", text: `#${i + 1} (${SEV_LABEL[r.issue.severity]}, ${r.area}): ${r.issue.text}`, evidenceIds: [...r.issue.evidenceIds, ...r.props.map((p) => ownerEv.get(p.code)!).filter(Boolean)] }));
    const areas = [...new Set(shown.map((r) => r.area))];
    const amNames = [...amCounts.keys()];
    const visuals: Visual[] = [
      { type: "kpis", id: "r.v1", title: "Risk register", tiles: [
        { label: "Findings flagged", value: String(total), unit: "count", claimId: "r.total" },
        { label: "Shown, ranked", value: String(shown.length), unit: "count", claimId: "r.shown" },
        { label: "Material", value: String(material), unit: "count", tone: material ? "risk" : "good", claimId: "r.material" },
        { label: "Asset managers involved", value: String(amRank.length), unit: "count", claimId: "r.owners" },
      ] },
      { type: "table", id: "r.v2", title: `${total > limit ? `Top ${shown.length} of ${total}` : `All ${total}`} risks, most serious first, with their owners`, columns: [
        { key: "rank", label: "#" }, { key: "risk", label: "Risk" }, { key: "property", label: "Property" },
        { key: "am", label: "Asset manager" }, { key: "pm", label: "Property manager" }, { key: "figure", label: "Largest linked figure", unit: "USD" },
        { key: "severity", label: "Severity" }, { key: "area", label: "Area" },
      ], rows: shown.map((r, i) => ({ rank: String(i + 1), risk: r.issue.text, severity: SEV_LABEL[r.issue.severity], area: r.area, property: r.props.length ? r.props.map((p) => p.name).join(", ") : "Portfolio-wide", am: r.props.length ? amOf(r).join(", ") : "—", pm: r.props.length ? pmOf(r).join(", ") : "—", figure: r.meta?.usd?.value ?? null })) },
      { type: "bars", id: "r.v3", title: "Risks by asset manager (material in red)", unit: "count", bars: [...amCounts.entries()].sort((a, b) => b[1].all - a[1].all).map(([am, c]) => ({ label: `${am} · ${c.material} material`, value: String(c.all), tone: c.material ? "risk" : "watch" })) },
      { type: "heatmap", id: "r.v4", title: "Where each owner's risks sit", unit: "count", rows: amNames, columns: areas,
        cells: amNames.map((am) => areas.map((a) => { const n = shown.filter((r) => r.area === a && amKeys(r).includes(am)).length; return n ? String(n) : null; })),
        tones: amNames.map((am) => areas.map((a) => (shown.some((r) => r.area === a && amKeys(r).includes(am) && r.issue.severity === "material") ? "risk" : shown.some((r) => r.area === a && amKeys(r).includes(am)) ? "watch" : null))) },
    ];
    const byProp = new Map<string, { p: Owner; n: number; m: number }>();
    for (const r of shown) for (const p of r.props) { const e = byProp.get(p.code) ?? { p, n: 0, m: 0 }; e.n++; if (r.issue.severity === "material") e.m++; byProp.set(p.code, e); }
    if (byProp.size) {
      const lines = ["flowchart LR"];
      const id = (s: string) => s.replace(/[^A-Za-z0-9]/g, "_");
      for (const { p, n, m } of byProp.values()) {
        lines.push(`  AM_${id(norm(p.assetManager))}([${mermaidSafe(p.assetManager || "Asset manager not recorded")}]) --> P_${id(p.code)}[${mermaidSafe(p.name)} · ${n} risk${n === 1 ? "" : "s"}]`);
        lines.push(`  P_${id(p.code)} --> PM_${id(norm(p.propertyManager))}([${mermaidSafe(p.propertyManager || "PM not recorded")}])`);
        if (m) lines.push(`  class P_${id(p.code)} risk`);
      }
      lines.push("  classDef risk stroke:#FF5C5C,stroke-width:2px");
      visuals.push({ type: "diagram", id: "r.v5", title: "Who is on the hook: asset manager → property → property manager", caption: "From the Project tracker's property list as of the date, joined by property code. Red: at least one material risk.", mermaid: lines.join("\n") });
    }
    const unassigned = shown.filter((r) => !r.props.length).length;
    const issues: Issue[] = [
      ...(total < limit ? [{ id: "r.fewer", kind: "partial" as const, severity: "info" as const, text: `You asked for ${limit}; the standing checks flag ${total}${scope ? ` for ${scope}` : ""}, so all of them are shown. Nothing is padded.`, evidenceIds: [] }] : []),
      ...(unassigned ? [{ id: "r.unassigned", kind: "partial" as const, severity: "info" as const, text: `${unassigned} of the risks shown aren't tied to a single property (portfolio-wide or data-coverage findings), so they have no asset or property manager.`, evidenceIds: [] }] : []),
      { id: "r.method", kind: "unverified" as const, severity: "info" as const, text: "Ranking: severity first, then the largest dollar figure the finding itself cites (figures are not added together across findings, which would double count), then the kind of finding.", evidenceIds: [] },
    ];
    const spokenTop = top ? ` ${top[0]} has the most material ones, ${top[1].material}.` : "";
    const spoken = total === 0
      ? `None of the standing checks flag anything${scope ? ` for ${scope}` : ""}.`
      : `${total < limit ? `The checks flag ${total} risks, so here are all ${total}` : total === limit ? `Here are all ${total} flagged risks` : `Here are the top ${shown.length} of ${total} flagged risks`}, most serious first.${spokenTop} The table shows each one's asset manager and property manager.`;
    const topProp = [...byProp.values()].sort((a, b) => b.m - a.m || b.n - a.n)[0];
    return {
      investigationId: ctx.investigationId,
      tool: "portfolio_risks",
      interpreted: { question: `Top ${limit} portfolio risks${scope ? ` (${scope})` : ""}, with owners`, entities: [...byProp.values()].slice(0, 8).map(({ p }) => ({ id: p.code, label: p.name, kind: "property" })), period: "Latest close", asOf: brief.result.interpreted.asOf },
      headline: total ? `${shown.length} ${total > limit ? `of ${total} ` : ""}risks ranked, ${material} material${top ? `; ${top[0]} owns the most` : ""}` : "No risks flagged",
      spoken,
      claims: [...claims, ...brief.result.claims],
      calcs: brief.result.calcs,
      evidence,
      issues,
      visuals,
      followUps: [...(top ? [`Show only ${top[0]}'s risks`] : []), ...(topProp ? [`What's our exposure on ${topProp.p.name}?`] : []), "Which of these are sources disagreeing?", "What should we tackle first?"].slice(0, 4),
      coverage: brief.result.coverage,
      elapsedMs: Math.round(performance.now() - started),
    };
  },
};

/**
 * "What are our top N risks, and who owns them?" Runs the standing checks (the
 * same real sub-investigations as the briefing), ranks every flagged finding,
 * and assigns each to its property's asset manager and property manager from
 * the Project tracker's property list (joined by property code; tenants and
 * loans are carried to their properties by id). No figure is computed here
 * beyond counting; each finding keeps its own receipts.
 */
import type { Claim, InvestigationResult, Issue, Visual } from "@vera/investigation";
import { activeDataset } from "../../engine/dataset.js";
import { relatedEntities, trackerProperties, type TrackerProperty } from "../../engine/related.js";
import type { VeraTool } from "../registry.js";
import { isV2Root } from "../../data-root.js";
import { portfolioRisksV2 } from "./v2/briefing.js";
import { portfolioBriefing } from "./portfolioBriefing.js";

const SEV = { material: 0, watch: 1, info: 2 } as const;
const KIND_ORDER = ["conflict", "risk", "anomaly", "unverified", "stale", "missing", "partial", "ambiguous"];
const SEV_LABEL = { material: "Material", watch: "Watch", info: "Info" } as const;
const AREA_BY_KEY: Record<string, string> = { debt: "Debt maturities", ar: "Receivables", leasing: "Leasing & occupancy", costs: "Unusual expenses", recon: "Rent roll vs ledger" };

interface Ranked {
  issue: Issue;
  area: string;
  props: TrackerProperty[];
  via: string[];
  usd: string | null;
  usdLabel: string | null;
}

function mermaidSafe(s: string): string {
  return s.replace(/["[\]{}()<>|#;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
}

export const portfolioRisks: VeraTool = {
  name: "portfolio_risks",
  description:
    "Ranks the portfolio's risks and assigns each to its owners. Runs every standing check (debt, receivables, leasing, expenses, rent roll vs ledger), ranks all flagged findings (severity, then the largest dollar figure linked to the finding), and lists each finding's property, asset manager and property manager from the Project tracker. Use for 'top N risks', 'biggest risks', 'what are the risks and who owns them', 'risks by asset manager / property manager', 'what's on <person>'s plate'.",
  parameters: {
    type: "object",
    properties: {
      limit: { type: "integer", minimum: 1, maximum: 50, description: "How many risks to show, e.g. 20 for 'top 20'. Default 10." },
      assetManager: { type: "string", description: "Only risks on this asset manager's properties (name as said)." },
      propertyManager: { type: "string", description: "Only risks on this property manager's properties." },
      property: { type: "string", description: "Only risks on this property (name, city or code)." },
      minSeverity: { type: "string", enum: ["material", "watch", "info"], description: "Lowest severity to include. Default: all." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    if (isV2Root()) return portfolioRisksV2.run(args, ctx);
    const started = performance.now();
    const ds = activeDataset();
    const limit = Math.max(1, Math.min(50, Number(args.limit ?? 10) || 10));
    const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const wantAm = norm(args.assetManager);
    const wantPm = norm(args.propertyManager);
    const wantProp = norm(args.property);
    const minSev = (args.minSeverity as keyof typeof SEV | undefined) ?? "info";

    // 1. The real checks (each a live sub-investigation with its own step lane).
    const brief: InvestigationResult = await portfolioBriefing.run({}, ctx);

    // 2. Owners from the Project tracker.
    ctx.emitStep("Matching every finding to its property, asset manager and property manager", "tracker");
    const board = ds.boards.get("property_list");
    const props = trackerProperties(ds);
    const evById = new Map(brief.evidence.map((e) => [e.id, e]));
    const claimById = new Map(brief.claims.map((c) => [c.id, c]));
    const ranked: Ranked[] = brief.issues
      .filter((i) => SEV[i.severity] <= SEV[minSev])
      .map((issue) => {
        const evidence = issue.evidenceIds.map((id) => evById.get(id)).filter((e) => !!e);
        const rel = relatedEntities(ds, issue, evidence).filter((r) => r.kind === "property");
        const p = rel.map((r) => props.find((x) => x.code === r.id)).filter((x): x is TrackerProperty => !!x);
        const money = (issue.claimIds ?? [])
          .map((id) => claimById.get(id))
          .filter((c): c is Claim => !!c && c.unit === "USD" && !!c.value && /^-?\d+(\.\d+)?$/.test(c.value))
          .sort((a, b) => Math.abs(Number(b.value)) - Math.abs(Number(a.value)))[0];
        return { issue, area: AREA_BY_KEY[issue.id.split(".")[0]!] ?? "Briefing", props: p, via: rel.map((r) => r.via ?? "").filter(Boolean), usd: money?.value ?? null, usdLabel: money?.text ?? null };
      })
      .filter((r) => {
        if (wantAm && !r.props.some((p) => norm(p.assetManager).includes(wantAm))) return false;
        if (wantPm && !r.props.some((p) => norm(p.propertyManager).includes(wantPm))) return false;
        if (wantProp && !r.props.some((p) => norm(p.name).includes(wantProp) || norm(p.code) === wantProp || norm(p.market).includes(wantProp))) return false;
        return true;
      })
      .sort(
        (a, b) =>
          SEV[a.issue.severity] - SEV[b.issue.severity] ||
          Number(b.usd !== null) - Number(a.usd !== null) ||
          Math.abs(Number(b.usd ?? 0)) - Math.abs(Number(a.usd ?? 0)) ||
          KIND_ORDER.indexOf(a.issue.kind) - KIND_ORDER.indexOf(b.issue.kind),
      );
    const shown = ranked.slice(0, limit);

    // 3. Receipts for ownership: the tracker row of every property shown.
    const ownerEv = new Map<string, string>();
    const claims: Claim[] = [];
    const evidence = [...brief.evidence];
    if (board) {
      for (const p of new Set(shown.flatMap((r) => r.props))) {
        const item = board.items.find((i) => i.id === p.itemId);
        if (!item) continue;
        const id = `own.trk:${board.name}#${item.id}`;
        if (!ownerEv.has(p.code)) {
          evidence.push({ id, system: "tracker", recordType: board.name, file: board.file, locator: `item ${item.id} (“${item.name}”)`, excerpt: `Property Code: ${p.code} · Asset Manager: ${p.assetManager} · Property Manager: ${p.propertyManager}`, asOf: (item.updatedAt || board.updatedAt).slice(0, 10), title: `${board.title}: ${item.name}` });
          ownerEv.set(p.code, id);
          claims.push({ id: `own.${p.code}`, kind: "fact", text: `${p.name}: asset manager ${p.assetManager || "not recorded"}, property manager ${p.propertyManager || "not recorded"}`, evidenceIds: [id] });
        }
      }
    }

    const amOf = (r: Ranked) => [...new Set(r.props.map((p) => p.assetManager || "Not recorded"))];
    const pmOf = (r: Ranked) => [...new Set(r.props.map((p) => p.propertyManager || "Not recorded"))];
    const UNASSIGNED = "Portfolio-wide (no single property)";
    const amKeys = (r: Ranked) => (r.props.length ? amOf(r) : [UNASSIGNED]);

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
    for (const [am, c] of amRank) claims.push({ id: `r.am.${norm(am).replace(/ /g, "-")}`, kind: "computed", text: `Material risks on ${am}'s properties (among those shown)`, value: String(c.material), unit: "count", evidenceIds: shown.filter((r) => amOf(r).includes(am)).flatMap((r) => r.props.map((p) => ownerEv.get(p.code)!).filter(Boolean)) });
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
      ], rows: shown.map((r, i) => ({
        rank: String(i + 1),
        risk: r.issue.text,
        severity: SEV_LABEL[r.issue.severity],
        area: r.area,
        property: r.props.length ? r.props.map((p) => p.name).join(", ") + (r.via.length ? ` (via ${r.via.join("; ")})` : "") : "Portfolio-wide",
        am: r.props.length ? amOf(r).join(", ") : "—",
        pm: r.props.length ? pmOf(r).join(", ") : "—",
        figure: r.usd,
      })) },
      { type: "bars", id: "r.v3", title: "Risks by asset manager (material in red)", unit: "count", bars: [...amCounts.entries()].sort((a, b) => b[1].all - a[1].all).map(([am, c]) => ({ label: `${am} · ${c.material} material`, value: String(c.all), tone: c.material ? "risk" : "watch" })) },
      { type: "heatmap", id: "r.v4", title: "Where each owner's risks sit", unit: "count", rows: amNames, columns: areas,
        cells: amNames.map((am) => areas.map((a) => { const n = shown.filter((r) => r.area === a && amKeys(r).includes(am)).length; return n ? String(n) : null; })),
        tones: amNames.map((am) => areas.map((a) => (shown.some((r) => r.area === a && amKeys(r).includes(am) && r.issue.severity === "material") ? "risk" : shown.some((r) => r.area === a && amKeys(r).includes(am)) ? "watch" : null))) },
    ];
    const byProp = new Map<string, { p: TrackerProperty; n: number; m: number }>();
    for (const r of shown) for (const p of r.props) { const e = byProp.get(p.code) ?? { p, n: 0, m: 0 }; e.n++; if (r.issue.severity === "material") e.m++; byProp.set(p.code, e); }
    if (byProp.size) {
      const lines = ["flowchart LR"];
      const amId = (s: string) => `AM_${norm(s).replace(/ /g, "_")}`;
      const pmId = (s: string) => `PM_${norm(s).replace(/ /g, "_")}`;
      for (const { p, n, m } of byProp.values()) {
        lines.push(`  ${amId(p.assetManager)}([${mermaidSafe(p.assetManager || "Asset manager not recorded")}]) --> ${p.code.replace(/-/g, "_")}[${mermaidSafe(p.name)} · ${n} risk${n === 1 ? "" : "s"}]`);
        lines.push(`  ${p.code.replace(/-/g, "_")} --> ${pmId(p.propertyManager)}([${mermaidSafe(p.propertyManager || "PM not recorded")}])`);
        if (m) lines.push(`  class ${p.code.replace(/-/g, "_")} risk`);
      }
      lines.push("  classDef risk stroke:#FF5C5C,stroke-width:2px");
      visuals.push({ type: "diagram", id: "r.v5", title: "Who is on the hook: asset manager → property → property manager", caption: "From the Project tracker's property list, joined by property code. Red: at least one material risk.", mermaid: lines.join("\n") });
    }

    const unassigned = shown.filter((r) => !r.props.length).length;
    const issues: Issue[] = [
      ...(total < limit ? [{ id: "r.fewer", kind: "partial" as const, severity: "info" as const, text: `You asked for ${limit}; the standing checks flag ${total}${scope ? ` for ${scope}` : ""}, so all of them are shown. Nothing is padded.`, evidenceIds: [] }] : []),
      ...(unassigned ? [{ id: "r.unassigned", kind: "partial" as const, severity: "info" as const, text: `${unassigned} of the risks shown aren't tied to a single property (portfolio-wide or data-coverage findings), so they have no asset or property manager.`, evidenceIds: [] }] : []),
      { id: "r.method", kind: "unverified" as const, severity: "info" as const, text: "Ranking: severity first, then the largest dollar figure the finding itself cites (figures are not added together across findings, which would double count), then the kind of finding.", evidenceIds: [] },
    ];

    const spokenTop = top ? ` ${top[0]} has the most material ones, ${top[1].material}.` : "";
    const spoken =
      total === 0
        ? `None of the standing checks flag anything${scope ? ` for ${scope}` : ""}.`
        : `${total < limit ? `The checks flag ${total} risks, so here are all ${total}` : total === limit ? `Here are all ${total} flagged risks` : `Here are the top ${shown.length} of ${total} flagged risks`}, most serious first.${spokenTop} The table shows each one's asset manager and property manager.`;
    const topProp = [...byProp.values()].sort((a, b) => b.m - a.m || b.n - a.n)[0];

    return {
      investigationId: ctx.investigationId,
      tool: "portfolio_risks",
      interpreted: { question: `Top ${limit} portfolio risks${scope ? ` (${scope})` : ""}, with owners`, entities: shown.flatMap((r) => r.props).filter((p, i, a) => a.findIndex((x) => x.code === p.code) === i).slice(0, 8).map((p) => ({ id: p.code, label: p.name, kind: "property" })), period: "Latest close", asOf: brief.interpreted.asOf },
      headline: total ? `${shown.length} ${total > limit ? `of ${total} ` : ""}risks ranked, ${material} material${top ? `; ${top[0]} owns the most` : ""}` : "No risks flagged",
      spoken,
      claims: [...claims, ...brief.claims],
      calcs: brief.calcs,
      evidence,
      issues,
      visuals,
      followUps: [
        ...(top ? [`Show only ${top[0]}'s risks`] : []),
        ...(topProp ? [`What's our exposure on ${topProp.p.name}?`] : []),
        "Which of these are sources disagreeing?",
        "What should we tackle first?",
      ].slice(0, 4),
      coverage: brief.coverage,
      elapsedMs: Math.round(performance.now() - started),
    };
  },
};

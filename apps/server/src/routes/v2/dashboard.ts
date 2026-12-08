/**
 * Dashboards and the Review inbox on the v2 enterprise, built on the canonical store's screens
 * (tools/briefing/v2/checks.ts). Same response shapes as the v1 routes (routes/dashboard.ts);
 * the filter bar resolves through the Project tracker's property list as of the date.
 */
import type { Claim, EvidenceRef, InvestigationResult, Issue } from "@vera/investigation";
import type { RelatedEntity } from "../../engine/related.js";
import { activeDatasetInfo } from "../../engine/dataset.js";
import { getStore } from "../../store/index.js";
import { runV2Briefing, type RankedIssue } from "../../tools/briefing/v2/briefing.js";
import { type Base, type CheckOutput, type Scope, arCheck, covenantCheck, debtCheck, freshnessCheck, leasingCheck, propertyCheck, v2Base } from "../../tools/briefing/v2/checks.js";
import type { ToolContext } from "../../tools/registry.js";
import type { DashboardFilters, DashboardKpi, DashboardResponse, DashboardSection, DashboardTab, ReviewItem, ReviewResponse } from "../dashboard.js";

const quiet = (investigationId: string): ToolContext => ({ investigationId, emitStep: () => {} });

interface Run {
  tool: string;
  label: string;
  args: Record<string, unknown>;
  make: (b: Base, scope: Scope, id: string) => Promise<CheckOutput["result"]>;
}

const sync = (f: (b: Base, s: Scope, id: string) => CheckOutput) => async (b: Base, s: Scope, id: string) => f(b, s, id).result;

const TAB_RUNS: Record<DashboardTab, Run[]> = {
  overview: [
    { tool: "portfolio_briefing", label: "Today's briefing", args: {}, make: async (_b, s, id) => (await runV2Briefing({}, quiet(id), s)).result },
    { tool: "debt_maturities", label: "Debt maturities", args: { months: 12 }, make: sync((b, s, id) => debtCheck(b, s, id)) },
    { tool: "receivables_aging", label: "Receivables 91+ days", args: { minDaysOverdue: 91 }, make: sync((b, s, id) => arCheck(b, s, id, 91)) },
  ],
  leasing: [
    { tool: "leasing_occupancy", label: "Occupancy & leasing", args: {}, make: sync((b, s, id) => leasingCheck(b, s, id)) },
    { tool: "property_screen", label: "Property signals", args: {}, make: sync((b, s, id) => propertyCheck(b, s, id)) },
  ],
  receivables: [
    { tool: "receivables_aging", label: "All receivables", args: { minDaysOverdue: 0 }, make: sync((b, s, id) => arCheck(b, s, id, 0)) },
    { tool: "receivables_aging", label: "Receivables 91+ days", args: { minDaysOverdue: 91 }, make: sync((b, s, id) => arCheck(b, s, id, 91)) },
  ],
  debt: [
    { tool: "debt_maturities", label: "Debt maturities", args: { months: 12 }, make: sync((b, s, id) => debtCheck(b, s, id)) },
    { tool: "covenant_test", label: "Covenant tests", args: {}, make: sync((b, s, id) => covenantCheck(b, s, id)) },
  ],
  expenses: [
    { tool: "property_screen", label: "NOI vs a year ago", args: {}, make: sync((b, s, id) => propertyCheck(b, s, id)) },
    { tool: "data_freshness", label: "Books & close status", args: {}, make: sync((b, s, id) => freshnessCheck(b, s, id)) },
  ],
};

function base(): Base {
  const store = getStore();
  return v2Base(store, store.access({}));
}

function resolveFilters(b: Base, f: DashboardFilters): { codes: string[] | null; error?: string } {
  if (!f.property && !f.assetManager && !f.type) return { codes: null };
  const all = [...b.owners.values()];
  if (f.property && !all.some((p) => p.code === f.property)) return { codes: null, error: `Unknown property code "${f.property}". Use one of: ${all.map((p) => p.code).join(", ")}` };
  return { codes: all.filter((p) => (!f.property || p.code === f.property) && (!f.assetManager || p.assetManager === f.assetManager) && (!f.type || p.type === f.type)).map((p) => p.code) };
}

export async function buildDashboardV2(tab: DashboardTab, filters: DashboardFilters): Promise<DashboardResponse | { error: string }> {
  const started = performance.now();
  const b = base();
  const info = activeDatasetInfo();
  const { codes, error } = resolveFilters(b, filters);
  if (error) return { error };
  const scope: Scope = codes ? new Set(codes) : null;
  const notes: string[] = [];
  if (codes && codes.length === 0) notes.push("No property matches these filters; every figure below is empty.");
  const suffix = codes ? (codes.length === 1 ? `_${codes[0]!.replace(/[^A-Za-z0-9]+/g, "-")}` : "_filtered") : "_all";
  const sections: DashboardSection[] = TAB_RUNS[tab].map((run, i) => ({
    investigationId: `dash_${tab}_${i}${suffix}`,
    tool: run.tool,
    label: codes?.length === 1 ? `${run.label} · ${b.owners.get(codes[0]!)?.name ?? codes[0]}` : run.label,
    args: { ...run.args, ...(codes?.length === 1 ? { property: codes[0] } : {}) },
    ...(codes?.length === 1 ? { property: { code: codes[0]!, name: b.owners.get(codes[0]!)?.name ?? codes[0]! } } : {}),
  }));
  const results: InvestigationResult[] = [];
  for (const [i, run] of TAB_RUNS[tab].entries()) results.push(await run.make(b, scope, sections[i]!.investigationId));
  const kpis: DashboardKpi[] = [];
  results.forEach((r, i) => {
    const v = r.visuals.find((x) => x.type === "kpis");
    if (!v || v.type !== "kpis") return;
    for (const t of v.tiles.slice(0, 3)) kpis.push({ label: t.label, value: t.value, unit: t.unit, ...(t.tone ? { tone: t.tone } : {}), ...(t.claimId ? { claimId: t.claimId } : {}), investigationId: r.investigationId, source: sections[i]!.label });
  });
  const props = [...b.owners.values()];
  return {
    tab,
    filters,
    variant: info.variant,
    asOf: b.asOf,
    company: info.company,
    propertyCodes: codes,
    options: {
      properties: props.map((p) => ({ code: p.code, name: p.name })),
      assetManagers: [...new Set(props.map((p) => p.assetManager).filter(Boolean))].sort(),
      types: [...new Set(props.map((p) => p.type).filter(Boolean))].sort(),
    },
    results,
    sections,
    kpis: kpis.slice(0, 9),
    notes,
    elapsedMs: Math.round(performance.now() - started),
  };
}

/* ------------------------------------------------------------------ review */

function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function related(b: Base, r: RankedIssue): RelatedEntity[] {
  const out: RelatedEntity[] = [];
  for (const c of new Set(r.meta?.properties ?? [])) out.push({ kind: "property", id: c, label: b.names.get(c) ?? c, href: `/records/properties/${encodeURIComponent(c)}` });
  for (const l of new Set(r.meta?.loans ?? [])) out.push({ kind: "loan", id: l, label: l, href: `/records/loans/${encodeURIComponent(l)}` });
  for (const t of r.meta?.tenants ?? []) out.push({ kind: "tenant", id: t.id, label: t.name, href: `/records/tenants/${encodeURIComponent(t.id)}` });
  return out;
}

function suggestedQuestion(r: RankedIssue, rel: RelatedEntity[]): string {
  const prop = rel.find((x) => x.kind === "property");
  const tenant = rel.find((x) => x.kind === "tenant");
  const loan = rel.find((x) => x.kind === "loan");
  if (r.issue.kind === "conflict" && loan) return `Do our systems agree on loan ${loan.id}? Check accounting, the tracker and the signed documents.`;
  if (r.key === "covenants" && loan) return `Why does loan ${loan.id} fail its covenant, and how much cushion is left?`;
  if (r.key === "debt" && loan) return `What are our options on loan ${loan.id} before it matures?`;
  if (r.key === "ar" && tenant) return `What's our exposure to ${tenant.label}?`;
  if (prop) return `What's driving the decline at ${prop.label}?`;
  return `Why is this flagged: ${r.issue.text.slice(0, 80)}?`;
}

export async function buildReviewV2(): Promise<ReviewResponse> {
  const info = activeDatasetInfo();
  const { result, ranked, areas, base: b } = await runV2Briefing({}, quiet("review_briefing"));
  const evById = new Map(result.evidence.map((e) => [e.id, e]));
  const claimById = new Map(result.claims.map((c) => [c.id, c]));
  const seen = new Map<string, number>();
  const items: ReviewItem[] = ranked.map((r) => {
    const evidence = r.issue.evidenceIds.map((id) => evById.get(id)).filter((e): e is EvidenceRef => !!e);
    const claims = (r.issue.claimIds ?? []).map((id) => claimById.get(id)).filter((c): c is Claim => !!c);
    const rel = related(b, r);
    let id = `${r.tool}:${r.issue.kind}:${hash(`${r.tool}|${r.issue.kind}|${r.issue.text}`)}`;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    if (n) id = `${id}-${n + 1}`;
    return { id, severity: r.issue.severity, kind: r.issue.kind, text: r.issue.text, area: r.area, tool: r.tool, investigationId: result.investigationId, issueId: r.issue.id, evidenceIds: r.issue.evidenceIds, evidence, claims, related: rel, suggestedQuestion: suggestedQuestion(r, rel) };
  });
  const count = (s: Issue["severity"]) => items.filter((i) => i.severity === s).length;
  return {
    variant: info.variant,
    asOf: b.asOf,
    company: info.company,
    counts: { total: items.length, material: count("material"), watch: count("watch"), info: count("info") },
    areas,
    items,
    investigation: result,
  };
}

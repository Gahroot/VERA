/**
 * Dashboards and the Review inbox. Both only run the real investigation tools
 * from the registry and lay out what they return: no figure is computed here.
 * The filter bar maps onto the tools' own `property` argument; asset manager
 * and type are resolved to property codes from the Project tracker's property
 * list, and each property-aware tool runs once per matching property.
 */
import type { Hono } from "hono";
import type { Claim, EvidenceRef, InvestigationResult, Issue, Tone } from "@vera/investigation";
import { activeDataset, type Dataset } from "../engine/dataset.js";
import { defaultRegistry, type ToolContext, type ToolRegistry } from "../tools/registry.js";
import { relatedEntities, trackerProperties, type RelatedEntity, type TrackerProperty } from "../engine/related.js";
import { isV2Root } from "../data-root.js";
import { buildDashboardV2, buildReviewV2 } from "./v2/dashboard.js";

export { relatedEntities, trackerProperties, type RelatedEntity, type TrackerProperty };

export const DASHBOARD_TABS = ["overview", "leasing", "receivables", "debt", "expenses"] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export interface DashboardFilters {
  property?: string;
  assetManager?: string;
  type?: string;
}

export interface DashboardSection {
  investigationId: string;
  tool: string;
  label: string;
  args: Record<string, unknown>;
  property?: { code: string; name: string };
}

export interface DashboardKpi {
  label: string;
  value: string;
  unit: Claim["unit"];
  tone?: Tone;
  claimId?: string;
  investigationId: string;
  /** Which run it came from ("Receivables · DAL-TCO"). */
  source: string;
}

export interface DashboardResponse {
  tab: DashboardTab;
  filters: DashboardFilters;
  variant: string;
  asOf: string;
  company: string;
  /** Codes the filters resolved to; null = whole portfolio. */
  propertyCodes: string[] | null;
  /** Options for the filter bar, from the Project tracker's property list. */
  options: { properties: { code: string; name: string }[]; assetManagers: string[]; types: string[] };
  results: InvestigationResult[];
  sections: DashboardSection[];
  kpis: DashboardKpi[];
  /** Plain statements about filters a tool couldn't apply, etc. */
  notes: string[];
  elapsedMs: number;
}

export interface ReviewItem {
  /** Stable for the same finding in the same data: tool + kind + text hash. */
  id: string;
  severity: Issue["severity"];
  kind: Issue["kind"];
  text: string;
  area: string;
  tool: string;
  /** The briefing investigation the issue came from (its evidence ids resolve there). */
  investigationId: string;
  issueId: string;
  evidenceIds: string[];
  evidence: EvidenceRef[];
  claims: Claim[];
  related: RelatedEntity[];
  suggestedQuestion: string;
}

export interface ReviewResponse {
  variant: string;
  asOf: string;
  company: string;
  counts: { total: number; material: number; watch: number; info: number };
  areas: { key: string; label: string; tool: string }[];
  items: ReviewItem[];
  /** The briefing result itself, so the evidence drawer can open any receipt. */
  investigation: InvestigationResult;
}

// ── Property list (Project tracker) ─────────────────────────────────

const clean = (v: string | undefined) => (v ?? "").trim() || undefined;

function resolveFilters(ds: Dataset, f: DashboardFilters): { codes: string[] | null; error?: string } {
  if (!f.property && !f.assetManager && !f.type) return { codes: null };
  const all = trackerProperties(ds);
  if (f.property && !all.some((p) => p.code === f.property)) return { codes: null, error: `Unknown property code "${f.property}". Use one of: ${all.map((p) => p.code).join(", ")}` };
  const codes = all
    .filter((p) => (!f.property || p.code === f.property) && (!f.assetManager || p.assetManager === f.assetManager) && (!f.type || p.type === f.type))
    .map((p) => p.code);
  return { codes };
}

// ── Running tools ───────────────────────────────────────────────────

interface Run {
  tool: string;
  label: string;
  args: Record<string, unknown>;
  /** Tool accepts `property`: run once per filtered property. */
  perProperty: boolean;
  /** Only meaningful for a chosen property (skip when unfiltered). */
  requiresProperty?: boolean;
}

const TAB_RUNS: Record<DashboardTab, Run[]> = {
  overview: [
    { tool: "portfolio_briefing", label: "Today's briefing", args: {}, perProperty: false },
    { tool: "debt_maturities", label: "Debt maturities", args: { months: 12 }, perProperty: false },
    { tool: "receivables_aging", label: "Receivables 91+ days", args: { minDaysOverdue: 91 }, perProperty: true },
  ],
  leasing: [{ tool: "leasing_occupancy", label: "Occupancy & leasing", args: {}, perProperty: true }],
  receivables: [
    { tool: "receivables_aging", label: "All receivables", args: { minDaysOverdue: 0 }, perProperty: true },
    { tool: "receivables_aging", label: "Receivables 91+ days", args: { minDaysOverdue: 91 }, perProperty: true },
  ],
  debt: [
    { tool: "debt_maturities", label: "Debt maturities", args: { months: 12 }, perProperty: false },
    { tool: "scenario_analysis", label: "Stress test (defaults)", args: {}, perProperty: true },
    { tool: "property_exposure", label: "Property exposure", args: {}, perProperty: true, requiresProperty: true },
  ],
  expenses: [
    { tool: "cost_anomalies", label: "Unusual expenses", args: {}, perProperty: true },
    { tool: "reconcile_rent_roll_to_gl", label: "Rent roll vs ledger", args: {}, perProperty: true },
  ],
};

const quietCtx = (investigationId: string): ToolContext => ({ investigationId, emitStep: () => {} });

function slug(s: string) {
  return s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
}

export async function buildDashboard(registry: ToolRegistry, tab: DashboardTab, filters: DashboardFilters): Promise<DashboardResponse | { error: string }> {
  const started = performance.now();
  const ds = activeDataset();
  const { codes, error } = resolveFilters(ds, filters);
  if (error) return { error };
  const props = trackerProperties(ds);
  const byCode = new Map(props.map((p) => [p.code, p]));
  const filtered = !!codes;
  const notes: string[] = [];
  if (codes && codes.length === 0) notes.push("No property matches these filters; nothing property-specific was run.");

  const jobs: { section: DashboardSection; run: Run }[] = [];
  TAB_RUNS[tab].forEach((run, i) => {
    if (!filtered) {
      if (run.requiresProperty) {
        notes.push(`${run.label}: pick a property (or an asset manager or type) to see it; it is a per-property investigation.`);
        return;
      }
      jobs.push({ run, section: { investigationId: `dash_${tab}_${i}_all`, tool: run.tool, label: run.label, args: run.args } });
      return;
    }
    if (!run.perProperty) {
      notes.push(`${run.label} (${run.tool}) has no property filter; it shows the whole portfolio.`);
      jobs.push({ run, section: { investigationId: `dash_${tab}_${i}_all`, tool: run.tool, label: run.label, args: run.args } });
      return;
    }
    for (const code of codes!) {
      const p = byCode.get(code)!;
      jobs.push({
        run,
        section: { investigationId: `dash_${tab}_${i}_${slug(code)}`, tool: run.tool, label: `${run.label} · ${p.name}`, args: { ...run.args, property: code }, property: { code, name: p.name } },
      });
    }
  });

  const results = await Promise.all(
    jobs.map(async ({ section }) => {
      const tool = registry.get(section.tool);
      if (!tool) throw new Error(`Tool not registered: ${section.tool}`);
      return tool.run(section.args, quietCtx(section.investigationId));
    }),
  );

  const kpis: DashboardKpi[] = [];
  results.forEach((r, i) => {
    const s = jobs[i]!.section;
    const v = r.visuals.find((x) => x.type === "kpis");
    if (!v || v.type !== "kpis") return;
    for (const t of v.tiles.slice(0, 3)) {
      kpis.push({ label: t.label, value: t.value, unit: t.unit, ...(t.tone ? { tone: t.tone } : {}), ...(t.claimId ? { claimId: t.claimId } : {}), investigationId: r.investigationId, source: s.label });
    }
  });

  const options = {
    properties: props.map((p) => ({ code: p.code, name: p.name })),
    assetManagers: [...new Set(props.map((p) => p.assetManager).filter(Boolean))].sort(),
    types: [...new Set(props.map((p) => p.type).filter(Boolean))].sort(),
  };
  return {
    tab,
    filters,
    variant: ds.variant,
    asOf: ds.asOf,
    company: ds.company,
    propertyCodes: codes,
    options,
    results,
    sections: jobs.map((j) => j.section),
    kpis: kpis.slice(0, filtered && codes!.length > 2 ? 12 : 8),
    notes,
    elapsedMs: Math.round(performance.now() - started),
  };
}

// ── Review inbox ────────────────────────────────────────────────────

const SEV_RANK = { material: 0, watch: 1, info: 2 } as const;

/** FNV-1a, 32-bit, hex: a short stable id from the finding itself. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function shortText(text: string): string {
  const first = text.split(/(?<=[.;:])\s/)[0] ?? text;
  const s = first.replace(/[.;:]$/, "");
  return s.length > 90 ? `${s.slice(0, 87).trimEnd()}…` : s;
}

function suggestedQuestion(tool: string, issue: Issue, related: RelatedEntity[]): string {
  const prop = related.find((r) => r.kind === "property");
  const tenant = related.find((r) => r.kind === "tenant");
  const loan = related.find((r) => r.kind === "loan");
  switch (tool) {
    case "debt_maturities":
      if (loan) return issue.kind === "conflict" ? `Do our systems agree on loan ${loan.id}? Check accounting, the tracker and the signed documents.` : prop ? `What's our exposure on ${prop.label}?` : `Which loans mature in the next 12 months?`;
      break;
    case "receivables_aging":
      if (tenant) return `What's our exposure to ${tenant.label}?`;
      break;
    case "leasing_occupancy":
      if (tenant) return `Where does the ${tenant.label} renewal stand?`;
      if (prop) return `What's our exposure on ${prop.label}?`;
      break;
    case "cost_anomalies":
      if (prop) return `Why are expenses unusual at ${prop.label}?`;
      break;
    case "reconcile_rent_roll_to_gl":
      if (prop) return `Why doesn't the rent roll agree with the ledger at ${prop.label}?`;
      break;
  }
  if (prop) return `What's our exposure on ${prop.label}?`;
  return `Why is this flagged: ${shortText(issue.text)}?`;
}

export async function buildReview(registry: ToolRegistry): Promise<ReviewResponse> {
  const ds = activeDataset();
  const briefing = registry.get("portfolio_briefing");
  if (!briefing) throw new Error("Tool not registered: portfolio_briefing");
  const investigationId = "review_briefing";
  // The briefing names each standing check it runs (key, area, tool) as it opens it.
  const areas: { key: string; label: string; tool: string }[] = [];
  const ctx: ToolContext = {
    investigationId,
    emitStep: () => {},
    startTask: (key, label, tool) => {
      areas.push({ key, label, tool: tool ?? "portfolio_briefing" });
      return { ctx: quietCtx(investigationId), done: () => {} };
    },
  };
  const result = await briefing.run({}, ctx);
  const evById = new Map(result.evidence.map((e) => [e.id, e]));
  const claimById = new Map(result.claims.map((c) => [c.id, c]));
  const items: ReviewItem[] = result.issues.map((issue) => {
    const key = issue.id.split(".")[0]!;
    const area = areas.find((a) => a.key === key);
    const tool = area?.tool ?? "portfolio_briefing";
    const evidence = issue.evidenceIds.map((id) => evById.get(id)).filter((e): e is EvidenceRef => !!e);
    const claims = (issue.claimIds ?? []).map((id) => claimById.get(id)).filter((c): c is Claim => !!c);
    const related = relatedEntities(ds, issue, evidence);
    return {
      id: `${tool}:${issue.kind}:${hash(`${tool}|${issue.kind}|${issue.text}`)}`,
      severity: issue.severity,
      kind: issue.kind,
      text: issue.text,
      area: area?.label ?? "Briefing",
      tool,
      investigationId: result.investigationId,
      issueId: issue.id,
      evidenceIds: issue.evidenceIds,
      evidence,
      claims,
      related,
      suggestedQuestion: suggestedQuestion(tool, issue, related),
    };
  });
  const areaRank = (a: string) => {
    const i = areas.findIndex((x) => x.label === a);
    return i < 0 ? 99 : i;
  };
  items.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || areaRank(a.area) - areaRank(b.area));
  // Same text twice in one check would collide: keep ids unique and still deterministic.
  const seen = new Map<string, number>();
  for (const it of items) {
    const n = seen.get(it.id) ?? 0;
    seen.set(it.id, n + 1);
    if (n) it.id = `${it.id}-${n + 1}`;
  }
  const count = (s: Issue["severity"]) => items.filter((i) => i.severity === s).length;
  return {
    variant: ds.variant,
    asOf: ds.asOf,
    company: ds.company,
    counts: { total: items.length, material: count("material"), watch: count("watch"), info: count("info") },
    areas,
    items,
    investigation: result,
  };
}

// ── Routes ──────────────────────────────────────────────────────────

export function dashboardRoutes(app: Hono, registry: ToolRegistry = defaultRegistry()): void {
  const cache = new Map<string, Promise<unknown>>();
  let cacheFor = "";
  /** Cache per dataset load: switching (or reloading) the variant clears it. */
  const cached = <T>(key: string, make: () => Promise<T>): Promise<T> => {
    const ds = activeDataset();
    const stamp = `${ds.variant}@${ds.loadedAt}`;
    if (stamp !== cacheFor) {
      cache.clear();
      cacheFor = stamp;
    }
    const k = `${ds.variant}|${key}`;
    let p = cache.get(k) as Promise<T> | undefined;
    if (!p) {
      p = make();
      cache.set(k, p);
      p.catch(() => cache.delete(k));
    }
    return p;
  };

  app.get("/api/dashboard", async (c) => {
    const tab = (c.req.query("tab") ?? "overview") as DashboardTab;
    if (!DASHBOARD_TABS.includes(tab)) return c.json({ error: `Unknown tab. Use one of: ${DASHBOARD_TABS.join(", ")}` }, 400);
    const filters: DashboardFilters = {};
    const property = clean(c.req.query("property"));
    const assetManager = clean(c.req.query("assetManager"));
    const type = clean(c.req.query("type"));
    if (property) filters.property = property;
    if (assetManager) filters.assetManager = assetManager;
    if (type) filters.type = type;
    try {
      // v2 enterprise: built on the canonical store (routes/v2), cached there per store and as_of.
      const out = isV2Root() ? await buildDashboardV2(tab, filters) : await cached(`dash|${tab}|${property ?? ""}|${assetManager ?? ""}|${type ?? ""}`, () => buildDashboard(registry, tab, filters));
      if ("error" in out) return c.json(out, 400);
      return c.json(out);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "The dashboard failed." }, 500);
    }
  });

  app.get("/api/review", async (c) => {
    try {
      return c.json(isV2Root() ? await buildReviewV2() : await cached("review", () => buildReview(registry)));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "The review failed." }, 500);
    }
  });
}

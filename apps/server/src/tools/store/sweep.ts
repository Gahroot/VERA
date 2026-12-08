/**
 * store_sweep: the portfolio exception register (store/sweep.ts). One call runs every generic
 * screen as of a date (cached per store and as_of), filtered by role, properties, asset manager,
 * fund, category and severity. Returns an InvestigationResult: a headline claim with its CalcTrace,
 * one issue per top exception (with evidence and owners), the ranked register and category totals.
 */
import type { Claim, InvestigationResult, Issue } from "@vera/investigation";
import { getStore } from "../../store/index.js";
import { runSweep, SWEEP_CATEGORIES, type SweepArgs } from "../../store/sweep.js";
import type { ToolContext, VeraTool } from "../registry.js";

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export const sweepParameters = {
  type: "object",
  properties: {
    properties: { type: "array", items: { type: "string" }, description: "Property codes (default: every property the role sees)." },
    asset_manager: { type: "string", description: "Only properties of this asset manager (tracker property list; partial name ok)." },
    fund: { type: "string", description: "Only properties in this fund vehicle (e.g. FUND-II)." },
    categories: { type: "array", items: { type: "string", enum: [...SWEEP_CATEGORIES] }, description: "Only these categories (default all)." },
    min_severity: { type: "string", enum: ["material", "watch", "info"], description: "Lowest severity returned (default info)." },
    limit: { type: "integer", minimum: 1, maximum: 1000, description: "Ranked exceptions returned (default 50; totals cover all)." },
    as_of: { type: "string", description: "Known-at date (YYYY-MM-DD). Default: the dataset as-of." },
    role: { type: "string", description: "executive (default) | analyst | asset_manager:<Name>. Applied server-side." },
  },
  additionalProperties: false,
} as const;

export const sweepTool: VeraTool = {
  name: "store_sweep",
  description:
    "Portfolio exception sweep: one ranked register of everything the generic screens flag as of a date, optionally scoped to properties, an asset manager or a fund. Covers the forensic screens (billing vs lease, occupancy vs billing, duplicates, GL classification, unapplied cash, intercompany, recovery pools), covenant tests, property warning signals, data freshness (stale extracts, open periods, stale tracker balances), three-way loan reconciliation (documents vs accounting vs tracker), unsigned and late-recorded documents, and the IC-vs-actual, budget-variance and draw-eligibility analyses. Each exception: category, severity (material/watch/info), entity ids, USD at stake, one-line statement, AM/PM owners, evidence. Ranked by severity then USD; totals per category. Use first for broad 'what should I worry about / risks / blind spots / exceptions' questions, then filter.",
  parameters: sweepParameters,
  async run(args, ctx: ToolContext): Promise<InvestigationResult> {
    const started = performance.now();
    const store = getStore();
    const access = store.access({ asOf: str(args.as_of), role: str(args.role) });
    ctx.emitStep("Running the portfolio exception sweep");
    const sa: SweepArgs = {
      properties: Array.isArray(args.properties) ? args.properties.map(String) : undefined,
      asset_manager: str(args.asset_manager),
      fund: str(args.fund),
      categories: Array.isArray(args.categories) ? args.categories.map(String) : undefined,
      min_severity: str(args.min_severity) as SweepArgs["min_severity"],
      limit: typeof args.limit === "number" ? args.limit : undefined,
    };
    const r = runSweep(store, access, sa);
    const m = r.bySeverity.material;
    const text = `${r.count} exceptions as of ${r.asOf}: ${m.count} material (${m.usd} USD at stake), ${r.bySeverity.watch.count} watch, ${r.bySeverity.info.count} info`;
    const claim: Claim = { id: "c1", kind: "computed", text, value: String(r.count), unit: "count", evidenceIds: [...new Set(r.exceptions.slice(0, 10).flatMap((x) => x.evidenceIds))].slice(0, 20), calcId: r.trace.id };
    const issues: Issue[] = [
      ...r.exceptions.slice(0, 15).map((x) => ({ id: `x${x.rank}`, kind: "anomaly" as const, severity: x.severity, text: `#${x.rank} [${x.category}] ${x.statement}${x.owners.asset_manager ? ` (AM ${x.owners.asset_manager}${x.owners.property_manager ? `, PM ${x.owners.property_manager}` : ""})` : ""}`, evidenceIds: x.evidenceIds })),
      ...r.flags.map((f, i) => ({ id: `f${i + 1}`, kind: (/failed|no_property/.test(f) ? "partial" : "unverified") as "partial" | "unverified", severity: "info" as const, text: f, evidenceIds: [] })),
    ];
    const rows = r.exceptions.map((x) => ({
      rank: String(x.rank),
      severity: x.severity,
      category: x.category,
      check: x.check,
      usd: x.usd,
      property: x.entities.property?.join(" ") ?? null,
      lease: x.entities.lease ?? null,
      loan: x.entities.loan ?? null,
      tenant: x.entities.tenant ?? null,
      entity: x.entities.entity ?? null,
      asset_manager: x.owners.asset_manager,
      property_manager: x.owners.property_manager,
      statement: x.statement,
    }));
    const failed = r.sources.filter((x) => x.status !== "ok");
    return {
      investigationId: ctx.investigationId,
      tool: "store_sweep",
      interpreted: { question: "portfolio exception sweep", entities: [], period: `as of ${r.asOf}`, asOf: r.asOf },
      headline: text,
      spoken: text,
      claims: [claim],
      calcs: [r.trace],
      evidence: r.evidence,
      issues,
      visuals: [
        { type: "table", id: "v1", title: "Exceptions by category", columns: ["category", "count", "material", "watch", "info", "usd"].map((k) => ({ key: k, label: k })), rows: r.totals.map((t) => ({ category: t.category, count: String(t.count), material: String(t.material), watch: String(t.watch), info: String(t.info), usd: t.usd })) },
        { type: "table", id: "v2", title: "Exception register (severity, then USD at stake)", columns: Object.keys(rows[0] ?? { rank: 1 }).map((k) => ({ key: k, label: k })), rows },
      ],
      followUps: [],
      coverage: failed.length ? { state: "partial", note: `Sources not run: ${failed.map((x) => `${x.name} (${x.status}${x.note ? `: ${x.note}` : ""})`).join("; ")}` } : { state: "complete", note: "Every generic screen ran on the canonical store with as_of and role applied." },
      elapsedMs: Math.round(performance.now() - started),
      data: { totals: r.totals, bySeverity: r.bySeverity, usdTotal: r.usdTotal, scope: r.scope, sources: r.sources, flags: r.flags, policy: r.policy, cached: r.cached },
    } as InvestigationResult & { data: Record<string, unknown> };
  },
};

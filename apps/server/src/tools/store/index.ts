/**
 * The canonical-store tools the investigator agent composes: catalog, sql,
 * metric, history, scenario, entities, documents, reconcile. `storeAgentTools[i].json(args)`
 * returns typed JSON (rows/values + evidence ids); the VeraTool `run` wraps the same result in an
 * InvestigationResult with claims, calcs, evidence and a table visual, plus a compact JSON under
 * `data` that the investigator shows the model. The run ledger records the whole result, so every
 * figure in it is traceable by the report validator and every evidence id is citable.
 */
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult, Issue, Visual } from "@vera/investigation";
import type { Hono } from "hono";
import { catalog } from "../../store/catalog.js";
import { type DocumentsArgs, runDocuments } from "../../store/documents.js";
import { type EntitiesArgs, runEntities } from "../../store/entities.js";
import { runHistory, type HistoryArgs } from "../../store/history.js";
import { getStore, loadedStore } from "../../store/index.js";
import { storeStatus, warmStore } from "../../store/warm.js";
import { METRIC_DEFINITIONS, type MetricArgs, runMetric } from "../../store/metrics.js";
import { type ReconcileArgs, runReconcile } from "../../store/reconcile.js";
import { runScenario, type ScenarioArgs } from "../../store/scenario.js";
import { runSql, type SqlResult } from "../../store/sql.js";
import { storeAnalysisTool } from "./analysis.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { forensicsTool } from "./forensics.js";
import { sweepTool } from "./sweep.js";

const ACCESS_PROPS = {
  as_of: { type: "string", description: "Known-at date (YYYY-MM-DD). Rows recorded after it are invisible. Default: the dataset as-of." },
  role: { type: "string", description: "executive (default) | analyst | asset_manager:<Name>. Applied server-side." },
} as const;

type Json = Record<string, unknown>;
export interface StoreAgentTool {
  name: string;
  description: string;
  parameters: Json;
  json(args: Json): Json;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const accessOf = (args: Json) => getStore().access({ asOf: str(args.as_of), role: str(args.role) });

function tableVisual(id: string, title: string, rows: Json[], cols?: string[]): Visual {
  const keys = cols ?? [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => k !== "_rn");
  return { type: "table", id, title, columns: keys.map((k) => ({ key: k, label: k })), rows: rows.slice(0, 100).map((r) => Object.fromEntries(keys.map((k) => [k, r[k] === null || r[k] === undefined ? null : typeof r[k] === "object" ? JSON.stringify(r[k]) : String(r[k])]))) };
}

function wrap(tool: string, question: string, data: Json, o: { headline: string; spoken: string; visuals: Visual[]; evidence: EvidenceRef[]; claims?: Claim[]; calcs?: CalcTrace[]; issues?: Issue[]; asOf: string; period?: string; partial?: string | undefined; started: number }, ctx: ToolContext): InvestigationResult {
  const r: InvestigationResult & { data: Json } = {
    investigationId: ctx.investigationId,
    tool,
    interpreted: { question, entities: [], period: o.period ?? o.asOf, asOf: o.asOf },
    headline: o.headline,
    spoken: o.spoken,
    claims: o.claims ?? [],
    calcs: o.calcs ?? [],
    evidence: o.evidence,
    issues: [...(o.partial ? [{ id: "i1", kind: "partial" as const, severity: "watch" as const, text: o.partial, evidenceIds: [] }] : []), ...(o.issues ?? [])],
    visuals: o.visuals,
    followUps: [],
    coverage: o.partial ? { state: "partial", note: o.partial } : { state: "complete", note: "Read from the canonical store with as_of and role applied." },
    elapsedMs: Math.round(performance.now() - o.started),
    data,
  };
  return r;
}

/* ------------------------------------------------------------------ tools */

const catalogTool: StoreAgentTool = {
  name: "catalog",
  description: "The governed schema of the canonical store: views (meaning, grain, bitemporal rules, columns with meaning, row counts) and governed metric definitions. Read this before writing SQL.",
  parameters: { type: "object", properties: { view: { type: "string", description: "Only this view." }, ...ACCESS_PROPS }, additionalProperties: false },
  json: (args) => catalog(getStore(), accessOf(args), { view: str(args.view) }) as unknown as Json,
};

interface NamedQuery {
  name: string;
  sql: string;
  limit?: number | undefined;
}
const MAX_BATCH = 12;

/** `sql` alone, or `queries: [{name, sql, limit}]` run together in one call (each its own result). */
export function sqlQueries(args: Record<string, unknown>): NamedQuery[] {
  const list = Array.isArray(args.queries) ? (args.queries as unknown[]) : [];
  const out: NamedQuery[] = list.map((q, i) => {
    const o = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
    return { name: String(o.name ?? `q${i + 1}`).slice(0, 60) || `q${i + 1}`, sql: String(o.sql ?? ""), ...(typeof o.limit === "number" ? { limit: o.limit } : {}) };
  });
  if (typeof args.sql === "string" && args.sql.trim()) out.unshift({ name: "q0", sql: args.sql, ...(typeof args.limit === "number" ? { limit: args.limit } : {}) });
  if (!out.length) throw new Error("store_sql needs sql or queries.");
  if (out.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} queries per call.`);
  const names = new Set<string>();
  for (const q of out) {
    if (names.has(q.name)) throw new Error(`Duplicate query name "${q.name}".`);
    names.add(q.name);
  }
  return out;
}

/** One query's outcome; a failed query reports its error without sinking the batch. */
function runOne(q: NamedQuery, args: Record<string, unknown>): { name: string; result?: SqlResult; error?: string } {
  try {
    return { name: q.name, result: runSql(getStore(), { sql: q.sql, as_of: str(args.as_of), role: str(args.role), limit: q.limit }) };
  } catch (error) {
    return { name: q.name, error: error instanceof Error ? error.message : String(error) };
  }
}

const sqlTool: StoreAgentTool = {
  name: "sql",
  description:
    "Read-only SQL over the governed views (catalog in your instructions). Pass `queries: [{name, sql, limit}]` to run up to 12 queries in ONE call (preferred: everything you need at once), or a single `sql`. Each query is one SELECT/WITH; as_of and role are applied by the server; restricted rows are counted in withheldCount, never shown. Select _lid (or x_lid aliases) to get evidence ids per row. Row limit default 200 (max 2000), 5 s time limit per query.",
  parameters: {
    type: "object",
    properties: {
      queries: {
        type: "array",
        maxItems: MAX_BATCH,
        items: { type: "object", properties: { name: { type: "string" }, sql: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 2000 } }, required: ["name", "sql"] },
      },
      sql: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 2000 },
      ...ACCESS_PROPS,
    },
    additionalProperties: false,
  },
  json: (args) => {
    const runs = sqlQueries(args).map((q) => runOne(q, args));
    const slim = (r: SqlResult) => ({ ...r, evidence: r.evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator })) });
    if (runs.length === 1 && typeof args.sql === "string") {
      if (runs[0]!.error) throw new Error(runs[0]!.error);
      return slim(runs[0]!.result!) as unknown as Json;
    }
    return { results: Object.fromEntries(runs.map((r) => [r.name, r.result ? slim(r.result) : { error: r.error }])) } as unknown as Json;
  },
};

const metricTool: StoreAgentTool = {
  name: "metric",
  description: `Governed calculations with exact decimals and a CalcTrace: ${METRIC_DEFINITIONS.map((d) => d.metric).join(", ")}. DSCR/debt yield/LTV follow each loan's executed contractual definition (default used and FLAGGED when missing). covenant_test: every loan (or loans) on its own executed covenants at one test date (default latest closed quarter-end), with value, threshold, cushion, breach/near/pass, the generic T12 value, and counts. property_screen: one standard signal panel per property (NOI T3 vs prior-year T3, AR 61+ now vs a quarter ago, rent expiring in 12/24 months, occupancy, covenant status) to filter or rank. Missing inputs are flagged, never zero.`,
  parameters: {
    type: "object",
    properties: {
      metric: { type: "string", enum: METRIC_DEFINITIONS.map((d) => d.metric) },
      properties: { type: "array", items: { type: "string" }, description: "Property codes (default: all visible)." },
      loan_id: { type: "string" },
      window: { type: "string", enum: ["month", "t3", "t3_annualized", "t12", "ytd"] },
      end_month: { type: "string", description: "YYYY-MM (default: latest closed month)." },
      compare_end_month: { type: "string" },
      month: { type: "string" },
      min_days_past_due: { type: "integer", enum: [0, 31, 61, 91] },
      same_store: { type: "boolean" },
      loans: { type: "array", items: { type: "string" }, description: "covenant_test: loans to test (default all)." },
      near_pct: { type: "number", description: "covenant_test: near-breach band, % of the threshold (default 10)." },
      metrics: { type: "array", items: { type: "string", enum: ["dscr", "debt_yield", "ltv"] }, description: "covenant_test: covenants to test (default all)." },
      include_covenants: { type: "boolean", description: "property_screen: add covenant status (default true)." },
      noi_decline_pct: { type: "number", description: "property_screen: NOI T3 decline signal, % (default 5)." },
      ar61_min: { type: "number", description: "property_screen: AR 61+ signal floor, $ (default 25000; must also be rising)." },
      expiring_pct: { type: "number", description: "property_screen: rent expiring in 12 months signal, % of in-place rent (default 10)." },
      from_date: { type: "string", description: "aging_change: first date (YYYY-MM-DD; snapped to the latest aging report on or before it; default a quarter before to_date)." },
      to_date: { type: "string", description: "aging_change: second date (default the latest report ≤ as_of)." },
      limit: { type: "integer", description: "aging_change: rows returned (default 200)." },
      months: { type: "integer", description: "debt_maturity_window: months ahead of as_of (default 12)." },
      ...ACCESS_PROPS,
    },
    required: ["metric"],
    additionalProperties: false,
  },
  json: (args) => {
    const r = runMetric(getStore(), accessOf(args), args as unknown as MetricArgs);
    return { ...r, evidence: r.evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator })) } as unknown as Json;
  },
};

const historyTool: StoreAgentTool = {
  name: "history",
  description: "As-of reconstruction and diffs between two known-at dates. mode=field (board,item,column: value at A vs B + activity-log changes), diff (view, where, key: previous/current values with effective & recorded dates), changes (everything recorded between A and B: tracker edits, documents, new term versions; optional property), snapshots (review-snapshot boards compared by item).",
  parameters: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["field", "diff", "changes", "snapshots"] },
      date_a: { type: "string" },
      date_b: { type: "string" },
      board: { type: "string" },
      item: { type: "string" },
      column: { type: "string" },
      view: { type: "string" },
      where: { type: "object", additionalProperties: { type: ["string", "number"] } },
      key: { type: "array", items: { type: "string" } },
      property: { type: "string" },
      role: ACCESS_PROPS.role,
    },
    required: ["mode", "date_a", "date_b"],
    additionalProperties: false,
  },
  json: (args) => {
    const r = runHistory(getStore(), accessOf(args), args as unknown as HistoryArgs);
    return { ...r, evidence: r.evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator })) } as unknown as Json;
  },
};

const slimEvidence = (evidence: EvidenceRef[]) => evidence.map((e) => ({ id: e.id, file: e.file, locator: e.locator }));

const scenarioTool: StoreAgentTool = {
  name: "scenario",
  description:
    "What-if recompute of a governed metric with exact decimals and a CalcTrace: metric noi (properties, window), dscr or debt_yield (loan_id, per its contract definition). Shocks: revenue_change_pct (rent change, e.g. -10), opex_change_pct, lose_tenants (tenant ids whose rent+recoveries stop: default/nonrenewal), rate_change_bps or new_rate_pct (on the loan balance). Returns base vs stressed values, covenant status and NOI cushion to the threshold, and every assumption. Outputs are estimates.",
  parameters: {
    type: "object",
    properties: {
      metric: { type: "string", enum: ["noi", "dscr", "debt_yield"] },
      properties: { type: "array", items: { type: "string" } },
      loan_id: { type: "string" },
      window: { type: "string", enum: ["month", "t3", "t3_annualized", "t12", "ytd"] },
      end_month: { type: "string", description: "YYYY-MM (default: latest closed month)." },
      revenue_change_pct: { type: "number" },
      opex_change_pct: { type: "number" },
      lose_tenants: { type: "array", items: { type: "string" } },
      rate_change_bps: { type: "number" },
      new_rate_pct: { type: "number" },
      ...ACCESS_PROPS,
    },
    required: ["metric"],
    additionalProperties: false,
  },
  json: (args) => {
    const r = runScenario(getStore(), accessOf(args), args as unknown as ScenarioArgs);
    return { ...r, evidence: slimEvidence(r.evidence) } as unknown as Json;
  },
};

const entitiesTool: StoreAgentTool = {
  name: "entities",
  description:
    "Relationship graph: tenant families and affiliates (confirmed by tax id or executed document, recorded by a system field, or suspected by look-alike names only; never merged), tenant→lease→property, property→owner entity/fund, asset & property manager, loan→collateral/lender/guarantor, lease guaranties. Pass id (tenant id, property code, loan id or entity name) and depth (1-4, default 2); omit id for the whole graph.",
  parameters: {
    type: "object",
    properties: { id: { type: "string" }, depth: { type: "integer", minimum: 1, maximum: 4 }, include_suspected: { type: "boolean" }, ...ACCESS_PROPS },
    additionalProperties: false,
  },
  json: (args) => {
    const r = runEntities(getStore(), accessOf(args), args as unknown as EntitiesArgs);
    return { ...r, evidence: slimEvidence(r.evidence) } as unknown as Json;
  },
};

const documentsTool: StoreAgentTool = {
  name: "documents",
  description:
    "Document library. mode=search (query: words that must all appear, or a \"quoted phrase\"; filters doc_type, property, loan_id, tenant_id, related id, executed_only) returns matching clauses with snippets; mode=clause (doc_id, ref like §2.1; omit ref for the whole document) returns full clause text; mode=versions lists documents (amendments, drafts, superseded) for the filters in effective-date order. Every hit carries executed/unsigned status, signed and effective dates (legal effect) vs uploaded date (when known), and superseded-by. Drafts are not binding.",
  parameters: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["search", "clause", "versions"] },
      query: { type: "string" },
      doc_id: { type: "string" },
      ref: { type: "string" },
      doc_type: { type: "string" },
      property: { type: "string" },
      loan_id: { type: "string" },
      tenant_id: { type: "string" },
      related: { type: "string", description: "Any linked id, e.g. a lease id." },
      executed_only: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      ...ACCESS_PROPS,
    },
    required: ["mode"],
    additionalProperties: false,
  },
  json: (args) => {
    const r = runDocuments(getStore(), accessOf(args), args as unknown as DocumentsArgs);
    return { ...r, evidence: slimEvidence(r.evidence) } as unknown as Json;
  },
};

const reconcileTool: StoreAgentTool = {
  name: "reconcile",
  description:
    "Compare two or three sources by key and list mismatches with evidence on every side, the governing source (authority: documents > accounting > tracker unless you pass authority, labels most authoritative first) and a remediation item. Each source: {label, view, key:[columns], fields:{name: column} (same names across sources are compared), where:{column: value}, aggregate: first|sum|latest, order_by}. Example: tracker loans {key:[loan_id], fields:{balance:current_balance}} vs balance_sheet {key:[loan_id], fields:{balance:amount}, where:{as_of_date:'2026-11-30'}, aggregate:sum}.",
  parameters: {
    type: "object",
    properties: {
      sources: {
        type: "array",
        minItems: 2,
        maxItems: 3,
        items: {
          type: "object",
          properties: {
            label: { type: "string" },
            view: { type: "string" },
            key: { type: "array", items: { type: "string" } },
            fields: { type: "object", additionalProperties: { type: "string" } },
            where: { type: "object", additionalProperties: { type: ["string", "number"] } },
            aggregate: { type: "string", enum: ["first", "sum", "latest"] },
            order_by: { type: "string" },
          },
          required: ["view", "key", "fields"],
        },
      },
      authority: { type: "array", items: { type: "string" } },
      tolerance: { type: "number", description: "Absolute tolerance for numbers (default 0.005)." },
      limit: { type: "integer", minimum: 1, maximum: 500 },
      ...ACCESS_PROPS,
    },
    required: ["sources"],
    additionalProperties: false,
  },
  json: (args) => {
    const r = runReconcile(getStore(), accessOf(args), args as unknown as ReconcileArgs);
    return { ...r, evidence: slimEvidence(r.evidence) } as unknown as Json;
  },
};

export const storeAgentTools: StoreAgentTool[] = [catalogTool, sqlTool, metricTool, historyTool, scenarioTool, entitiesTool, documentsTool, reconcileTool];

/* -------------------------------------------- VeraTools (direct calls) */

const omit = <T extends object>(o: T, ...keys: string[]): Json => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const flagIssues = (flags: string[], evidenceIds: string[] = []): Issue[] =>
  flags.map((f, i) => ({ id: `f${i + 1}`, kind: /withheld|partial|missing|unavailable|incomplete/.test(f) ? "partial" : /disagree|conflict/.test(f) ? "conflict" : "unverified", severity: "watch", text: f, evidenceIds }));

function veraTool(t: StoreAgentTool, name: string): VeraTool {
  return {
    name,
    description: t.description,
    parameters: t.parameters,
    async run(args, ctx) {
      const started = performance.now();
      const store = getStore();
      const access = accessOf(args);
      ctx.emitStep(`Reading the canonical store (${t.name})`);
      switch (t.name) {
        case "catalog": {
          const c = catalog(store, access, { view: str(args.view) });
          const views = c.views.filter((v) => v.available);
          const data = { dataset: c.dataset, access: c.access, conventions: c.conventions, views: views.map((v) => ({ name: v.name, grain: v.grain, meaning: v.meaning, temporal: v.temporal, rows: v.rows, columns: v.columns.filter((x) => x.available).map((x) => `${x.name}${x.unit ? ` (${x.unit})` : ""}`).join(", ") })), unavailableViews: c.views.filter((v) => !v.available).map((v) => v.name).join(", "), metrics: c.metrics.map((m) => `${m.metric}: ${m.params}`) };
          return wrap(name, "catalog", data, { headline: `${views.length} governed views available`, spoken: `The store has ${views.length} views with data.`, visuals: [tableVisual("v1", "Governed views", c.views.map((v) => ({ name: v.name, grain: v.grain, rows: v.rows, available: v.available })))], evidence: [], asOf: access.asOf, started }, ctx);
        }
        case "sql": {
          const queries = sqlQueries(args);
          const runs = queries.map((q) => runOne(q, args));
          const single = runs.length === 1 && typeof args.sql === "string";
          if (single && runs[0]!.error) throw new Error(runs[0]!.error);
          if (runs.every((r) => r.error)) throw new Error(runs.map((r) => `${r.name}: ${r.error}`).join("; "));
          const shape = (r: SqlResult) => ({ ...omit(r, "rows", "rowEvidence", "evidence", "elapsedMs", "sql"), rows: r.rows.map((row, i) => (r.rowEvidence[i]?.length ? { ...row, _evidence: r.rowEvidence[i]!.join(",") } : row)) });
          const ok = runs.filter((r) => r.result);
          const evidence = [...new Map(ok.flatMap((r) => r.result!.evidence).map((e) => [e.id, e])).values()];
          const withheld = ok.reduce((n, r) => n + r.result!.withheldCount, 0);
          const truncated = ok.filter((r) => r.result!.truncated).map((r) => r.name);
          const failed = runs.filter((r) => r.error);
          const data = single ? shape(runs[0]!.result!) : { results: Object.fromEntries(runs.map((r) => [r.name, r.result ? shape(r.result) : { error: r.error }])) };
          const rows = ok.reduce((n, r) => n + r.result!.rowCount, 0);
          const partial = [withheld ? `${withheld} rows withheld for this role.` : "", truncated.length ? `Row limit reached (${truncated.join(", ")}).` : "", failed.length ? `Failed: ${failed.map((r) => `${r.name}: ${r.error}`).join("; ")}` : ""].filter(Boolean).join(" ");
          return wrap(name, single ? String(args.sql) : queries.map((q) => q.name).join(", "), data, {
            headline: single ? `${rows} rows${withheld ? `, ${withheld} withheld` : ""}` : `${ok.length} of ${runs.length} queries ran, ${rows} rows`,
            spoken: `The quer${single ? "y" : "ies"} returned ${rows} rows.`,
            visuals: ok.map((r, i) => tableVisual(`v${i + 1}`, single ? "Query result" : r.name, r.result!.rows, r.result!.columns)),
            evidence,
            asOf: ok[0]!.result!.asOf,
            partial: partial || undefined,
            started,
          }, ctx);
        }
        case "metric": {
          const r = runMetric(store, access, args as unknown as MetricArgs);
          const claim: Claim = { id: "c1", kind: "computed", text: `${r.trace.label}: ${r.value ?? "unavailable"}`, ...(r.value !== null ? { value: r.value } : {}), ...(r.unit ? { unit: r.unit } : {}), evidenceIds: [...new Set(r.trace.inputs.flatMap((i) => i.evidenceIds))], calcId: r.trace.id };
          return wrap(name, r.metric, omit(r, "evidence", "trace"), { headline: claim.text, spoken: claim.text, claims: [claim], calcs: [r.trace], visuals: [tableVisual("v1", r.trace.label, r.rows.map((x) => ({ key: x.key, ...x.values, flags: x.flags.join("; ") })))], evidence: r.evidence, asOf: r.asOf, period: r.period, partial: r.flags.length ? r.flags.join("; ") : undefined, started }, ctx);
        }
        case "history": {
          const r = runHistory(store, access, args as unknown as HistoryArgs);
          return wrap(name, "history", omit(r, "evidence"), { headline: `${r.changes.length} changes between ${r.dateA} and ${r.dateB}`, spoken: `${r.changes.length} changes between ${r.dateA} and ${r.dateB}.`, visuals: [tableVisual("v1", "Changes", r.changes.map((c) => ({ ...c, evidenceIds: c.evidenceIds.join(", ") })))], evidence: r.evidence, asOf: r.dateB, period: `${r.dateA} → ${r.dateB}`, started }, ctx);
        }
        case "scenario": {
          const r = runScenario(store, access, args as unknown as ScenarioArgs);
          const ev = [...new Set(r.trace.inputs.flatMap((i) => i.evidenceIds))].slice(0, 12);
          const metricUnit = r.unit ?? "USD";
          const key = r.metric === "noi" ? "noi" : "value";
          const claims: Claim[] = [
            { id: "c1", kind: "computed", text: `Base ${r.metric} (${r.scope}, ${r.period}): ${r.base[key] ?? "unavailable"}`, ...(r.base[key] ? { value: r.base[key]! } : {}), unit: metricUnit, evidenceIds: ev },
            { id: "c2", kind: "estimate", text: `Stressed ${r.metric} (${r.scope}): ${r.stressed[key] ?? "unavailable"}${r.stressed.status ? ` (${r.stressed.status} vs ${r.stressed.threshold})` : ""}`, ...(r.stressed[key] ? { value: r.stressed[key]! } : {}), unit: metricUnit, evidenceIds: ev, calcId: r.trace.id },
            ...(r.change !== null ? [{ id: "c3", kind: "estimate" as const, text: `Change in ${r.metric}: ${r.change}`, value: r.change, unit: metricUnit, evidenceIds: ev, calcId: r.trace.id }] : []),
            ...(r.stressed.noi && r.metric !== "noi" ? [{ id: "c4", kind: "estimate" as const, text: `Stressed NOI (${r.scope}): ${r.stressed.noi}`, value: r.stressed.noi, unit: "USD" as const, evidenceIds: ev, calcId: r.trace.id }] : []),
            ...(r.stressed.noi_cushion_to_threshold ? [{ id: "c5", kind: "estimate" as const, text: `NOI cushion to the covenant threshold after the shock: ${r.stressed.noi_cushion_to_threshold}`, value: r.stressed.noi_cushion_to_threshold, unit: "USD" as const, evidenceIds: ev, calcId: r.trace.id }] : []),
            ...r.assumptions.map((a, i) => ({ id: `a${i + 1}`, kind: "assumption" as const, text: a, evidenceIds: [] })),
          ];
          const rows = [{ case: "base", ...r.base }, { case: "stressed", ...r.stressed }];
          return wrap(name, "scenario", omit(r, "evidence", "trace"), { headline: claims[1]!.text, spoken: claims[1]!.text, claims, calcs: [r.trace], visuals: [tableVisual("v1", r.trace.label, rows)], evidence: r.evidence, asOf: r.asOf, period: r.period, issues: flagIssues(r.flags), started }, ctx);
        }
        case "entities": {
          const r = runEntities(store, access, args as unknown as EntitiesArgs);
          const label = (id: string) => r.nodes.find((n) => n.id === id)?.label ?? id;
          const edgeRows = [...r.edges, ...r.suspected].map((e) => ({ from: label(e.from), relation: e.relation, to: label(e.to), status: e.status, source: e.source, detail: e.detail ?? null, evidence: e.evidenceIds.join(", ") }));
          const claims: Claim[] = r.families.map((f, i) => ({ id: `fam${i + 1}`, kind: "fact", text: `Tenant family${f.parent ? ` of ${f.parent}` : ""}: ${f.tenants.map((t) => `${t.label} [${t.link}]`).join("; ")}`, evidenceIds: f.evidenceIds }));
          const issues: Issue[] = r.suspected.map((e, i) => ({ id: `s${i + 1}`, kind: "ambiguous", severity: "info", text: `Suspected link (not confirmed): ${label(e.from)} ~ ${label(e.to)}: ${e.detail}`, evidenceIds: e.evidenceIds }));
          const data = { focus: r.focus, note: r.note, families: r.families, edges: edgeRows, nodeCount: r.nodes.length };
          return wrap(name, String(args.id ?? "entities"), data, { headline: r.focus ? `${r.edges.length} relationships around ${label(r.focus)}` : r.note ?? `${r.edges.length} relationships, ${r.families.length} tenant families`, spoken: r.note ?? `${r.families.length} tenant families and ${r.suspected.length} suspected look-alikes.`, claims, visuals: [tableVisual("v1", "Relationships", edgeRows)], evidence: r.evidence, asOf: r.asOf, issues, started }, ctx);
        }
        case "documents": {
          const r = runDocuments(store, access, args as unknown as DocumentsArgs);
          const claims: Claim[] = r.clauses.map((c, i) => ({ id: `cl${i + 1}`, kind: "fact", text: `${c.doc_id} ${c.ref} (${c.status}${c.effective_date ? `, effective ${c.effective_date}` : ""}${c.uploaded_at ? `, uploaded ${c.uploaded_at}` : ""}): ${c.text.slice(0, 300)}`, evidenceIds: [c.clauseEvidenceId ?? c.evidenceIds[0]].filter((x): x is string => !!x) }));
          const docRows = (r.mode === "versions" ? r.documents : r.clauses).map((d) => ({ doc_id: d.doc_id, ...("ref" in d ? { ref: d.ref } : {}), title: d.title, status: d.status, signed: d.signed_date, effective: d.effective_date, uploaded: d.uploaded_at, flags: d.flags.join("; ") }));
          const data = r.mode === "versions" ? omit(r, "evidence", "clauses") : { ...omit(r, "evidence", "clauses", "documents"), documents: r.documents.map((d) => omit(d, "evidenceIds")), clauses: r.clauses.map((c) => ({ doc_id: c.doc_id, ref: c.ref, status: c.status, text: c.text, evidence: c.clauseEvidenceId })) };
          return wrap(name, String(args.query ?? args.doc_id ?? "documents"), data, { headline: `${r.count} ${r.mode === "versions" ? "documents" : "clauses"} found`, spoken: `${r.count} found.`, claims, visuals: [tableVisual("v1", r.mode === "versions" ? "Documents" : "Clauses", docRows)], evidence: r.evidence, asOf: r.asOf, partial: r.withheldCount ? `${r.withheldCount} withheld for this role.` : r.truncated ? "Result limit reached." : undefined, started }, ctx);
        }
        default: {
          const r = runReconcile(store, access, args as unknown as ReconcileArgs);
          const issues: Issue[] = r.mismatches.map((m, i) => ({ id: `m${i + 1}`, kind: m.kind === "value_mismatch" ? "conflict" : m.kind === "missing_in_source" ? "missing" : "ambiguous", severity: "watch", text: `${m.key} ${m.field}: ${m.values.map((v) => `${v.source}=${v.value ?? "not recorded"}`).join(" vs ")}; governing ${m.governing ?? "none"}. ${m.remediation}`, evidenceIds: m.values.flatMap((v) => v.evidenceIds) }));
          const rows = r.mismatches.map((m) => ({ key: m.key, field: m.field, kind: m.kind, ...Object.fromEntries(m.values.map((v) => [v.source, v.value])), governing: m.governing, difference: m.difference }));
          const withheld = r.sources.reduce((s, x) => s + x.withheldCount, 0);
          return wrap(name, "reconcile", omit(r, "evidence"), { headline: `${r.mismatches.length} mismatches across ${r.compared.keys} keys`, spoken: `${r.mismatches.length} mismatches; ${r.compared.matched} fields match.`, visuals: [tableVisual("v1", `Reconciliation: ${r.sources.map((x) => x.label).join(" vs ")}`, rows)], evidence: r.evidence, asOf: r.asOf, issues, partial: withheld ? `${withheld} keys withheld for this role.` : r.truncated ? "Mismatch limit reached." : undefined, started }, ctx);
        }
      }
    },
  };
}

/** Registered with store_ prefixes so they don't collide with other tools. */
export const storeTools: VeraTool[] = [...storeAgentTools.map((t) => veraTool(t, `store_${t.name}`)), forensicsTool, storeAnalysisTool, sweepTool];

export function storeRoutes(app: Hono): void {
  app.get("/api/store/catalog", (c) => {
    // never block on a cold load: report readiness (and start warming) until the store is loaded
    const status = storeStatus();
    const store = loadedStore();
    if (!store) {
      if (status.state === "cold" || status.state === "failed") void warmStore();
      return c.json({ status: storeStatus() }, 202);
    }
    return c.json({ status, ...catalog(store, store.access({ asOf: c.req.query("as_of"), role: c.req.query("role") }), { view: c.req.query("view") }) });
  });
}

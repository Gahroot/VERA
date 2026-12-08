/** The governed schema the agent reads first: views, grain, columns with meaning, bitemporal rules, metric definitions. */
import type { Access, Store } from "./index.js";
import { METRIC_DEFINITIONS } from "./metrics.js";

export interface Catalog {
  dataset: { root: string; company: string; asOf: string; loadMs: number };
  access: { asOf: string; role: string; properties: string[] | null; hiddenViews: number };
  conventions: string[];
  views: { name: string; kind: string; grain: string; meaning: string; temporal: string; source: string; available: boolean; rows: number | null; columns: { name: string; meaning: string; unit?: string; available: boolean }[] }[];
  metrics: typeof METRIC_DEFINITIONS;
}

export const CONVENTIONS = [
  "Query governed views only (raw tables are not readable). Every view row has _lid (lineage id → evidence: file + row/item/clause) and known_at (when it was recorded).",
  "Select _lid (or alias it as <x>_lid in joins, e.g. g._lid AS gl_lid) to make rows citable.",
  "as_of is applied by the server: rows recorded after as_of are invisible; tracker cells and effective-dated views (ownership, loan_terms) are resolved at as_of; *_history views keep every version.",
  "role is applied by the server: asset managers see only their properties; executive-only views are hidden. withheldCount reports rows withheld, never their content.",
  "Money columns are exact decimals in the source; use the metric tool for governed totals (exact decimal engine), not SQL float sums, when quoting money.",
  "Missing is not zero: a NULL or absent row is missing coverage. Join by ids (property_code, lease_id, tenant_id, loan_id), never by names.",
  "gl.amount = debit − credit; revenue is a credit (negative amount). income_statement amounts are natural-sign.",
];

export function catalog(store: Store, access: Access, opts: { view?: string | undefined; counts?: boolean | undefined } = {}): Catalog {
  const visible = store.visibleViews(access);
  const pick = opts.view ? visible.filter((v) => v.name === opts.view) : visible;
  const views = pick.map((v) => {
    const available = !v.source.startsWith("NOT");
    let rows: number | null = null;
    if (available && opts.counts !== false) rows = store.withCtx(store.authCtx(access), () => Number((store.db.prepare(`SELECT count(*) AS n FROM "${v.name}"`).get() as { n: number }).n));
    return { name: v.name, kind: v.kind, grain: v.grain, meaning: v.meaning, temporal: v.temporal, source: v.source, available, rows, columns: v.columns.map((c) => ({ name: c.name, meaning: c.meaning, ...(c.unit ? { unit: c.unit } : {}), available: c.available })) };
  });
  return {
    dataset: { root: store.raw.root, company: store.raw.company, asOf: store.asOf, loadMs: store.loadMs },
    access: { asOf: access.asOf, role: access.role + (access.person ? `:${access.person}` : ""), properties: access.properties ? [...access.properties].sort() : null, hiddenViews: store.views.size - visible.length },
    conventions: CONVENTIONS,
    views,
    metrics: METRIC_DEFINITIONS,
  };
}

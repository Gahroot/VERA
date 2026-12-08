/**
 * What the investigator knows about the canonical store before its first call: a compact catalog
 * (views, columns, metrics, conventions) for the system prompt, so no catalog round-trip is
 * needed, and the entity index that fills report findings' entities. Both are built once per
 * data root and are byte-stable (the system prompt is prompt-cached).
 */
import { catalog } from "../store/catalog.js";
import { getStore, type Store } from "../store/index.js";
import { EntityIndex, type KnownEntity } from "./entities.js";
import type { ViewColumns } from "./sql-hints.js";

type Row = Record<string, unknown>;
const contextCache = new Map<string, string>();
const indexCache = new Map<string, EntityIndex>();

/** The store's governed schema in a few thousand tokens. */
export function catalogBrief(store: Store): string {
  const c = catalog(store, store.access(), { counts: true });
  const views = c.views.filter((v) => v.available && (v.rows ?? 0) > 0 && v.kind !== "history");
  const lines = [
    `Dataset: ${c.dataset.company}; data as of ${c.dataset.asOf}.`,
    "Conventions:",
    ...c.conventions.map((x) => `- ${x}`),
    "Views (name [rows]: grain | columns; every view also has _lid and known_at):",
    ...views.map((v) => `- ${v.name} [${v.rows}]: ${v.grain} | ${v.columns.filter((x) => x.available && x.name !== "known_at" && x.name !== "file_period").map((x) => x.name).join(", ")}`),
    `History views (every version): ${c.views.filter((v) => v.available && v.kind === "history").map((v) => v.name).join(", ") || "none"}.`,
    `Not in this dataset: ${c.views.filter((v) => !v.available || v.rows === 0).map((v) => v.name).join(", ") || "none"}.`,
    "Metrics (store_metric / store_scenario):",
    ...c.metrics.map((m) => `- ${m.metric}: ${m.params}`),
  ];
  return lines.join("\n");
}

const viewCache = new Map<string, ViewColumns[]>();

/** Every governed view with its columns, for SQL error hints. */
export function storeViewColumns(): ViewColumns[] {
  const store = getStore();
  let views = viewCache.get(store.raw.root);
  if (!views) {
    const c = catalog(store, store.access(), {});
    views = c.views.filter((v) => v.available).map((v) => ({ name: v.name, columns: ["_lid", ...v.columns.filter((x) => x.available && x.name !== "_lid").map((x) => x.name)] }));
    viewCache.set(store.raw.root, views);
  }
  return views;
}

/** Distinct asset manager names (tracker property list), for role checks. */
export function storeAssetManagers(): string[] {
  const store = getStore();
  return [...new Set(q(store, "property_tracker", "SELECT DISTINCT asset_manager FROM property_tracker").map((r) => s(r.asset_manager)).filter(Boolean))].sort();
}

export function storeSystemContext(): string {
  const store = getStore();
  let text = contextCache.get(store.raw.root);
  if (text === undefined) {
    text = `\n\nCanonical store catalog (already read for you; call store_catalog only for column meanings):\n${catalogBrief(store)}`;
    contextCache.set(store.raw.root, text);
  }
  return text;
}

const q = (store: Store, view: string, sql: string): Row[] => {
  const v = store.views.get(view);
  if (!v || v.source.startsWith("NOT")) return [];
  return store.withCtx({ asOf: "9999-12-31", mode: "resolve", properties: null, executive: true }, () => store.db.prepare(sql).all() as Row[]);
};
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

/** Properties, tenants, leases and loans with their names, from the store. */
export function buildEntityIndex(store: Store): EntityIndex {
  const entities: KnownEntity[] = [];
  const names: { name: string; id: string }[] = [];
  const propName = new Map<string, string>();
  for (const p of q(store, "properties", "SELECT DISTINCT property_code, name FROM properties")) {
    const id = s(p.property_code);
    if (!id) continue;
    propName.set(id, s(p.name));
    entities.push({ id, kind: "property", label: s(p.name) ? `${s(p.name)} (${id})` : id });
    if (s(p.name)) names.push({ name: s(p.name), id });
  }
  const tenantName = new Map<string, string>();
  for (const t of q(store, "tenants", "SELECT tenant_id, legal_name, dba FROM tenants")) {
    const id = s(t.tenant_id);
    if (!id || tenantName.has(id)) continue;
    tenantName.set(id, s(t.legal_name));
    entities.push({ id, kind: "tenant", label: s(t.legal_name) ? `${s(t.legal_name)} (${id})` : id });
    if (s(t.legal_name)) names.push({ name: s(t.legal_name), id });
    if (s(t.dba)) names.push({ name: s(t.dba), id });
  }
  for (const l of q(store, "leases", "SELECT DISTINCT lease_id, tenant_id, property_code FROM leases")) {
    const id = s(l.lease_id);
    if (!id) continue;
    const who = tenantName.get(s(l.tenant_id));
    entities.push({ id, kind: "lease", label: `Lease ${id}${who ? ` (${who})` : ""}`, implies: [s(l.property_code), s(l.tenant_id)].filter(Boolean) });
  }
  const loans = new Map<string, Set<string>>();
  for (const r of q(store, "loan_collateral", "SELECT loan_id, property_code FROM loan_collateral")) loans.set(s(r.loan_id), (loans.get(s(r.loan_id)) ?? new Set()).add(s(r.property_code)));
  for (const r of q(store, "loans", "SELECT loan_id FROM loans")) if (!loans.has(s(r.loan_id))) loans.set(s(r.loan_id), new Set());
  for (const [id, props] of loans) {
    if (!id) continue;
    const on = [...props].map((p) => propName.get(p) || p).filter(Boolean);
    entities.push({ id, kind: "loan", label: `Loan ${id}${on.length ? ` (${on.join(", ")})` : ""}`.slice(0, 160) });
  }
  return new EntityIndex(entities, names);
}

export function storeEntityIndex(): EntityIndex {
  const store = getStore();
  let ix = indexCache.get(store.raw.root);
  if (!ix) {
    ix = buildEntityIndex(store);
    indexCache.set(store.raw.root, ix);
  }
  return ix;
}

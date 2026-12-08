/**
 * Identity and relationship graph over the governed views: tenants and their families,
 * tenant→lease→property, property→owner entity/fund, property→asset & property manager,
 * loan→collateral/lender/guarantor, lease guaranties. Every edge says how strong it is:
 * confirmed (tax id, executed document), recorded (a system field states it) or suspected
 * (look-alike names only, never merged), with evidence.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { Access, Store } from "./index.js";
import { nameKey, Reader, type Row } from "./reader.js";

export interface EntitiesArgs {
  /** Focus: a tenant id, property code, loan id or entity name. Omit for the whole graph. */
  id?: string | undefined;
  depth?: number | undefined;
  include_suspected?: boolean | undefined;
}

export type NodeKind = "tenant" | "property" | "loan" | "entity" | "person" | "lender" | "document";
export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  relation: string;
  status: "confirmed" | "recorded" | "suspected" | "unexecuted";
  source: string;
  detail?: string;
  evidenceIds: string[];
}
export interface Family {
  key: string;
  parent: string | null;
  tenants: { id: string; label: string; link: GraphEdge["status"] }[];
  evidenceIds: string[];
}
export interface EntitiesResult {
  asOf: string;
  focus: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  families: Family[];
  suspected: GraphEdge[];
  truncated: boolean;
  evidence: EvidenceRef[];
  note?: string;
}

const STOP = new Set(["the", "and", "of", "co", "inc", "llc", "lp", "llp", "pllc", "pa", "corp", "company", "group", "holdings", "partners", "services", "texas", "west", "east", "north", "south", "southeast", "national", "american", "first", "center", "kitchen"]);
/** First distinctive word of a name (for suspected look-alikes only). */
const stem = (name: string) => nameKey(name).split(" ").find((w) => w.length >= 4 && !STOP.has(w)) ?? null;
const ENTITY_IN_TEXT = /([A-Z][A-Za-z0-9&.' -]*?,? (?:LLC|L\.L\.C\.|Inc\.|LP|L\.P\.|LLP|PLLC|P\.A\.|Corp\.|Corporation))/g;

export function runEntities(store: Store, access: Access, args: EntitiesArgs): EntitiesResult {
  const r = new Reader(store, access);
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const node = (id: string, kind: NodeKind, label: string) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, label });
    return id;
  };
  const ent = (name: string, kind: NodeKind = "entity") => node(`${kind === "person" ? "person" : kind === "lender" ? "lender" : "entity"}:${nameKey(name)}`, kind, name.trim());
  const edge = (e: GraphEdge) => {
    if (!edges.some((x) => x.from === e.from && x.to === e.to && x.relation === e.relation && x.source === e.source)) edges.push(e);
  };

  // tenants and leases
  const tenants = r.has("tenants") ? r.q("SELECT * FROM tenants") : [];
  const tenantName = new Map<string, string>();
  for (const t of tenants) {
    const id = String(t.tenant_id);
    tenantName.set(id, String(t.legal_name ?? id));
    node(`tenant:${id}`, "tenant", `${t.legal_name ?? id} (${id})`);
  }
  const props = r.has("properties") ? r.q("SELECT _lid, property_code, name, owner_llc, fund FROM properties") : [];
  for (const p of props) {
    const pid = node(`property:${p.property_code}`, "property", `${p.name ?? p.property_code} (${p.property_code})`);
    const ev = r.cite([p._lid]);
    if (p.owner_llc) edge({ from: pid, to: ent(String(p.owner_llc)), relation: "owned_by", status: "recorded", source: "accounting:properties", evidenceIds: ev });
    if (p.fund) edge({ from: pid, to: ent(String(p.fund)), relation: "in_fund", status: "recorded", source: "accounting:properties", evidenceIds: ev });
  }
  if (r.has("ownership"))
    for (const o of r.q("SELECT _lid, child_id, child_name, parent_id, parent_name, ownership_pct FROM ownership")) {
      const child = props.some((p) => p.property_code === o.child_id) ? `property:${o.child_id}` : ent(String(o.child_name ?? o.child_id));
      edge({ from: child, to: ent(String(o.parent_name ?? o.parent_id)), relation: "owned_by", status: "recorded", source: "accounting:ownership", ...(o.ownership_pct !== null ? { detail: `${o.ownership_pct}%` } : {}), evidenceIds: r.cite([o._lid]) });
    }
  if (r.has("leases"))
    for (const l of r.q("SELECT _lid, lease_id, tenant_id, property_code, status, end_date FROM leases")) {
      if (!l.tenant_id || !l.property_code) continue;
      node(`tenant:${l.tenant_id}`, "tenant", String(l.tenant_id));
      edge({ from: `tenant:${l.tenant_id}`, to: node(`property:${l.property_code}`, "property", String(l.property_code)), relation: "leases", status: "recorded", source: "accounting:leases", detail: `${l.lease_id}${l.status ? ` ${l.status}` : ""}${l.end_date ? ` to ${l.end_date}` : ""}`, evidenceIds: r.cite([l._lid]) });
    }
  if (r.has("property_tracker"))
    for (const p of r.q("SELECT _lid, property_code, asset_manager, property_manager FROM property_tracker")) {
      const pid = node(`property:${p.property_code}`, "property", String(p.property_code));
      const ev = r.cite([p._lid]);
      if (p.asset_manager) edge({ from: pid, to: ent(String(p.asset_manager), "person"), relation: "asset_manager", status: "recorded", source: "tracker:property_list", evidenceIds: ev });
      if (p.property_manager) edge({ from: pid, to: ent(String(p.property_manager), "person"), relation: "property_manager", status: "recorded", source: "tracker:property_list", evidenceIds: ev });
    }

  // loans: collateral, lender, guarantor
  if (r.has("loan_collateral"))
    for (const c of r.q("SELECT _lid, loan_id, property_code, source FROM loan_collateral")) edge({ from: node(`loan:${c.loan_id}`, "loan", String(c.loan_id)), to: node(`property:${c.property_code}`, "property", String(c.property_code)), relation: "secured_by", status: "recorded", source: String(c.source ?? "loan_collateral"), evidenceIds: r.cite([c._lid]) });
  if (r.has("loans"))
    for (const l of r.q("SELECT _lid, loan_id, lender, guarantor FROM loans")) {
      const lid = node(`loan:${l.loan_id}`, "loan", String(l.loan_id));
      const ev = r.cite([l._lid]);
      if (l.lender) edge({ from: lid, to: ent(String(l.lender), "lender"), relation: "lender", status: "recorded", source: "tracker:loan_master", evidenceIds: ev });
      if (l.guarantor) edge({ from: lid, to: ent(String(l.guarantor).replace(/\s*\(.*\)\s*$/, "")), relation: "guaranteed_by", status: "recorded", source: "tracker:loan_master", detail: String(l.guarantor), evidenceIds: ev });
    }
  // documents: defined guarantors and lease guaranties
  if (r.has("clauses") && r.has("documents"))
    for (const c of r.q(`SELECT c._lid, c.text, d.doc_id, d.executed, d.loan_id, d.tenant_id FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE c.text LIKE '%"Guarantor" means%'`)) {
      const m = /"Guarantor" means ([^,]+(?:, (?:LLC|LP|L\.P\.|Inc\.|LLP))?)/.exec(String(c.text));
      if (!m) continue;
      const status = Number(c.executed) === 1 ? "confirmed" : "unexecuted";
      const from = c.loan_id ? node(`loan:${c.loan_id}`, "loan", String(c.loan_id)) : c.tenant_id ? `tenant:${c.tenant_id}` : null;
      if (from) edge({ from, to: ent(m[1]!), relation: "guaranteed_by", status, source: `documents:${c.doc_id}`, evidenceIds: r.cite([c._lid]) });
    }
  if (r.has("guaranties"))
    for (const g of r.q("SELECT _lid, doc_id, title, executed, tenant_id, loan_id FROM guaranties")) {
      const named = [...String(g.title ?? "").matchAll(ENTITY_IN_TEXT)].map((m) => m[1]!.trim().replace(/^.* - /, ""));
      const tenantLegal = g.tenant_id ? nameKey(tenantName.get(String(g.tenant_id)) ?? "") : "";
      const owners = new Set(props.map((p) => nameKey(String(p.owner_llc ?? ""))));
      const guarantor = named.find((n) => nameKey(n) !== tenantLegal && !owners.has(nameKey(n)));
      const to = guarantor ? ent(guarantor) : node(`document:${g.doc_id}`, "document", String(g.title ?? g.doc_id));
      const status = Number(g.executed) === 1 ? "confirmed" : "unexecuted";
      const from = g.tenant_id ? `tenant:${g.tenant_id}` : g.loan_id ? `loan:${g.loan_id}` : null;
      if (from) edge({ from, to, relation: "guaranteed_by", status, source: `documents:${g.doc_id}`, detail: String(g.title ?? ""), evidenceIds: r.cite([g._lid]) });
    }

  // tenant parents: recorded by a system field, confirmed when an executed linked document names the parent
  const parentLinks: { tenant: string; parent: string; source: string; lid: unknown }[] = [];
  for (const t of tenants) if (t.parent_name) parentLinks.push({ tenant: String(t.tenant_id), parent: String(t.parent_name), source: "accounting:tenants", lid: t._lid });
  if (r.has("board_tenant_watchlist") && r.columns("board_tenant_watchlist").has("parent"))
    for (const w of r.q("SELECT _lid, tenant_id, parent FROM board_tenant_watchlist WHERE parent IS NOT NULL AND parent != ''")) if (w.tenant_id) parentLinks.push({ tenant: String(w.tenant_id), parent: String(w.parent), source: "tracker:tenant_watchlist", lid: w._lid });
  for (const pl of parentLinks) {
    const pk = nameKey(pl.parent);
    const docs = r.has("documents") ? r.q("SELECT _lid, doc_id, title FROM documents WHERE executed = 1 AND (',' || replace(COALESCE(related, ''), ' ', '') || ',') LIKE ?", `%,${pl.tenant},%`) : [];
    let proof: Row | undefined = docs.find((d) => nameKey(String(d.title ?? "")).includes(pk));
    if (!proof && docs.length && r.has("clauses")) {
      const ids = docs.map((d) => String(d.doc_id));
      proof = r.q(`SELECT _lid, doc_id, text FROM clauses WHERE doc_id IN (${ids.map(() => "?").join(",")})`, ...ids).find((c) => nameKey(String(c.text ?? "")).includes(pk));
    }
    edge({ from: `tenant:${pl.tenant}`, to: ent(pl.parent), relation: "parent", status: proof ? "confirmed" : "recorded", source: proof ? `${pl.source} + documents:${proof.doc_id}` : pl.source, evidenceIds: [...r.cite([pl.lid]), ...r.cite([proof?._lid])] });
  }
  // tax ids: a shared tax id confirms one company
  if (r.columns("tenants").has("tax_id")) {
    const byTax = new Map<string, Row[]>();
    for (const t of tenants) if (t.tax_id) byTax.set(String(t.tax_id), [...(byTax.get(String(t.tax_id)) ?? []), t]);
    for (const [tax, ts] of byTax) for (let i = 1; i < ts.length; i++) edge({ from: `tenant:${ts[0]!.tenant_id}`, to: `tenant:${ts[i]!.tenant_id}`, relation: "same_tax_id", status: "confirmed", source: "accounting:tenants", detail: `tax id ${tax}`, evidenceIds: r.cite([ts[0]!._lid, ts[i]!._lid]) });
  }

  // families: tenants joined by parent / tax id / shared guarantor (confirmed or recorded)
  const tenantIds = [...nodes.values()].filter((n) => n.kind === "tenant").map((n) => n.id);
  const famOf = new Map<string, string>();
  const find = (x: string): string => {
    const p = famOf.get(x) ?? x;
    return p === x ? x : find(p);
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) famOf.set(rb, ra);
  };
  for (const e of edges) if (e.from.startsWith("tenant:") && (e.relation === "parent" || e.relation === "same_tax_id") && e.status !== "unexecuted") union(e.from, e.to);
  const families: Family[] = [];
  const groups = new Map<string, string[]>();
  for (const t of tenantIds) groups.set(find(t), [...(groups.get(find(t)) ?? []), t]);
  for (const [root, members] of groups) {
    const ts = members.filter((m) => m.startsWith("tenant:"));
    if (ts.length < 2) continue;
    const links = edges.filter((e) => ts.includes(e.from) && (e.relation === "parent" || e.relation === "same_tax_id"));
    const parent = root.startsWith("entity:") ? nodes.get(root)!.label : (links.find((l) => l.relation === "parent") && nodes.get(links.find((l) => l.relation === "parent")!.to)?.label) || null;
    families.push({
      key: root,
      parent,
      tenants: ts.map((t) => ({ id: t.slice(7), label: nodes.get(t)!.label, link: links.filter((l) => l.from === t).some((l) => l.status === "confirmed") ? "confirmed" : "recorded" })),
      evidenceIds: [...new Set(links.flatMap((l) => l.evidenceIds))],
    });
  }
  // suspected look-alikes: share a distinctive name word, not already in one family
  const suspected: GraphEdge[] = [];
  if (args.include_suspected !== false) {
    const byStem = new Map<string, Row[]>();
    for (const t of tenants) {
      const s = stem(String(t.legal_name ?? ""));
      if (s) byStem.set(s, [...(byStem.get(s) ?? []), t]);
    }
    for (const [s, ts] of byStem)
      for (let i = 0; i < ts.length; i++)
        for (let j = i + 1; j < ts.length; j++) {
          const a = `tenant:${ts[i]!.tenant_id}`;
          const b = `tenant:${ts[j]!.tenant_id}`;
          if (find(a) === find(b)) continue;
          suspected.push({ from: a, to: b, relation: "suspected_same_family", status: "suspected", source: "name similarity only", detail: `both names contain "${s}"; not confirmed by tax id, guaranty or recital`, evidenceIds: r.cite([ts[i]!._lid, ts[j]!._lid]) });
        }
  }

  // focus: breadth-first from the asked id
  let focus: string | null = null;
  let outNodes = [...nodes.values()];
  let outEdges = edges;
  let outSusp = suspected;
  if (args.id) {
    const q = args.id.trim();
    const k = nameKey(q);
    focus = [`tenant:${q}`, `property:${q}`, `loan:${q}`].find((x) => nodes.has(x)) ?? [...nodes.values()].find((n) => nameKey(n.label).startsWith(k) || n.id.endsWith(`:${k}`))?.id ?? null;
    if (!focus) return { asOf: access.asOf, focus: null, nodes: [], edges: [], families: [], suspected: [], truncated: false, evidence: [], note: `No tenant, property, loan or entity "${q}" visible at this as_of and role.` };
    const all = [...edges, ...suspected];
    const seen = new Set([focus]);
    let frontier = [focus];
    for (let d = 0; d < Math.max(1, Math.min(4, args.depth ?? 2)); d++) {
      const next: string[] = [];
      for (const e of all)
        for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const)
          if (frontier.includes(a) && !seen.has(b)) {
            seen.add(b);
            next.push(b);
          }
      frontier = next;
    }
    outNodes = outNodes.filter((n) => seen.has(n.id));
    outEdges = edges.filter((e) => seen.has(e.from) && seen.has(e.to));
    outSusp = suspected.filter((e) => seen.has(e.from) || seen.has(e.to));
    families.splice(0, families.length, ...families.filter((f) => f.tenants.some((t) => seen.has(`tenant:${t.id}`))));
  }
  const used = new Set([...outEdges, ...outSusp].flatMap((e) => e.evidenceIds));
  return { asOf: access.asOf, focus, nodes: outNodes, edges: outEdges, families, suspected: outSusp, truncated: false, evidence: r.evidence().filter((e) => used.has(e.id) || families.some((f) => f.evidenceIds.includes(e.id))) };
}

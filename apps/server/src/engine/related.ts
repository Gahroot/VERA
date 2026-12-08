/**
 * Which records a finding is about. Matching is by id or exact registered
 * name found in the finding's own text and evidence; nothing is guessed from
 * similar names. Tenants and loans are carried through to the properties they
 * occupy or are secured by, so a finding can be assigned to an owner.
 */
import type { EvidenceRef, Issue } from "@vera/investigation";
import { type Dataset, rowsOf } from "./dataset.js";

export interface RelatedEntity {
  kind: "property" | "tenant" | "loan" | "lease" | "document";
  id: string;
  label: string;
  /** Route in the web app (APP_SHELL.md). */
  href: string;
  /** For a property reached through a tenant or loan: how it was reached. */
  via?: string;
}

export interface TrackerProperty {
  code: string;
  name: string;
  market: string;
  type: string;
  assetManager: string;
  propertyManager: string;
  loan: string;
  /** Tracker item id, for citing it. */
  itemId?: string;
}

export function trackerProperties(ds: Dataset): TrackerProperty[] {
  const board = ds.boards.get("property_list");
  if (board) {
    return board.items
      .map((it) => ({
        code: it.values["Property Code"] ?? it.byId.property_code ?? "",
        name: it.values["Property Name"] ?? it.name,
        market: it.values.Market ?? "",
        type: it.values.Type ?? "",
        assetManager: it.values["Asset Manager"] ?? "",
        propertyManager: it.values["Property Manager"] ?? "",
        loan: it.values.Loan ?? "",
        itemId: it.id,
      }))
      .filter((p) => p.code);
  }
  return rowsOf(ds, "properties").map((p) => ({ code: String(p.code), name: String(p.name), market: `${p.city}, ${p.state}`, type: String(p.type), assetManager: "", propertyManager: "", loan: "" }));
}

export function relatedEntities(ds: Dataset, issue: Issue, evidence: EvidenceRef[]): RelatedEntity[] {
  const out = new Map<string, RelatedEntity>();
  const add = (e: RelatedEntity) => out.has(`${e.kind}:${e.id}`) || out.set(`${e.kind}:${e.id}`, e);
  const text = issue.text;
  const hay = [text, ...evidence.map((e) => `${e.title} ${e.locator}`)].join("\n");
  // Property codes are distinctive ids, so they may also be read from the cited records' own cells and paths.
  const codeHay = [hay, ...evidence.map((e) => `${e.file} ${e.excerpt}`)].join("\n");
  const props = trackerProperties(ds);
  const propByCode = new Map(props.map((p) => [p.code, p]));
  const propRef = (code: string, via?: string): RelatedEntity | null => {
    const p = propByCode.get(code);
    return p ? { kind: "property", id: p.code, label: p.name, href: `/records/properties/${encodeURIComponent(p.code)}`, ...(via ? { via } : {}) } : null;
  };
  for (const p of props) {
    if (new RegExp(`\\b${p.code}\\b`).test(codeHay) || text.includes(p.name)) add(propRef(p.code)!);
  }
  const tenants: string[] = [];
  for (const t of rowsOf(ds, "tenants")) {
    const name = String(t.legal_name);
    if (name && text.includes(name)) {
      add({ kind: "tenant", id: String(t.tenant_id), label: name, href: `/records/tenants/${encodeURIComponent(String(t.tenant_id))}` });
      tenants.push(String(t.tenant_id));
    }
  }
  const loanItems = ds.boards.get("loan_master")?.items ?? [];
  const loanIds = new Set(loanItems.map((i) => i.name));
  const loans: string[] = [];
  for (const m of hay.matchAll(/\bLN-\d+\b/g)) {
    if (loanIds.has(m[0])) {
      add({ kind: "loan", id: m[0], label: m[0], href: `/records/loans/${encodeURIComponent(m[0])}` });
      loans.push(m[0]);
    }
  }
  for (const m of text.matchAll(/\bL-([A-Z]{3}-[A-Z]{3})-\d{3}\b/g)) {
    add({ kind: "lease", id: m[0], label: m[0], href: `/records/properties/${encodeURIComponent(m[1]!)}` });
  }
  const docByFile = new Map(ds.documents.map((d) => [d.file, d]));
  for (const e of evidence) {
    const d = e.system === "documents" ? docByFile.get(e.file) : undefined;
    if (d) add({ kind: "document", id: d.id, label: d.title, href: `/records/documents/${encodeURIComponent(d.id)}` });
  }
  // Carry tenants and loans through to properties (by id joins only), when no property was named.
  if (![...out.values()].some((e) => e.kind === "property")) {
    for (const tid of tenants)
      for (const l of rowsOf(ds, "leases")) if (String(l.tenant_id) === tid && !String(l.status ?? "").toLowerCase().includes("moved")) {
        const r = propRef(String(l.property), `lease ${l.lease_id}`);
        if (r) add(r);
      }
    for (const lid of loans) {
      const item = loanItems.find((i) => i.name === lid);
      for (const code of (item?.values.Collateral ?? "").split(/[,;]\s*/)) {
        const r = propRef(code.trim(), `collateral for ${lid}`);
        if (r) add(r);
      }
    }
  }
  return [...out.values()];
}

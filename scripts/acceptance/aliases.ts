/**
 * Entity aliases for "is this mentioned" checks: a property's code, name, owning LLC and entity id
 * (ATL-CHI ↔ E-ATL-CHI); a tenant or vendor id ↔ its legal name, with or without the legal suffix
 * ("Canyon Crest, Inc." ↔ "Canyon Crest"); a fund/JV id ↔ its name and entity id
 * (JV-TIDEWATER ↔ Tidewater ↔ E-JVTW). Built once per data root from the raw v2 files and cached.
 *
 * Mentions match on token boundaries: "aus" is not in "cause", "LN-22" is not in "LN-22-A1".
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "../../apps/server/src/engine/csv.js";

export interface AliasIndex {
  /** Normalized alias → the alias groups it belongs to (a group lists every form of one entity). */
  byAlias: Map<string, string[][]>;
  /** Normalized document id → its parent lease/loan/project ids and document type (documents/index.csv). */
  docParents: Map<string, DocParents>;
}

export interface DocParents {
  parents: string[];
  type: string;
}

export const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

const SUFFIX = /,?\s+(?:inc|llc|l\.l\.c|lp|l\.p|llp|pllc|ltd|corp|corporation|co|company|p\.a|pc|p\.c|plc)\.?$/i;

/** A legal name and the same without its legal-form suffix(es), when that still names something (≥ 2 words). */
export function nameForms(name: string): string[] {
  const n = name.trim();
  if (!n) return [];
  let bare = n;
  while (SUFFIX.test(bare)) bare = bare.replace(SUFFIX, "").trim();
  return bare !== n && bare.split(/\s+/).length >= 2 ? [n, bare] : [n];
}

/** Index alias groups (each group: every id and name form of one entity). */
export function buildAliasIndex(groups: readonly (readonly string[])[], docs: ReadonlyMap<string, DocParents> = new Map()): AliasIndex {
  const byAlias = new Map<string, string[][]>();
  for (const raw of groups) {
    const group = [...new Set(raw.map(normalize).filter((a) => a.length >= 2))];
    for (const a of group) byAlias.set(a, [...(byAlias.get(a) ?? []), group]);
  }
  const docParents = new Map([...docs].map(([id, d]) => [normalize(id), d]));
  return { byAlias, docParents };
}

/** Lease, loan and project ids (not amendment ids like LN-22-A1 or L-DAL-TCO-001-A2). */
const PARENT_ID = /^(?:LN-[A-Z]?\d+|L-[A-Z]{3}-[A-Z]{3}-\d+|CP-[A-Z0-9]+(?:-[A-Z0-9]+)*?)$/;
const AMENDMENT_ID = /-A\d+$/;

/** documents/index.csv → each document's parent lease/loan/project ids and type. */
export function documentParents(rawRoot: string): Map<string, DocParents> {
  const out = new Map<string, DocParents>();
  for (const d of csvRecords(join(rawRoot, "documents/index.csv"))) {
    const parents = (d.entity_ids ?? "").split(";").map((s) => s.trim()).filter((id) => PARENT_ID.test(id) && !AMENDMENT_ID.test(id));
    if (d.doc_id && parents.length) out.set(d.doc_id, { parents, type: d.type ?? "" });
  }
  return out;
}

/** Legal-form and generic trade words dropped to get a firm's short name ("Canyon Crest Realty Services, Inc." → "Canyon Crest"). */
const FIRM_WORDS = /(?:\s+(?:realty|property|properties|services?|management|managers?|partners|group|holdings|co\.?|company))+$/i;
export function firmShortName(name: string): string | undefined {
  const bare = nameForms(name).at(-1)!;
  const short = bare.replace(FIRM_WORDS, "").trim();
  return short && short !== bare ? short : undefined;
}

/** Property-management firms: the PMF id, full name and short name, from the management agreements and the tracker property list. */
function managerNames(rawRoot: string): { id?: string; name: string }[] {
  const out: { id?: string; name: string }[] = [];
  const props = join(rawRoot, "documents/Properties");
  if (existsSync(props)) {
    for (const code of readdirSync(props)) {
      const dir = join(props, code, "Management");
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".md")) continue;
        const head = readFileSync(join(dir, f), "utf8").split(/\n---\s*\n/)[0] ?? "";
        const name = /"([^"]+) \(Manager\)"/.exec(head)?.[1];
        const id = /"(PMF-[A-Z0-9-]+)"/.exec(head)?.[1];
        if (name) out.push({ ...(id ? { id } : {}), name });
      }
    }
  }
  const list = join(rawRoot, "tracker/property_list.json");
  if (existsSync(list)) {
    const board = JSON.parse(readFileSync(list, "utf8")) as { items?: { column_values?: { id: string; text?: string }[] }[] };
    for (const it of board.items ?? []) {
      const firm = it.column_values?.find((c) => c.id === "pm_firm")?.text;
      if (firm) out.push({ name: firm });
    }
  }
  return out;
}

/** Every form a term may appear as: itself plus its groups' aliases. */
export function aliasesOf(index: AliasIndex | null, term: string): string[] {
  const t = normalize(term);
  if (!t) return [];
  // The term with and without its legal suffix ("Pellridge Food Group, Inc" → "Pellridge Food Group"), then their groups.
  const forms = nameForms(term).map(normalize);
  const out = new Set(forms);
  for (const f of forms) for (const g of index?.byAlias.get(f) ?? []) for (const a of g) out.add(a);
  return [...out];
}

const termRes = new Map<string, RegExp>();
/** A hyphenated id ("ln-22", "l-dal-tco-001", "jv-tidewater"), as opposed to a word or name. */
const ID_LIKE = /^[a-z]{1,5}(?:-[a-z0-9]+)+$/;

/**
 * Token-bounded pattern for one normalized term: no letter or digit right before or after ("aus"
 * is not in "cause", "ln-2" not in "ln-22"). A name may not continue with "-x"; an id may: an id
 * inside a longer id mentions it ("l-dal-tco-001" in "doc-lsa-l-dal-tco-001-a2", "ln-22" in "ln-22-a1").
 */
function termRe(term: string): RegExp {
  let re = termRes.get(term);
  if (!re) {
    const body = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    re = new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9]${ID_LIKE.test(term) ? "" : "|-[a-z0-9]"})`);
    termRes.set(term, re);
  }
  return re;
}

/** Whether normalized text mentions the term or any of its aliases, on token boundaries. */
export function mentionsTerm(haystack: string, term: string, index: AliasIndex | null): boolean {
  return aliasesOf(index, term).some((a) => termRe(a).test(haystack));
}

function csvRecords(path: string): Record<string, string>[] {
  if (!existsSync(path)) return [];
  const [header = [], ...rows] = parseCsv(readFileSync(path, "utf8"));
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

interface ModelIndex {
  funds?: { id: string; name: string; entity_id?: string }[];
  entities?: { id: string; name: string }[];
  lenders?: { id: string; name: string }[];
}

/**
 * Alias groups from a v2 raw root: properties/tenants/vendors CSVs, markets (code ↔ city),
 * property-management firms (PMF id ↔ full ↔ short name), and funds/entities/lenders in model-index.json.
 */
export function aliasGroups(rawRoot: string): string[][] {
  const groups = new Map<string, Set<string>>();
  const add = (key: string, ...forms: (string | undefined)[]) => {
    const g = groups.get(key) ?? new Set<string>();
    for (const f of forms) if (f) for (const n of nameForms(f)) g.add(n);
    groups.set(key, g);
  };
  const acc = join(rawRoot, "accounting");
  // A property and its owning LLC are one group; keyed by entity id so the entity list merges in.
  for (const p of csvRecords(join(acc, "properties.csv"))) add(p.owner_entity_id || p.code!, p.code, p.name, p.owner_llc, p.owner_entity_id);
  for (const t of csvRecords(join(acc, "tenants.csv"))) add(t.tenant_id!, t.tenant_id, t.legal_name);
  for (const v of csvRecords(join(acc, "vendors.csv"))) add(v.vendor_id!, v.vendor_id, v.name);
  // Markets: code ↔ city ("AUS" ↔ "Austin").
  for (const p of csvRecords(join(acc, "properties.csv"))) if (p.market && p.city) add(`market:${p.market}`, p.market, p.city);
  // Property-management firms, keyed by full name without its suffix so tracker and agreement spellings merge.
  const firmKey = (name: string) => `pm:${normalize(nameForms(name).at(-1)!)}`;
  const firmIds = new Map<string, string>();
  for (const m of managerNames(rawRoot)) if (m.id) firmIds.set(firmKey(m.name), m.id);
  // Short names only for outside managers (with a PMF id): the sponsor's "Halvorsen Pike" would also name its funds.
  for (const m of managerNames(rawRoot)) {
    const id = firmIds.get(firmKey(m.name));
    add(firmKey(m.name), m.name, id ? firmShortName(m.name) : undefined, id);
  }
  const modelPath = join(rawRoot, "model-index.json");
  const model = (existsSync(modelPath) ? JSON.parse(readFileSync(modelPath, "utf8")) : {}) as ModelIndex;
  for (const e of model.entities ?? []) add(e.id, e.id, e.name);
  for (const l of model.lenders ?? []) add(l.id, l.id, l.name);
  for (const f of model.funds ?? []) {
    // "JV-Tidewater (HPRP Tidewater Office & Science Venture)": the outer and inner names, and the
    // short name the id carries ("JV-TIDEWATER" → "Tidewater").
    const outer = f.name.replace(/\s*\(.*\)\s*$/, "");
    const inner = /\(([^)]+)\)/.exec(f.name)?.[1];
    const short = /^JV-(.+)$/i.exec(f.id)?.[1];
    add(f.entity_id ?? f.id, f.id, f.name, outer, inner, short, f.entity_id);
  }
  return [...groups.values()].map((g) => [...g]);
}

const cache = new Map<string, AliasIndex>();
/** The alias index of a raw data root, built once per process. */
export function loadAliasIndex(rawRoot: string): AliasIndex {
  let idx = cache.get(rawRoot);
  if (!idx) {
    idx = buildAliasIndex(aliasGroups(rawRoot), documentParents(rawRoot));
    cache.set(rawRoot, idx);
  }
  return idx;
}

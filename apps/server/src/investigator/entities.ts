/**
 * Structured entities for report findings. The server fills them from what a finding names
 * (its title, text and value labels) and from the records it cites, using an index of known
 * ids and names (properties, tenants, leases, loans) built from the data: never from guesses.
 */
export type EntityKind = "property" | "tenant" | "lease" | "loan";
export interface KnownEntity {
  id: string;
  label: string;
  kind: EntityKind;
  /** Entities this one implies (a lease's property and tenant). */
  implies?: string[];
}
export interface FindingEntity {
  id: string;
  label: string;
  kind: string;
}

const TOKEN = /[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/g;
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim()} `;

export class EntityIndex {
  private readonly byId = new Map<string, KnownEntity>();
  private readonly names: { key: string; id: string }[] = [];

  constructor(entities: readonly KnownEntity[], names: readonly { name: string; id: string }[] = []) {
    for (const e of entities) if (!this.byId.has(e.id.toUpperCase())) this.byId.set(e.id.toUpperCase(), e);
    const seen = new Set<string>();
    for (const n of names) {
      const key = norm(n.name);
      // Short or generic names would match ordinary words.
      if (key.trim().length < 6 || !this.byId.has(n.id.toUpperCase()) || seen.has(key)) continue;
      seen.add(key);
      this.names.push({ key, id: n.id.toUpperCase() });
    }
    this.names.sort((a, b) => b.key.length - a.key.length);
  }

  get size(): number {
    return this.byId.size;
  }

  get(id: string): KnownEntity | undefined {
    return this.byId.get(id.toUpperCase());
  }

  /** Known entities named in text, by id or by name, in order of first mention. */
  find(text: string, withImplied = true): KnownEntity[] {
    const hits: { at: number; id: string }[] = [];
    for (const m of text.matchAll(TOKEN)) if (this.byId.has(m[0].toUpperCase())) hits.push({ at: m.index ?? 0, id: m[0].toUpperCase() });
    let t = norm(text);
    for (const n of this.names) {
      const at = t.indexOf(n.key);
      if (at < 0) continue;
      hits.push({ at, id: n.id });
      t = t.split(n.key).join(" ".repeat(n.key.length)); // longest names first; a shorter name inside it doesn't match again
    }
    hits.sort((a, b) => a.at - b.at);
    const out: KnownEntity[] = [];
    const add = (id: string) => {
      const e = this.byId.get(id);
      if (e && !out.includes(e)) out.push(e);
    };
    for (const h of hits) {
      add(h.id);
      if (withImplied) for (const i of this.byId.get(h.id)?.implies ?? []) add(i.toUpperCase());
    }
    return out;
  }
}

const asFinding = (e: KnownEntity): FindingEntity => ({ id: e.id, label: e.label, kind: e.kind });

/**
 * A finding's entities: the model's own (normalised to the index when known), those its words
 * name, then those in the records it cites directly, and those behind its cited claims when they
 * point at only a few entities (a portfolio total would otherwise list everything).
 */
export function findingEntities(input: {
  index: EntityIndex | undefined;
  given: readonly FindingEntity[];
  text: string;
  directEvidence: readonly string[];
  expandedEvidence: readonly string[];
  max?: number;
}): FindingEntity[] {
  const out = new Map<string, FindingEntity>();
  const add = (e: FindingEntity) => {
    const k = e.id.toUpperCase();
    if (!out.has(k)) out.set(k, e);
  };
  const ix = input.index;
  for (const g of input.given) {
    const known = ix?.get(g.id) ?? ix?.find(`${g.id} ${g.label}`, false)[0];
    add(known ? asFinding(known) : g);
  }
  if (ix) {
    for (const e of ix.find(input.text)) add(asFinding(e));
    for (const e of ix.find(input.directEvidence.join("\n"))) add(asFinding(e));
    const behind = ix.find(input.expandedEvidence.join("\n"));
    if (behind.filter((e) => e.kind === "property").length <= 3 && behind.length <= 8) for (const e of behind) add(asFinding(e));
  }
  return [...out.values()].slice(0, input.max ?? 12);
}

/**
 * Shared read helper for the generic store tools (scenario, entities, documents, reconcile):
 * authorized queries (as_of + role), the same query resolved globally (to count withheld rows,
 * never to show them), and lineage ids turned into evidence.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { Access, Store } from "./index.js";

export type Row = Record<string, unknown>;

export class Reader {
  readonly ev = new Map<string, EvidenceRef>();
  constructor(
    readonly store: Store,
    readonly access: Access,
  ) {}
  q(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.authCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  qAll(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.resolveCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  /** Evidence ids for lineage ids (deduplicated, capped). */
  cite(lids: unknown[], max = 25): string[] {
    const ids: string[] = [];
    for (const lid of lids) {
      if (ids.length >= max) break;
      if (typeof lid !== "number" && typeof lid !== "bigint") continue;
      const e = this.store.evidence(Number(lid));
      if (e && !ids.includes(e.id)) {
        this.ev.set(e.id, e);
        ids.push(e.id);
      }
    }
    return ids;
  }
  /** A governed view that has data and that this role may read. */
  has(view: string): boolean {
    const v = this.store.views.get(view);
    return !!v && !v.source.startsWith("NOT") && (this.access.executive || !v.execOnly);
  }
  columns(view: string): Set<string> {
    return new Set((this.store.views.get(view)?.columns ?? []).filter((c) => c.available).map((c) => c.name));
  }
  evidence(): EvidenceRef[] {
    return [...this.ev.values()];
  }
}

export const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
export const inList = (xs: readonly unknown[]) => `(${xs.map(() => "?").join(",")})`;
/** Case/space/punctuation-insensitive name key ("Corvane Holdings, LLC" = "CORVANE HOLDINGS LLC"). */
export const nameKey = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

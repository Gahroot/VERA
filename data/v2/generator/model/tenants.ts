/** Tenant identities: story tenants (v1 ids), generated locals, and national tenants that lease in many properties. */
import type { Rng } from "../lib.ts";
import { TENANT_PREFIX, TENANT_SUFFIX } from "./names.ts";
import type { PropType, Tenant } from "./types.ts";

const STATES = ["DE", "TX", "GA", "NC", "AZ", "CO", "FL", "TN", "OH", "IL", "CA", "WA", "MA", "NV"];
export type Kind = "Office" | "Industrial" | "Retail" | "Lab";
export const kindFor = (t: PropType, retailSide: boolean): Kind =>
  t === "Industrial" ? "Industrial" : t === "Retail" ? "Retail" : t === "Life Science/Flex" ? "Lab" : t === "Mixed-use" ? (retailSide ? "Retail" : "Office") : "Office";

export class TenantFactory {
  tenants: Tenant[] = [];
  private used = new Set<string>();
  private next = 5001;
  private nationals: Record<Kind, Tenant[]> = { Office: [], Industrial: [], Retail: [], Lab: [] };
  constructor(private r: Rng) {}

  taxId(): string {
    return `${this.r.int(20, 98)}-${String(this.r.int(1000000, 9999999))}`;
  }
  story(id: string, legal: string, dba: string, industry: string, credit: Tenant["credit"], tax: string | null): Tenant {
    const t: Tenant = { id, legal_name: legal, dba, tax_id: tax, state_of_inc: "DE", industry, credit, family_id: null, duplicate_of: null, story: true };
    this.tenants.push(t);
    this.used.add(legal);
    return t;
  }
  private fresh(kind: Kind, credit: Tenant["credit"]): Tenant {
    let legal = "", dba = "", industry = "";
    for (;;) {
      const a = this.r.pick(TENANT_PREFIX);
      const [s, ind] = this.r.pick(TENANT_SUFFIX[kind]);
      legal = `${a} ${s}`;
      if (this.used.has(legal)) continue;
      dba = `${a} ${s.replace(/,? ?(LLC|LLP|Inc\.|PLLC|Corp\.|P\.C\.)$/, "").replace(/,$/, "")}`;
      industry = ind;
      break;
    }
    this.used.add(legal);
    const t: Tenant = {
      id: `T-${this.next++}`, legal_name: legal, dba, tax_id: credit === "local" ? (this.r.chance(0.45) ? this.taxId() : null) : this.taxId(),
      state_of_inc: credit === "local" ? this.r.pick(STATES.slice(1)) : "DE", industry, credit, family_id: null, duplicate_of: null, story: false,
    };
    this.tenants.push(t);
    return t;
  }
  /** A new tenant for a suite; sometimes an existing national tenant not already in `exclude`. */
  forSuite(kind: Kind, exclude: Set<string>, rsf: number): Tenant {
    const pNat = kind === "Retail" ? 0.3 : kind === "Industrial" ? 0.22 : kind === "Office" ? 0.1 : 0.08;
    if (this.r.chance(pNat)) {
      const pool = this.nationals[kind].filter((t) => !exclude.has(t.id));
      if (pool.length > 0 && (pool.length >= 25 || this.r.chance(0.5))) return this.r.pick(pool);
      const t = this.fresh(kind, this.r.chance(0.25) ? "investment grade" : "national");
      this.nationals[kind].push(t);
      return t;
    }
    return this.fresh(kind, rsf > 40000 ? "regional" : "local");
  }
  /** Explicit new identity (used by seeds for duplicates / look-alikes). */
  add(t: Omit<Tenant, "id"> & { id?: string }): Tenant {
    const x: Tenant = { ...t, id: t.id ?? `T-${this.next++}` };
    this.tenants.push(x);
    this.used.add(x.legal_name);
    return x;
  }
}

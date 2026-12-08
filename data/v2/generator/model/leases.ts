/** Suites and leases: v1 story leases (same ids) plus lease chains (renewals, rollovers, downtime) on every suite. */
import { type Rng, addMonths, firstDay, lastDay, mIdx, round100, ym } from "../lib.ts";
import { GL0, MN, POOL_ACCTS, TODAY, marketRentPsf, opexAnnual, poolAnnual } from "./econ.ts";
import { type Kind, type TenantFactory, kindFor } from "./tenants.ts";
import type { Lease, LeaseOption, Property, RecoveryTerms, RentStep, Suite } from "./types.ts";

interface SuiteSpec { name: string; rsf: number; floor: number | null; retail: boolean; anchor: boolean }

function suiteSpecs(p: Property, r: Rng): SuiteSpec[] {
  const out: SuiteSpec[] = [];
  const split = (total: number, n: number, name: (i: number) => string, floor: (i: number) => number | null, retail: boolean, anchor = false): void => {
    const w = Array.from({ length: n }, () => r.range(0.5, 2.0));
    const ws = w.reduce((a, b) => a + b, 0);
    let left = total;
    w.forEach((x, i) => {
      const a = i === n - 1 ? left : round100((x / ws) * total);
      left -= a;
      out.push({ name: name(i), rsf: a, floor: floor(i), retail, anchor });
    });
  };
  const offices = (total: number, floor0: number): void => {
    const floors = Math.max(2, Math.round(total / 24000));
    const plate = round100(total / floors);
    for (let f = 0; f < floors; f++) {
      const fl = floor0 + f;
      const tot = f === floors - 1 ? total - plate * (floors - 1) : plate;
      const n = r.pick([1, 1, 2, 2, 3]);
      split(tot, n, (i) => (n === 1 ? `Floor ${fl}` : `Suite ${fl}${String((i + 1) * 50).padStart(2, "0")}`), () => fl, false);
    }
  };
  switch (p.type) {
    case "Industrial": {
      const n = p.rsf < 150000 ? r.int(1, 2) : p.rsf < 300000 ? r.int(2, 4) : r.int(3, 5);
      split(p.rsf, n, (i) => (n <= 3 ? `Bldg ${"ABCDEF"[i]}` : `Suite ${(i + 1) * 100}`), () => null, false);
      break;
    }
    case "Office": offices(p.rsf, 1); break;
    case "Life Science/Flex": split(p.rsf, Math.max(2, Math.round(p.rsf / 26000)), (i) => `Lab ${(i + 1) * 100}`, () => null, false); break;
    case "Retail": {
      let left = p.rsf;
      if (p.rsf > 90000) {
        const na = p.rsf > 150000 ? 2 : 1;
        for (let k = 0; k < na; k++) {
          const a = round100(p.rsf * r.range(0.16, 0.28));
          out.push({ name: `Anchor ${"AB"[k]}`, rsf: a, floor: null, retail: true, anchor: true });
          left -= a;
        }
      }
      split(left, Math.max(4, Math.round(left / 4200)), (i) => `Unit ${101 + i}`, () => null, true);
      break;
    }
    case "Mixed-use": {
      const ret = round100(p.rsf * 0.25);
      split(ret, Math.max(3, Math.round(ret / 4000)), (i) => `Retail ${101 + i}`, () => 1, true);
      offices(p.rsf - ret, 2);
      break;
    }
  }
  return out;
}

const EXCL_BASE = ["capital expenditures", "costs reimbursed by insurance", "leasing commissions", "ground rent", "debt service"];
const EXCL_RETAIL = ["roof replacement", "structural repairs", "management fees above 4% of gross receipts", "costs of other tenants' build-out"];

export class LeaseBuilder {
  leases: Lease[] = [];
  private seq = new Map<string, number>();
  constructor(private r: Rng) {}

  nextId(code: string): string {
    const n = (this.seq.get(code) ?? 0) + 1;
    this.seq.set(code, n);
    return `L-${code}-${String(n).padStart(3, "0")}`;
  }
  reserve(code: string, n: number): void { this.seq.set(code, Math.max(this.seq.get(code) ?? 0, n)); }

  recovery(p: Property, type: Lease["type"], rsf: number, startY: number, kind: Kind, anchor: boolean): RecoveryTerms {
    const r = this.r;
    const share = Math.round((rsf / p.rsf) * 1e6) / 1e6;
    const t: RecoveryTerms = { method: "none", pools: [], pro_rata_share: share, share_denominator_rsf: p.rsf, base_year: null, expense_stop_psf: null, cam_cap: null, exclusions: [...EXCL_BASE], gross_up_pct: null, admin_fee_pct: 0, estimates: [] };
    if (type === "NNN") {
      t.method = "NNN"; t.pools = ["CAM", "TAX", "INS"];
      if (kind === "Retail") {
        t.exclusions.push(...EXCL_RETAIL);
        t.admin_fee_pct = anchor ? 0 : r.pick([0.1, 0.12, 0.15]);
        if (!anchor && r.chance(0.45)) t.cam_cap = { kind: r.chance(0.75) ? "non-cumulative" : "cumulative", pct: r.pick([0.03, 0.04, 0.05]), base_year: Math.max(startY, 2023) };
      } else if (kind === "Lab") t.admin_fee_pct = 0.1;
      else t.admin_fee_pct = r.chance(0.4) ? 0.05 : 0;
    } else if (type === "Full Service") {
      t.method = "base year"; t.pools = ["CAM", "TAX", "INS"]; t.base_year = startY; t.gross_up_pct = 0.95;
    } else if (type === "Modified Gross") {
      t.method = "base year"; t.pools = ["TAX", "INS"]; t.base_year = startY;
    }
    t.estimates = this.estimates(p, t, startY);
    return t;
  }

  estimates(p: Property, t: RecoveryTerms, startY: number): RecoveryTerms["estimates"] {
    const out: RecoveryTerms["estimates"] = [];
    if (t.method === "none") return out;
    for (let y = Math.max(startY, 2023); y <= 2027; y++) {
      let annual = 0;
      for (const pool of t.pools) {
        let amt = poolAnnual(p, pool, y);
        if (t.method === "base year") amt = Math.max(0, amt - poolAnnual(p, pool, Math.max(t.base_year!, 2015)));
        if (pool === "CAM" && t.cam_cap) amt = Math.min(amt, Math.round(poolAnnual(p, "CAM", t.cam_cap.base_year) * Math.pow(1 + t.cam_cap.pct, y - t.cam_cap.base_year)));
        if (pool === "CAM") amt = Math.round(amt * (1 + t.admin_fee_pct));
        annual += amt * t.pro_rata_share;
      }
      out.push({ year: y, monthly_c: Math.round(annual / 12) });
    }
    return out;
  }

  steps(startM: number, endM: number, monthly0: number, rsf: number, esc: Lease["escalation"]): RentStep[] {
    const out: RentStep[] = [{ from: firstDay(startM), monthly_c: monthly0, annual_psf: Math.round(((monthly0 * 12) / 100 / rsf) * 100) / 100 }];
    let c = monthly0;
    for (let k = 1; startM + 12 * k <= endM; k++) {
      if (esc.kind === "flat") break;
      if (esc.kind === "fixed step" && k % 5 !== 0) continue;
      c = Math.round(c * (1 + esc.pct));
      out.push({ from: firstDay(startM + 12 * k), monthly_c: c, annual_psf: Math.round(((c * 12) / 100 / rsf) * 100) / 100 });
    }
    return out;
  }

  options(endM: number, kind: Kind, term: number, startM: number): LeaseOption[] {
    const r = this.r;
    const out: LeaseOption[] = [];
    if (r.chance(0.7)) {
      const notice = r.pick([6, 9, 12]);
      out.push({ kind: "renewal", term_months: 60, notice_months: notice, window_open: firstDay(endM - notice - 5), notice_deadline: lastDay(endM - notice), rent_basis: r.pick(["95% of fair market rent", "fair market rent", "then-current rent plus 3%"]), fee_c: null, exercised: null });
    }
    if (kind === "Office" && term >= 84 && r.chance(0.15)) {
      const eff = startM + 59;
      out.push({ kind: "termination", term_months: 0, notice_months: 12, window_open: firstDay(eff - 15), notice_deadline: lastDay(eff - 12), rent_basis: "termination fee = unamortized TI/LC plus 4 months rent", fee_c: null, exercised: null });
    }
    return out;
  }

  make(p: Property, suites: Suite[], tenantId: string, startM: number, term: number, kind: Kind, anchor: boolean, renewalOf: Lease | null): Lease {
    const r = this.r;
    const rsf = suites.reduce((s, x) => s + x.rsf, 0);
    const endM = startM + term - 1;
    const mk = kind === "Retail" && anchor ? "RetailAnchor" : kind;
    let psf = marketRentPsf(p, mk, startM) * r.range(0.9, 1.08);
    if (renewalOf) {
      const last = renewalOf.rent_steps[renewalOf.rent_steps.length - 1]!.annual_psf;
      psf = Math.max(psf * 0.97, last * r.range(1.0, 1.05));
    }
    const monthly0 = Math.round((psf * rsf * 100) / 12);
    const esc: Lease["escalation"] = anchor
      ? { kind: "fixed step", pct: 0.1, anniversary_month: (startM % 12) + 1 }
      : { kind: "fixed pct", pct: kind === "Industrial" ? r.pick([0.03, 0.035, 0.04]) : kind === "Office" ? r.pick([0.025, 0.0275, 0.03]) : 0.03, anniversary_month: (startM % 12) + 1 };
    const type: Lease["type"] = kind === "Office" ? (r.chance(0.2) ? "Modified Gross" : "Full Service") : "NNN";
    const freeMax = renewalOf ? (kind === "Office" ? 3 : 1) : kind === "Office" ? Math.round((term / 12) * 1.1) : kind === "Lab" ? 5 : 3;
    const free = r.int(0, freeMax);
    const concessions: Lease["concessions"] = free > 0 ? [{ kind: "free rent", from: firstDay(startM), to: lastDay(startM + free - 1), pct: 1, repayable: false, note: `${free} months free base rent` }] : [];
    const id = this.nextId(p.code);
    const exec = firstDay(startM - r.int(1, 5)).slice(0, 8) + String(r.int(3, 27)).padStart(2, "0");
    const tiPsf = renewalOf ? r.range(5, 20) : kind === "Office" ? r.range(40, 75) : kind === "Lab" ? r.range(80, 130) : kind === "Retail" ? r.range(15, 40) : r.range(1, 5);
    const l: Lease = {
      id, property: p.code, tenant_id: tenantId, suite_ids: suites.map((s) => s.id), suite_label: suites.map((s) => s.name).join(", "), rsf, type,
      status: "active", executed_date: exec, start: firstDay(startM), end: lastDay(endM), move_out: null,
      rent_steps: this.steps(startM, endM, monthly0, rsf, esc), escalation: esc, concessions, options: this.options(endM, kind, term, startM),
      recovery: this.recovery(p, type, rsf, Math.floor(startM / 12), kind, anchor),
      security_deposit_c: kind === "Industrial" ? monthly0 : monthly0 * r.int(1, 2), guarantor_entity_id: null, guaranty_cap_c: null,
      ti_allowance_c: Math.round(tiPsf * rsf) * 100, leasing_commission_c: Math.round(monthly0 * term * (renewalOf ? 0.02 : 0.05)),
      amendments: [], payment: { kind: "prompt", pay_day: r.int(1, 10), distress_from: null, stop_from: null, partial_pct: 1, plan: null, write_off: null, catch_up: null, disputes: [] },
      renewal_of: renewalOf?.id ?? null, parking_monthly_c: kind === "Office" && r.chance(0.2) ? Math.round(rsf / 1000) * r.int(60, 140) * 100 : 0, story: false,
    };
    if (r.chance(0.12)) { l.payment.kind = "late"; l.payment.pay_day = r.int(14, 40); }
    this.leases.push(l);
    return l;
  }
}

export const setStatus = (l: Lease): void => {
  const endIso = l.move_out ?? l.end;
  l.status = l.start > TODAY ? "future" : endIso < TODAY ? (l.move_out && l.move_out < l.end ? "terminated" : "expired") : "active";
};

/** Lease chains for a generated property (suites already built). */
export function chainLeases(p: Property, lb: LeaseBuilder, tf: TenantFactory, r: Rng, occ: number, suiteList: Suite[], specs: Map<string, SuiteSpec>): void {
  const lastOwned = p.disposition ? mIdx(p.disposition.date) : MN + 3;
  const inProp = new Set<string>();
  for (const s of suiteList) {
    const sp = specs.get(s.id)!;
    const kind = kindFor(p.type, sp.retail);
    const terms = sp.anchor ? [120, 180] : kind === "Lab" ? [60, 84, 120] : kind === "Industrial" ? [36, 60, 60, 84, 120] : [36, 60, 60, 84, 120];
    let term = r.pick(terms);
    let start: number;
    if (r.chance(occ)) start = GL0 - Math.floor(r.next() * term);
    else start = GL0 + r.int(2, 30);
    let prev: Lease | null = null;
    let tenantId = "";
    while (start <= Math.min(MN + 3, lastOwned)) {
      if (start > MN && !r.chance(0.35)) break;
      const renew = prev !== null && prev.end && start === mIdx(prev.end) + 1;
      if (!renew) {
        const t = tf.forSuite(kind, inProp, s.rsf);
        tenantId = t.id;
        inProp.add(t.id);
      }
      const l = lb.make(p, [s], tenantId, start, term, kind, sp.anchor, renew ? prev : null);
      setStatus(l);
      prev = l;
      const e = mIdx(l.end);
      if (e >= MN + 3) break;
      term = r.pick(terms);
      start = r.chance(sp.anchor ? 0.85 : kind === "Industrial" ? 0.6 : 0.5) ? e + 1 : e + 1 + r.int(1, 14);
    }
  }
}

export function makeSuites(p: Property, r: Rng): { suites: Suite[]; specs: Map<string, SuiteSpec> } {
  const specs = new Map<string, SuiteSpec>();
  const suites = suiteSpecs(p, r).map((s, i) => {
    const su: Suite = { id: `${p.code}-S${String(i + 1).padStart(3, "0")}`, property: p.code, name: s.name, rsf: s.rsf, floor: s.floor };
    specs.set(su.id, s);
    return su;
  });
  return { suites, specs };
}

export { POOL_ACCTS, addMonths, opexAnnual, ym };

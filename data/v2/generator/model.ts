/**
 * buildModel(seed, variant): the typed synthetic enterprise. Pure and deterministic: same seed + variant => same model.
 * Writers (accounting/, tracker/, documents) consume the Model; see MODEL.md.
 */
import { DEFAULT_SEED, mIdx, rngFor, ym } from "./lib.ts";
import { buildAcquisitions, buildAppraisals, buildValuation } from "./model/acquisitions.ts";
import { GL0, MN, TODAY, sofrPath } from "./model/econ.ts";
import { FUNDS } from "./model/funds.ts";
import { LeaseBuilder, chainLeases, makeSuites } from "./model/leases.ts";
import { buildLoans, buildSchedule, maturityNow } from "./model/loans.ts";
import { COMPANY, MARKETS } from "./model/names.ts";
import { buildOwnership } from "./model/ownership.ts";
import { FIRMS, buildPeople } from "./model/people.ts";
import { buildProjects } from "./model/projects.ts";
import { CORVANE_JV_ASSET, STORY_PROPS, buildProperties } from "./model/properties.ts";
import { addStoryTenants, storyProperty, tuneDallas } from "./model/story.ts";
import { TenantFactory } from "./model/tenants.ts";
import type { Model, VariantFlags, VariantName } from "./model/types.ts";
import { applySeeds } from "./seeds/index.ts";
import { shiftAmounts } from "./shuffle.ts";

export type * from "./model/types.ts";
export { contractRecovery, contractRent, concessionAmt, leaseActive, GL0, MN, MCLOSED, TODAY } from "./model/econ.ts";
export { rateAt, maturityNow } from "./model/loans.ts";

export const VARIANTS: VariantName[] = ["corvane-paid", "extension-signed", "rates-up", "late-close", "negative-shuffle"];
export function variantFlags(name: VariantName): VariantFlags {
  return { name, corvanePaid: name === "corvane-paid", extensionSigned: name === "extension-signed", ratesUp: name === "rates-up", lateClose: name === "late-close", negativeShuffle: name === "negative-shuffle" };
}

export function buildModel(seed: number = DEFAULT_SEED, variant: VariantName = "base"): Model {
  const v = variantFlags(variant);
  const R = (label: string) => rngFor(seed, label);
  const people = buildPeople(R("people"));
  const vendors = buildVendors(R("vendors"));
  const { props, info } = buildProperties(R("properties"), people);

  // tenants, suites, leases
  const tf = new TenantFactory(R("tenants"));
  const families = addStoryTenants(tf);
  const lb = new LeaseBuilder(R("leases"));
  const storyCodes = new Set([...STORY_PROPS.map((s) => s.code), CORVANE_JV_ASSET.code]);
  for (const p of props) {
    const r = R(`suites:${p.code}`);
    if (storyCodes.has(p.code)) { storyProperty(p, lb, tf, r, v); continue; }
    const { suites, specs } = makeSuites(p, r);
    p.suites = suites;
    if (p.disposition && mIdx(p.disposition.date) < GL0) continue;
    const occ = info.get(p.code)!.value_add ? r.range(0.72, 0.88) : p.type === "Office" ? r.range(0.8, 0.94) : r.range(0.88, 0.98);
    chainLeases(p, lb, tf, r, occ, suites, specs);
  }
  tuneDallas(lb.leases);

  // valuation, acquisitions, appraisals
  const val = buildValuation(R("valuation"), props, lb.leases);
  buildAcquisitions(R("acquisitions"), props, val, new Map([...info].map(([k, x]) => [k, x.acq])));
  const appraisals = buildAppraisals(R("appraisals"), props, val);

  // debt, ownership, projects
  const { lenders, loans, guaranties } = buildLoans({ r: R("loans"), props, v, valueAt: val.valueAt });
  const own = buildOwnership(R("ownership"), props, loans);
  for (const l of loans) if (l.kind !== "pool" && l.kind !== "subscription line") l.fund_id = props.find((p) => p.code === l.collateral[0]!.property)!.fund_id;
  own.entities.push({ id: "E-CORVH", name: "Corvane Holdings, LLC", kind: "tenant parent", state: "DE", formed: "2011-04-18", tax_id: "47-3920001" });
  const { projects, draws } = buildProjects(R("projects"), props, loans, vendors);

  // close status: 2026-11 open for ~15% of active properties (NSH-HVC always open in base, per v1 story)
  const rc = R("close");
  for (const p of props) {
    if (p.status !== "active") { p.last_closed = p.disposition!.date.slice(0, 7); continue; }
    const open = p.code === "NSH-HVC" || (!p.story && rc.chance(0.13));
    p.last_closed = open && !v.lateClose ? "2026-10" : "2026-11";
  }

  // AM/PM assignment history: ~25% of properties changed AM and ~35% changed PM since acquisition
  const ra = R("assignments");
  const ams = people.filter((x) => x.role === "Asset Manager").map((x) => x.id);
  const pms = people.filter((x) => x.role === "Property Manager").map((x) => x.id);
  for (const p of props) {
    const acqD = p.acquisition.date;
    const endD = p.disposition?.date ?? null;
    for (const [role, cur, pool, prob] of [["AM", p.am_id, ams, 0.25], ["PM", p.pm_id, pms, 0.35]] as const) {
      if (ra.chance(prob) && acqD < "2025-06-01") {
        const chg = `${ra.int(Math.max(2024, Number(acqD.slice(0, 4)) + 1), 2026)}-${String(ra.int(1, 10)).padStart(2, "0")}-01`;
        const prev = ra.pick(pool.filter((x) => x !== cur));
        if (chg > acqD && (!endD || chg < endD)) { p.assignments.push({ role, person_id: prev, from: acqD, to: chg }, { role, person_id: cur, from: chg, to: endD }); continue; }
      }
      p.assignments.push({ role, person_id: cur, from: acqD, to: endD });
    }
  }
  const sofr = sofrPath(v.ratesUp);
  const model: Model = {
    seed, variant: v, company: COMPANY, today: TODAY, gl_start: "2023-12", last_closed_all: "2026-10",
    markets: MARKETS, firms: FIRMS, people, vendors, entities: own.entities, funds: FUNDS, ownership: own.links, properties: props,
    tenants: tf.tenants, families, leases: lb.leases, lenders, loans, guaranties, draws, projects, appraisals, sofr,
    seeds: { items: [] }, idmap: {}, rng: R,
  };
  if (v.negativeShuffle) shiftAmounts(model);
  applySeeds(model);
  for (const l of model.loans) { l.maturity_current = maturityNow(l); buildSchedule(l, model.draws, sofr, ym(2026, 11)); }
  void MN;
  return model;
}
import { buildVendors } from "./model/vendors.ts";

/** Fund/JV that owns a property on a date, walking ownership links (property LLC -> holdco/mezz -> fund). */
export function fundAt(m: Model, code: string, iso: string): string | null {
  const fundEnt = new Map(m.funds.map((f) => [f.entity_id, f.id] as const));
  const p = m.properties.find((x) => x.code === code);
  if (!p) return null;
  let ent = p.owner_entity_id;
  for (let i = 0; i < 6; i++) {
    const f = fundEnt.get(ent);
    if (f) return f;
    const up = m.ownership.find((o) => o.child_id === ent && o.from <= iso && (o.to === null || iso < o.to));
    if (!up) return null;
    ent = up.parent_id;
  }
  return null;
}

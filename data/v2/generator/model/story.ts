/** v1 story tenants and leases (same ids as data/synthetic/STORY.md), placed into the v2 suite model. */
import { firstDay, lastDay, mIdx, ym } from "../lib.ts";
import { MN } from "./econ.ts";
import { type LeaseBuilder, chainLeases, makeSuites, setStatus } from "./leases.ts";
import type { TenantFactory } from "./tenants.ts";
import type { Lease, PaymentProfile, Property, RentStep, Suite, TenantFamily, VariantFlags } from "./types.ts";

interface SL {
  id: string; prop: string; tenant: string; suite: string; rsf: number; floor: number | null; start: string; end: string; moveOut?: string;
  type: Lease["type"]; steps: [string, number][]; recMonthly: number; esc: number;
}
const STORY_LEASES: SL[] = [
  { id: "L-DAL-TCO-001", prop: "DAL-TCO", tenant: "T-1001", suite: "Floors 9-14", rsf: 98000, floor: 9, start: "2019-09-01", end: "2029-08-31", type: "Full Service", steps: [["2019-09-01", 22458333]], recMonthly: 1850000, esc: 0 },
  { id: "L-PHX-SGL-001", prop: "PHX-SGL", tenant: "T-2001", suite: "Bldg A", rsf: 180000, floor: null, start: "2021-04-01", end: "2030-03-31", type: "NNN", steps: [["2021-04-01", 14100000]], recMonthly: 3600000, esc: 0 },
  { id: "L-ATL-CRD-001", prop: "ATL-CRD", tenant: "T-3001", suite: "Bldg 1", rsf: 150000, floor: null, start: "2022-01-01", end: "2028-12-31", type: "NNN", steps: [["2022-01-01", 8875000]], recMonthly: 2750000, esc: 0 },
  { id: "L-HOU-WCO-001", prop: "HOU-WCO", tenant: "T-1101", suite: "Suite 400", rsf: 16500, floor: 4, start: "2021-03-01", end: "2031-02-28", type: "Full Service", steps: [["2021-03-01", 3712500]], recMonthly: 0, esc: 0.03 },
  { id: "L-FTW-EFL-001", prop: "FTW-EFL", tenant: "T-1102", suite: "Flex F-110", rsf: 6800, floor: null, start: "2023-05-01", end: "2028-04-30", type: "NNN", steps: [["2023-05-01", 552500]], recMonthly: 136000, esc: 0.03 },
  { id: "L-HOU-BRP-001", prop: "HOU-BRP", tenant: "T-1201", suite: "Unit 120", rsf: 7200, floor: null, start: "2020-06-01", end: "2030-05-31", type: "NNN", steps: [["2020-06-01", 1800000]], recMonthly: 615000, esc: 0 },
  { id: "L-PHX-CMS-001", prop: "PHX-CMS", tenant: "T-1301", suite: "Unit B-4", rsf: 9600, floor: null, start: "2021-10-01", end: "2031-09-30", type: "NNN", steps: [["2021-10-01", 1440000]], recMonthly: 402000, esc: 0 },
  { id: "L-TPA-WSC-001", prop: "TPA-WSC", tenant: "T-1401", suite: "Unit 200", rsf: 14000, floor: null, start: "2020-02-01", end: "2030-01-31", type: "NNN", steps: [["2020-02-01", 2158333]], recMonthly: 608000, esc: 0 },
  { id: "L-NSH-GWX-001", prop: "NSH-GWX", tenant: "T-1501", suite: "Retail 105", rsf: 9000, floor: 1, start: "2018-07-01", end: "2028-06-30", type: "NNN", steps: [["2018-07-01", 1820388], ["2025-07-01", 1875000], ["2026-07-01", 1931250]], recMonthly: 570000, esc: 0.03 },
  { id: "L-DEN-LPT-001", prop: "DEN-LPT", tenant: "T-1601", suite: "Suite 300", rsf: 13500, floor: 3, start: "2022-02-01", end: "2029-01-31", type: "Full Service", steps: [["2022-02-01", 3375000]], recMonthly: 0, esc: 0 },
  { id: "L-DEN-LPT-002", prop: "DEN-LPT", tenant: "T-1602", suite: "Floors 15-16", rsf: 52000, floor: 15, start: "2014-05-01", end: "2026-04-30", moveOut: "2026-04-30", type: "Full Service", steps: [["2014-05-01", 13650000]], recMonthly: 0, esc: 0.03 },
  { id: "L-DEN-LPT-003", prop: "DEN-LPT", tenant: "T-1603", suite: "Floors 11-12", rsf: 38000, floor: 11, start: "2019-09-01", end: "2029-08-31", moveOut: "2026-08-31", type: "Full Service", steps: [["2019-09-01", 9183333]], recMonthly: 0, esc: 0.03 },
  { id: "L-DEN-LPT-004", prop: "DEN-LPT", tenant: "T-1604", suite: "Floors 8-9", rsf: 36000, floor: 8, start: "2017-03-01", end: "2027-02-28", type: "Full Service", steps: [["2017-03-01", 9150000]], recMonthly: 0, esc: 0.03 },
];

/** Corvane affiliate in the JV-Northwall asset (v2 addition). */
const KCY: SL = { id: "L-KCY-MRD-001", prop: "KCY-MRD", tenant: "T-3101", suite: "Bldg B", rsf: 160000, floor: null, start: "2023-03-01", end: "2031-02-28", type: "NNN", steps: [["2023-03-01", 8800000]], recMonthly: 2650000, esc: 0.035 };

const OCC: Record<string, number> = { "DEN-LPT": 0.8, "DAL-TCO": 0.9 };

const pay = (over: Partial<PaymentProfile>): PaymentProfile => ({ kind: "prompt", pay_day: 3, distress_from: null, stop_from: null, partial_pct: 1, plan: null, write_off: null, catch_up: null, disputes: [], ...over });

export function addStoryTenants(tf: TenantFactory): TenantFamily[] {
  tf.story("T-1001", "Corvane Logistics Group, Inc.", "Corvane Logistics", "Logistics", "national", "47-3920118");
  tf.story("T-2001", "Corvane Logistics West, LLC", "Corvane West", "Logistics", "national", "47-3920562");
  tf.story("T-3001", "Corvane Distribution Southeast, LLC", "Corvane Distribution", "Logistics", "national", "82-1047735");
  tf.story("T-3101", "Corvane Freight Midwest, LLC", "Corvane Freight", "Logistics", "national", "83-2206418");
  tf.story("T-1101", "Meridian Health Partners, PLLC", "Meridian Health Partners", "Healthcare", "local", "74-2551093");
  tf.story("T-1102", "Meridian Health Partners of Texas, P.A.", "Meridian Health Partners", "Healthcare", "local", "75-3018847");
  tf.story("T-1201", "Saltgrass & Ember Kitchen, LLC", "Saltgrass & Ember Kitchen", "Restaurant", "local", null);
  tf.story("T-1301", "Halcyon Pharmacy, Inc.", "Halcyon Pharmacy", "Pharmacy", "regional", "86-0937714");
  tf.story("T-1401", "IronLine Fitness, LLC", "IronLine Fitness", "Fitness", "regional", "59-3381026");
  tf.story("T-1501", "Harbor & Pine Outfitters, LLC", "Harbor & Pine Outfitters", "Retail", "regional", "62-1873350");
  tf.story("T-1601", "Brightpath Learning Co.", "Brightpath Learning", "Education", "local", null);
  tf.story("T-1602", "Alder & Finch LLP", "Alder & Finch", "Legal", "regional", "84-0627719");
  tf.story("T-1603", "Quarry Peak Software, Inc.", "Quarry Peak Software", "Technology", "regional", "84-2290035");
  tf.story("T-1604", "Sterling Ascent Advisors, LLC", "Sterling Ascent Advisors", "Financial Services", "regional", "84-1173662");
  for (const id of ["T-1001", "T-2001", "T-3001", "T-3101"]) tf.tenants.find((t) => t.id === id)!.family_id = "FAM-CORVANE";
  // look-alike: same name stem, unrelated (different tax id, no recital/guaranty)
  tf.story("T-3102", "Corvane Labs, Inc.", "Corvane Labs", "Biotech", "local", "26-4418290");
  return [{
    id: "FAM-CORVANE", parent_name: "Corvane Holdings, LLC", parent_entity_id: "E-CORVH",
    confirmed: [
      { tenant_id: "T-1001", evidence: ["guaranty", "lease recital"] },
      { tenant_id: "T-2001", evidence: ["lease recital"] },
      { tenant_id: "T-3001", evidence: ["estoppel"] },
      { tenant_id: "T-3101", evidence: ["lease recital", "estoppel"] },
    ],
    suspected_lookalikes: ["T-3102", "T-1102"],
  }];
}

function storyLease(lb: LeaseBuilder, p: Property, s: SL, suite: Suite, v: VariantFlags): Lease {
  const startM = mIdx(s.start), endM = mIdx(s.end);
  let steps: RentStep[];
  if (s.esc > 0 && s.steps.length === 1) steps = lb.steps(startM, endM, s.steps[0]![1], s.rsf, { kind: "fixed pct", pct: s.esc, anniversary_month: (startM % 12) + 1 });
  else steps = s.steps.map(([from, c]) => ({ from, monthly_c: c, annual_psf: Math.round(((c * 12) / 100 / s.rsf) * 100) / 100 }));
  const l: Lease = {
    id: s.id, property: p.code, tenant_id: s.tenant, suite_ids: [suite.id], suite_label: s.suite, rsf: s.rsf, type: s.type, status: "active",
    executed_date: firstDay(startM - 3).slice(0, 8) + "12", start: s.start, end: s.end, move_out: s.moveOut ?? null, rent_steps: steps,
    escalation: { kind: s.esc > 0 ? "fixed pct" : "flat", pct: s.esc, anniversary_month: (startM % 12) + 1 }, concessions: [], options: [],
    recovery: { method: s.recMonthly ? "fixed CAM" : "none", pools: s.recMonthly ? ["CAM", "TAX", "INS"] : [], pro_rata_share: Math.round((s.rsf / p.rsf) * 1e6) / 1e6, share_denominator_rsf: p.rsf, base_year: s.type === "NNN" ? null : Number(s.start.slice(0, 4)), expense_stop_psf: null, cam_cap: null, exclusions: ["capital expenditures", "leasing commissions", "debt service"], gross_up_pct: s.type === "NNN" ? null : 0.95, admin_fee_pct: 0, estimates: s.recMonthly ? [{ year: Number(s.start.slice(0, 4)), monthly_c: s.recMonthly }] : [] },
    security_deposit_c: steps[0]!.monthly_c, guarantor_entity_id: null, guaranty_cap_c: null, ti_allowance_c: s.rsf * 4000, leasing_commission_c: Math.round(steps[0]!.monthly_c * (endM - startM + 1) * 0.04),
    amendments: [], payment: pay({ pay_day: 3 }), renewal_of: null, parking_monthly_c: 0, story: true,
  };
  if (s.tenant === "T-1604") l.options.push({ kind: "renewal", term_months: 60, notice_months: 9, window_open: "2025-11-01", notice_deadline: "2026-05-31", rent_basis: "95% of fair market rent", fee_c: null, exercised: null });
  if (s.tenant === "T-1001") {
    l.guarantor_entity_id = "E-CORVH"; l.guaranty_cap_c = 150000000;
    l.concessions.push({ kind: "abatement", from: "2026-10-01", to: "2027-01-31", pct: 0.5, repayable: true, note: "Amendment No. 2: 50% base-rent abatement, repayable over 2028 absent default" });
    l.amendments.push({ id: "L-DAL-TCO-001-A1", lease_id: l.id, seq: 1, title: "First Amendment (suite reconfiguration)", signed_date: "2021-02-10", effective_date: "2021-03-01", recorded_date: "2021-03-04", executed: true, changes: [{ field: "suite_label", old: "Floors 9-13 and Suite 1400", new: "Floors 9-14" }] });
    l.amendments.push({ id: "L-DAL-TCO-001-A2", lease_id: l.id, seq: 2, title: "Amendment No. 2 (rent abatement)", signed_date: "2026-09-20", effective_date: "2026-10-01", recorded_date: "2026-09-29", executed: true, changes: [{ field: "base_rent_oct2026_jan2027", old: "224583.33", new: "112291.67" }] });
    l.options.push({ kind: "renewal", term_months: 60, notice_months: 12, window_open: "2028-03-01", notice_deadline: "2028-08-31", rent_basis: "fair market rent", fee_c: null, exercised: null });
    l.payment = pay({ kind: "stopped", distress_from: "2026-02", stop_from: "2026-04", catch_up: v.corvanePaid ? { date: "2026-11-20" } : null });
  }
  if (s.tenant === "T-2001") l.payment = pay({ kind: "stopped", distress_from: "2026-08", stop_from: "2026-10" });
  if (s.tenant === "T-1201") l.payment = pay({ kind: "partial", distress_from: "2025-12", partial_pct: 0.62, pay_day: 18 });
  if (s.tenant === "T-1401") l.payment = pay({ kind: "partial", distress_from: "2026-02", partial_pct: 0.75, pay_day: 21, disputes: [{ month: "2026-03", amount_c: 1333300, reason: "Disputes 2026 CAM estimate increase" }] });
  if (s.tenant === "T-1601") l.payment = pay({ kind: "slowing", distress_from: "2026-03", partial_pct: 0.9, pay_day: 25 });
  if (s.tenant === "T-1301") l.payment = pay({ kind: "prompt", pay_day: 28, disputes: [] });
  return l;
}

/** Suites and leases for a story property: story suites first, generated suites and lease chains for the remainder. */
export function storyProperty(p: Property, lb: LeaseBuilder, tf: TenantFactory, r: import("../lib.ts").Rng, v: VariantFlags): void {
  const mine = [...STORY_LEASES, KCY].filter((s) => s.prop === p.code);
  const used = mine.reduce((a, s) => a + s.rsf, 0);
  const suites: Suite[] = mine.map((s, i) => ({ id: `${p.code}-S${String(i + 1).padStart(3, "0")}`, property: p.code, name: s.suite, rsf: s.rsf, floor: s.floor }));
  const rest = makeSuites({ ...p, rsf: p.rsf - used }, r);
  const offset = suites.length;
  const restSuites = rest.suites.map((s, i) => ({ ...s, id: `${p.code}-S${String(offset + i + 1).padStart(3, "0")}`, property: p.code }));
  const specs = new Map([...rest.specs.values()].map((sp, i) => [restSuites[i]!.id, sp] as const));
  p.suites = [...suites, ...restSuites];
  lb.reserve(p.code, mine.length);
  mine.forEach((s, i) => {
    const l = storyLease(lb, p, s, suites[i]!, v);
    setStatus(l);
    lb.leases.push(l);
  });
  chainLeases(p, lb, tf, r, OCC[p.code] ?? 0.93, restSuites, specs);
}

export function tuneDallas(leases: Lease[]): void {
  // Corvane = 33.5% of DAL-TCO in-place base rent on the Nov 2026 roll (STORY.md)
  const at = (l: Lease): number => { let c = 0; for (const s of l.rent_steps) if (mIdx(s.from) <= MN) c = s.monthly_c; return mIdx(l.start) <= MN && MN <= mIdx(l.move_out ?? l.end) ? c : 0; };
  const dal = leases.filter((l) => l.property === "DAL-TCO");
  const corv = at(dal.find((l) => l.id === "L-DAL-TCO-001")!);
  const others = dal.filter((l) => !l.story && at(l) > 0);
  const have = others.reduce((s, l) => s + at(l), 0);
  const k = (Math.round(corv / 0.335) - corv) / have;
  for (const l of dal.filter((x) => !x.story)) for (const s of l.rent_steps) { s.monthly_c = Math.round(s.monthly_c * k); s.annual_psf = Math.round(((s.monthly_c * 12) / 100 / l.rsf) * 100) / 100; }
  void lastDay; void ym;
}

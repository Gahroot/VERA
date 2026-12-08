/** Valuation (appraisals and marks), acquisitions with IC underwriting, and dispositions. */
import { type Rng, addDays, mIdx, roundTo, ym } from "../lib.ts";
import { MN, contractRecovery, contractRent, leaseActive, marketRentPsf, opexAnnual } from "./econ.ts";
import type { Acquisition, Appraisal, Lease, Property } from "./types.ts";

const GROWTH: Record<Property["type"], number> = { Industrial: 0.06, Office: -0.01, Retail: 0.02, "Mixed-use": 0.025, "Life Science/Flex": 0.03 };
const PSF_FALLBACK: Record<Property["type"], number> = { Industrial: 115, Office: 230, Retail: 210, "Mixed-use": 260, "Life Science/Flex": 420 };
const SELLERS = ["Brightwater Realty Trust", "Mesa Holdings Group", "Oakline Property Partners", "Crestmark Capital", "Sterling Bay Investors", "Riverton Asset Partners", "Palisade Equities", "Granary Real Estate Fund", "Lodestone Properties", "Wexford Lane Capital"];

/** Annual in-place NOI (cents) at month m from contract terms. */
export function inPlaceNoi(p: Property, leases: Lease[], m: number): { noi: number; occ: number; rev: number } {
  let rev = 0, occRsf = 0;
  for (const l of leases) if (l.property === p.code && leaseActive(l, m)) { rev += (contractRent(l, m) + contractRecovery(l, m) + l.parking_monthly_c) * 12; occRsf += l.rsf; }
  const y = Math.floor(m / 12);
  let opex = 0;
  for (const a of Object.keys(p.opex.psf)) opex += opexAnnual(p, a, y);
  opex += Math.round(rev * p.opex.mgmt_fee_rate);
  return { noi: rev - opex, occ: occRsf / p.rsf, rev };
}

export interface Valuation { now: Map<string, number>; growth: Map<string, number>; ref: Map<string, number>; valueAt(code: string, iso: string): number }

export function buildValuation(r: Rng, props: Property[], leases: Lease[]): Valuation {
  const now = new Map<string, number>(), growth = new Map<string, number>(), ref = new Map<string, number>();
  for (const p of props) {
    const refM = p.disposition ? mIdx(p.disposition.date) - 1 : MN;
    ref.set(p.code, refM);
    growth.set(p.code, GROWTH[p.type] + r.range(-0.015, 0.015));
    let v = 0;
    if (refM >= ym(2023, 6)) {
      const x = inPlaceNoi(p, leases, refM);
      const kind = p.type === "Industrial" ? "Industrial" : p.type === "Life Science/Flex" ? "Lab" : p.type === "Retail" ? "Retail" : "Office";
      const credit = x.occ < 0.92 ? (0.92 - x.occ) * p.rsf * marketRentPsf(p, kind, refM) * 100 * 0.25 : 0;
      v = (x.noi + credit) / p.cap_rate;
    }
    if (v <= 0) v = p.rsf * PSF_FALLBACK[p.type] * 100 * (1 + r.range(-0.1, 0.1));
    now.set(p.code, roundTo(v, 10000000));
  }
  const valueAt = (code: string, iso: string): number => {
    const years = (ref.get(code)! - mIdx(iso)) / 12;
    return roundTo(now.get(code)! / Math.pow(1 + growth.get(code)!, years), 100000);
  };
  return { now, growth, ref, valueAt };
}

export function buildAcquisitions(r: Rng, props: Property[], val: Valuation, acqDates: Map<string, string>): void {
  for (const p of props) {
    const date = acqDates.get(p.code)!;
    const price = roundTo(val.valueAt(p.code, date) * r.range(0.96, 1.04), 10000000);
    const closing = roundTo(price * r.range(0.012, 0.024), 100);
    const landPct = r.range(0.14, 0.26), intang = p.type === "Industrial" ? r.range(0.04, 0.07) : r.range(0.06, 0.1), site = r.range(0.03, 0.06);
    const total = price + closing;
    const land = roundTo(total * landPct, 100), intangibles = roundTo(total * intang, 100), siteC = roundTo(total * site, 100);
    const capAtAcq = Math.max(0.04, p.cap_rate + r.range(-0.006, 0.002));
    const noi1 = roundTo(price * capAtAcq, 100);
    const g = r.range(0.02, 0.035);
    const valueAdd = r.chance(0.25);
    const memo = addDays(date, -r.int(45, 100));
    const y = Number(date.slice(0, 4));
    const rate = y <= 2021 ? r.range(0.033, 0.042) : y === 2022 ? r.range(0.045, 0.055) : r.range(0.055, 0.065);
    const a: Acquisition = {
      date, price_c: price, closing_costs_c: closing, seller: r.pick(SELLERS), land_c: land, building_c: total - land - intangibles - siteC, site_improvements_c: siteC, intangibles_c: intangibles,
      occupancy_at_close: Math.round(r.range(valueAdd ? 0.7 : 0.88, valueAdd ? 0.85 : 0.98) * 1000) / 1000,
      ic: {
        memo_date: memo, decision_date: addDays(memo, r.int(7, 21)), price_c: price, closing_costs_c: closing, going_in_cap: Math.round(capAtAcq * 10000) / 10000,
        noi_y1_c: noi1, noi_y2_c: roundTo(noi1 * (1 + g + (valueAdd ? 0.06 : 0)), 100), noi_y3_c: roundTo(noi1 * Math.pow(1 + g, 2) * (valueAdd ? 1.14 : 1), 100),
        noi_y4_c: roundTo(noi1 * Math.pow(1 + g, 3) * (valueAdd ? 1.15 : 1), 100), noi_y5_c: roundTo(noi1 * Math.pow(1 + g, 4) * (valueAdd ? 1.16 : 1), 100),
        stabilized_occupancy: Math.round(r.range(0.92, 0.96) * 1000) / 1000, lease_up_months: valueAdd ? r.int(12, 24) : 0,
        capex_budget_c: roundTo(p.rsf * (valueAdd ? r.range(8, 25) : r.range(1, 5)) * 100, 100000), ltv: Math.round(r.range(0.5, 0.65) * 100) / 100,
        rate: Math.round(rate * 10000) / 10000, exit_cap: Math.round((capAtAcq + r.range(0, 0.005)) * 10000) / 10000, hold_years: r.pick([5, 7, 10]),
        irr_target: Math.round((valueAdd ? r.range(0.12, 0.16) : r.range(0.07, 0.1)) * 1000) / 1000,
        market_rent_psf: 0, rent_growth: Math.round(g * 1000) / 1000, expense_growth: 0.03,
      },
    };
    const kind = p.type === "Industrial" ? "Industrial" : p.type === "Life Science/Flex" ? "Lab" : p.type === "Retail" ? "Retail" : "Office";
    a.ic.market_rent_psf = Math.round(marketRentPsf(p, kind, mIdx(date)) * 100) / 100;
    p.acquisition = a;
    if (p.disposition) {
      const d = p.disposition;
      d.price_c = roundTo(val.valueAt(p.code, d.date) * r.range(0.97, 1.03), 10000000);
      d.costs_c = roundTo(d.price_c * r.range(0.012, 0.02), 100);
      d.buyer = r.pick(SELLERS.filter((s) => s !== a.seller));
      d.ic_approval_date = addDays(d.date, -r.int(60, 120));
    }
  }
}

export function buildAppraisals(r: Rng, props: Property[], val: Valuation): Appraisal[] {
  const out: Appraisal[] = [];
  const firms = ["Corbel Valuation Advisors", "Ridgeway Appraisal Group", "Lantern Point Valuation"];
  for (const p of props) {
    const acq = p.acquisition.date;
    const lastY = p.disposition ? Number(p.disposition.date.slice(0, 4)) - 1 : 2026;
    let k = 1;
    out.push({ id: `APR-${p.code}-${k++}`, property: p.code, date: acq, value_c: p.acquisition.price_c, cap_rate: p.acquisition.ic.going_in_cap, appraiser: r.pick(firms), kind: "external" });
    for (let y = Number(acq.slice(0, 4)); y <= lastY; y++) {
      const date = y === 2026 ? "2026-09-30" : `${y}-12-31`;
      if (date <= acq) continue;
      const ext = (y - Number(acq.slice(0, 4))) % 3 === 0 || y === 2026;
      out.push({ id: `APR-${p.code}-${k++}`, property: p.code, date, value_c: val.valueAt(p.code, date), cap_rate: p.cap_rate, appraiser: ext ? r.pick(firms) : "HPRP internal valuation", kind: ext ? "external" : "internal mark" });
    }
  }
  return out;
}

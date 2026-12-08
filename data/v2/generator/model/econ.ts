/** Shared economics: calendar constants, market rents, opex budgets, recovery pools, SOFR path. */
import { mIdx, ym, ymStr } from "../lib.ts";
import { market } from "./properties.ts";
import type { Lease, Property, PropType } from "./types.ts";

export const TODAY = "2026-12-04";
export const GL0 = ym(2023, 12); // first GL month
export const MCLOSED = ym(2026, 10); // closed for every property
export const MN = ym(2026, 11); // latest period (closed for ~85%)
export const AR0 = ym(2025, 12); // first monthly AR aging snapshot (12 months)

export const CAM_ACCTS = ["5200", "5300", "5310", "5320", "5330", "5340", "5350", "5360", "5500"] as const;
export const POOL_ACCTS: Record<"CAM" | "TAX" | "INS", readonly string[]> = { CAM: CAM_ACCTS, TAX: ["5000"], INS: ["5100"] };

/** Market rent $/SF/yr at 2024 for a space kind. */
const BASE_RENT: Record<string, number> = { Industrial: 6.0, Office: 23.5, Retail: 16, RetailAnchor: 9, Lab: 27 };
export function marketRentPsf(p: Property, kind: "Industrial" | "Office" | "Retail" | "RetailAnchor" | "Lab", m: number): number {
  const g = kind === "Industrial" ? 0.04 : kind === "Office" ? 0.015 : 0.025;
  const years = (m - ym(2024, 1)) / 12;
  return BASE_RENT[kind]! * market(p.market).rentIndex * Math.pow(1 + g, years);
}

/** Budgeted annual opex for an account and calendar year (cents), before seeds. */
export function opexAnnual(p: Property, acct: string, year: number): number {
  const psf = p.opex.psf[acct] ?? 0;
  return Math.round(psf * p.rsf * 100 * Math.pow(1 + p.opex.inflation, year - 2024));
}
export function poolAnnual(p: Property, pool: "CAM" | "TAX" | "INS", year: number): number {
  return POOL_ACCTS[pool].reduce((s, a) => s + opexAnnual(p, a, year), 0);
}

/** 1M Term SOFR month-end path (fictional but plausible); rates-up adds 150 bps from 2026-07. */
export function sofrPath(ratesUp: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  const pts: [number, number][] = [
    [ym(2014, 12), 0.0017], [ym(2015, 12), 0.0043], [ym(2016, 12), 0.0077], [ym(2017, 12), 0.0156], [ym(2018, 12), 0.0250],
    [ym(2019, 7), 0.0238], [ym(2019, 12), 0.0176], [ym(2020, 3), 0.0099], [ym(2020, 5), 0.0006], [ym(2021, 12), 0.0005],
    [ym(2022, 3), 0.0045], [ym(2022, 6), 0.0169], [ym(2022, 9), 0.0304], [ym(2022, 12), 0.0436], [ym(2023, 3), 0.0480],
    [ym(2023, 7), 0.0532], [ym(2024, 8), 0.0533], [ym(2024, 9), 0.0485], [ym(2024, 11), 0.0462], [ym(2024, 12), 0.0436],
    [ym(2025, 8), 0.0432], [ym(2025, 9), 0.0422], [ym(2025, 10), 0.0420], [ym(2025, 11), 0.0412], [ym(2025, 12), 0.0405], [ym(2027, 12), 0.0405],
  ];
  for (let k = 0; k < pts.length - 1; k++) {
    const [a, va] = pts[k]!, [b, vb] = pts[k + 1]!;
    for (let m = a; m < b; m++) out[ymStr(m)] = Math.round((va + ((vb - va) * (m - a)) / (b - a)) * 1e6) / 1e6;
  }
  out[ymStr(ym(2027, 12))] = 0.0405;
  if (ratesUp) for (const k of Object.keys(out)) if (mIdx(`${k}-01`) >= ym(2026, 7)) out[k] = Math.round((out[k]! + 0.015) * 1e6) / 1e6;
  return out;
}

// ---- lease helpers (pure functions of the contract)
export const leaseStartM = (l: Lease): number => mIdx(l.start);
export const leaseEndM = (l: Lease): number => mIdx(l.move_out ?? l.end);
export const leaseActive = (l: Lease, m: number): boolean => leaseStartM(l) <= m && m <= leaseEndM(l);
/** Contractual monthly base rent before concessions. */
export function contractRent(l: Lease, m: number): number {
  if (!leaseActive(l, m)) return 0;
  let c = 0;
  for (const s of l.rent_steps) if (mIdx(s.from) <= m) c = s.monthly_c;
  return c;
}
/** Concession (abatement) amount in month m (positive cents). */
export function concessionAmt(l: Lease, m: number): number {
  const base = contractRent(l, m);
  let off = 0;
  for (const c of l.concessions) if (mIdx(c.from) <= m && m <= mIdx(c.to)) off += Math.round(base * c.pct);
  return Math.min(off, base);
}
/** Contractual monthly recovery estimate. */
export function contractRecovery(l: Lease, m: number): number {
  if (!leaseActive(l, m)) return 0;
  const y = Math.floor(m / 12);
  let c = 0;
  for (const e of l.recovery.estimates) if (e.year <= y) c = e.monthly_c;
  return c;
}
export const spaceKind = (t: PropType): string => t;

/**
 * Post-books calibration of IC memo assumptions (books never read ic.noi_*, ic.exit_cap, ic.stabilized_occupancy).
 * Non-seeded memos: realistic, centred on the outcome with a normal spread and a few mild single-test misses.
 * Seeded failed theses: clear misses on NOI, exit cap and capex (and occupancy where possible). Controls: conservative, beaten.
 */
import { ym } from "../lib.ts";
import type { Books } from "../accounting/books.ts";
import { COA } from "../accounting/coa.ts";
import { leaseActive } from "../model/econ.ts";
import type { Model } from "../model/types.ts";

const NOI = COA.filter((a) => a.in_noi).map((a) => a.code);
const END = ym(2026, 10); // closed for every property
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

export interface ICTest { property: string; seeded: string; noi: boolean; occupancy: boolean; exit_cap: boolean; capex: boolean }

export function calibrateIC(m: Model, B: Books): ICTest[] {
  const seedOf = new Map(m.seeds.items.filter((s) => s.params.calibrate && s.property).map((s) => [s.property!, s] as const));
  const out: ICTest[] = [];
  for (const p of m.properties) {
    if (p.status !== "active") continue;
    const yrs = (Date.parse("2026-10-28") - Date.parse(p.acquisition.date)) / (365.25 * 86400000);
    if (yrs < 2) continue;
    const s = seedOf.get(p.code);
    const r = m.rng(`ic-calibrate:${p.code}`);
    let actual = 0;
    for (let k = END - 11; k <= END; k++) actual -= NOI.reduce((a, c) => a + B.ledger.activity(p.code, c, k), 0);
    const occ = m.leases.filter((l) => l.property === p.code && leaseActive(l, ym(2026, 11))).reduce((a, l) => a + l.rsf, 0) / p.rsf;
    const capex = B.ledger.balance(p.code, "1550") + B.ledger.balance(p.code, "1560");
    const lastCap = [...m.appraisals].filter((a) => a.property === p.code).sort((a, b) => (a.date < b.date ? -1 : 1)).pop()?.cap_rate ?? p.cap_rate;
    const ic = p.acquisition.ic;
    const n = Math.min(5, Math.max(1, Math.floor(yrs)));
    const extra = Math.max(0, Math.floor(yrs) - 5);
    const mode = s ? String(s.params.calibrate) : "normal";
    let factor: number, shape: number[], so: number, ec: number, cb: number;
    if (mode === "failed") {
      factor = 1.35; shape = [1, 1.12, 1.24, 1.28, 1.32];
      so = Math.max(0.96, Math.min(0.99, occ + 0.07));
      cb = capex / 1.7;
      ec = 0; // set after going-in
      ic.lease_up_months = 9;
    } else if (mode === "met") {
      factor = 0.88; shape = [1, 1.01, 1.02, 1.025, 1.03];
      so = Math.max(0.2, occ - 0.03); cb = capex * 1.25 + p.rsf * 50; ec = 0;
    } else {
      const g = ic.rent_growth;
      shape = [0, 1, 2, 3, 4].map((k) => Math.pow(1 + g, k));
      const miss = r.next();
      factor = 1 + r.range(-0.07, 0.06) + (miss < 0.06 ? r.range(0.13, 0.22) : 0);
      so = Math.min(0.98, occ + r.range(-0.03, 0.025) + (miss >= 0.06 && miss < 0.11 ? r.range(0.055, 0.09) : 0));
      cb = Math.max(capex, p.rsf * 100) * r.range(0.88, 1.2) / (miss >= 0.11 && miss < 0.16 ? r.range(1.3, 1.5) : 1);
      ec = r4(lastCap + r.range(-0.003, 0.0035) - (miss >= 0.16 && miss < 0.2 ? r.range(0.0055, 0.008) : 0));
    }
    const yN = (actual * factor) / Math.pow(1 + ic.rent_growth, extra);
    const y1 = yN / shape[n - 1]!;
    [ic.noi_y1_c, ic.noi_y2_c, ic.noi_y3_c, ic.noi_y4_c, ic.noi_y5_c] = shape.map((f) => Math.round((y1 * f) / 100) * 100) as [number, number, number, number, number];
    ic.going_in_cap = r4(ic.noi_y1_c / ic.price_c);
    if (mode === "failed") ec = r4(Math.min(ic.going_in_cap - 0.0025, lastCap - 0.009));
    if (mode === "met") ec = r4(Math.max(ic.going_in_cap + 0.005, lastCap + 0.0025));
    ic.exit_cap = ec;
    ic.stabilized_occupancy = Math.round(so * 1000) / 1000;
    ic.capex_budget_c = Math.max(100000, Math.round(cb / 10000) * 10000);
    if (s) { s.params.actual_t12_noi_c = actual; s.params.memo_noi_year_n_c = Math.round(actual * factor); s.params.hold_year_n = n; }
    // same tests as a fair reviewer: NOI < 85% of memo, occupancy > 5 pts short, appraisal cap > memo exit + 50 bps, capex > 125% of budget
    const uw = (ic.noi_y1_c * shape[n - 1]! / shape[0]!) * Math.pow(1 + ic.rent_growth, extra);
    out.push({ property: p.code, seeded: mode, noi: actual < uw * 0.85, occupancy: occ * 100 < ic.stabilized_occupancy * 100 - 5, exit_cap: lastCap * 100 > ic.exit_cap * 100 + 0.5, capex: capex > ic.capex_budget_c * 1.25 });
  }
  return out;
}

export function icSummary(t: ICTest[]): string[] {
  const k = (x: ICTest): number => [x.noi, x.occupancy, x.exit_cap, x.capex].filter(Boolean).length;
  const norm = t.filter((x) => x.seeded === "normal"), fail = t.filter((x) => x.seeded === "failed"), met = t.filter((x) => x.seeded === "met");
  const hist = [0, 1, 2, 3, 4].map((i) => norm.filter((x) => k(x) === i).length);
  return [
    `${fail.every((x) => k(x) >= 3) ? "PASS" : "FAIL"} seeded failed IC theses miss >= 3 of 4 tests (${fail.map((x) => `${x.property}:${k(x)}`).join(" ")})`,
    `${met.every((x) => k(x) === 0) ? "PASS" : "FAIL"} IC controls miss no test (${met.map((x) => `${x.property}:${k(x)}`).join(" ")})`,
    `${hist[3]! + hist[4]! === 0 ? "PASS" : "FAIL"} non-seeded memos by tests missed 0/1/2/3/4: ${hist.join("/")}`,
  ];
}

/** Q37 three-signal emulation on closed books (T3 Aug-Oct 2026 vs 2025; 61+ AR Nov vs Aug; rent expiring within 12 months). */
export function signalSummary(m: Model, B: Books): string[] {
  const noi = (code: string, a: number): number => { let t = 0; for (let k = a - 2; k <= a; k++) t -= NOI.reduce((x, c) => x + B.ledger.activity(code, c, k), 0); return t; };
  const ar61 = (code: string, mm: number): number => (B.aging.get(mm) ?? []).filter((x) => x.property === code).reduce((a, x) => a + Math.max(0, x.aging.b61) + Math.max(0, x.aging.b91), 0);
  const three: string[] = [], two: string[] = [];
  for (const p of m.properties.filter((x) => x.status === "active")) {
    const n1 = noi(p.code, END), n0 = noi(p.code, END - 12);
    const dec = n0 > 0 && n1 < n0 * 0.95;
    const a1 = ar61(p.code, ym(2026, 11)), a0 = ar61(p.code, ym(2026, 8));
    const del = a1 > a0 && a1 >= 2500000;
    const ls = m.leases.filter((l) => l.property === p.code && leaseActive(l, ym(2026, 11)));
    const rent = (l: (typeof ls)[number]): number => { let c = 0; for (const s of l.rent_steps) if (s.from <= "2026-11-30") c = s.monthly_c; return c; };
    const tot = ls.reduce((a, l) => a + rent(l), 0);
    const roll = tot > 0 && ls.filter((l) => l.end >= "2026-12-04" && l.end <= "2027-12-04").reduce((a, l) => a + rent(l), 0) >= tot * 0.1;
    const k = [dec, del, roll].filter(Boolean).length;
    if (k === 3) three.push(p.code); else if (k === 2) two.push(p.code);
  }
  const seeded = m.seeds.items.filter((s) => s.kind === "overlapping risk signals (NOI, delinquency, rollover)").map((s) => s.property!);
  const ctl = m.seeds.items.filter((s) => s.kind === "two of three risk signals (control)").map((s) => s.property!);
  return [`${seeded.length >= 2 && ctl.length >= 1 && seeded.every((c) => three.includes(c)) && ctl.every((c) => two.includes(c)) ? "PASS" : "FAIL"} Q37 signals: three-signal ${three.join(" ") || "none"}; two-signal ${two.length} (seeded ${seeded.join(" ")}; control ${ctl.join(" ")})`];
}

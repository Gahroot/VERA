/** Budgets 2024-2026 (prepared each prior November from contracts known then) and 2026 reforecasts (6+6, 9+3). */
import { csv, dayOf, mIdx, money, ym, ymStr } from "../lib.ts";
import { concessionAmt, contractRecovery, contractRent, leaseActive, marketRentPsf, opexAnnual } from "../model/econ.ts";
import type { Model, Property } from "../model/types.ts";
import type { Books } from "./books.ts";
import { acct } from "./coa.ts";

const SOUTH = new Set(["TX", "AZ", "FL", "GA"]);
function season(p: Property, a: string, m: number): number {
  const mo = (m % 12) + 1;
  if (a === "5200") return SOUTH.has(p.state) ? ([6, 7, 8, 9].includes(mo) ? 1.3 : [12, 1, 2].includes(mo) ? 0.82 : 0.94) : ([12, 1, 2].includes(mo) ? 1.28 : [6, 7, 8].includes(mo) ? 1.08 : 0.86);
  if (a === "5320") return mo >= 4 && mo <= 10 ? 1.29 : 0.6;
  if (a === "5340") return ({ 12: 2.9, 1: 3.6, 2: 3.6, 3: 1.9 } as Record<number, number>)[mo] ?? 0;
  return 1;
}
interface Row { property: string; year: number; version: string; prepared_date: string; month: string; account: string; account_name: string; amount: number }

export function buildBudgets(model: Model, B: Books): Row[] {
  const out: Row[] = [];
  for (const p of model.properties) {
    if (p.status !== "active" && !(p.disposition && p.disposition.date >= "2026-01-01")) continue;
    const r = model.rng(`budget:${p.code}`);
    const kind = p.type === "Industrial" ? "Industrial" : p.type === "Life Science/Flex" ? "Lab" : p.type === "Retail" ? "Retail" : "Office";
    const optimism = r.range(0.0, 0.06); // repeated optimistic lease-up assumption
    for (const y of [2024, 2025, 2026]) {
      const prepared = `${y - 1}-11-${String(r.int(10, 25)).padStart(2, "0")}`;
      if (mIdx(p.acquisition.date) > ym(y, 1) - 2) continue;
      const leases = model.leases.filter((l) => l.property === p.code && l.executed_date <= prepared);
      const budget = new Map<string, number>();
      for (let m = ym(y, 1); m <= ym(y, 12); m++) {
        let occ = 0;
        const add = (a: string, v: number): void => { const k = `${m}|${a}`; budget.set(k, (budget.get(k) ?? 0) + Math.round(v)); };
        for (const l of leases) {
          if (!leaseActive(l, m)) continue;
          occ += l.rsf;
          add("4000", contractRent(l, m)); add("4010", -concessionAmt(l, m));
          const rec = contractRecovery(l, m);
          if (rec) { add("4100", rec * 0.45); add("4110", rec * 0.4); add("4120", rec * 0.15); }
          add("4200", l.parking_monthly_c);
        }
        // speculative lease-up of vacancy: budget assumes (target - current) occupancy leased from mid-year
        const vac = Math.max(0, p.rsf * (0.95 + optimism) - occ);
        if ((m % 12) >= 5) add("4000", (vac * 0.5 * marketRentPsf(p, kind, m) * 100) / 12);
        for (const a of Object.keys(p.opex.psf)) add(a, (opexAnnual(p, a, y) / 12) * season(p, a, m) * (1 - optimism / 2));
        let rev = 0;
        for (const a of ["4000", "4010", "4100", "4110", "4120", "4200"]) rev += budget.get(`${m}|${a}`) ?? 0;
        add("5400", rev * p.opex.mgmt_fee_rate);
        add("5700", rev * 0.005);
      }
      for (const [k, v] of budget) {
        if (!v) continue;
        const [m, a] = k.split("|");
        out.push({ property: p.code, year: y, version: "Original Budget", prepared_date: prepared, month: ymStr(Number(m)), account: a!, account_name: acct(a!).name, amount: a!.startsWith("4") ? v : v });
      }
      if (y === 2026) {
        // reforecasts: actuals through cut-off (natural sign), original budget after
        for (const [ver, cut, date] of [["Reforecast 6+6", ym(2026, 6), "2026-07-22"], ["Reforecast 9+3", ym(2026, 9), "2026-10-21"]] as const) {
          const accts = new Set([...budget.keys()].map((k) => k.split("|")[1]!));
          for (const a of accts) for (let m = ym(2026, 1); m <= ym(2026, 12); m++) {
            let v: number;
            if (m <= cut) { const act = B.ledger.activity(p.code, a, m); v = a.startsWith("4") ? -act : act; }
            else v = Math.round((budget.get(`${m}|${a}`) ?? 0) * (a === "4000" ? 0.985 : 1.01));
            if (v) out.push({ property: p.code, year: 2026, version: ver, prepared_date: date, month: ymStr(m), account: a, account_name: acct(a).name, amount: v });
          }
        }
      }
    }
  }
  void dayOf;
  return out;
}

export function exportBudgets(rows: Row[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const y of [2024, 2025, 2026]) out[`accounting/budgets/budget_${y}.csv`] = csv(["property", "month", "account", "account_name", "amount", "version", "prepared_date"], rows.filter((r) => r.year === y).map((r) => ({ ...r, amount: money(r.amount) })));
  return out;
}

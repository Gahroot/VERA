/** Sponsor fee invoices (asset management, construction management, leasing) billed quarterly to funds/JVs, allocated to properties. */
import { csv, dayOf, lastDay, mIdx, money, ym, ymStr } from "../lib.ts";
import { fundAt } from "../model.ts";
import { GL0, MN, concessionAmt, contractRecovery, contractRent, leaseActive, marketRentPsf } from "../model/econ.ts";
import { seedsOf } from "../seeds/types.ts";
import type { Model } from "../model/types.ts";

export interface FeeAlloc { fee_invoice_id: string; property: string; month: number; kind: "AM" | "CM" | "Leasing"; amount: number; project_id: string; paid_month: number }
export interface FeeInvoice { fee_invoice_id: string; fund: string; quarter: string; fee_type: string; basis_type: string; basis_amount: number; rate: number; computed_fee: number; cap: number | null; billed_amount: number; invoice_date: string; paid_date: string; allocations: FeeAlloc[] }

export function computeFees(model: Model): FeeInvoice[] {
  const out: FeeInvoice[] = [];
  const cmCum = new Map<string, number>();
  const wrongBase = seedsOf(model.seeds, "JV fee wrong base")[0];
  const noCap = new Set(seedsOf(model.seeds, "JV CM fee over per-project cap").map((x) => String(x.params.fund)));
  for (let q = ym(2024, 3); q <= ym(2026, 9); q += 3) {
    const qStr = `${Math.floor(q / 12)}-Q${Math.floor((q % 12) / 3) + 1}`;
    const qEnd = lastDay(q);
    const months = [q - 2, q - 1, q];
    for (const f of model.funds) {
      const props = model.properties.filter((p) => mIdx(p.acquisition.date) <= q - 2 && (!p.disposition || mIdx(p.disposition.date) > q) && fundAt(model, p.code, qEnd) === f.id && q >= GL0);
      if (!props.length) continue;
      const mk = (type: string, basisType: string, rate: number, cap: number | null, items: { property: string; basis: number; project_id?: string }[], kind: FeeAlloc["kind"]): void => {
        const basis = items.reduce((s, x) => s + x.basis, 0);
        if (basis <= 0) return;
        const factor = kind === "AM" ? (basisType === "effective gross revenue" ? 1 : 0.25) : 1;
        const computed = Math.round(basis * rate * factor);
        const billed = cap !== null ? Math.min(computed, cap) : computed;
        const id = `FEE-${f.id}-${qStr}-${type.split(" ")[0]!.toUpperCase()}`;
        const paidM = q + 2;
        let left = billed;
        const allocations = items.map((x, i): FeeAlloc => {
          const a = i === items.length - 1 ? left : Math.round((billed * x.basis) / basis);
          left -= a;
          return { fee_invoice_id: id, property: x.property, month: q, kind, amount: a, project_id: x.project_id ?? "", paid_month: paidM };
        });
        out.push({ fee_invoice_id: id, fund: f.id, quarter: qStr, fee_type: type, basis_type: basisType, basis_amount: basis, rate, computed_fee: computed, cap, billed_amount: billed, invoice_date: dayOf(q + 1, 10), paid_date: paidM <= MN ? dayOf(paidM, 15) : "", allocations });
      };
      // asset management fee
      const fe = f.fees;
      const amItems = props.map((p) => {
        let basis = 0;
        if (fe.am_fee_basis === "gross asset value") basis = [...model.appraisals].filter((a) => a.property === p.code && a.date <= qEnd).pop()?.value_c ?? p.acquisition.price_c;
        else if (fe.am_fee_basis === "effective gross revenue") {
          for (const l of model.leases) if (l.property === p.code) for (const m of months) basis += contractRent(l, m) - concessionAmt(l, m) + contractRecovery(l, m);
          if (wrongBase && wrongBase.params.fund === f.id && qStr >= String(wrongBase.params.from)) {
            // seeded error: billed on gross potential rent (vacant space at market, concessions ignored)
            const kind = p.type === "Industrial" ? "Industrial" : p.type === "Life Science/Flex" ? "Lab" : p.type === "Retail" ? "Retail" : "Office";
            for (const m of months) {
              const occ = model.leases.filter((l) => l.property === p.code && leaseActive(l, m)).reduce((s, l) => s + l.rsf, 0);
              basis += Math.round(((p.rsf - occ) * marketRentPsf(p, kind, m) * 100) / 12);
              for (const l of model.leases) if (l.property === p.code) basis += concessionAmt(l, m);
            }
          }
        } else {
          const capex = model.projects.filter((x) => x.property === p.code).flatMap((x) => x.invoices).filter((i) => i.posted_date <= qEnd).reduce((s, i) => s + i.amount_c, 0);
          const debt = model.loans.filter((l) => l.origination_date <= qEnd && (!l.payoff || l.payoff.date > qEnd)).reduce((s, l) => s + (l.collateral.find((c) => c.property === p.code)?.allocated_c ?? 0) * (l.kind === "construction" ? 0 : 1), 0);
          basis = Math.max(0, p.acquisition.price_c + p.acquisition.closing_costs_c + capex - debt);
        }
        return { property: p.code, basis };
      });
      mk("Asset management fee", fe.am_fee_basis, fe.am_fee_rate, fe.am_fee_cap_annual_c !== null ? Math.round(fe.am_fee_cap_annual_c / 4) : null, amItems, "AM");
      // construction management fee on hard costs
      const cmItems: { property: string; basis: number; project_id: string }[] = [];
      for (const pr of model.projects) {
        if (!props.some((p) => p.code === pr.property)) continue;
        let hard = pr.invoices.filter((i) => months.includes(mIdx(i.posted_date)) && !i.line_code.startsWith("01-")).reduce((s, i) => s + i.amount_c, 0);
        if (fe.cm_fee_cap_per_project_c !== null && !noCap.has(f.id)) {
          const used = cmCum.get(pr.id) ?? 0;
          hard = Math.max(0, Math.min(hard, Math.round((fe.cm_fee_cap_per_project_c - used) / fe.cm_fee_rate)));
          cmCum.set(pr.id, used + Math.round(hard * fe.cm_fee_rate));
        }
        if (hard > 0) cmItems.push({ property: pr.property, basis: hard, project_id: pr.id });
      }
      mk("Construction management fee", "hard costs", fe.cm_fee_rate, null, cmItems, "CM");
      // leasing fee: first-year base rent of leases commencing in the quarter (renewals at half rate)
      const lsItems: { property: string; basis: number }[] = [];
      for (const p of props) {
        let basis = 0;
        for (const l of model.leases) if (l.property === p.code && months.includes(mIdx(l.start))) {
          let y1 = 0;
          for (let k = 0; k < 12; k++) y1 += contractRent(l, mIdx(l.start) + k);
          basis += l.renewal_of ? Math.round(y1 / 2) : y1;
        }
        if (basis) lsItems.push({ property: p.code, basis });
      }
      mk("Leasing fee", "first-year base rent", fe.leasing_fee_rate, null, lsItems, "Leasing");
    }
  }
  return out;
}

export function exportFees(fees: FeeInvoice[]): Record<string, string> {
  const inv = fees.map((f) => ({ fee_invoice_id: f.fee_invoice_id, fund: f.fund, quarter: f.quarter, fee_type: f.fee_type, basis_type: f.basis_type, basis_amount: money(f.basis_amount), rate: f.rate, computed_fee: money(f.computed_fee), cap: f.cap === null ? "" : money(f.cap), billed_amount: money(f.billed_amount), invoice_date: f.invoice_date, paid_date: f.paid_date, billed_by: "Halvorsen Pike Realty Partners, LLC" }));
  const al = fees.flatMap((f) => f.allocations.map((a) => ({ fee_invoice_id: a.fee_invoice_id, fund: f.fund, quarter: f.quarter, property: a.property, fee_type: f.fee_type, job_id: a.project_id, amount: money(a.amount), posted_period: ymStr(a.month) })));
  return { "accounting/fees/fee_invoices.csv": csv(Object.keys(inv[0]!), inv), "accounting/fees/fee_allocations.csv": csv(Object.keys(al[0]!), al) };
}

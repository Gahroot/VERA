/** Capital projects (job cost: budget lines, commitments, invoices, retainage, milestones) and construction-loan draws. */
import { type Rng, addDays, dayOf, firstDay, lastDay, mIdx, roundTo, ym, ymStr } from "../lib.ts";
import { MN } from "./econ.ts";
import type { CapitalProject, Draw, Loan, Property, Vendor } from "./types.ts";

type Kind = CapitalProject["kind"];
const LINES: Record<Kind, [string, string, number][]> = {
  "Tenant improvements": [["01-100", "Design & permits", 0.06], ["02-400", "Demolition", 0.07], ["09-000", "Interior build-out", 0.72], ["26-000", "Electrical", 0.08], ["99-000", "Contingency", 0.07]],
  Roof: [["01-000", "General conditions", 0.06], ["07-500", "Roof membrane replacement", 0.82], ["07-700", "Flashing & drains", 0.06], ["99-000", "Contingency", 0.06]],
  HVAC: [["01-000", "General conditions", 0.05], ["23-000", "HVAC equipment", 0.65], ["23-300", "Controls & BAS", 0.15], ["26-000", "Electrical", 0.08], ["99-000", "Contingency", 0.07]],
  Parking: [["32-100", "Mill & overlay", 0.7], ["32-170", "Striping & signage", 0.12], ["32-300", "Lighting", 0.12], ["99-000", "Contingency", 0.06]],
  "Lobby & amenities": [["01-100", "Design", 0.08], ["09-000", "Finishes", 0.6], ["22-000", "Restrooms & plumbing", 0.18], ["12-000", "Furnishings", 0.08], ["99-000", "Contingency", 0.06]],
  "Building systems": [["14-200", "Elevator modernization", 0.55], ["21-000", "Fire protection", 0.25], ["26-000", "Electrical", 0.14], ["99-000", "Contingency", 0.06]],
  Development: [["01-100", "Soft costs (design, permits, fees)", 0.12], ["03-000", "Sitework & foundations", 0.18], ["05-000", "Structure & shell", 0.4], ["23-000", "MEP", 0.15], ["09-000", "Interiors", 0.07], ["01-900", "Financing & interest reserve", 0.04], ["99-000", "Contingency", 0.04]],
  Redevelopment: [["01-100", "Soft costs", 0.12], ["02-400", "Demolition", 0.08], ["05-000", "Structural upgrades", 0.25], ["23-000", "MEP", 0.25], ["09-000", "Interiors", 0.22], ["99-000", "Contingency", 0.08]],
  "Life-science conversion": [["01-100", "Soft costs & lab design", 0.12], ["23-000", "Lab HVAC & exhaust", 0.32], ["22-000", "Lab plumbing & process piping", 0.12], ["26-000", "Electrical & generator", 0.16], ["09-000", "Lab casework & finishes", 0.2], ["99-000", "Contingency", 0.08]],
};
const PSF: Record<Kind, [number, number]> = { "Tenant improvements": [35, 70], Roof: [6, 11], HVAC: [5, 12], Parking: [2, 4], "Lobby & amenities": [8, 18], "Building systems": [6, 14], Development: [140, 220], Redevelopment: [60, 110], "Life-science conversion": [180, 260] };

/** S-curve share of total spend in month k of n. */
const sCurve = (k: number, n: number): number => {
  const f = (x: number): number => x * x * (3 - 2 * x);
  return f((k + 1) / n) - f(k / n);
};

export function buildProjects(r: Rng, props: Property[], loans: Loan[], vendors: Vendor[]): { projects: CapitalProject[]; draws: Draw[] } {
  const gcs = vendors.filter((v) => v.category === "General Contractor");
  const spec = (cat: string): Vendor[] => vendors.filter((v) => v.category === cat);
  const projects: CapitalProject[] = [];
  const cms = ["CM-01", "CM-02", "CM-03"];
  const mk = (p: Property, kind: Kind, id: string, start: number, months: number, area: number, loanId: string | null, budgetC?: number): CapitalProject => {
    const budget = budgetC ?? roundTo(area * r.range(...PSF[kind]) * 100, 100000);
    const lines = LINES[kind].map(([code, desc, w]) => ({ code, description: desc, original_c: roundTo(budget * w, 100), revised_c: roundTo(budget * w, 100) }));
    const approval = addDays(firstDay(start), -r.int(20, 75));
    const plannedEnd = lastDay(start + months - 1);
    const pr: CapitalProject = {
      id, property: p.code, name: `${kind} - ${p.name}`, kind, approval_date: approval, approved_by: ["EX-02", "EX-04", p.am_id], approved_budget_c: lines.reduce((s, l) => s + l.original_c, 0),
      lines, commitments: [], invoices: [], milestones: [], start: firstDay(start), planned_completion: plannedEnd, forecast_completion: plannedEnd, actual_completion: null,
      status: "In Progress", pct_complete: 0, loan_id: loanId, manager_id: r.pick(cms),
    };
    projects.push(pr);
    return pr;
  };

  // construction-loan projects
  for (const l of loans.filter((x) => x.kind === "construction")) {
    const p = props.find((x) => x.code === l.collateral[0]!.property)!;
    const kind: Kind = p.type === "Life Science/Flex" ? "Life-science conversion" : p.type === "Industrial" ? "Development" : "Redevelopment";
    const start = mIdx(l.origination_date) + 1;
    const months = mIdx(l.maturity_original) - start - 6;
    const pr = mk(p, kind, l.construction!.project_id, start, months, Math.round(p.rsf * (kind === "Development" ? 0.45 : 0.5)), l.id, roundTo(l.commitment_c / 0.62, 100000));
    pr.name = `${kind}: ${p.name} ${kind === "Development" ? "Phase II building" : kind === "Redevelopment" ? "repositioning" : "lab conversion"}`;
  }

  // ordinary projects on ~30% of active assets plus some recent history
  for (const p of props.filter((x) => x.status === "active")) {
    if (projects.some((x) => x.property === p.code)) continue;
    const n = r.chance(0.32) ? (r.chance(0.2) ? 2 : 1) : 0;
    for (let i = 0; i < n; i++) {
      const kinds: Kind[] = p.type === "Industrial" ? ["Roof", "Parking", "Tenant improvements", "HVAC"] : p.type === "Retail" ? ["Parking", "Roof", "Tenant improvements", "Lobby & amenities"] : ["Tenant improvements", "HVAC", "Lobby & amenities", "Building systems"];
      const kind = r.pick(kinds);
      const start = ym(2024, 1) + r.int(0, 32);
      const months = kind === "Tenant improvements" ? r.int(4, 9) : r.int(3, 12);
      const area = kind === "Tenant improvements" ? Math.min(p.rsf, roundTo(p.rsf * r.range(0.08, 0.3), 100)) : p.rsf;
      mk(p, kind, `CP-${p.code}-${String(i + 1).padStart(2, "0")}`, start, months, area, null);
    }
  }

  // commitments, invoices, milestones (generic execution: mild overruns and delays)
  let inv = 1, com = 1;
  for (const pr of projects) {
    const start = mIdx(pr.start);
    const planned = mIdx(pr.planned_completion);
    const dur = planned - start + 1;
    const overrun = r.chance(0.2) ? r.range(0.03, 0.09) : r.range(-0.04, 0.02);
    const delay = r.chance(0.25) ? r.int(1, 3) : 0;
    const finalM = planned + delay;
    const n = finalM - start + 1;
    const gc = r.pick(gcs);
    for (const ln of pr.lines) {
      if (ln.code === "99-000") continue;
      const v = ln.code.startsWith("01-1") ? r.pick(spec("Architect")) : ln.code.startsWith("07") ? r.pick(spec("Roofing")) : ln.code.startsWith("23") ? r.pick(spec("HVAC")) : ln.code.startsWith("32") ? r.pick(spec("Paving")) : gc;
      pr.commitments.push({ id: `PO-${String(com++).padStart(5, "0")}`, project_id: pr.id, vendor_id: v.id, line_code: ln.code, date: addDays(pr.start, -r.int(3, 20)), amount_c: roundTo(ln.revised_c * r.range(0.93, 1.0), 100) });
    }
    const totalCost = roundTo(pr.approved_budget_c * (1 + overrun) * 0.97, 100);
    const lastM = Math.min(finalM, MN);
    for (let m = start; m <= lastM; m++) {
      const share = sCurve(m - start, n);
      for (const c of pr.commitments) {
        const w = c.amount_c / pr.commitments.reduce((s, x) => s + x.amount_c, 0);
        const amt = roundTo(totalCost * share * w * r.range(0.85, 1.15), 1);
        if (amt < 50000) continue;
        const invDate = dayOf(m, r.int(18, 28));
        const ret = c.vendor_id === gc.id ? Math.round(amt * 0.1) : 0;
        const posted = addDays(invDate, r.int(1, 9));
        pr.invoices.push({ id: `JI-${String(inv++).padStart(6, "0")}`, project_id: pr.id, vendor_id: c.vendor_id, commitment_id: c.id, line_code: c.line_code, invoice_date: invDate, posted_date: posted, amount_c: amt, retainage_c: ret, paid_date: addDays(posted, r.int(20, 40)) });
      }
    }
    const spent = pr.invoices.reduce((s, x) => s + x.amount_c, 0);
    if (overrun > 0.03) {
      // budget revision approved mid-project for the overrun (contingency drawn first)
      const cont = pr.lines.find((l) => l.code === "99-000");
      if (cont) cont.revised_c = Math.round(cont.original_c * 0.3);
    }
    const done = finalM <= MN;
    pr.forecast_completion = lastDay(finalM);
    pr.actual_completion = done ? dayOf(finalM, r.int(10, 28)) : null;
    pr.status = done ? "Complete" : start > MN ? "Planning" : "In Progress";
    pr.pct_complete = done ? 1 : Math.round(Math.min(0.98, spent / Math.max(1, totalCost)) * 100) / 100;
    const ms = ["Design complete", "Permits issued", "Construction start", "Substantial completion", "Final completion"];
    pr.milestones = ms.map((name, i) => {
      const plannedM = start + Math.round(((dur - 1) * i) / (ms.length - 1));
      const fc = plannedM + Math.round((delay * i) / (ms.length - 1));
      return { name, planned: lastDay(plannedM), forecast: lastDay(fc), actual: fc <= MN ? dayOf(fc, r.int(5, 27)) : null };
    });
  }

  // construction draws: monthly, against eligible costs net of retainage
  const draws: Draw[] = [];
  for (const l of loans.filter((x) => x.kind === "construction")) {
    const pr = projects.find((x) => x.id === l.construction!.project_id)!;
    const ltc = l.commitment_c / pr.approved_budget_c;
    let cumEligible = 0, cumFunded = 0, seq = 1;
    const byM = new Map<number, number>();
    for (const i of pr.invoices) byM.set(mIdx(i.invoice_date), (byM.get(mIdx(i.invoice_date)) ?? 0) + i.amount_c - i.retainage_c);
    for (const m of [...byM.keys()].sort((a, b) => a - b)) {
      cumEligible += byM.get(m)!;
      const req = Math.min(l.commitment_c - cumFunded, roundTo(byM.get(m)! * ltc, 100));
      if (req <= 0) continue;
      const fm = m + 1;
      const funded = fm <= MN;
      draws.push({ id: `DR-${l.id}-${String(seq).padStart(2, "0")}`, loan_id: l.id, project_id: pr.id, seq: seq++, requested_date: dayOf(fm, 5), requested_c: req, approved_c: funded ? req : 0, funded_date: funded ? dayOf(fm, 15) : null, funded_c: funded ? req : 0, eligible_costs_to_date_c: cumEligible, status: funded ? "funded" : "pending" });
      cumFunded += funded ? req : 0;
    }
  }
  void ymStr;
  return { projects, draws };
}

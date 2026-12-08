/** Compliance certificates, PM/CM agreements, CAM reconciliation statements, payment-plan letters, IC minutes. */
import { addDays, lastDay, mIdx, ym } from "../lib.ts";
import { concessionAmt, contractRecovery, contractRent, leaseActive } from "../model.ts";
import type { Covenant, Lease, Loan, Model, Property } from "../model.ts";
import { opexAnnual, poolAnnual } from "../model/econ.ts";
import { BANNER, DocWriter, pct, safe, uploadAfter, usd, xr } from "./util.ts";

/** Quarter-end test dates certified in the documents library (2026-Q4 is not yet due). */
const TEST_DATES = ["2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"];
const WINDOW: Record<Covenant["definition"]["noi_basis"], number> = { "T12 actual": 12, "T6 annualized": 6, "T3 annualized": 3, "in-place annualized": 1 };
const WLABEL = (n: number) => (n === 12 ? "T12" : n === 1 ? "in-place (current month x 12)" : `T${n} annualized`);

/** Borrower-side monthly property NOI estimate from contract terms and the budgeted opex profile (cents). */
function noiMonth(m: Model, p: Property, leases: Lease[], i: number): number {
  let rev = 0;
  for (const l of leases) if (leaseActive(l, i)) rev += contractRent(l, i) - concessionAmt(l, i) + contractRecovery(l, i);
  const y = Math.floor(i / 12);
  const opex = Object.keys(p.opex.psf).reduce((s, a) => s + opexAnnual(p, a, y), 0) / 12;
  void m;
  return Math.round(rev * (1 - p.opex.mgmt_fee_rate) - opex);
}

/** Monthly property NOI (cents) as booked; supplied by generate.ts from the GL, else estimated from contract terms. */
export type NoiFn = (property: string, monthIndex: number) => number;

export function writeOps(w: DocWriter, noiFn?: NoiFn): void {
  const m = w.m;
  const props = new Map(m.properties.map((p) => [p.code, p]));
  const byProp = new Map<string, Lease[]>();
  for (const l of m.leases) (byProp.get(l.property) ?? byProp.set(l.property, []).get(l.property)!).push(l);
  const ents = new Map(m.entities.map((e) => [e.id, e]));
  const en = (id: string) => ents.get(id)?.name ?? id;
  const cfo = m.people.find((p) => p.role === "CFO")!;
  const tenants = new Map(m.tenants.map((t) => [t.id, t]));

  // ---- compliance certificates
  const ccRng = m.rng("docs:cc-window");
  const eligible = m.loans.filter((l) => l.status === "active" && l.collateral.length && l.covenants.some((c) => c.metric !== "LTV" && c.definition.noi_basis === "T12 actual"));
  /** Seed: borrower reports the latest certificate on a T3-annualized window although the agreement defines T12. */
  const wrongWindow = new Set(ccRng.shuffle(eligible.filter((l) => !l.story).map((l) => l.id)).slice(0, 3));
  const latestAppraisal = (code: string, date: string) => m.appraisals.filter((a) => a.property === code && a.date <= date).at(-1);
  for (const l of m.loans.filter((x) => x.covenants.length && x.collateral.length && (x.status === "active" || x.status === "matured - unresolved"))) {
    const lender = m.lenders.find((x) => x.id === l.lender_id)!.name;
    for (const td of TEST_DATES) {
      const end = mIdx(td);
      if (mIdx(l.origination_date) > end - 3) continue;
      const delivered = addDays(td, m.rng(`docs:cc:${l.id}:${td}`).int(30, 44));
      if (delivered > m.today) continue;
      const q = `${td.slice(0, 4)}-Q${Math.ceil(Number(td.slice(5, 7)) / 3)}`;
      const id = `DOC-CC-${l.id}-${q}`;
      const sched = new Map(l.schedule.map((s) => [s.month, s]));
      const bal = sched.get(td.slice(0, 7))?.close_c ?? l.original_c;
      const rows: string[] = []; const results: string[] = [];
      const lines: string[] = [];
      let periodLine = "";
      for (const c of l.covenants) {
        const agreed = WINDOW[c.definition.noi_basis];
        const swapped = wrongWindow.has(l.id) && td === "2026-09-30" && agreed === 12;
        const n = swapped ? 3 : agreed;
        let noi = 0;
        for (let i = end - n + 1; i <= end; i++) for (const cp of l.collateral) noi += noiFn ? noiFn(cp.property, i) : noiMonth(m, props.get(cp.property)!, byProp.get(cp.property) ?? [], i);
        noi = Math.round((noi * 12) / n);
        if (c.definition.reserves_deducted_psf) noi -= Math.round(l.collateral.reduce((s, cp) => s + props.get(cp.property)!.rsf, 0) * c.definition.reserves_deducted_psf * 100);
        const startM = end - n + 1;
        if (!periodLine) periodLine = n === 12 ? `The T12 period is ${lastDay(startM).slice(0, 8)}01 through ${td}.` : `The ${WLABEL(n)} period is ${lastDay(startM).slice(0, 8)}01 through ${td}${n > 1 ? `, annualized by multiplying by ${12 / n}` : ""}.`;
        if (swapped) w.fact(id, "compliance certificate NOI window differs from agreement", `${l.id} ${q}: certificate uses ${WLABEL(n)} NOI; agreement covenant ${c.id} defines ${c.definition.noi_basis}`);
        let value: number;
        if (c.metric === "DSCR") {
          let ds = 0;
          for (let i = end - 11; i <= end; i++) {
            const s = l.schedule.find((x) => mIdx(`${x.month}-01`) === i);
            if (!s) continue;
            if (c.definition.debt_service_basis === "constant 30-yr amortizing") { const r = (c.definition.constant_rate ?? 0.07) / 12; ds += Math.round((s.open_c * r) / (1 - Math.pow(1 + r, -360))); }
            else if (c.definition.debt_service_basis === "interest only") ds += s.interest_c;
            else ds += s.interest_c + s.principal_c;
          }
          value = ds ? noi / ds : 0;
          rows.push(`| ${WLABEL(n)} Net Operating Income (as reported) | ${usd(noi)} |`, `| T12 Debt Service (${c.definition.debt_service_basis}) | ${usd(ds)} |`, `| **DSCR (as reported)** | **${xr(value)}** |`, `| Required minimum | ${xr(c.threshold)} |`);
        } else if (c.metric === "Debt Yield") {
          value = noi / bal;
          rows.push(`| ${WLABEL(n)} Net Operating Income (as reported) | ${usd(noi)} |`, `| Outstanding principal at ${td} | ${usd(bal)} |`, `| **Debt Yield (as reported)** | **${pct(value)}** |`, `| Required minimum | ${pct(c.threshold)} |`);
        } else {
          const val = l.collateral.reduce((s, cp) => s + (latestAppraisal(cp.property, td)?.value_c ?? 0), 0);
          value = val ? bal / val : 0;
          rows.push(`| Outstanding principal | ${usd(bal)} |`, `| Appraised value (latest) | ${usd(val)} |`, `| **LTV (as reported)** | **${pct(value)}** |`, `| Maximum | ${pct(c.threshold)} |`);
        }
        const ok = c.direction === ">=" ? value >= c.threshold : value <= c.threshold;
        results.push(`${c.metric}: ${ok ? "In compliance" : "NOT in compliance"}`);
        if (!ok) w.fact(id, "compliance certificate reports covenant breach", `${l.id} ${q} ${c.metric} ${c.metric === "DSCR" ? xr(value) : pct(value)} vs ${c.direction} ${c.metric === "DSCR" ? xr(c.threshold) : pct(c.threshold)}${noiFn ? "" : " (estimate from contract rent and budget opex)"}`);
      }
      lines.push("# QUARTERLY COMPLIANCE CERTIFICATE", "", BANNER, "",
        `**Loan No. ${l.id}** | Lender: ${lender} | Test Date: **${td}** | Delivered: ${delivered}`, "",
        `§1 Certification. The undersigned, the Chief Financial Officer, delivers this certificate under the Loan Agreement for Loan ${l.id} on behalf of ${en(l.borrower_entity_id)} and certifies, in that capacity and not individually, as follows.`, "",
        `§2 Calculation Period. ${periodLine} NOI is determined on an accrual basis as reported by Borrower.`, "",
        "§3 DSCR Calculation (as reported).", "", "| Line | Amount |", "|---|---:|", ...rows, `| Compliance | ${results.join("; ")} |`, "",
        `§3.1 The figures above are **as reported by Borrower on ${delivered}** for the Test Date of ${td}. They have not been audited or recalculated by Lender.`, "",
        `§4 No Default. To the knowledge of the undersigned, no Event of Default exists as of the date of this certificate.`, "",
        "## Signature", "", `By: /s/ ${cfo.name}, Chief Financial Officer, ${delivered}`);
      const codes = l.collateral.map((c) => c.property);
      w.write(`Debt/${l.id}/Compliance/${l.id} Compliance Certificate ${q}.md`, { id, title: `${l.id} Compliance Certificate ${q}`, doc_type: "compliance_certificate", executed: true, signed_date: delivered, effective_date: td, uploaded_at: uploadAfter(m, id, delivered, 0, 3), related: [...codes, l.id], property_codes: codes, loan_id: l.id }, lines.join("\n"));
    }
  }

  // ---- property management agreements (one per active property) and construction management agreements (one per project)
  const firms = new Map(m.firms.map((f) => [f.id, f]));
  const ppl = new Map(m.people.map((p) => [p.id, p]));
  for (const p of m.properties.filter((x) => x.status === "active")) {
    const f = firms.get(p.pm_firm_id)!; const id = `DOC-PMA-${p.code}`;
    w.write(`Properties/${p.code}/Management/${p.code} Property Management Agreement.md`, { id, title: `Property Management Agreement - ${p.name} (${f.name})`, doc_type: "property_management_agreement", executed: true, signed_date: p.acquisition.date, effective_date: p.acquisition.date, uploaded_at: uploadAfter(m, id, p.acquisition.date, 1, 20), parties: [`${en(p.owner_entity_id)} (Owner)`, `${f.name} (Manager)`], related: [p.code, p.pm_firm_id, p.pm_id], property_codes: [p.code] }, [
      "# PROPERTY MANAGEMENT AGREEMENT", "", BANNER, "",
      `§1 Appointment. ${en(p.owner_entity_id)} ("Owner") appoints ${f.name} ("Manager") as exclusive manager of ${p.name} (${p.code}) from ${p.acquisition.date}. Property manager: ${ppl.get(p.pm_id)?.name ?? p.pm_id}.`, "",
      `§2 Management Fee. **${pct(p.opex.mgmt_fee_rate, 2)} of cash revenue** collected, payable monthly; recoverable from tenants only as permitted by their leases.`, "",
      `§3 Reporting. Within fifteen (15) days after month end: operating statement, rent roll, aged receivables and an incident log.`, "",
      `§4 Vendors. Manager shall competitively bid service contracts above $25,000 per year and shall not engage affiliates without Owner's consent.`, "",
      `§5 Term. One year, renewing annually; terminable by Owner on thirty (30) days' notice.`].join("\n"));
  }
  const fundOf = new Map(m.properties.map((p) => [p.code, m.funds.find((f) => f.id === p.fund_id)!]));
  for (const c of m.projects) {
    const f = fundOf.get(c.property)!; const id = `DOC-CMA-${c.id}`;
    w.write(`Properties/${c.property}/Capital/${c.id} Construction Management Agreement.md`, { id, title: `Construction Management Agreement - ${c.name}`, doc_type: "construction_management_agreement", executed: true, signed_date: c.approval_date, effective_date: c.start, uploaded_at: uploadAfter(m, id, c.approval_date, 2, 15), related: [c.property, c.id, f.id], property_codes: [c.property] }, [
      "# CONSTRUCTION MANAGEMENT AGREEMENT", "", BANNER, "",
      `§1 Services. Halvorsen Pike Realty Partners, LLC ("CM") manages ${c.name} (${c.id}) for ${en(props.get(c.property)!.owner_entity_id)}; construction manager ${ppl.get(c.manager_id)?.name ?? c.manager_id}.`, "",
      `§2 Fee. ${pct(f.fees.cm_fee_rate)} of hard costs${f.fees.cm_fee_cap_per_project_c ? `, **not to exceed ${usd(f.fees.cm_fee_cap_per_project_c)} for the project**` : ""}, as provided in the ${f.fees.agreement_doc_hint}.`, "",
      `§3 Budget. Approved budget ${usd(c.approved_budget_c)}; changes above 5% of any line require Owner approval.`, "",
      `§4 Schedule. Planned completion ${c.planned_completion}.`].join("\n"));
  }

  // ---- CAM / recovery reconciliation statements for 2025 (capped leases + a sample)
  const camRng = m.rng("docs:cam-sample");
  const Y = 2025;
  for (const l of m.leases.filter((x) => x.recovery.method !== "none" && x.recovery.method !== "fixed CAM" && leaseActive(x, ym(Y, 12)) && (x.recovery.cam_cap || x.story || camRng.chance(0.06)))) {
    const p = props.get(l.property)!; const t = tenants.get(l.tenant_id)!; const r = l.recovery;
    const months = [...Array(12).keys()].filter((k) => leaseActive(l, ym(Y, k + 1)));
    const frac = months.length / 12;
    const rowsOut: string[] = []; let total = 0;
    for (const pool of r.pools) {
      let cost = poolAnnual(p, pool, Y);
      let note = "";
      if (pool === "CAM" && r.cam_cap) {
        const capAmt = Math.round(poolAnnual(p, "CAM", r.cam_cap.base_year) * Math.pow(1 + r.cam_cap.pct, Y - r.cam_cap.base_year));
        if (cost > capAmt) { note = ` (capped at ${usd(capAmt)})`; cost = capAmt; }
      }
      let share = Math.round(cost * r.pro_rata_share * frac);
      if (r.base_year) share -= Math.round(poolAnnual(p, pool, r.base_year) * r.pro_rata_share * frac);
      if (pool === "CAM" && r.admin_fee_pct) share = Math.round(share * (1 + r.admin_fee_pct));
      share = Math.max(0, share);
      total += share;
      rowsOut.push(`| ${pool} | ${usd(poolAnnual(p, pool, Y))}${note} | ${usd(share)} |`);
    }
    if (r.expense_stop_psf) total = Math.max(0, total - Math.round(r.expense_stop_psf * l.rsf * 100 * frac));
    const billed = months.reduce((s, k) => s + contractRecovery(l, ym(Y, k + 1)), 0);
    const date = addDays("2026-03-15", m.rng(`docs:cam:${l.id}`).int(0, 75));
    const id = `DOC-CAM-${l.id}-${Y}`;
    w.write(`${`Properties/${p.code}/Leases`}/Recoveries/${l.id} ${safe(t.legal_name)} - ${Y} Recovery Reconciliation.md`, { id, title: `${Y} Operating Expense Reconciliation - ${l.id} ${t.legal_name}`, doc_type: "cam_reconciliation", executed: true, signed_date: date, effective_date: `${Y}-12-31`, uploaded_at: uploadAfter(m, id, date, 0, 4), related: [p.code, t.id, l.id], property_codes: [p.code], tenant_id: t.id }, [
      `# ${Y} OPERATING EXPENSE RECONCILIATION STATEMENT`, "", BANNER, "",
      `Lease **${l.id}** | ${t.legal_name} | ${p.name} | Statement date ${date}`, "",
      `§1 Basis. Method ${r.method}; Tenant's share ${pct(r.pro_rata_share, 4)} of ${r.share_denominator_rsf.toLocaleString("en-US")} RSF${r.base_year ? `; base year ${r.base_year}` : ""}${r.cam_cap ? `; CAM cap ${pct(r.cam_cap.pct, 1)} ${r.cam_cap.kind} over ${r.cam_cap.base_year}` : ""}; ${months.length} months of occupancy in ${Y}. Pool costs are the Landlord's budgeted pool costs as presented to Tenant.`, "",
      "§2 Pools.", "", "| Pool | Property pool cost | Tenant share |", "|---|---:|---:|", ...rowsOut, "",
      `§3 Reconciliation. Tenant's share ${usd(total)}; estimates billed ${usd(billed)}; **${total >= billed ? `balance due from Tenant ${usd(total - billed)}` : `credit to Tenant ${usd(billed - total)}`}**.`].join("\n"));
  }

  // ---- payment plan letters (rendered from lease payment profiles)
  for (const l of m.leases.filter((x) => x.payment.plan)) {
    const pl = l.payment.plan!; const p = props.get(l.property)!; const t = tenants.get(l.tenant_id)!;
    const id = `DOC-PPL-${l.id}`;
    if (!pl.signed) w.fact(id, "payment plan letter unsigned", `${l.id} plan proposed ${pl.agreed} (${usd(pl.monthly_c)} x ${pl.months}) not countersigned`);
    w.write(`${`Properties/${p.code}/Leases`}/Correspondence/${pl.agreed} ${l.id} ${safe(t.legal_name)} - Payment Plan Letter.md`, { id, title: `Payment Plan Letter - ${l.id} ${t.legal_name}`, doc_type: "payment_plan_letter", executed: pl.signed, signed_date: pl.signed ? pl.agreed : null, effective_date: pl.agreed, uploaded_at: uploadAfter(m, id, pl.agreed, 0, 5), related: [p.code, t.id, l.id], property_codes: [p.code], tenant_id: t.id }, [
      "# PAYMENT PLAN LETTER AGREEMENT", "", BANNER, "",
      `§1 Arrears. ${t.legal_name} acknowledges past-due rent under Lease ${l.id} at ${p.name}.`, "",
      `§2 Plan. Beginning ${pl.agreed.slice(0, 7)}, Tenant pays **${usd(pl.monthly_c)} per month for ${pl.months} months** in addition to current rent.`, "",
      `§3 Default. Any missed installment ends the plan and all arrears become immediately due.`, "",
      "## Signatures", "", pl.signed ? `Landlord and Tenant: /s/ authorized signatories, ${pl.agreed}` : "Landlord: /s/ (signed)  \nTenant: ____________________ (not countersigned)"].join("\n"));
  }

  // ---- IC minutes: one per month with decisions
  const decisions: { date: string; text: string; related: string[] }[] = [];
  for (const p of m.properties) {
    decisions.push({ date: p.acquisition.ic.decision_date, text: `Approved acquisition of ${p.name} (${p.code}) for ${usd(p.acquisition.ic.price_c)} (memo ${p.acquisition.ic.memo_date}, target IRR ${pct(p.acquisition.ic.irr_target, 1)}).`, related: [p.code] });
    if (p.disposition) decisions.push({ date: p.disposition.ic_approval_date, text: `Approved sale of ${p.name} (${p.code}) to ${p.disposition.buyer} for ${usd(p.disposition.price_c)}.`, related: [p.code] });
  }
  for (const c of m.projects) decisions.push({ date: c.approval_date, text: `Approved capital project ${c.id} (${c.name}) with budget ${usd(c.approved_budget_c)}.`, related: [c.property, c.id] });
  const byMonth = new Map<string, typeof decisions>();
  for (const d of decisions) (byMonth.get(d.date.slice(0, 7)) ?? byMonth.set(d.date.slice(0, 7), []).get(d.date.slice(0, 7))!).push(d);
  const members = m.people.filter((p) => p.executive && p.role !== "Controller").map((p) => p.name);
  for (const [mo, ds] of [...byMonth].sort()) {
    ds.sort((a, b) => a.date.localeCompare(b.date));
    const date = ds.at(-1)!.date; const id = `DOC-ICMIN-${mo}`;
    w.write(`Asset Management/Investment Committee/Minutes/${mo} IC Minutes.md`, { id, title: `Investment Committee Minutes - ${mo}`, doc_type: "ic_minutes", executed: true, signed_date: date, effective_date: date, uploaded_at: uploadAfter(m, id, date, 1, 10), related: [...new Set(ds.flatMap((d) => d.related))], property_codes: [...new Set(ds.flatMap((d) => d.related.filter((r) => props.has(r))))] }, [
      `# INVESTMENT COMMITTEE MINUTES: ${mo}`, "", BANNER, "", `Present: ${members.join(", ")}. Quorum present.`, "",
      ...ds.map((d, i) => `§${i + 1} Decision of ${d.date}. ${d.text}`), "", `Minutes approved by the Committee secretary, ${date}.`].join("\n"));
  }
  void cfo; void ({} as Loan);
}

/** Fund/JV/LLC agreements, ownership transfer amendments, IC memos, capital approval memos, appraisals. */
import { addDays, daysBetween } from "../lib.ts";
import type { Fund } from "../model.ts";
import { BANNER, DocWriter, pct, uploadAfter, usd, xr } from "./util.ts";

export function writeCorporate(w: DocWriter): void {
  const m = w.m;
  const ents = new Map(m.entities.map((e) => [e.id, e]));
  const en = (id: string) => ents.get(id)?.name ?? id;
  const ppl = new Map(m.people.map((p) => [p.id, p]));
  const cfo = m.people.find((p) => p.role === "CFO")!;
  const fundOfEntity = new Map(m.funds.map((f) => [f.entity_id, f]));

  for (const f of m.funds) writeFundAgreement(w, f, en, cfo.name);

  const seen = new Set<string>();
  for (const o of m.ownership.filter((x) => x.basis === "transfer amendment" || x.basis === "JV interest assignment")) {
    const key = `${o.child_id}|${o.from}|${o.basis}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const group = m.ownership.filter((x) => `${x.child_id}|${x.from}|${x.basis}` === key);
    const id = `DOC-OWN-${o.id}`;
    const lag = daysBetween(o.from, o.recorded_at);
    const prop = m.properties.find((p) => p.owner_entity_id === o.child_id);
    const prior = m.ownership.find((x) => x.child_id === o.child_id && x.parent_id !== o.parent_id && x.to === o.from) ?? m.ownership.find((x) => x.child_id === o.child_id && x.parent_id === o.parent_id && x.to && x.to < o.from);
    const restricted = o.basis === "JV interest assignment";
    if (lag > 10) w.fact(id, `${o.basis} recorded after effective date`, `${group.map((g) => g.id).join("+")}: ${en(o.child_id)} -> ${group.map((g) => `${en(g.parent_id)} ${pct(g.pct, 0)}`).join(", ")} effective ${o.from}, recorded/uploaded ${o.recorded_at} (${lag} days)`);
    const title = o.basis === "JV interest assignment" ? `Assignment of JV Interest - ${en(o.child_id)}` : `Transfer Amendment to LLC Agreement - ${en(o.child_id)}`;
    w.write(`Corporate/Ownership/${o.id} ${title.replace(/[,.]/g, "")}.md`, {
      id, title, doc_type: o.basis === "JV interest assignment" ? "jv_interest_assignment" : "transfer_amendment", executed: true, signed_date: addDays(o.from, -m.rng(`docs:own:${o.id}`).int(1, 12)), effective_date: o.from, uploaded_at: o.recorded_at,
      parties: [`${en(o.parent_id)} (Transferee)`, ...(prior ? [`${en(prior.parent_id)} (Transferor)`] : [])], related: [o.child_id, ...group.flatMap((g) => [g.parent_id, g.id]), ...(prop ? [prop.code] : []), ...(fundOfEntity.get(o.parent_id) ? [fundOfEntity.get(o.parent_id)!.id] : [])], property_codes: prop ? [prop.code] : [], restricted,
    }, [`# ${title.toUpperCase()}`, "", BANNER, "",
      ...group.map((g, i) => `§1.${i + 1} Interest. Effective **${g.from}**, ${en(g.parent_id)} holds **${pct(g.pct, 0)}** of the membership interests in ${en(g.child_id)}${prior && g.basis === "transfer amendment" ? `, transferred from ${en(prior.parent_id)}` : ""}.`), "",
      `§2 Admission. The transferee is admitted as a member with all rights of its predecessor as of the effective date.`, "",
      `§3 Ratification. The LLC agreement otherwise remains in full force and effect.`, "", "## Signatures", "", `/s/ ${cfo.name}, authorized signatory`].join("\n"));
  }

  for (const p of m.properties) {
    const ic = p.acquisition.ic; const id = `DOC-ICM-${p.code}`;
    w.write(`Asset Management/Investment Committee/${ic.memo_date} IC Memo - ${p.code} Acquisition.md`, {
      id, title: `IC Memo - Acquisition of ${p.name} (${p.code})`, doc_type: "ic_memo", executed: true, signed_date: ic.decision_date, effective_date: ic.decision_date, uploaded_at: uploadAfter(m, id, ic.memo_date, 0, 3),
      related: [p.code, p.fund_id], property_codes: [p.code],
    }, [`# INVESTMENT COMMITTEE MEMORANDUM: ${p.name.toUpperCase()}`, "", BANNER, "",
      `Memo date **${ic.memo_date}** | IC decision **${ic.decision_date}**: approved | Vehicle: ${p.fund_id} | ${p.type}, ${p.rsf.toLocaleString("en-US")} RSF, ${p.city}, ${p.state}`, "",
      `§1 Recommendation. Acquire ${p.name} from ${p.acquisition.seller} for ${usd(ic.price_c)} plus closing costs of ${usd(ic.closing_costs_c)}.`, "",
      `§2 Underwriting Assumptions.`, "",
      "| Assumption | Value |", "|---|---|",
      `| Purchase price | ${usd(ic.price_c)} |`, `| Going-in cap rate | ${pct(ic.going_in_cap)} |`,
      ...([1, 2, 3, 4, 5] as const).map((y) => `| Year-${y} NOI | ${usd(ic[`noi_y${y}_c`])} |`),
      `| Stabilized occupancy | ${pct(ic.stabilized_occupancy, 1)} |`, `| Lease-up period | ${ic.lease_up_months} months |`, `| Capex budget | ${usd(ic.capex_budget_c)} |`,
      `| Leverage (LTV) | ${pct(ic.ltv, 0)} |`, `| Debt rate | ${pct(ic.rate)} |`, `| Exit cap rate | ${pct(ic.exit_cap)} |`, `| Hold period | ${ic.hold_years} years |`,
      `| Target levered IRR | ${pct(ic.irr_target, 1)} |`, `| Market rent | $${ic.market_rent_psf.toFixed(2)}/RSF |`, `| Rent growth | ${pct(ic.rent_growth, 1)} |`, `| Expense growth | ${pct(ic.expense_growth, 1)} |`, "",
      `§3 Risks. Lease-up pace, capital needs above budget, financing cost and exit cap expansion relative to the assumptions in §2.`, "",
      `§4 Approval. Approved by the Investment Committee on ${ic.decision_date}.`].join("\n"));
    if (p.disposition) {
      const d = p.disposition; const did = `DOC-ICD-${p.code}`;
      w.write(`Asset Management/Investment Committee/${d.ic_approval_date} IC Memo - ${p.code} Disposition.md`, {
        id: did, title: `IC Memo - Disposition of ${p.name} (${p.code})`, doc_type: "ic_memo", executed: true, signed_date: d.ic_approval_date, effective_date: d.ic_approval_date, uploaded_at: uploadAfter(m, did, d.ic_approval_date, 0, 3), related: [p.code, p.fund_id], property_codes: [p.code],
      }, [`# INVESTMENT COMMITTEE MEMORANDUM: SALE OF ${p.name.toUpperCase()}`, "", BANNER, "",
        `§1 Recommendation. Sell ${p.name} to ${d.buyer} for ${usd(d.price_c)}, estimated selling costs ${usd(d.costs_c)}, closing ${d.date}.`, "", `§2 Approval. Approved by the Investment Committee on ${d.ic_approval_date}.`].join("\n"));
    }
  }

  for (const c of m.projects) {
    const id = `DOC-CAM-${c.id}`;
    w.write(`Properties/${c.property}/Capital/${c.approval_date} Capital Approval - ${c.id}.md`, {
      id, title: `Capital Approval Memo - ${c.name}`, doc_type: "capital_approval_memo", executed: true, signed_date: c.approval_date, effective_date: c.approval_date, uploaded_at: uploadAfter(m, id, c.approval_date, 0, 5),
      related: [c.property, c.id, ...(c.loan_id ? [c.loan_id] : [])], property_codes: [c.property], loan_id: c.loan_id,
    }, [`# CAPITAL APPROVAL MEMORANDUM`, "", BANNER, "",
      `**${c.id}** | ${c.name} | ${c.kind} | Approved **${c.approval_date}** by ${c.approved_by.map((x) => ppl.get(x)?.name ?? x).join(", ")}`, "",
      `§1 Approved Budget. ${usd(c.approved_budget_c)}${c.loan_id ? `, funded in part by construction Loan ${c.loan_id}` : ""}.`, "",
      `§2 Budget Lines.`, "", "| Code | Description | Approved |", "|---|---|---:|", ...c.lines.map((l) => `| ${l.code} | ${l.description} | ${usd(l.original_c)} |`), "",
      `§3 Schedule. Start ${c.start}; planned completion **${c.planned_completion}**. Milestones: ${c.milestones.map((x) => `${x.name} ${x.planned}`).join("; ")}.`, "",
      `§4 Manager. ${ppl.get(c.manager_id)?.name ?? c.manager_id}.`].join("\n"));
  }

  for (const a of m.appraisals.filter((x) => x.kind === "external")) {
    const p = m.properties.find((x) => x.code === a.property)!;
    const id = `DOC-APR-${a.id}`;
    const delivered = addDays(a.date, m.rng(`docs:apr:${a.id}`).int(14, 40));
    const up = delivered > m.today ? m.today : delivered;
    const noi = Math.round(a.value_c * a.cap_rate);
    w.write(`Properties/${p.code}/Appraisals/${a.date} Appraisal - ${p.code}.md`, {
      id, title: `Appraisal Report - ${p.name} as of ${a.date}`, doc_type: "appraisal", executed: true, signed_date: up, effective_date: a.date, uploaded_at: up, related: [p.code, a.id], property_codes: [p.code],
    }, [`# APPRAISAL REPORT (SUMMARY)`, "", BANNER, "",
      `${a.appraiser} | ${p.name} (${p.code}), ${p.city}, ${p.state} | Effective date of value **${a.date}** | Report date ${up}`, "",
      `§1 Market Value. As-is market value of the fee simple interest: **${usd(a.value_c)}**.`, "",
      `§2 Income Approach. Direct capitalization of stabilized NOI of ${usd(noi)} at a **${pct(a.cap_rate)}** capitalization rate.`, "",
      `§3 Property. ${p.type}, ${p.rsf.toLocaleString("en-US")} RSF, built ${p.year_built}, ${p.land_acres} acres.`, "",
      `§4 Certification. Prepared for Halvorsen Pike Realty Partners and its lenders; fictional appraisal for demonstration.`].join("\n"));
  }
}

function writeFundAgreement(w: DocWriter, f: Fund, en: (id: string) => string, cfo: string): void {
  const m = w.m;
  const isJv = f.kind === "joint venture";
  const formed = f.partners[0]?.from ?? `${f.vintage}-01-01`;
  const id = `DOC-FND-${f.id}`;
  const fe = f.fees;
  const orig = f.partners.filter((p) => p.from === formed);
  const doc = isJv ? "LLC Agreement" : f.kind === "open-end fund" ? "Investment Management Agreement" : "Limited Partnership Agreement";
  const props = m.properties.filter((p) => p.fund_id === f.id).map((p) => p.code);
  w.write(`Corporate/Funds/${f.id}/${f.id} ${doc}.md`, {
    id, title: `${f.name} - ${doc}`, doc_type: isJv ? "jv_agreement" : "fund_agreement", executed: true, signed_date: formed, effective_date: formed, uploaded_at: uploadAfter(m, id, formed, 3, 20),
    parties: orig.map((p) => `${p.name} (Member)`), related: [f.id, f.entity_id, ...orig.map((p) => p.entity_id)], restricted: f.restricted,
  }, [`# ${f.name.toUpperCase()}: ${doc.toUpperCase()}`, "", BANNER, "",
    `Vehicle **${f.id}** | ${en(f.entity_id)} | Formed **${formed}** | Commitments ${usd(f.committed_c)} | Properties at export: ${props.length}`, "",
    "## Article 3. Capital and Ownership", "",
    ...orig.map((p, i) => `§3.${i + 1} ${isJv ? "Member" : "Partner"} Interest. ${p.name}: **${pct(p.pct, 0)}**.`), "",
    "## Article 5. Distributions", "",
    `§5.1 Waterfall. Distributable cash is paid (a) first, to the ${isJv ? "members" : "partners"} pro rata until each has received a return of contributed capital; (b) second, pro rata until each has received a ${f.promote ? pct(f.promote.hurdle_irr, 0) : "n/a"} internal rate of return (the "Preferred Return"); (c) thereafter, as set out in §5.2.`, "",
    `§5.2 Promote. ${f.promote ? `After the Preferred Return, **${pct(f.promote.promote_pct, 0)}** of remaining distributions are paid to the sponsor as carried interest (promote) and the balance pro rata.` : "None: all distributions are pro rata."}`, "",
    `## Article ${isJv ? 6 : 8}. Fees`, "",
    `§${isJv ? 6 : 8}.2 Asset Management Fee. ${pct(fe.am_fee_rate)} per annum of ${fe.am_fee_basis}${fe.am_fee_cap_annual_c ? `, **not to exceed ${usd(fe.am_fee_cap_annual_c)} in any calendar year**` : ""}, payable quarterly in arrears.`, "",
    `§${isJv ? 6 : 8}.3 Construction Management Fee. ${pct(fe.cm_fee_rate)} of hard costs${fe.cm_fee_cap_per_project_c ? `, **not to exceed ${usd(fe.cm_fee_cap_per_project_c)} per project**` : ""}.`, "",
    `§${isJv ? 6 : 8}.4 Development Fee. ${pct(fe.dev_fee_rate)} of total project costs on ground-up and redevelopment projects.`, "",
    `§${isJv ? 6 : 8}.5 Leasing Fee. ${pct(fe.leasing_fee_rate)} of first-year base rent under new leases.`, "",
    ...(isJv ? ["## Article 7. Major Decisions", "",
      `§7.1 Consent Rights. The following require the prior written consent of ${orig.find((p) => p.pct >= 0.5)?.name ?? "the investor member"}: (a) acquisitions or sales of any property; (b) any financing, refinancing, extension or material loan modification; (c) annual budgets and capital projects above $1,000,000; (d) leases above 50,000 RSF; (e) transfers of membership interests; (f) affiliate transactions including fee changes.`, "",
      `§7.2 Deadlock. Unresolved major decisions are subject to a buy-sell after a 60-day negotiation period.`, ""] : []),
    "## Signatures", "", `Sponsor: /s/ ${cfo}, Chief Financial Officer, ${formed}`].join("\n"));
  void xr;
}

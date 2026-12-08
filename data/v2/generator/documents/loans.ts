/** Loan agreements (covenant definitions in the store parser's pattern), amendments, rate caps, payoff letters, loan guaranties. */
import { addDays, daysBetween } from "../lib.ts";
import type { Covenant, Loan, LoanAmendment, Model } from "../model.ts";
import { BANNER, DocWriter, pct, uploadAfter, usd, xr } from "./util.ts";

const KIND_TITLE: Record<Loan["kind"], string> = { mortgage: "LOAN AGREEMENT", pool: "LOAN AGREEMENT (CROSS-COLLATERALIZED POOL)", construction: "CONSTRUCTION LOAN AGREEMENT", "subscription line": "REVOLVING CREDIT AGREEMENT (SUBSCRIPTION FACILITY)", mezzanine: "MEZZANINE LOAN AGREEMENT" };

function noiPeriod(c: Covenant): string {
  switch (c.definition.noi_basis) {
    case "T12 actual": return `Net Operating Income for the **trailing twelve (12) full calendar months ("T12")** ending on such date, on an accrual basis`;
    case "T3 annualized": return `Net Operating Income for the **three (3) most recent full calendar months ending on such date multiplied by four (4) ("T3 annualized")**, on an accrual basis`;
    case "T6 annualized": return `Net Operating Income for the **six (6) most recent full calendar months ending on such date multiplied by two (2) ("T6 annualized")**, on an accrual basis`;
    case "in-place annualized": return `**in-place annualized** Net Operating Income: twelve (12) times the monthly contractual base rent and recoveries under leases in effect on such date, less T12 operating expenses`;
  }
}
const reserves = (c: Covenant) => (c.definition.reserves_deducted_psf ? `, **less a replacement reserve of $${c.definition.reserves_deducted_psf.toFixed(2)} per rentable square foot per annum**` : ", with no deduction for replacement reserves");

export function writeLoans(w: DocWriter): void {
  const m = w.m;
  const ents = new Map(m.entities.map((e) => [e.id, e]));
  const lenders = new Map(m.lenders.map((l) => [l.id, l]));
  const props = new Map(m.properties.map((p) => [p.code, p]));
  const cfo = m.people.find((p) => p.role === "CFO")!;
  const en = (id: string) => ents.get(id)?.name ?? id;
  for (const l of m.loans) {
    const lender = lenders.get(l.lender_id)!.name;
    const codes = l.collateral.map((c) => c.property);
    const dir = `Debt/${l.id}`;
    const parties = [`${en(l.borrower_entity_id)} (Borrower)`, `${lender} (Lender)`, ...l.guaranty_ids.map((g) => m.guaranties.find((x) => x.id === g)).filter((g) => g).map((g) => `${en(g!.guarantor_entity_id)} (Guarantor)`).filter((v, i, a) => a.indexOf(v) === i)];
    const base = { related: [...codes, l.id], property_codes: codes, loan_id: l.id };
    const aid = `DOC-LNA-${l.id}`;
    w.write(`${dir}/${l.id} Loan Agreement.md`, { id: aid, title: `Loan Agreement - ${l.id} (${codes.join(", ") || en(l.borrower_entity_id)})`, doc_type: "loan_agreement", executed: true, signed_date: l.origination_date, effective_date: l.origination_date, uploaded_at: uploadAfter(m, aid, l.origination_date, 2, 10), parties, ...base }, agreementBody(m, l, lender, en, props, cfo.name));
    for (const a of l.amendments) writeAmendment(w, l, a, lender, en, parties, base);
    if (l.rate_cap) {
      const c = l.rate_cap; const id = `DOC-RCP-${l.id}`;
      const expired = c.expiry < m.today;
      if (l.status === "active" && c.expiry <= addDays(m.today, 180)) w.fact(id, expired ? "rate cap expired on active loan" : "rate cap expiring within 180 days", `${l.id} cap expiry ${c.expiry}, loan maturity ${l.maturity_current}`);
      w.write(`${dir}/${l.id} Rate Cap Confirmation.md`, { id, title: `Interest Rate Cap Confirmation - ${l.id}`, doc_type: "rate_cap_confirmation", executed: true, signed_date: addDays(c.start, -2), effective_date: c.start, uploaded_at: uploadAfter(m, id, c.start), parties: [`${c.provider} (Cap Provider)`, `${en(l.borrower_entity_id)} (Buyer)`], ...base }, [
        "# INTEREST RATE CAP CONFIRMATION", "", BANNER, "",
        `§1 Economic Terms. The following terms govern the cap purchased by Buyer for Loan ${l.id}, collaterally assigned to ${lender}.`, "",
        "| Term | Value |", "|---|---|",
        `| **Notional Amount** | **${usd(c.notional_c)}** |`, `| **Effective Date** | **${c.start}** |`, `| **Termination Date** | **${c.expiry}** |`,
        `| **Floating Rate Option** | 1M Term SOFR |`, `| **Strike Rate** | **${(c.strike * 100).toFixed(2)}%** |`, `| **Premium** | ${usd(c.cost_c)} |`, "",
        `§2 Payments. On each monthly payment date the Cap Provider pays Buyer the excess, if any, of 1M Term SOFR over the Strike Rate times the Notional Amount × 1/12.`,
      ].join("\n"));
    }
    if (l.payoff) {
      const p = l.payoff; const id = `DOC-PAY-${l.id}`; const sd = p.letter_date ?? p.date;
      w.write(`${dir}/${l.id} Payoff Letter.md`, { id, title: `Payoff Letter - ${l.id}`, doc_type: "payoff_letter", executed: true, signed_date: sd, effective_date: p.date, uploaded_at: uploadAfter(m, id, p.date, 1, 14), parties: [`${lender} (Lender)`, `${en(l.borrower_entity_id)} (Borrower)`], ...base, related: [...base.related, ...(p.refinanced_by ? [p.refinanced_by] : [])] }, [
        "# PAYOFF LETTER", "", BANNER, "",
        `§1 Payoff Amount. ${lender} confirms that the amount required to repay Loan ${l.id} in full on **${p.date}** is **${usd(p.amount_c)}**, inclusive of principal, accrued interest and fees.`, "",
        `§2 Reason. ${p.reason}${p.refinanced_by ? `; repaid from the proceeds of Loan ${p.refinanced_by}` : ""}.`, "",
        `§3 Release. Upon receipt of the Payoff Amount, Lender will release its liens on ${codes.join(", ") || "the collateral"} and return all original notes marked "paid".`, "",
        "## Signature", "", `${lender}: /s/ authorized officer, ${sd}`,
      ].join("\n"));
    }
    for (const gid of l.guaranty_ids) {
      const g = m.guaranties.find((x) => x.id === gid); if (!g) continue;
      const id = `DOC-GTY-${g.id}`;
      const title = g.kind === "recourse carve-out" ? "Guaranty of Recourse Obligations" : g.kind === "completion" ? "Completion Guaranty" : "Payment Guaranty";
      w.write(`${dir}/${l.id} ${title}.md`, { id, title: `${title} - ${l.id} (${g.id})`, doc_type: "guaranty", executed: true, signed_date: g.signed_date, effective_date: g.signed_date, uploaded_at: uploadAfter(m, id, g.signed_date, 2, 10), parties: [`${en(g.guarantor_entity_id)} (Guarantor)`, `${lender} (Lender)`], ...base, related: [...base.related, g.id, g.guarantor_entity_id] }, [
        `# ${title.toUpperCase()}`, "", BANNER, "",
        `§1 Guaranty. ${en(g.guarantor_entity_id)} ("Guarantor") guarantees to ${lender} ("Lender") ${g.kind === "recourse carve-out" ? `losses arising from fraud, misapplication of rents or insurance proceeds, waste, environmental liabilities and unpermitted transfers under Loan ${l.id}, and the full Loan upon a voluntary bankruptcy of Borrower` : g.kind === "completion" ? `lien-free completion of the project financed by Loan ${l.id} in accordance with the approved plans and budget, and payment of cost overruns` : `payment of principal of Loan ${l.id}`}.`, "",
        `§2 Guaranty Cap. ${g.cap_c ? `Guarantor's aggregate liability shall not exceed ${usd(g.cap_c)}.` : "Guarantor's liability is not capped."}`, "",
        `§3 Burn-Down. ${g.burn_down ?? "None."}`, "",
        `§4 Financial Covenants. Guarantor shall maintain a net worth of not less than $150,000,000 and liquid assets of not less than $15,000,000, tested annually.`, "",
        "## Signature", "", `Guarantor: /s/ ${cfo.name}, Chief Financial Officer, ${g.signed_date}`,
      ].join("\n"));
    }
  }
}

function writeAmendment(w: DocWriter, l: Loan, a: LoanAmendment, lender: string, en: (id: string) => string, parties: string[], base: { related: string[]; property_codes: string[]; loan_id: string }): void {
  const m = w.m;
  const isExt = a.kind === "extension";
  const id = `DOC-LNM-${a.id}`;
  const up = a.executed ? (a.recorded_date ?? a.signed_date!) : a.drafted_date;
  if (!a.executed) w.fact(id, "loan amendment UNSIGNED draft", `${a.id} (${a.title}) drafted ${a.drafted_date}, not executed; ${a.changes.map((c) => `${c.field} ${c.old} -> ${c.new}`).join("; ")}`);
  else {
    if (a.recorded_date && daysBetween(a.effective_date, a.recorded_date) > 30) w.fact(id, "loan amendment recorded/uploaded late", `${a.id} signed ${a.signed_date}, effective ${a.effective_date}, recorded ${a.recorded_date}`);
    if (a.signed_date && daysBetween(a.signed_date, m.today) <= 90) w.fact(id, "loan amendment signed in last 90 days", `${a.id} signed ${a.signed_date}`);
  }
  const body: string[] = [];
  if (!a.executed) body.push("**DRAFT — NOT FOR EXECUTION**  ", `*${lender} draft of ${a.drafted_date}. Not binding on any party unless and until executed and delivered by all parties.*`, "");
  body.push(`# ${a.title.replace(/\s*\(draft\)/i, "").toUpperCase()}`, "", BANNER, "", `**Loan No. ${l.id}** | Dated as of **${a.executed ? a.signed_date : a.drafted_date}** | Effective **${a.effective_date}**`, "",
    "## Recitals", "", `A. ${lender} ("Lender") made Loan ${l.id} to ${en(l.borrower_entity_id)} ("Borrower") under a Loan Agreement dated as of ${l.origination_date} (the "Loan Agreement").`, "", "## Agreement", "");
  let n = 1;
  for (const c of a.changes) {
    if (c.field === "maturity") body.push(`§1.${n++} Extended Maturity Date. The Maturity Date under the Loan Agreement is extended from ${c.old} to **${c.new}** (the "Extended Maturity Date").`, "");
    else if (c.field === "spread") body.push(`§1.${n++} Interest Rate. Effective ${a.effective_date}, the Loan bears interest at one-month Term SOFR plus ${(Number(c.new) * 100).toFixed(2)}% per annum (previously plus ${(Number(c.old) * 100).toFixed(2)}%).`, "");
    else if (c.field === "fixed_rate") body.push(`§1.${n++} Interest Rate. Effective ${a.effective_date}, the Loan bears interest at a fixed rate of ${(Number(c.new) * 100).toFixed(2)}% per annum (previously ${(Number(c.old) * 100).toFixed(2)}%).`, "");
    else body.push(`§1.${n++} Modification of ${c.field.replace(/_/g, " ")}. Effective ${a.effective_date}, ${c.field.replace(/_/g, " ")} is changed from ${c.old} to **${c.new}**.`, "");
  }
  if (isExt) {
    const e = l.extensions[0];
    body.push(`§2 Conditions Precedent. ${e ? `Borrower shall have delivered a Compliance Certificate showing ${e.conditions.dscr_min ? `a DSCR of not less than ${xr(e.conditions.dscr_min)}` : "compliance with all financial covenants"}${e.conditions.debt_yield_min ? ` and a Debt Yield of not less than ${pct(e.conditions.debt_yield_min)}` : ""}, and paid an extension fee of ${pct(e.fee_pct)} of the outstanding principal.` : "No Default or Event of Default exists."}`, "");
    body.push(`§3 Effectiveness. This Agreement is effective only when executed and delivered by Borrower, Guarantor and Lender.`, "");
  }
  body.push(`§${isExt ? 4 : 2} Ratification. Except as modified hereby, the Loan Agreement remains in full force and effect.`, "", "## Signatures", "",
    a.executed ? `Borrower: /s/ authorized signatory, ${a.signed_date}  \nLender: ${lender}, /s/ authorized officer, ${a.signed_date}` : "Borrower: ____________________ (unsigned)  \nLender: ____________________ (unsigned)");
  w.write(`Debt/${l.id}/${l.id} ${a.title.replace(/[()]/g, "").replace(/\s+/g, " ").trim()}.md`, {
    id, title: `${l.id} ${a.title}`, doc_type: isExt ? "loan_extension" : "loan_modification", version: a.executed ? "executed" : `draft ${a.drafted_date}`,
    executed: a.executed, signed_date: a.executed ? a.signed_date : null, effective_date: a.effective_date, uploaded_at: up, parties, ...base, related: [...base.related, a.id],
  }, body.join("\n"));
}

function agreementBody(m: Model, l: Loan, lender: string, en: (id: string) => string, props: Map<string, { name: string; city: string; state: string; rsf: number }>, cfo: string): string {
  const amort = l.amort_years != null;
  const g0 = l.guaranty_ids.map((g) => m.guaranties.find((x) => x.id === g)).find((g) => g);
  const out: string[] = [`# ${KIND_TITLE[l.kind]}`, "", BANNER, "",
    `**Loan No. ${l.id}** | ${l.kind === "construction" || l.kind === "subscription line" ? "Commitment" : "Original Principal Amount"}: **${usd(l.commitment_c)}** | Dated as of **${l.origination_date}**`, "",
    `THIS AGREEMENT is made as of ${l.origination_date} (the "Closing Date") by and between ${en(l.borrower_entity_id)} ("Borrower") and ${lender} ("Lender").`, "",
    "## Article 1. Definitions", "",
    `§1.1 "Property" means ${l.collateral.length ? l.collateral.map((c) => `${props.get(c.property)?.name ?? c.property} (${c.property})`).join(", ") : "none; the Loan is secured by the Collateral described in Article 3"}.`, "",
    `§1.2 "Guarantor" means ${g0 ? en(g0.guarantor_entity_id) : "none"}.`, "",
    `§1.3 "Net Operating Income" or "NOI" means, for any period, all rents, additional rents, expense reimbursements and other income from the Property billed or accrued for such period, determined on an accrual basis, less all operating expenses of the Property accrued for such period (including taxes, insurance, utilities, repairs and maintenance and a management fee of not less than 3.0% of effective gross income), excluding depreciation, amortization, debt service, income taxes and capital expenditures.`, ""];
  let d = 4;
  const dscrCovs = l.covenants.filter((c) => c.metric === "DSCR");
  const dc = dscrCovs[0];
  if (dc) {
    const db = dc.definition.debt_service_basis;
    out.push(db === "constant 30-yr amortizing"
      ? `§1.${d++} "Debt Service" means, for any period, the principal and interest that would be payable on the outstanding principal balance at an assumed **constant rate of ${pct(dc.definition.constant_rate ?? 0.07)} over a thirty (30) year amortization schedule**, regardless of the interest actually payable.`
      : db === "interest only" ? `§1.${d++} "Debt Service" means, for any period, the interest accrued under the Loan during such period at the rate actually in effect.`
        : `§1.${d++} "Debt Service" means, for any period, ${amort ? "all scheduled principal and interest" : "all interest"} accrued under the Loan during such period at the interest rate actually in effect.`, "");
    out.push(`§1.${d++} "Debt Service Coverage Ratio" or "DSCR" means, as of any date of determination, the ratio of (a) ${noiPeriod(dc)}${reserves(dc)}, to (b) **Debt Service for the ${dc.definition.noi_basis === "T12 actual" ? "same T12 period" : "trailing twelve (12) months"}**. Formula: ${dc.definition.clause}.`, "");
  }
  for (const c of l.covenants.filter((x) => x.metric === "Debt Yield")) out.push(`§1.${d++} "Debt Yield" means, as of any date of determination, the ratio (expressed as a percentage) of (a) ${noiPeriod(c)}${reserves(c)}, to (b) the outstanding principal balance of the Loan on such date. Formula: ${c.definition.clause}.`, "");
  for (const c of l.covenants.filter((x) => x.metric === "LTV")) out.push(`§1.${d++} "Loan-to-Value Ratio" or "LTV" means the ratio of the outstanding principal balance to the appraised value of the Property by the most recent appraisal reasonably acceptable to Lender. ${c.definition.clause}.`, "");
  out.push(`§1.${d++} "Test Date" means the last day of each ${l.covenants.some((c) => c.frequency === "quarterly") ? "calendar quarter (March 31, June 30, September 30 and December 31)" : "fiscal year (December 31)"}.`, "");
  if (l.rate.type === "floating") out.push(`§1.${d++} "Term SOFR" means the one-month forward-looking term rate based on the secured overnight financing rate published by the CME Group Benchmark Administration Ltd., subject to a floor of ${pct(l.rate.floor ?? 0)}.`, "");

  out.push("## Article 2. The Loan", "",
    `§2.1 Principal. ${l.kind === "construction" ? `Lender agrees to advance up to ${usd(l.commitment_c)} in monthly draws against eligible project costs, less retainage of ${pct(l.construction?.retainage_pct ?? 0.1, 0)}, including an interest reserve of ${usd(l.construction?.interest_reserve_c ?? 0)}.` : l.kind === "subscription line" ? `Lender agrees to make revolving advances up to ${usd(l.commitment_c)}, secured by the uncalled capital commitments of the investors.` : `Lender agrees to make a loan of ${usd(l.original_c)} (the "Loan"), advanced in a single disbursement on the Closing Date.`}`, "",
    l.rate.type === "fixed" ? `§2.2 Interest Rate. The Loan bears interest at a fixed rate of ${(l.rate.fixed! * 100).toFixed(2)}% per annum.` : `§2.2 Interest Rate. The Loan bears interest at a floating rate per annum equal to **one-month Term SOFR plus ${(l.rate.spread! * 100).toFixed(2)}%** (the "Applicable Spread").`, "",
    `§2.3 Payments. ${amort ? `Monthly payments of principal and interest based on a ${l.amort_years}-year amortization schedule${l.io_until ? `, interest-only through ${l.io_until}` : ""}.` : "The Loan is **interest-only**; accrued interest is payable monthly in arrears."} The outstanding principal balance is due on the Maturity Date.`, "",
    `§2.4 Computation. Interest for each monthly period equals the outstanding principal balance × the annual interest rate ÷ 12 (30/360).`, "",
    `§2.5 Maturity Date. The "Maturity Date" is **${l.maturity_original}**, subject to extension only in accordance with §2.6.`, "");
  if (!l.extensions.length) out.push("§2.6 Extension Option. Borrower has no option to extend the Maturity Date.", "");
  else {
    out.push("§2.6 Extension Option.", "");
    let prev = l.maturity_original;
    l.extensions.forEach((e, i) => {
      const to = addMonthsEnd(prev, e.months);
      const maxD = daysBetween(e.notice_window_open, prev), minD = daysBetween(e.notice_window_close, prev);
      const cond = [e.conditions.dscr_min ? `**the DSCR as of the most recent Test Date is not less than ${xr(e.conditions.dscr_min)}**` : null, e.conditions.debt_yield_min ? `**the Debt Yield as of the most recent Test Date is not less than ${pct(e.conditions.debt_yield_min)}**` : null, e.conditions.ltv_max ? `**the LTV does not exceed ${pct(e.conditions.ltv_max, 0)}**` : null].filter(Boolean);
      out.push(`§2.6.${2 * i + 1} ${i === 0 ? "Borrower shall have" : "Following the exercise of the prior option, Borrower shall have"} an option to extend the Maturity Date for ${e.months} months, from ${prev} to **${to}** (the "${i === 0 ? "Extended" : `${ord(i + 1)} Extended`} Maturity Date").`, "",
        `§2.6.${2 * i + 2} Conditions. The extension is subject to: (a) Borrower delivers written notice of exercise not more than ${words(maxD)} (${maxD}) days nor less than ${words(minD)} (${minD}) days before the then Maturity Date (window ${e.notice_window_open} to ${e.notice_window_close}); (b) ${e.conditions.no_default ? "no Default or Event of Default exists" : "no monetary Event of Default exists"}; ${cond.map((c, k) => `(${"cdef"[k]}) ${c}; `).join("")}(${"cdef"[cond.length]}) Borrower pays an **extension fee equal to ${(e.fee_pct * 100).toFixed(2)}%** of the outstanding principal; and (${"defg"[cond.length]}) the parties execute an extension agreement.`, "");
      prev = to;
    });
    out.push(`§2.7 Effectiveness of Extension. No extension is effective, and the Maturity Date is unchanged, unless all conditions are satisfied and the extension agreement has been **fully executed and delivered by Lender**. A draft, term sheet or correspondence does not extend the Maturity Date.`, "");
  }
  out.push("## Article 3. Security", "",
    l.kind === "mezzanine" ? `§3.1 Pledge. The Loan is secured by a pledge of 100% of the equity interests in the owner of ${l.collateral.map((c) => c.property).join(", ")}.`
      : l.kind === "subscription line" ? `§3.1 Collateral. The Loan is secured by the uncalled capital commitments of the investors in ${en(l.borrower_entity_id)} and the right to call capital.`
        : `§3.1 Security Instrument. The Loan is secured by a first-priority mortgage or deed of trust and assignment of leases and rents on each Property.`, "");
  if (l.collateral.length > 1) {
    out.push(`§3.2 Cross-Collateralization. Each Property secures the entire Loan. Allocated loan amounts:`, "", "| Property code | Allocated Loan Amount |", "|---|---:|", ...l.collateral.map((c) => `| ${c.property} | ${usd(c.allocated_c)} |`), "");
  }
  out.push("## Article 7. Financial Covenants", "");
  let k = 1;
  for (const c of l.covenants) {
    const thr = c.metric === "DSCR" ? xr(c.threshold) : pct(c.threshold);
    if (c.metric === "DSCR") out.push(`§7.${k++} ${l.kind === "pool" ? "Minimum Pool DSCR" : "Minimum DSCR"}. Borrower shall maintain a **DSCR of not less than ${thr}**, tested ${c.frequency} as of each Test Date using the definition in Article 1.`, "");
    else if (c.metric === "Debt Yield") out.push(`§7.${k++} Minimum Debt Yield. Borrower shall maintain a **Debt Yield of not less than ${thr}**, tested ${c.frequency} as of each Test Date using the definition in Article 1.`, "");
    else out.push(`§7.${k++} Maximum LTV. The **LTV shall not exceed ${thr}**, tested ${c.frequency}.`, "");
    const below = c.metric === "LTV" ? `exceeds ${thr}` : `is less than **${thr}**`;
    if (c.consequence === "cash sweep") out.push(`§7.${k++} Cash Sweep. If the ${c.metric} as of any Test Date ${below} (a "Cash Sweep Trigger"), all Excess Cash Flow shall be swept into a Lender-controlled account until the ${c.metric} is cured on two (2) consecutive Test Dates.`, "");
    else if (c.consequence === "cash trap") out.push(`§7.${k++} Cash Trap. If the ${c.metric} as of any Test Date ${below}, all Excess Cash Flow shall be held by Lender as additional collateral until cured on two (2) consecutive Test Dates.`, "");
    else if (c.consequence === "additional collateral") out.push(`§7.${k++} Rebalancing. If the ${c.metric} as of any Test Date ${below}, Borrower shall within thirty (30) days prepay principal or pledge additional collateral sufficient to cure.`, "");
    else out.push(`§7.${k++} Covenant Default. A failure of the ${c.metric} covenant as of any Test Date is an Event of Default under Article 9.`, "");
  }
  if (!l.covenants.length) out.push("§7.1 Financial Covenants. None.", "");
  const eodDscr = dscrCovs.find((c) => c.consequence === "event of default") ?? dscrCovs.find((c) => c.consequence === "cash sweep");
  out.push("## Article 8. Reporting", "",
    `§8.1 Compliance Certificate. Within forty-five (45) days after each Test Date Borrower shall deliver a compliance certificate signed by an officer setting out each financial covenant calculation.`, "",
    "## Article 9. Events of Default", "",
    `§9.1 Events of Default. Each of the following is an "Event of Default": (a) failure to pay any amount within five (5) days after the date due; (b) failure to pay the Loan in full on the Maturity Date; (c) any representation proves materially false; (d) failure to perform any other covenant that continues for thirty (30) days after notice${eodDscr ? `; (e) the DSCR is less than ${xr(eodDscr.threshold)} as of ${eodDscr.consequence === "event of default" ? "any Test Date" : "two (2) consecutive Test Dates"}` : ""}.`, "");
  if (l.cross_default_clause) {
    const th = /greater than (\$[\d,]+)/.exec(l.cross_default_clause)?.[1] ?? "$10,000,000";
    out.push(`§9.3 Cross-Default. A default under any other loan made by Lender (${lender}) to Borrower or any Borrower Affiliate with outstanding principal greater than ${th} is an Event of Default hereunder.`, "");
  } else out.push(`§9.3 [Reserved]. A default under any other indebtedness of an Affiliate of Borrower does not, by itself, constitute an Event of Default hereunder.`, "");
  out.push("## Article 10. Guaranty", "", `§10.1 Guaranties. ${l.guaranty_ids.length ? `Concurrently herewith Guarantor delivers: ${l.guaranty_ids.map((g) => { const x = m.guaranties.find((y) => y.id === g); return x ? `${x.kind} guaranty (${x.id}${x.cap_c ? `, capped at ${usd(x.cap_c)}` : ""})` : g; }).join("; ")}.` : "None; the Loan is non-recourse."}`, "",
    "## Signatures", "", `Borrower: ${en(l.borrower_entity_id)}, by /s/ ${cfo}, Chief Financial Officer, ${l.origination_date}  `, `Lender: ${lender}, by /s/ authorized officer, ${l.origination_date}`);
  return out.join("\n");
}

function addMonthsEnd(iso: string, n: number): string {
  const y = Number(iso.slice(0, 4)), mo = Number(iso.slice(5, 7)) - 1 + n, d = Number(iso.slice(8, 10));
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, mo, Math.min(d, last)));
  return t.toISOString().slice(0, 10);
}
const ord = (n: number) => ["", "First", "Second", "Third", "Fourth"][n] ?? `${n}th`;
const NUM: Record<number, string> = { 30: "thirty", 45: "forty-five", 60: "sixty", 90: "ninety", 120: "one hundred twenty", 150: "one hundred fifty", 180: "one hundred eighty", 270: "two hundred seventy", 365: "three hundred sixty-five" };
const words = (n: number) => NUM[n] ?? String(n);

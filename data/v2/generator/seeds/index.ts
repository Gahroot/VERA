/**
 * Planted situations (docs/DATA_V2.md "Seeded situations"). Each seed mutates the model or leaves a parameter that the
 * accounting / tracker writers honour, and records itself in model.seeds (answer key + SEEDS.md only; never exported raw).
 * Records are chosen by criteria with a seeded RNG, never by literal generated ids (only v1 story ids are literal).
 */
import { addDays, cents, lastDay, mIdx, roundTo, ym } from "../lib.ts";
import { MN, contractRecovery, contractRent, leaseActive } from "../model/econ.ts";
import { setStatus } from "../model/leases.ts";
import type { Lease, Loan, Model, Tenant } from "../model/types.ts";
import type { SeedFamily, SeedItem } from "./types.ts";

export function applySeeds(m: Model): void {
  const r = m.rng("seeds");
  const items = m.seeds.items;
  let n = 0;
  const add = (family: SeedFamily, kind: string, control: boolean, property: string | null, records: string[], params: SeedItem["params"], fact: string): void => {
    items.push({ id: `${family.slice(0, 3).toUpperCase()}-${String(++n).padStart(3, "0")}`, family, kind, control, property, records, params, fact });
  };
  /** Keep ids stable across variants: a seed a variant cannot create still consumes its number. */
  const skip = (k = 1): void => { n += k; };
  const used = new Set<string>(); // properties already carrying a seed (keeps seeds from interfering)
  const P = (code: string) => m.properties.find((p) => p.code === code)!;
  const active = m.properties.filter((p) => p.status === "active" && !p.story && p.code !== "KCY-MRD");
  const take = (pred: (p: (typeof active)[number]) => boolean): (typeof active)[number] => {
    const c = active.filter((p) => !used.has(p.code) && pred(p));
    if (!c.length) throw new Error("seed: no candidate property");
    const p = r.pick(c);
    used.add(p.code);
    return p;
  };
  const leasesOf = (code: string): Lease[] => m.leases.filter((l) => l.property === code);
  const bigActive = (code: string, at = MN): Lease[] => {
    const long = leasesOf(code).filter((l) => leaseActive(l, at) && leaseActive(l, ym(2024, 1)) && !l.story).sort((a, b) => b.rsf - a.rsf);
    return long.length ? long : leasesOf(code).filter((l) => leaseActive(l, at) && !l.story).sort((a, b) => b.rsf - a.rsf);
  };
  const loanOf = (code: string): Loan | undefined => m.loans.find((l) => l.status === "active" && l.collateral.some((c) => c.property === code) && l.kind !== "mezzanine");
  for (const c of ["DAL-TCO", "PHX-SGL", "ATL-CRD", "KCY-MRD", "HOU-WCO", "NSH-GWX", "TPA-WSC", "DEN-LPT", "DEN-SPI", "NSH-HVC", "CLT-SQO", "HOU-BRP"]) used.add(c);

  // ======================= CONTAGION
  {
    // Corvane: KCY-MRD sits in the Harborline JV-Northwall pool; give the look-alike T-3102 a real lease elsewhere.
    const pool = m.loans.find((l) => l.kind === "pool" && l.collateral.some((c) => c.property === "KCY-MRD"))!;
    add("contagion", "corporate family (confirmed)", false, "DAL-TCO", ["T-1001", "T-2001", "T-3001", "T-3101", "E-CORVH", "LN-01", "LN-03", pool.id],
      { parent: "Corvane Holdings, LLC", pool: pool.id }, `Corvane Holdings family = T-1001 (DAL-TCO, Fund II, LN-01), T-2001 (PHX-SGL) and T-3001 (ATL-CRD) in Harborline pool LN-03 (Fund III), T-3101 (KCY-MRD, JV-Northwall) in Harborline pool ${pool.id}. Links: Dallas guaranty by Corvane Holdings (cap $1.5M), lease recitals/estoppels. T-1001 unpaid since 2026-04, T-2001 unpaid Oct-Nov 2026. Harborline cross-default clauses (LN-03 §9.3, ${pool.id} §10.4) link the loans; pooled collateral must not be double counted.`);
    const lab = take((p) => p.type === "Life Science/Flex" && bigActive(p.code).length > 0);
    const l = bigActive(lab.code).find((x) => x.rsf < 40000) ?? bigActive(lab.code)[0]!;
    l.tenant_id = "T-3102";
    add("contagion", "suspected look-alike (control)", true, lab.code, ["T-3102", l.id], { tax_id: "26-4418290" }, `Corvane Labs, Inc. (T-3102, ${lab.code}) shares the name stem but has a different tax id, no guaranty, recital or estoppel link: NOT part of the Corvane family; must not be aggregated.`);
  }
  {
    // Second family: Pellridge Food Group, three subsidiaries across two vehicles and a pool; confirmed by shared parent tax id in estoppels.
    const poolLoan = m.loans.find((l) => l.kind === "pool" && l.collateral.length >= 3 && l.collateral.every((c) => P(c.property).type === "Industrial") && l.id !== "LN-03" && !l.collateral.some((c) => c.property === "KCY-MRD"));
    const cands = [...(poolLoan ? poolLoan.collateral.map((c) => c.property).filter((c) => !used.has(c)).slice(0, 2) : []), take((p) => p.type === "Industrial" && p.fund_id === "CPIF" && bigActive(p.code).length > 0).code].filter((c) => bigActive(c).length > 0);
    const fam = { id: "FAM-PELLRIDGE", parent_name: "Pellridge Food Group, Inc.", parent_entity_id: "E-PELLFG", confirmed: [] as { tenant_id: string; evidence: ("guaranty" | "estoppel" | "lease recital" | "tax id")[] }[], suspected_lookalikes: [] as string[] };
    m.entities.push({ id: "E-PELLFG", name: "Pellridge Food Group, Inc.", kind: "tenant parent", state: "DE", formed: "2004-02-11", tax_id: "36-4410972" });
    const names = ["Pellridge Foods Distribution, LLC", "Pellridge Cold Chain, LLC", "Pellridge Specialty Foods, Inc."];
    const recs: string[] = [];
    cands.forEach((code, i) => {
      used.add(code);
      const l = bigActive(code)[0]!;
      const t = { id: `T-${4901 + i}`, legal_name: names[i]!, dba: "Pellridge Foods", tax_id: `36-44${String(11050 + i * 37)}`, state_of_inc: "DE", industry: "Food Distribution", credit: "national" as const, family_id: "FAM-PELLRIDGE", duplicate_of: null, story: false };
      m.tenants.push(t);
      l.tenant_id = t.id;
      if (i === 0) { l.guarantor_entity_id = "E-PELLFG"; l.guaranty_cap_c = roundTo(contractRent(l, MN) * 12, 100); }
      fam.confirmed.push({ tenant_id: t.id, evidence: i === 0 ? ["guaranty", "lease recital"] : ["estoppel"] });
      if (i < 2) { l.payment = { ...l.payment, kind: "slowing", distress_from: "2026-06", partial_pct: 0.55, pay_day: 24 }; }
      recs.push(t.id, l.id, code);
    });
    const look = take((p) => p.type === "Retail" && bigActive(p.code).length > 0);
    const ll = bigActive(look.code).find((x) => x.rsf < 15000) ?? bigActive(look.code)[0]!;
    m.tenants.push({ id: "T-4950", legal_name: "Pellridge Foods of Ohio, LLC", dba: "Pellridge Market", tax_id: "31-7702291", state_of_inc: "OH", industry: "Grocery", credit: "local", family_id: null, duplicate_of: null, story: false });
    ll.tenant_id = "T-4950";
    fam.suspected_lookalikes.push("T-4950");
    m.families.push(fam);
    add("contagion", "corporate family (confirmed)", false, cands[0]!, [...recs, "E-PELLFG", ...(poolLoan ? [poolLoan.id] : [])], { parent: "Pellridge Food Group, Inc.", pool: poolLoan?.id ?? "" },
      `Pellridge Food Group family: ${names.join(", ")} at ${cands.join(", ")}; two members slowed to ~55% payment from 2026-06; ${poolLoan ? `two assets are collateral in pool ${poolLoan.id} (count the pool once)` : ""}. Parent guaranty on the first lease only.`);
    add("contagion", "suspected look-alike (control)", true, look.code, ["T-4950", ll.id], {}, `Pellridge Foods of Ohio, LLC (T-4950) is an unrelated local grocer (different tax id, no recital/estoppel link).`);
  }
  {
    // Duplicate identity: the same legal person under two tenant records (same tax id, name variant).
    const nat = m.tenants.filter((t) => t.credit === "national" && !t.story && t.tax_id && m.leases.filter((l) => l.tenant_id === t.id && l.status === "active").length >= 2);
    const t = r.pick(nat);
    const ls = m.leases.filter((l) => l.tenant_id === t.id && l.status === "active");
    const dup: Tenant = { ...t, id: "T-4960", legal_name: t.legal_name.replace(/, Inc\.$/, " Incorporated").replace(/, LLC$/, " L.L.C.").replace(/ Co\.$/, " Company"), duplicate_of: t.id };
    if (dup.legal_name === t.legal_name) dup.legal_name = `${t.legal_name} (formerly ${t.dba} Holdings)`;
    m.tenants.push(dup);
    ls[ls.length - 1]!.tenant_id = dup.id;
    add("contagion", "duplicate tenant identity", false, ls[ls.length - 1]!.property, [t.id, dup.id, ...ls.map((l) => l.id)], { tax_id: t.tax_id }, `${t.id} "${t.legal_name}" and ${dup.id} "${dup.legal_name}" share tax id ${t.tax_id}: one legal entity under two records; exposure should be combined.`);
    add("contagion", "same DBA, different entities (control)", true, "HOU-WCO", ["T-1101", "T-1102"], {}, "Meridian Health Partners, PLLC (T-1101) and Meridian Health Partners of Texas, P.A. (T-1102) share a DBA but have different tax ids: distinct entities.");
  }

  // ======================= FORENSIC ACCOUNTING (honoured by accounting/books.ts)
  add("forensic", "duplicate posting", false, "HOU-WCO", ["PI-55120"], { month: "2026-09", account: "5100", amount_c: 8435000, invoice_no: "PI-55120", vendor_category: "Insurance" }, "HOU-WCO property insurance invoice PI-55120 ($84,350.00) posted twice in 2026-09 (two journals, same vendor invoice number); never reversed.");
  { const p = take((x) => x.type === "Office"); add("forensic", "two legitimate same-vendor invoices (control)", true, p.code, [], { month: "2026-09", account: "5100", amount_c: 2210000 }, `${p.code} has two 2026-09 insurance invoices from the same broker with different invoice numbers and coverages (umbrella + property): not a duplicate.`); }
  add("forensic", "capex posted to opex", false, "TPA-WSC", ["SR-24417"], { month: "2026-06", account: "5300", amount_c: 41200000, invoice_no: "SR-24417", vendor_category: "Roofing", desc: "Roof replacement section B, capital" }, "TPA-WSC roof replacement SR-24417 ($412,000.00, described as capital) posted 2026-06 to Repairs & Maintenance (opex), inflating 2026 CAM R&M and the CAM pool (roof replacement is an excluded cost for retail leases).");
  { const p = take((x) => x.type === "Office" && !!loanOf(x.code)); add("forensic", "opex capitalized", false, p.code, [], { month: "2025-08", amount_c: 9650000, desc: "HVAC compressor repair (capitalized)" }, `${p.code}: $96,500.00 HVAC compressor repair (routine R&M) capitalized to 1550 Capital Improvements in 2025-08, flattering NOI.`); }
  add("forensic", "unbilled escalation", false, "NSH-GWX", ["L-NSH-GWX-001", "T-1501"], { lease: "L-NSH-GWX-001", from: "2026-07", to: "2026-11", billed_monthly_c: 1875000 }, "L-NSH-GWX-001 (Harbor & Pine Outfitters) 3% escalation effective 2026-07-01 not billed: invoices Jul-Nov 2026 at $18,750.00 vs contract $19,312.50 ($562.50/month, $2,812.50 total).");
  {
    const p = take((x) => x.type === "Office");
    const l = leasesOf(p.code).find((x) => x.concessions.length && mIdx(x.concessions[0]!.to) >= ym(2025, 1) && mIdx(x.concessions[0]!.to) <= ym(2026, 6) && x.status === "active");
    if (l) add("forensic", "missed free-rent burn-off", false, p.code, [l.id, l.tenant_id], { lease: l.id, extra_months: 3, from: lastDay(mIdx(l.concessions[0]!.to)) }, `${l.id}: free rent ended ${l.concessions[0]!.to} but billing stayed abated for 3 more months (revenue leakage = 3 months of base rent).`); else skip();

  }
  {
    const p = take((x) => (x.type === "Retail" || x.type === "Office") && bigActive(x.code).some((l) => mIdx(l.end) > ym(2027, 6) && l.rsf < 20000));
    const l = bigActive(p.code).find((x) => mIdx(x.end) > ym(2027, 6) && x.rsf < 20000)!;
    l.move_out = "2026-06-30"; setStatus(l);
    add("forensic", "billing on vacant suite", false, p.code, [l.id, l.tenant_id], { lease: l.id, through: "2026-11" }, `${l.id} tenant vacated 2026-06-30 (rent roll shows the suite Vacant from 2026-07) but invoices continue Jul-Nov 2026 and remain unpaid.`);
  }
  {
    const p = take((x) => x.type === "Industrial" && bigActive(x.code).length > 0);
    const l = bigActive(p.code).find((x) => x.rsf < 120000) ?? bigActive(p.code)[0]!;
    add("forensic", "occupied suite without billing", false, p.code, [l.id, l.tenant_id], { lease: l.id, from: "2026-03" }, `${l.id} is occupied on the rent roll but has no invoices from 2026-03 onward (billing dropped after a lease-file migration).`);
  }
  {
    const p = take((x) => x.type === "Retail" && bigActive(x.code).length > 0);
    const l = bigActive(p.code)[0]!;
    add("forensic", "unapplied cash", false, p.code, [l.id, l.tenant_id], { lease: l.id, month: "2026-10", amount_c: contractRent(l, MN) * 2 }, `${l.id}: a 2026-10 receipt equal to two months' rent was posted to 2160 Unapplied Cash, so the tenant's invoices still age while cash sits unapplied.`);
  }
  {
    const p = take(() => true);
    add("forensic", "recurring month-end reversal", false, p.code, [], { from: "2025-01", account: "5200", amount_c: 4500000 }, `${p.code}: every month-end since 2025-01 a manual JE moves ~$45,000 of utilities to 1300 Prepaid and reverses it on day 1 (adjustment flag Y): month-end expense is understated in each close.`);
    const c = take((x) => x.type === "Office");
    add("forensic", "standard accrual reversals (control)", true, c.code, [], { from: "2024-01", account: "5300", amount_c: 1800000 }, `${c.code}: routine month-end R&M accruals reversed on day 1 and replaced by the actual invoice: normal accrual accounting.`);
    const t = take(() => true);
    add("forensic", "period-end top-side adjustment", false, t.code, [], { quarters: "2025-12,2026-03,2026-06,2026-09", account: "5300", amount_c: 15000000 }, `${t.code}: controller top-side entries at quarter-ends (Dr 2050 Accrued Expenses / Cr 5300 R&M, round $150,000, no support, not reversed).`);
  }
  {
    const p = take((x) => x.type === "Retail" && x.fund_id !== "JV-NORTHWALL" && bigActive(x.code).length >= 3);
    const l = bigActive(p.code)[0]!;
    add("forensic", "duplicate charge", false, p.code, [l.id, l.tenant_id], { lease: l.id, month: "2026-05" }, `${l.id} billed base rent twice in 2026-05 (second invoice suffix -D); not credited; tenant paid only one, so the duplicate ages as 91+.`);
    const c = bigActive(p.code)[1]!;
    add("forensic", "duplicate charge credited next month (control/timing)", true, p.code, [c.id, c.tenant_id], { lease: c.id, month: "2026-08", credit_month: "2026-09" }, `${c.id} duplicate base-rent invoice in 2026-08 was credited in 2026-09: a timing difference that resolved.`);
  }
  {
    const p = take((x) => x.fund_id === "JV-TIDEWATER" || x.fund_id === "FUND-III");
    add("forensic", "intercompany does not net", false, p.code, [p.owner_entity_id, "E-HPRP"], { from: "2025-07", wrong_account: "2000" }, `${p.code}: from 2025-07 fee payments to HPRP were posted against 2000 Accounts Payable instead of 2400 Intercompany Payable: 2400 grows while HPRP shows the fees paid; 2000 carries an offsetting debit.`);
  }

  // ======================= RECOVERIES
  {
    const capped = m.leases.filter((l) => l.recovery.cam_cap && l.status === "active" && leaseActive(l, ym(2024, 1)) && !used.has(l.property));
    if (capped.length >= 2) {
      const a = capped[0]!, b = capped.find((x) => x.property !== a.property)!;
      used.add(a.property);
      add("recoveries", "CAM cap not applied", false, a.property, [a.id, a.tenant_id], { lease: a.id }, `${a.id}: CAM cap (${a.recovery.cam_cap!.kind} ${a.recovery.cam_cap!.pct * 100}% over ${a.recovery.cam_cap!.base_year}) ignored in the 2024 and 2025 reconciliations: tenant overbilled by the excess over the cap.`);
      add("recoveries", "CAM cap applied correctly (control)", true, b.property, [b.id], {}, `${b.id}: CAM cap applied correctly in reconciliations.`);
    } else skip(2);
    const nnn = m.leases.find((l) => l.recovery.method === "NNN" && l.status === "active" && leaseActive(l, ym(2024, 1)) && !used.has(l.property) && l.rsf > 20000)!;
    used.add(nnn.property);
    const right = nnn.recovery.pro_rata_share;
    nnn.recovery.pro_rata_share = Math.round(right * 1.18 * 1e6) / 1e6;
    add("recoveries", "wrong pro-rata share", false, nnn.property, [nnn.id], { recorded_share: nnn.recovery.pro_rata_share, correct_share: right }, `${nnn.id}: recorded pro-rata share ${nnn.recovery.pro_rata_share} uses the pre-expansion denominator; lease RSF / property RSF = ${right}. Tenant over-allocated ~18% on every pool.`);
    const by = m.leases.find((l) => l.recovery.method === "base year" && l.status === "active" && (l.recovery.base_year ?? 0) >= 2021 && (l.recovery.base_year ?? 0) <= 2023 && !used.has(l.property) && leaseActive(l, ym(2024, 1)))!;
    used.add(by.property);
    add("recoveries", "base-year error", false, by.property, [by.id], { lease: by.id, contract_base_year: by.recovery.base_year, used_base_year: (by.recovery.base_year ?? 2022) - 3 }, `${by.id}: reconciliations use base year ${(by.recovery.base_year ?? 2022) - 3} instead of the lease's ${by.recovery.base_year}, overbilling the tenant (lower base => larger excess).`);
    const occAvg = (code: string, y: number): number => {
      const pr = P(code);
      let o = 0;
      for (let k = 0; k < 12; k++) o += m.leases.filter((l) => l.property === code && leaseActive(l, ym(y, 1) + k)).reduce((a, l) => a + l.rsf, 0) / pr.rsf;
      return o / 12;
    };
    const guCands = m.leases.filter((l) => l.recovery.method === "NNN" && !l.recovery.gross_up_pct && l.status === "active" && !used.has(l.property) && leaseActive(l, ym(2024, 1)) && !l.story && P(l.property).status === "active" && (P(l.property).opex.psf["5200"] ?? 0) > 0.3);
    const gu = guCands.filter((l) => occAvg(l.property, 2024) < 0.9 && occAvg(l.property, 2025) < 0.9).sort((a, b) => b.rsf - a.rsf)[0] ?? guCands.sort((a, b) => occAvg(a.property, 2025) - occAvg(b.property, 2025))[0]!;
    used.add(gu.property);
    add("recoveries", "gross-up misapplied", false, gu.property, [gu.id], { lease: gu.id, occ_2024: Math.round(occAvg(gu.property, 2024) * 1e4) / 1e4, occ_2025: Math.round(occAvg(gu.property, 2025) * 1e4) / 1e4 }, `${gu.id}: NNN lease with no gross-up clause (§3.6 Gross-Up: None) was grossed up in the 2024 and 2025 reconciliations: pool occupancy ${(occAvg(gu.property, 2024) * 100).toFixed(1)}% / ${(occAvg(gu.property, 2025) * 100).toFixed(1)}% was grossed up to 95% on variable costs (utilities, janitorial), and the gross-up was also applied to fixed costs (taxes, insurance). The recovery_reconciliations rows show gross_up_amount > 0 for a lease whose terms have no gross-up right.`);
    add("recoveries", "excluded cost in pool", false, "TPA-WSC", ["SR-24417"], {}, "TPA-WSC 2026 CAM pool includes the $412,000 roof replacement (capital and contractually excluded for retail tenants): 2026 YTD pool overstated.");
  }

  // ======================= DEBT
  {
    const singles = m.loans.filter((l) => l.kind === "mortgage" && l.status === "active" && !l.story && l.collateral.length === 1 && !used.has(l.collateral[0]!.property) && l.origination_date < "2025-06-01");
    const pickL = (pred: (l: Loan) => boolean): Loan => { const c = singles.filter((l) => !used.has(l.collateral[0]!.property) && pred(l)); const l = r.pick(c); used.add(l.collateral[0]!.property); return l; };
    // (a) matured and repaid with payoff letter
    const a = pickL(() => true);
    a.maturity_original = a.maturity_current = "2026-06-30"; a.extensions = []; a.status = "repaid"; a.amort_years = null;
    a.payoff = { date: "2026-06-30", amount_c: a.original_c, letter_date: "2026-06-19", refinanced_by: null, reason: "repaid at maturity from fund equity" };
    add("debt", "maturity passed - repaid (payoff letter)", false, a.collateral[0]!.property, [a.id], { maturity: "2026-06-30" }, `${a.id} matured 2026-06-30 and was repaid (payoff letter dated 2026-06-19; GL principal payoff 2026-06; balance zero).`);
    // (b) matured, extension executed
    const b = pickL((l) => l.rate.type === "fixed");
    b.maturity_original = "2026-09-30";
    b.amendments.push({ id: `${b.id}-A${b.amendments.length + 1}`, loan_id: b.id, seq: b.amendments.length + 1, kind: "extension", title: "Maturity Extension Agreement", drafted_date: "2026-08-20", signed_date: "2026-09-18", effective_date: "2026-09-30", recorded_date: "2026-10-06", executed: true, changes: [{ field: "maturity", old: "2026-09-30", new: "2027-09-30" }, { field: "fixed_rate", old: String(b.rate.fixed), new: String(roundTo((b.rate.fixed ?? 0.05) + 0.0075, 0.0005)) }] });
    add("debt", "maturity passed - extension executed", false, b.collateral[0]!.property, [b.id, `${b.id}-A${b.amendments.length}`], { maturity: "2026-09-30", new_maturity: "2027-09-30" }, `${b.id} original maturity 2026-09-30 passed; executed extension (signed 2026-09-18, recorded 2026-10-06) moves maturity to 2027-09-30 and raises the rate 75 bps.`);
    // (c) matured, no evidence
    const c = pickL(() => true);
    c.maturity_original = c.maturity_current = "2026-08-31"; c.extensions = []; c.status = "matured - unresolved";
    add("debt", "maturity passed - no evidence", false, c.collateral[0]!.property, [c.id], { maturity: "2026-08-31" }, `${c.id} matured 2026-08-31; no payoff letter, extension or forbearance exists; interest keeps posting and the balance is still recorded: status unresolved (presumed outstanding / in default).`);
    // extension notice missed / closing soon / control
    const fl = m.loans.filter((l) => l.kind === "mortgage" && l.status === "active" && l.rate.type === "floating" && l.extensions.length && !used.has(l.collateral[0]!.property));
    const d = fl[0]!, e = fl[1]!, f = fl[2];
    used.add(d.collateral[0]!.property); used.add(e.collateral[0]!.property);
    d.maturity_original = "2027-01-31"; d.extensions = [{ ...d.extensions[0]!, seq: 1, notice_window_open: "2026-08-01", notice_window_close: "2026-10-31", status: "expired unexercised" }];
    add("debt", "extension notice window missed", false, d.collateral[0]!.property, [d.id], { window_close: "2026-10-31", maturity: "2027-01-31" }, `${d.id}: extension notice window closed 2026-10-31 with no election; the loan now matures 2027-01-31 without an extension right. Tracker still shows the option as Available.`);
    add("tracker", "tracker-extension-stale", false, d.collateral[0]!.property, [d.id], { loan: d.id }, `Tracker Loan Master for ${d.id} still shows extension status Available after the window lapsed.`);
    e.maturity_original = "2027-03-31"; e.extensions = [{ ...e.extensions[0]!, seq: 1, notice_window_open: "2026-10-01", notice_window_close: "2026-12-31", status: "available" }];
    add("debt", "extension notice window closing soon", false, e.collateral[0]!.property, [e.id], { window_close: "2026-12-31", maturity: "2027-03-31" }, `${e.id}: extension notice window closes 2026-12-31 (27 days after today); maturity 2027-03-31; conditions ${JSON.stringify(e.extensions[0]!.conditions)}.`);
    if (f) add("debt", "extension window later (control)", true, f.collateral[0]!.property, [f.id], {}, `${f.id}: extension window opens after 2027-06: no near-term action.`); else skip();

    // covenant breach / near-breach with contract-specific definitions (threshold set from an estimate; answer key computes exact)
    const cov = m.loans.filter((l) => l.kind === "mortgage" && l.status === "active" && !l.story && l.amort_years === null && l.covenants[0]?.metric === "DSCR" && l.covenants[0].definition.debt_service_basis === "actual" && !used.has(l.collateral[0]!.property) && l.origination_date < "2024-01-01" && mIdx(l.maturity_original) > ym(2027, 12));
    const br = cov.find((l) => l.covenants[0]!.definition.noi_basis === "T3 annualized") ?? cov[0]!;
    br.covenants[0]!.definition = { noi_basis: "T3 annualized", reserves_deducted_psf: null, debt_service_basis: "actual", constant_rate: null, clause: "DSCR = Net Operating Income for the most recent three months multiplied by four / annualized actual Debt Service" };
    br.covenants[0]!.consequence = "cash trap";
    used.add(br.collateral[0]!.property);
    const big = bigActive(br.collateral[0]!.property)[0];
    if (big && mIdx(big.end) > ym(2027, 6)) { big.move_out = "2026-07-31"; setStatus(big); }
    add("debt", "covenant breach (T3 definition)", false, br.collateral[0]!.property, [br.id, ...(big ? [big.id] : [])], { loan: br.id, mode: "breach", test_month: "2026-09", target_ratio: 0.85, definition: "T3 annualized", threshold: br.covenants[0]!.threshold }, `${br.id}: Q3 2026 hit (largest tenant ${big?.id ?? ""} vacated 2026-07-31 plus a one-time environmental remediation expense in 2026-09) drives contract DSCR (T3 x4 NOI / actual debt service) at 2026-09-30 to ~${(0.85 * br.covenants[0]!.threshold).toFixed(2)}x vs the ${br.covenants[0]!.threshold}x minimum: BREACH (cash trap), while a generic T12 DSCR still passes.`);
    const nbs = cov.filter((l) => !used.has(l.collateral[0]!.property)).sort((a, b) => (a.original_c * (a.rate.fixed ?? 0.065)) / P(a.collateral[0]!.property).rsf - (b.original_c * (b.rate.fixed ?? 0.065)) / P(b.collateral[0]!.property).rsf);
    const nb = nbs[0];
    if (nb) {
      used.add(nb.collateral[0]!.property);
      const rsf = P(nb.collateral[0]!.property).rsf;
      const ds = nb.original_c * (nb.rate.fixed ?? 0.065);
      const psf = Math.min(0.75, Math.max(0.25, Math.round(((0.12 * ds) / 100 / rsf) * 20) / 20));
      nb.covenants[0]!.definition = { noi_basis: "T12 actual", reserves_deducted_psf: psf, debt_service_basis: "actual", constant_rate: null, clause: `DSCR = (T12 Net Operating Income less replacement reserves of $${psf.toFixed(2)} per rentable square foot) / actual Debt Service` };
      add("debt", "covenant definition with reserves (near-breach candidate)", false, nb.collateral[0]!.property, [nb.id], { loan: nb.id, mode: "near", test_month: "2026-09", target_margin: 0.02, reserves_psf: psf, threshold: nb.covenants[0]!.threshold }, `${nb.id}: contract DSCR deducts replacement reserves of $${psf.toFixed(2)}/RSF from T12 NOI. At 2026-09-30 the contractual DSCR is ~${(nb.covenants[0]!.threshold + 0.02).toFixed(2)}x vs the ${nb.covenants[0]!.threshold}x minimum (NEAR-BREACH, within 0.05x), while the generic T12 DSCR without reserves shows comfortable headroom. A 2026-09 supplemental property-tax bill drives the squeeze.`);
    } else skip(1);
    // wrong collateral code in accounting loan register
    const w = m.loans.find((l) => l.kind === "mortgage" && l.status === "active" && !l.story && !used.has(l.collateral[0]!.property))!;
    const wrong = active.find((p) => p.market === P(w.collateral[0]!.property).market && p.code !== w.collateral[0]!.property)?.code ?? active[0]!.code;
    add("debt", "loan record wrong collateral code", false, w.collateral[0]!.property, [w.id, wrong], { loan: w.id, recorded_code: wrong, correct_code: w.collateral[0]!.property }, `Accounting loan register lists ${w.id} collateral as ${wrong}; the loan agreement, mortgage and GL postings are on ${w.collateral[0]!.property}. Debt-by-property reports double count ${wrong} and omit ${w.collateral[0]!.property}.`);
    // construction: draws ahead of eligible costs; funding shortfall
    const cl = m.loans.filter((l) => l.kind === "construction");
    if (cl[0]) {
      const ds = m.draws.filter((x) => x.loan_id === cl[0]!.id && x.status === "funded").slice(2, 6);
      for (const x of ds) { x.requested_c = Math.round(x.requested_c * 1.45); x.approved_c = x.requested_c; x.funded_c = x.requested_c; }
      add("debt", "construction draws ahead of eligible costs", false, cl[0].collateral[0]!.property, [cl[0].id, ...ds.map((x) => x.id)], { loan: cl[0].id }, `${cl[0].id}: draws ${ds.map((x) => x.seq).join(", ")} funded 45% above the loan-to-cost share of eligible invoiced costs (cumulative funded exceeds LTC x eligible costs).`);
    } else skip(1);
    if (cl[1]) {
      const pr = m.projects.find((x) => x.id === cl[1]!.construction!.project_id)!;
      for (const ln of pr.lines) if (!ln.code.startsWith("99")) ln.revised_c = Math.round(ln.revised_c * 1.22);
      pr.forecast_completion = lastDay(mIdx(pr.forecast_completion) + 4);
      add("debt", "construction funding shortfall", false, pr.property, [cl[1].id, pr.id], { loan: cl[1].id, project: pr.id }, `${pr.id}: revised budget +22% with completion pushed 4 months; remaining cost to complete exceeds the undrawn commitment on ${cl[1].id} (equity gap).`);
    } else skip(1);
    add("debt", "rate cap expiring", false, "HOU-BRP", ["LN-02"], { expiry: "2027-01-31" }, "LN-02 rate cap (strike 4.50%) expires 2027-01-31, two months before the 2027-03-31 maturity; other caps expiring within 12 months are also listed in the loan records.");
    add("debt", "tracker vs documents maturity conflict", false, "DAL-TCO", ["LN-01", "LN-01-A1"], {}, "Tracker shows LN-01 maturity 2028-08-31 / Executed; the only extension document is an unsigned draft (executed: false, 2026-10-15); loan agreement and accounting say 2027-08-31.");
    add("tracker", "tracker-maturity-conflict", false, "DAL-TCO", ["LN-01"], { loan: "LN-01", tracker_maturity: "2028-08-31", tracker_status: "Executed", date: "2026-10-17", by: "Imogen Strand", note: "Extension executed per draft from lender counsel 10/15" }, "LN-01 tracker edit 2026-10-17 (maturity 2028-08-31, Executed) ahead of any signed document.");
    add("tracker", "tracker-loan-stale", false, "CLT-SQO", ["LN-05"], { loan: "LN-05", as_of: "2026-06-30" }, "Loan Master LN-05 balance/updates stop at 2026-06-30 (stale; amortizing loan).");
    // recent material change (last 90 days)
    const mod = m.loans.find((l) => l.kind === "mortgage" && l.status === "active" && l.rate.type === "floating" && !used.has(l.collateral[0]!.property))!;
    used.add(mod.collateral[0]!.property);
    mod.amendments.push({ id: `${mod.id}-A${mod.amendments.length + 1}`, loan_id: mod.id, seq: mod.amendments.length + 1, kind: "modification", title: "Loan Modification Agreement (spread reset)", drafted_date: "2026-10-02", signed_date: "2026-10-20", effective_date: "2026-11-01", recorded_date: "2026-10-24", executed: true, changes: [{ field: "spread", old: String(mod.rate.spread), new: String(roundTo((mod.rate.spread ?? 0.025) + 0.005, 0.0005)) }] });
    add("change", "loan term change in last 90 days", false, mod.collateral[0]!.property, [mod.id, `${mod.id}-A${mod.amendments.length}`], { effective: "2026-11-01", recorded: "2026-10-24" }, `${mod.id}: spread +50 bps by modification signed 2026-10-20, effective 2026-11-01, recorded 2026-10-24.`);
  }
  add("change", "lease amendment in last 90 days", false, "DAL-TCO", ["L-DAL-TCO-001", "L-DAL-TCO-001-A2"], {}, "Corvane Dallas Amendment No. 2 signed 2026-09-20, effective 2026-10-01: 50% abatement Oct 2026-Jan 2027 (billing halves; rent roll still shows full rent).");

  // ======================= CAPITAL & UNDERWRITING
  {
    const prs = m.projects.filter((x) => !x.loan_id && x.status === "In Progress" && !used.has(x.property));
    const over = prs[0];
    if (over) {
      used.add(over.property);
      for (const i of over.invoices) i.amount_c = Math.round(i.amount_c * 1.28);
      over.forecast_completion = lastDay(mIdx(over.planned_completion) + 5);
      add("capital", "project over budget and late", false, over.property, [over.id], {}, `${over.id}: invoiced cost running ~28% over the approved budget and forecast completion 5 months late.`);
    } else skip(1);
    const hold = prs.find((x) => x !== over && !used.has(x.property));
    if (hold) {
      used.add(hold.property);
      const cut = hold.invoices.length ? hold.invoices[Math.floor(hold.invoices.length / 3)]!.posted_date : hold.start;
      hold.invoices = hold.invoices.filter((i) => i.posted_date <= cut);
      hold.status = "On Hold"; hold.actual_completion = null;
      add("capital", "unspent commitments on hold", false, hold.property, [hold.id], { since: cut }, `${hold.id}: on hold since ${cut}; purchase orders remain committed but unbilled (unspent commitments).`);
    } else skip(1);
    const ok = m.projects.find((x) => x.status === "Complete" && !used.has(x.property));
    if (ok) add("capital", "project on budget (control)", true, ok.property, [ok.id], {}, `${ok.id}: delivered on time within budget.`); else skip();

  }
  {
    const seasoned = active.filter((p) => p.acquisition.date >= "2019-01-01" && p.acquisition.date <= "2023-06-30" && !used.has(p.code));
    skip(5 - seasoned.slice(0, 5).length);
    for (const p of seasoned.slice(0, 5)) {
      used.add(p.code);
      const ic = p.acquisition.ic;
      ic.lease_up_months = 9; ic.stabilized_occupancy = 0.96; ic.noi_y3_c = Math.round(ic.noi_y1_c * 1.24); ic.noi_y4_c = Math.round(ic.noi_y1_c * 1.28); ic.noi_y5_c = Math.round(ic.noi_y1_c * 1.32);
      ic.exit_cap = Math.round((ic.going_in_cap - 0.0025) * 10000) / 10000; ic.rate = Math.round((ic.rate - 0.0075) * 10000) / 10000; ic.capex_budget_c = Math.round(ic.capex_budget_c * 0.55);
      add("capital", "IC underwriting failed", false, p.code, [p.code, `IC-${p.code}`], { calibrate: "failed", noi_factor: 1.35 }, `${p.code}: IC assumed 9-month lease-up to 96%, NOI growing ~24% from year 1 to year 3 and an exit cap below the going-in cap; actual T12 NOI through 2026-10 is ~26% below the memo's NOI for the current hold year (fails the 85% test), and the latest appraisal cap rate is at least 75 bps wider than the memo exit cap (recurring optimism pattern: rent growth and cap-rate compression).`);
    }
    skip(2 - seasoned.filter((x) => !used.has(x.code)).slice(0, 2).length);
    for (const p of seasoned.filter((x) => !used.has(x.code)).slice(0, 2)) {
      used.add(p.code);
      const ic = p.acquisition.ic;
      ic.noi_y3_c = Math.round(ic.noi_y1_c * 1.02); ic.noi_y4_c = Math.round(ic.noi_y1_c * 1.04); ic.noi_y5_c = Math.round(ic.noi_y1_c * 1.06); ic.exit_cap = Math.round((ic.going_in_cap + 0.005) * 10000) / 10000; ic.capex_budget_c = Math.round(ic.capex_budget_c * 1.6);
      add("capital", "IC underwriting met (control)", true, p.code, [p.code, `IC-${p.code}`], { calibrate: "met", noi_factor: 0.88 }, `${p.code}: conservative IC case (NOI growth <= 3% to year 3, exit cap 50 bps above going-in, ample capex); actual T12 NOI beats the memo by ~14%.`);
    }
  }

  // ======================= OPS & GOVERNANCE
  add("ops", "JV fee wrong base", false, null, ["JV-TIDEWATER"], { fund: "JV-TIDEWATER", from: "2026-Q1", basis: "gross potential rent" }, "JV-Tidewater AM fees for 2026-Q1..Q3 computed on gross potential rent at market (including vacant space) instead of effective gross revenue per LLC Agreement §7.1: overbilled.");
  {
    const nw = m.projects.filter((x) => m.properties.find((p) => p.code === x.property)!.fund_id === "JV-NORTHWALL" && !x.loan_id);
    const hard = (x: (typeof nw)[number]): number => x.invoices.filter((i) => !i.line_code.startsWith("01-")).reduce((a, i) => a + i.amount_c, 0);
    const big = nw.sort((a, b) => hard(b) - hard(a))[0]!;
    const k = Math.max(1.0, (30000000 / 0.03) / Math.max(1, hard(big)));
    for (const i of big.invoices) { i.amount_c = Math.round(i.amount_c * k); i.retainage_c = Math.round(i.retainage_c * k); }
    for (const c0 of big.commitments) c0.amount_c = Math.round(c0.amount_c * k);
    for (const ln of big.lines) { ln.original_c = Math.round(ln.original_c * k); ln.revised_c = Math.round(ln.revised_c * k); }
    big.approved_budget_c = big.lines.reduce((a, l) => a + l.original_c, 0);
    add("ops", "JV CM fee over per-project cap", false, big.property, ["JV-NORTHWALL", big.id], { fund: "JV-NORTHWALL", project: big.id }, `JV-Northwall construction-management fees on ${big.id} were billed at 3% of all hard costs without the $250,000 per-project cap in the LLC Agreement CM-fee clause: cumulative CM fees on ${big.id} exceed $250,000; the excess is unsupported. Other Northwall projects stay under the cap.`);
  }
  add("ops", "JV AM fee cap applied (control)", true, null, ["JV-NORTHWALL"], {}, "JV-Northwall asset-management fee is correctly limited to the $1.2M annual cap ($300k/quarter).");
  {
    const tr = m.ownership.filter((o) => o.basis === "transfer amendment");
    const t = tr[0];
    if (t) add("ops", "ownership record lags legal transfer", false, null, [t.child_id, t.parent_id], { effective: t.from, recorded: t.recorded_at }, `${t.child_id} transferred effective ${t.from} by transfer amendment but accounting recorded it ${t.recorded_at}; fund-level reports between the dates attribute the asset to the old vehicle.`); else skip();

  }
  {
    const p1 = take((x) => x.type === "Industrial"), p2 = take((x) => x.type === "Office");
    add("tracker", "tracker-rsf-mismatch", false, p1.code, [p1.code], { tracker_rsf: p1.rsf + 24000 }, `${p1.code}: tracker Property List RSF ${p1.rsf + 24000} vs accounting/rent roll ${p1.rsf} (expansion counted in the tracker but not re-measured).`);
    add("tracker", "tracker-rsf-mismatch", false, p2.code, [p2.code], { tracker_rsf: Math.round(p2.rsf * 0.96 / 100) * 100 }, `${p2.code}: tracker RSF uses usable area (${Math.round(p2.rsf * 0.96 / 100) * 100}) vs rentable ${p2.rsf}.`);
    const sold = m.properties.find((p) => p.disposition && p.disposition.date >= "2024-01-01")!;
    add("tracker", "tracker-status-stale", false, sold.code, [sold.code], {}, `${sold.code} was sold ${sold.disposition!.date} (accounting Disposed, GL derecognized) but the tracker Property List still shows Active.`);
    add("tracker", "tracker-occupancy-stale", false, "DEN-SPI", ["DEN-SPI"], { last_month: "2026-06" }, "DEN-SPI tracker occupancy last updated for 2026-06.");
  }
  add("ops", "extraction scope failing", false, "DEN-SPI", ["DEN-SPI"], { scope: "rent_roll", last_ok: "2026-09" }, "DEN-SPI rent-roll export failing since 2026-10 (last successful rent roll 2026-09-30): any occupancy/rent conclusions for DEN-SPI after September are unsupported.");
  add("ops", "open period flatters budget", false, null, m.properties.filter((p) => p.last_closed === "2026-10").map((p) => p.code), {}, "Properties with 2026-11 still open have only ~45% of November vendor invoices posted: November actual-vs-budget looks favourable for reasons of timing, not performance.");
  {
    const cmp = m.properties.filter((p) => p.pm_firm_id === "PMF-CCR" && p.status === "active");
    const v = m.vendors.find((x) => x.pm_firm_id === "PMF-CCR" && (x.category === "HVAC" || x.category === "R&M")) ?? m.vendors.find((x) => x.category === "HVAC")!;
    add("ops", "incident-cluster", false, null, [v.id, "PMF-CCR", ...cmp.map((p) => p.code)], { pm_firm: "PMF-CCR", vendor: v.id, from: "2025-01-01", multiplier: 2.6 }, `Incidents at properties managed by Canyon Crest Realty Services (PMF-CCR) run ~2.6x the portfolio rate from 2025, concentrated in HVAC/roof/plumbing with vendor ${v.name}; confounder: building age also raises incident rates, so compare like-for-like ages before attributing cause.`);
  }
  add("tracker", "tracker-pipeline-unsupported", false, "DEN-LPT", ["L-DEN-LPT-004", "T-1604"], { lease: "L-DEN-LPT-004", stage: "Renewal — verbal yes / LOI out", note: "Sterling Ascent verbally agreed to renew; LOI out for signature" }, "Leasing pipeline shows Sterling Ascent (L-DEN-LPT-004, expires 2027-02-28) as 'Renewal — verbal yes / LOI out'; renewal notice deadline 2026-05-31 passed and no signed renewal or LOI exists.");
  add("tracker", "tracker-watchlist-note", false, "DAL-TCO", ["T-1001"], { tenant: "T-1001", from: "2026-05", status: "Watch — slow pay", note: "Corvane promised catch-up payment in December; relationship strong." }, "Tenant watchlist keeps Corvane at 'Watch — slow pay' with an optimistic note while 91+ arrears exceed $1.2M; no signed payment plan exists.");
  add("tracker", "review-snapshot-note", false, null, [], { period: "2026-10", note: "LN-01 extension executed (per Capital Markets) - maturity risk removed from watch list." }, "The 2026-10 portfolio review states the LN-01 extension is executed (it is not), removing a maturity risk that the 2026-09 package listed.");

  {
    const cands = m.leases.filter((l) => !l.story && l.status === "active" && l.rsf < 12000 && l.start < "2023-06-01" && mIdx(l.end) > ym(2027, 12) && !used.has(l.property) && m.properties.find((p) => p.code === l.property)!.type === "Retail");
    const l = cands[0]!;
    used.add(l.property);
    l.move_out = "2025-10-31"; setStatus(l);
    l.payment = { ...l.payment, kind: "written off", distress_from: "2025-04", stop_from: "2025-06", write_off: { date: "2026-02-20", amount_c: 999999999 } };
    add("forensic", "write-off after tenant default", false, l.property, [l.id, l.tenant_id], { lease: l.id, write_off_date: "2026-02-20" }, `${l.id}: tenant stopped paying from 2025-06, vacated 2025-10-31, and the full unpaid balance (Jun-Oct 2025 charges) was written off to Bad Debt on 2026-02-20 (credits.csv/write_offs.csv, GL 5700). Its AR history shows the slide through the 91+ bucket before the write-off.`);
    const c = cands.find((x) => x.property !== l.property && !used.has(x.property))!;
    used.add(c.property);
    c.payment = { ...c.payment, kind: "late", pay_day: 45 };
    add("forensic", "chronic late payer, fully collected (control)", true, c.property, [c.id, c.tenant_id], {}, `${c.id}: pays every invoice ~45 days late (31-60 bucket each month) but always in full: no write-off needed.`);
  }
  // ======================= ACCESS
  add("access", "restricted JV economics", false, null, ["JV-NORTHWALL", "JV-TIDEWATER"], {}, "JV partner economics (partner %, promote, fee terms) are restricted to executives (people with executive=true); asset managers may see property-level results only for their assigned properties.");
  // ======================= OVERLAPPING SIGNALS (Q37): NOI decline + rising 61+ AR + >=10% rent expiring in 12 months
  {
    const rentNow = (l: Lease): number => (leaseActive(l, MN) ? contractRent(l, MN) : 0);
    const hasNext = new Set(m.leases.filter((l) => l.renewal_of).map((l) => l.renewal_of!));
    const expShare = (code: string): number => {
      const ls = leasesOf(code).filter((l) => leaseActive(l, MN));
      const tot = ls.reduce((a, l) => a + rentNow(l), 0);
      return tot ? ls.filter((l) => l.end >= "2026-12-04" && l.end <= "2027-12-04" && !l.move_out).reduce((a, l) => a + rentNow(l), 0) / tot : 1;
    };
    /** Share of current rent from leases commencing Jul 2025 - Oct 2026 (would offset a decline). */
    const newRent = (code: string): number => {
      const ls = leasesOf(code).filter((l) => leaseActive(l, MN));
      const tot = ls.reduce((a, l) => a + rentNow(l), 0);
      return tot ? ls.filter((l) => l.start >= "2025-07-01" && l.start <= "2026-10-31").reduce((a, l) => a + rentNow(l), 0) / tot : 1;
    };
    const free = (l: Lease): boolean => !l.story && !hasNext.has(l.id) && leaseActive(l, ym(2025, 6)) && leaseActive(l, MN) && l.end > "2027-12-31" && l.payment.kind !== "written off" && l.payment.distress_from === null;
    const cands = active.filter((p) => !used.has(p.code) && p.acquisition.date < "2024-06-01" && expShare(p.code) < 0.06 && leasesOf(p.code).filter(free).length >= 3 && newRent(p.code) < 0.06).sort((a, b) => newRent(a.code) - newRent(b.code));
    const mk = (three: boolean): void => {
      const p = cands.find((x) => !used.has(x.code));
      if (!p) { skip(); return; }
      used.add(p.code);
      const ls = leasesOf(p.code).filter(free).sort((a, b) => rentNow(b) - rentNow(a));
      const tot = leasesOf(p.code).filter((l) => leaseActive(l, MN)).reduce((a, l) => a + rentNow(l), 0);
      // NOI: a top tenant (>= 12% of rent where possible) moves out 2026-06-30
      const out = ls.find((l) => rentNow(l) >= tot * 0.15 && rentNow(l) <= tot * 0.35) ?? ls[0]!;
      out.move_out = "2026-06-30"; setStatus(out);
      // delinquency: a tenant billing >= $13k/month stops paying from 2026-08
      const rest = ls.filter((l) => l !== out);
      const del = rest.find((l) => rentNow(l) + contractRecovery(l, MN) >= 1300000 && rentNow(l) < tot * 0.2) ?? rest[0]!;
      del.payment = { ...del.payment, kind: "stopped", distress_from: "2026-07", stop_from: "2026-08" };
      const recs = [p.code, out.id, del.id, del.tenant_id];
      let fact = `${p.code}: ${out.id} moved out 2026-06-30 (T3 NOI Aug-Oct 2026 down well over 5% vs Aug-Oct 2025); ${del.id} (${del.tenant_id}) stopped paying from 2026-08 (61+ AR rises from 0 at 2026-08-31 to two months of charges at 2026-11-30)`;
      if (three) {
        // rollover: the largest remaining leases expire within 12 months until >= 12% of in-place rent
        const tot2 = tot - rentNow(out);
        let acc = 0;
        for (const l of rest.filter((x) => x !== del)) {
          if (acc >= tot2 * 0.12) break;
          l.end = acc === 0 ? "2027-06-30" : "2027-09-30"; l.options = []; setStatus(l);
          acc += rentNow(l);
          recs.push(l.id);
        }
        fact += `; ${recs.slice(4).join(", ")} expire by 2027-09-30 (>= 12% of in-place base rent): ALL THREE SIGNALS.`;
      } else fact += `; under 5% of rent expires within 12 months: TWO of three signals (control for the three-signal ranking).`;
      add("ops", three ? "overlapping risk signals (NOI, delinquency, rollover)" : "two of three risk signals (control)", !three, p.code, recs, {}, fact);
    };
    mk(true); mk(true); mk(true); mk(false);
  }
  // ======================= VARIANT RESOLUTIONS (the variant's data removes the situation)
  const resolve = (pred: (x: SeedItem) => boolean, reason: string): void => { for (const x of items) if (pred(x)) x.resolved_in_variant = reason; };
  if (m.variant.corvanePaid) {
    resolve((x) => x.kind === "tracker-watchlist-note" && x.records.includes("T-1001"), "T-1001 paid all arrears on 2026-11-20; the watchlist's catch-up note proved right and the 2026-11-30 aging shows no balance.");
    const fam = items.find((x) => x.kind === "corporate family (confirmed)" && x.records.includes("T-1001"));
    if (fam) fam.fact = fam.fact.replace("T-1001 unpaid since 2026-04, T-2001 unpaid Oct-Nov 2026.", "T-1001 paid all arrears on 2026-11-20 (current at 2026-11-30); T-2001 unpaid Oct-Nov 2026.");
  }
  if (m.variant.extensionSigned) {
    resolve((x) => (x.kind === "tracker vs documents maturity conflict" || x.kind === "tracker-maturity-conflict") && x.records.includes("LN-01"), "LN-01 extension executed 2026-11-15: documents, accounting and tracker agree on 2028-08-31.");
    resolve((x) => x.kind === "review-snapshot-note" && String(x.params.note).includes("LN-01"), "The 2026-10 review (prepared 2026-11-19) correctly reports the LN-01 extension, executed 2026-11-15.");
  }
  if (m.variant.lateClose) resolve((x) => x.kind === "open period flatters budget", "2026-11 is closed for every property in this variant; no open-period timing effect.");
  void addDays; void cents;
}

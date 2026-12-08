/** Lenders, loans (story LN-01..LN-10 keep v1 terms), guaranties, amendments, extensions, covenants and balance schedules. */
import { type Rng, addDays, addMonths, firstDay, lastDay, mIdx, p2, roundTo, ym, ymStr } from "../lib.ts";
import { MN, TODAY } from "./econ.ts";
import { LENDER_NAMES } from "./names.ts";
import type { Covenant, Draw, ExtensionOption, Guaranty, Lender, Loan, LoanAmendment, Property, VariantFlags } from "./types.ts";

export const buildLenders = (): Lender[] => LENDER_NAMES.map(([name, kind], i) => ({ id: `LDR-${p2(i + 1)}`, name, kind }));
const lid = (name: string): string => `LDR-${p2(LENDER_NAMES.findIndex((x) => x[0] === name) + 1)}`;
const M = (d: number): number => Math.round(d * 100); // dollars -> cents

export interface LoanCtx {
  r: Rng; props: Property[]; v: VariantFlags;
  /** Market value (cents) of a property at a date. */
  valueAt(code: string, iso: string): number;
}

type DefBasis = Covenant["definition"];
const DEFS: DefBasis[] = [
  { noi_basis: "T12 actual", reserves_deducted_psf: null, debt_service_basis: "actual", constant_rate: null, clause: "DSCR = trailing-twelve-month Net Operating Income / actual Debt Service for the same period" },
  { noi_basis: "T3 annualized", reserves_deducted_psf: null, debt_service_basis: "actual", constant_rate: null, clause: "DSCR = Net Operating Income for the most recent three months multiplied by four / annualized actual Debt Service" },
  { noi_basis: "T12 actual", reserves_deducted_psf: 0.2, debt_service_basis: "actual", constant_rate: null, clause: "DSCR = (T12 Net Operating Income less replacement reserves of $0.20 per rentable square foot) / actual Debt Service" },
  { noi_basis: "T12 actual", reserves_deducted_psf: null, debt_service_basis: "constant 30-yr amortizing", constant_rate: 0.07, clause: "DSCR = T12 Net Operating Income / debt service computed on the outstanding principal at a 7.00% constant over a 30-year amortization" },
  { noi_basis: "T6 annualized", reserves_deducted_psf: 0.15, debt_service_basis: "actual", constant_rate: null, clause: "DSCR = (trailing-six-month NOI x 2, less reserves of $0.15/RSF) / annualized actual Debt Service" },
];

function covenant(loan: string, n: number, metric: Covenant["metric"], threshold: number, def: DefBasis, consequence: Covenant["consequence"], freq: Covenant["frequency"] = "quarterly"): Covenant {
  return { id: `${loan}-C${n}`, loan_id: loan, metric, threshold, direction: metric === "LTV" ? "<=" : ">=", frequency: freq, definition: { ...def, clause: metric === "Debt Yield" ? `Debt Yield = ${def.noi_basis} Net Operating Income / outstanding principal balance` : metric === "LTV" ? "LTV = outstanding principal / most recent appraised value" : def.clause }, consequence };
}

function blank(id: string, name: string, kind: Loan["kind"], lender: string, fund: Loan["fund_id"], borrower: string, orig: string, mat: string, amt: number): Loan {
  return {
    id, name, kind, borrower_entity_id: borrower, lender_id: lid(lender), fund_id: fund, collateral: [], original_c: amt, commitment_c: amt, origination_date: orig,
    maturity_original: mat, maturity_current: mat, rate: { type: "fixed", fixed: null, index: null, spread: null, floor: null }, amort_years: null, io_until: null,
    status: "active", payoff: null, amendments: [], extensions: [], covenants: [], guaranty_ids: [], rate_cap: null, cross_default_clause: null, construction: null, schedule: [], story: false,
  };
}
const fixed = (l: Loan, r: number): Loan => ((l.rate = { type: "fixed", fixed: r, index: null, spread: null, floor: null }), l);
const floating = (l: Loan, s: number, floor = 0): Loan => ((l.rate = { type: "floating", fixed: null, index: "1M Term SOFR", spread: s, floor }), l);

export interface LoanBuild { lenders: Lender[]; loans: Loan[]; guaranties: Guaranty[] }

export function buildLoans(ctx: LoanCtx): LoanBuild {
  const { r, props, v } = ctx;
  const loans: Loan[] = [];
  const P = (c: string): Property => props.find((p) => p.code === c)!;
  const single = (id: string, code: string, lender: string, amt: number, orig: string, mat: string): Loan => {
    const p = P(code);
    const l = blank(id, `${p.name} mortgage`, "mortgage", lender, p.fund_id, p.owner_entity_id, orig, mat, M(amt));
    l.collateral = [{ property: code, allocated_c: M(amt) }];
    loans.push(l);
    return l;
  };

  // ---------- story loans (v1 terms)
  {
    const l1 = floating(single("LN-01", "DAL-TCO", "Harborline National Bank", 48500000, "2022-08-31", "2027-08-31"), 0.0275);
    l1.story = true;
    l1.covenants.push(covenant("LN-01", 1, "DSCR", 1.25, DEFS[0]!, "cash sweep"));
    l1.extensions.push({ seq: 1, months: 12, fee_pct: 0.0025, conditions: { dscr_min: 1.35, debt_yield_min: null, ltv_max: null, no_default: true }, notice_window_open: "2027-02-28", notice_window_close: "2027-05-31", status: v.extensionSigned ? "exercised" : "available", election_date: v.extensionSigned ? "2026-11-15" : null });
    l1.amendments.push({
      id: "LN-01-A1", loan_id: "LN-01", seq: 1, kind: "extension", title: v.extensionSigned ? "First Extension Amendment" : "First Extension Amendment (draft)", drafted_date: "2026-10-15",
      signed_date: v.extensionSigned ? "2026-11-15" : null, effective_date: "2027-09-01", recorded_date: v.extensionSigned ? "2026-11-16" : null, executed: v.extensionSigned,
      changes: [{ field: "maturity", old: "2027-08-31", new: "2028-08-31" }],
    });
    const l2 = floating(single("LN-02", "HOU-BRP", "Cobalt Mutual Life", 31200000, "2022-03-31", "2027-03-31"), 0.031);
    l2.rate_cap = { provider: "Pembrook Derivatives Bank", strike: 0.045, notional_c: M(31200000), start: "2024-02-01", expiry: "2027-01-31", cost_c: M(412000) };
    l2.covenants.push(covenant("LN-02", 1, "DSCR", 1.2, DEFS[0]!, "cash trap"));
    const l3 = fixed(blank("LN-03", "Harborline industrial pool (PHX-SGL / ATL-CRD / CLT-ICX)", "pool", "Harborline National Bank", "FUND-III", "E-H3IND", "2022-05-31", "2029-05-31", M(74000000)), 0.0535);
    l3.collateral = [{ property: "PHX-SGL", allocated_c: M(30000000) }, { property: "ATL-CRD", allocated_c: M(24500000) }, { property: "CLT-ICX", allocated_c: M(19500000) }];
    l3.covenants.push(covenant("LN-03", 1, "DSCR", 1.3, DEFS[0]!, "event of default"));
    l3.cross_default_clause = "§9.3: a default under any other loan made by Lender to Borrower or any Borrower Affiliate with outstanding principal greater than $10,000,000 is an Event of Default hereunder.";
    loans.push(l3);
    fixed(single("LN-04", "DEN-LPT", "Granite Peak Bank", 41000000, "2021-11-30", "2028-11-30"), 0.0485).covenants.push(covenant("LN-04", 1, "DSCR", 1.2, DEFS[0]!, "cash sweep"));
    const l5 = fixed(single("LN-05", "CLT-SQO", "Sundial Capital Credit", 22750000, "2020-07-01", "2027-06-30"), 0.051);
    l5.amort_years = 25;
    l5.covenants.push(covenant("LN-05", 1, "DSCR", 1.25, DEFS[0]!, "cash sweep"));
    fixed(single("LN-06", "NSH-GWX", "Cumberland Trust Bank", 36400000, "2023-02-28", "2030-02-28"), 0.046).covenants.push(covenant("LN-06", 1, "DSCR", 1.25, DEFS[1]!, "cash trap"));
    const l7 = fixed(single("LN-07", "TPA-WSC", "Gulfline Bank", 18900000, "2019-10-01", "2029-09-30"), 0.0575);
    l7.amort_years = 30;
    l7.covenants.push(covenant("LN-07", 1, "DSCR", 1.2, DEFS[0]!, "cash sweep"));
    fixed(single("LN-08", "FTW-EFL", "Cobalt Mutual Life", 27300000, "2021-01-31", "2031-01-31"), 0.044).covenants.push(covenant("LN-08", 1, "DSCR", 1.25, DEFS[0]!, "cash trap"));
    floating(single("LN-09", "HOU-WCO", "Granite Peak Bank", 25600000, "2023-04-30", "2028-04-30"), 0.029).covenants.push(covenant("LN-09", 1, "DSCR", 1.2, DEFS[2]!, "cash sweep"));
    const l10 = fixed(single("LN-10", "DEN-SPI", "Sundial Capital Credit", 15800000, "2020-11-01", "2030-10-31"), 0.0595);
    l10.amort_years = 30;
    l10.covenants.push(covenant("LN-10", 1, "DSCR", 1.25, DEFS[0]!, "cash sweep"));
    for (const l of loans) l.story = true;
  }

  // historical predecessors of story loans (refinanced) and loans repaid at disposition
  let h = 1;
  const hist = (code: string, lender: string, amt: number, orig: string, mat: string, payoff: string, by: string | null, reason: string, rate: number): Loan => {
    const p = P(code);
    const l = fixed(blank(`LN-H${p2(h++)}`, `${p.name} acquisition loan`, "mortgage", lender, p.fund_id, p.owner_entity_id, orig, mat, M(amt)), rate);
    l.collateral = [{ property: code, allocated_c: M(amt) }];
    l.status = by ? "refinanced" : "repaid";
    l.payoff = { date: payoff, amount_c: M(amt), letter_date: addDays(payoff, -r.int(6, 15)), refinanced_by: by, reason };
    l.covenants.push(covenant(l.id, 1, "DSCR", 1.25, DEFS[0]!, "cash sweep", "annual"));
    loans.push(l);
    return l;
  };
  hist("DAL-TCO", "Keystone Ridge Bank", 44000000, "2019-07-15", "2024-07-31", "2022-08-31", "LN-01", "refinanced", 0.0395);
  hist("HOU-BRP", "Bellmont Federal Savings", 27500000, "2018-11-20", "2023-11-30", "2022-03-31", "LN-02", "refinanced", 0.0445);
  hist("DEN-LPT", "Meadowlark Bank", 36000000, "2017-06-28", "2022-06-30", "2021-11-30", "LN-04", "refinanced", 0.0405);

  // ---------- generated
  const LEND = LENDER_NAMES.map((x) => x[0]).filter((n) => !["Harborline National Bank"].includes(n));
  const storyCodes = new Set(loans.flatMap((l) => l.collateral.map((c) => c.property)));
  const active = props.filter((p) => p.status === "active" && !storyCodes.has(p.code) && p.code !== "PHX-CMS" && p.code !== "NSH-HVC");
  let n = 11;
  const nextId = (): string => `LN-${p2(n++)}`;
  const sofrAt = (iso: string): number => { const y = Number(iso.slice(0, 4)); return y <= 2021 ? 0.002 : y === 2022 ? 0.025 : y <= 2024 ? 0.052 : 0.043; };
  const fixedFor = (iso: string): number => roundTo(Math.max(0.0325, sofrAt(iso) * 0.55 + 0.032 + r.range(-0.002, 0.004)), 0.0005);
  const size = (codes: string[], orig: string, ltv: number): number => roundTo(codes.reduce((s, c) => s + ctx.valueAt(c, orig), 0) * ltv, 10000000);

  // pools (3 more)
  const used = new Set<string>();
  const pickPool = (fund: Property["fund_id"], types: Property["type"][], k: number, must: string[] = []): string[] => {
    const out = [...must];
    for (const p of active) if (out.length < k && p.fund_id === fund && types.includes(p.type) && !out.includes(p.code) && !used.has(p.code)) out.push(p.code);
    out.forEach((c) => used.add(c));
    return out;
  };
  const pool = (codes: string[], lender: string, orig: string, mat: string, rate: number, entity: string, name: string): Loan => {
    const p0 = P(codes[0]!);
    const amt = size(codes, orig, 0.55);
    const l = fixed(blank(nextId(), name, "pool", lender, p0.fund_id, entity, orig, mat, amt), rate);
    const tot = codes.reduce((s, c) => s + ctx.valueAt(c, orig), 0);
    let left = amt;
    l.collateral = codes.map((c, i) => {
      const a = i === codes.length - 1 ? left : roundTo((amt * ctx.valueAt(c, orig)) / tot, 100000);
      left -= a;
      return { property: c, allocated_c: a };
    });
    l.covenants.push(covenant(l.id, 1, "DSCR", 1.3, DEFS[3]!, "cash trap"), covenant(l.id, 2, "Debt Yield", 0.08, DEFS[0]!, "cash trap"));
    loans.push(l);
    return l;
  };
  const nwPool = pool(pickPool("JV-NORTHWALL", ["Industrial"], 4, ["KCY-MRD"]), "Harborline National Bank", "2022-09-29", "2029-09-30", 0.0565, "E-JVNW", "Harborline JV-Northwall industrial pool");
  nwPool.cross_default_clause = "§10.4: any Event of Default under another facility from Lender to Borrower or an Affiliate in excess of $10,000,000 constitutes an Event of Default.";
  pool(pickPool("CPIF", ["Retail"], 4), "Prairie State Life Insurance Co.", "2021-06-30", "2031-06-30", 0.0365, "E-HCPRET", "Prairie State CPIF retail pool");
  pool(pickPool("FUND-III", ["Industrial", "Office"], 3), "Westhaven Life Insurance", "2023-10-31", "2030-10-31", 0.0645, "E-F3", "Westhaven Fund III pool");

  // construction loans (3): projects.ts builds the matching projects (id CP-<code>-DEV)
  const consCands = [
    active.find((p) => p.fund_id === "JV-TIDEWATER" && p.type === "Life Science/Flex" && !used.has(p.code)),
    active.find((p) => p.fund_id === "FUND-III" && p.type === "Mixed-use" && !used.has(p.code)) ?? active.find((p) => p.fund_id === "FUND-III" && p.type === "Office" && !used.has(p.code)),
    active.find((p) => p.fund_id === "FUND-III" && p.type === "Industrial" && !used.has(p.code)),
  ].filter((x): x is Property => !!x);
  const consDates: [string, string][] = [["2024-04-30", "2027-04-30"], ["2024-10-31", "2027-10-31"], ["2025-03-31", "2028-03-31"]];
  consCands.forEach((p, i) => {
    used.add(p.code);
    const [o, m] = consDates[i]!;
    const commit = roundTo(ctx.valueAt(p.code, o) * r.range(0.22, 0.3), 10000000);
    const l = floating(blank(nextId(), `${p.name} construction loan`, "construction", ["Ironbridge Bank", "Keystone Ridge Bank", "Bluewater Capital Lending"][i]!, p.fund_id, p.owner_entity_id, o, m, 0), 0.0325 + i * 0.0025, 0.01);
    l.commitment_c = commit;
    l.collateral = [{ property: p.code, allocated_c: commit }];
    l.construction = { project_id: `CP-${p.code}-DEV`, retainage_pct: 0.1, interest_reserve_c: roundTo(commit * 0.06, 100000) };
    l.extensions.push({ seq: 1, months: 12, fee_pct: 0.005, conditions: { dscr_min: null, debt_yield_min: 0.075, ltv_max: 0.65, no_default: true }, notice_window_open: lastDay(mIdx(m) - 6), notice_window_close: lastDay(mIdx(m) - 3), status: "available", election_date: null });
    l.covenants.push(covenant(l.id, 1, "LTV", 0.65, DEFS[0]!, "additional collateral", "annual"));
    l.rate_cap = { provider: "Pembrook Derivatives Bank", strike: 0.045, notional_c: commit, start: o, expiry: i === 0 ? "2027-01-31" : m, cost_c: roundTo(commit * 0.006, 100) };
    loans.push(l);
  });

  // singles
  const lever: Record<Property["fund_id"], number> = { "FUND-II": 0.6, "FUND-III": 0.65, CPIF: 0.25, "JV-NORTHWALL": 0.55, "JV-TIDEWATER": 0.55 };
  for (const p of active) {
    if (used.has(p.code) || !r.chance(lever[p.fund_id])) continue;
    used.add(p.code);
    const floatLoan = r.chance(0.32);
    const termY = floatLoan ? 3 : r.pick([5, 7, 7, 10, 10]);
    const matM = ym(2027, 1) + r.int(0, 83);
    let origM = matM - termY * 12;
    const acqM = mIdx(p.acquisition.date);
    if (origM < acqM) origM = acqM;
    if (origM > ym(2026, 6)) origM = Math.max(acqM, ym(2026, 6) - r.int(0, 30));
    const orig = lastDay(origM);
    const mat = lastDay(Math.max(matM, origM + 24));
    const amt = size([p.code], orig, r.range(0.48, 0.64));
    const l = blank(nextId(), `${p.name} mortgage`, "mortgage", r.pick(LEND), p.fund_id, p.owner_entity_id, orig, mat, amt);
    l.collateral = [{ property: p.code, allocated_c: amt }];
    if (floatLoan) {
      floating(l, roundTo(r.range(0.022, 0.034), 0.0005), 0.005);
      l.extensions = [1, 2].map((s): ExtensionOption => ({ seq: s, months: 12, fee_pct: 0.0025, conditions: { dscr_min: r.pick([1.2, 1.25, 1.3]), debt_yield_min: r.chance(0.5) ? 0.08 : null, ltv_max: null, no_default: true }, notice_window_open: lastDay(mIdx(mat) + 12 * (s - 1) - 4), notice_window_close: lastDay(mIdx(mat) + 12 * (s - 1) - 1), status: "available", election_date: null }));
      const capExp = addMonths(orig, r.pick([24, 36]));
      l.rate_cap = { provider: r.pick(["Pembrook Derivatives Bank", "Calder Hedging Partners"]), strike: roundTo(r.range(0.035, 0.05), 0.0025), notional_c: amt, start: orig, expiry: lastDay(mIdx(capExp)), cost_c: roundTo(amt * r.range(0.003, 0.012), 100) };
    } else {
      fixed(l, fixedFor(orig));
      if (r.chance(0.35)) { l.amort_years = r.pick([25, 30]); l.io_until = r.chance(0.5) ? lastDay(origM + 24) : null; }
    }
    const def = r.pick(DEFS);
    l.covenants.push(covenant(l.id, 1, "DSCR", r.pick([1.15, 1.2, 1.25, 1.3, 1.35]), def, r.pick(["cash sweep", "cash trap", "event of default"])));
    if (r.chance(0.3)) l.covenants.push(covenant(l.id, 2, "Debt Yield", r.pick([0.075, 0.08, 0.085, 0.09]), def, "cash trap"));
    loans.push(l);
  }

  // mezzanine on two levered singles
  const mezzOn = loans.filter((l) => l.kind === "mortgage" && !l.story && l.status === "active" && l.origination_date >= "2022-01-01").slice(0, 2);
  for (const s of mezzOn) {
    const p = P(s.collateral[0]!.property);
    const amt = roundTo(s.original_c * 0.18, 10000000);
    const l = fixed(blank(nextId(), `${p.name} mezzanine loan`, "mezzanine", r.pick(["Northgate Debt Partners", "Tamarack Credit Fund"]), p.fund_id, `E-${p.code}-MEZZ`, s.origination_date, s.maturity_original, amt), roundTo(r.range(0.095, 0.115), 0.0025));
    l.collateral = [{ property: p.code, allocated_c: amt }];
    l.covenants.push(covenant(l.id, 1, "LTV", 0.75, DEFS[0]!, "event of default", "annual"));
    loans.push(l);
  }

  // subscription line (Fund III)
  {
    const l = floating(blank(nextId(), "Fund III subscription credit facility", "subscription line", "Keystone Ridge Bank", "FUND-III", "E-F3", "2021-03-01", "2025-03-31", 0), 0.0185);
    l.commitment_c = M(150000000);
    l.maturity_current = "2027-03-31";
    l.amendments.push({ id: `${l.id}-A1`, loan_id: l.id, seq: 1, kind: "extension", title: "Second Amendment to Credit Agreement (maturity extension)", drafted_date: "2025-02-10", signed_date: "2025-03-14", effective_date: "2025-03-31", recorded_date: "2025-03-20", executed: true, changes: [{ field: "maturity", old: "2025-03-31", new: "2027-03-31" }] });
    l.covenants.push({ id: `${l.id}-C1`, loan_id: l.id, metric: "LTV", threshold: 0.9, direction: "<=", frequency: "quarterly", definition: { noi_basis: "in-place annualized", reserves_deducted_psf: null, debt_service_basis: "interest only", constant_rate: null, clause: "Borrowing base: outstanding advances may not exceed 90% of uncalled capital commitments of Included Investors" }, consequence: "event of default" });
    loans.push(l);
  }

  // repaid at disposition
  for (const p of props.filter((x) => x.status === "disposed")) {
    const orig = p.acquisition.date;
    const amt = size([p.code], orig, r.range(0.5, 0.62));
    const l = fixed(blank(`LN-H${p2(h++)}`, `${p.name} mortgage`, "mortgage", r.pick(LEND), p.fund_id, p.owner_entity_id, orig, lastDay(mIdx(orig) + 120), amt), fixedFor(orig));
    l.collateral = [{ property: p.code, allocated_c: amt }];
    l.status = "repaid";
    l.payoff = { date: p.disposition!.date, amount_c: amt, letter_date: addDays(p.disposition!.date, -r.int(5, 12)), refinanced_by: null, reason: "repaid at sale" };
    l.covenants.push(covenant(l.id, 1, "DSCR", 1.25, DEFS[0]!, "cash sweep", "annual"));
    loans.push(l);
  }

  // generic historical modifications (some recorded late)
  for (const l of loans.filter((x) => x.kind === "mortgage" && !x.story && x.status === "active" && x.origination_date < "2024-06-01")) {
    if (!r.chance(0.18)) continue;
    const effM = Math.min(MN - 6, mIdx(l.origination_date) + r.int(12, 30));
    const eff = firstDay(effM);
    const signed = addDays(eff, -r.int(5, 40));
    const rec = addDays(eff, r.chance(0.25) ? r.int(45, 160) : r.int(0, 12));
    const changes: LoanAmendment["changes"] = [];
    if (l.rate.type === "fixed") changes.push({ field: "fixed_rate", old: String(l.rate.fixed), new: String(roundTo(l.rate.fixed! + 0.0025, 0.0005)) });
    else changes.push({ field: "spread", old: String(l.rate.spread), new: String(roundTo(l.rate.spread! + 0.0025, 0.0005)) });
    l.amendments.push({ id: `${l.id}-A${l.amendments.length + 1}`, loan_id: l.id, seq: l.amendments.length + 1, kind: "modification", title: "First Loan Modification Agreement", drafted_date: addDays(signed, -20), signed_date: signed, effective_date: eff, recorded_date: rec, executed: true, changes });
  }

  // guaranties
  const guaranties: Guaranty[] = [];
  let g = 1;
  for (const l of loans) {
    const add = (kind: Guaranty["kind"], cap: number | null): void => {
      const id = `G-${String(g++).padStart(3, "0")}`;
      guaranties.push({ id, kind, guarantor_entity_id: "E-HPOP", loan_id: l.id, lease_id: null, cap_c: cap, signed_date: l.origination_date, burn_down: null });
      l.guaranty_ids.push(id);
    };
    if (l.kind !== "subscription line") add("recourse carve-out", null);
    if (l.kind === "construction") { add("completion", null); add("payment", roundTo(l.commitment_c * 0.25, 100000)); }
    if (l.kind === "mortgage" && l.rate.type === "floating" && !l.story && r.chance(0.15)) add("payment", roundTo(l.original_c * 0.15, 100000));
  }
  void TODAY; void ymStr;
  return { lenders: buildLenders(), loans, guaranties };
}

// ---------------- schedules
export function maturityNow(l: Loan): string {
  let m = l.maturity_original;
  for (const a of [...l.amendments].sort((x, y) => x.seq - y.seq)) if (a.executed) for (const c of a.changes) if (c.field === "maturity") m = c.new;
  return m;
}

export function rateAt(l: Loan, m: number, sofr: Record<string, number>): number {
  let fixedR = l.rate.fixed, spread = l.rate.spread;
  for (const a of l.amendments) if (a.executed && mIdx(a.effective_date) <= m) for (const c of a.changes) {
    if (c.field === "fixed_rate") fixedR = Number(c.new);
    if (c.field === "spread") spread = Number(c.new);
  }
  if (l.rate.type === "fixed") return fixedR!;
  const idx = Math.max(sofr[ymStr(m)] ?? 0.0405, l.rate.floor ?? 0);
  return Math.round((idx + spread!) * 1e6) / 1e6;
}

/** Monthly balance schedule from the first full month after origination to payoff or `last`. */
export function buildSchedule(l: Loan, draws: Draw[], sofr: Record<string, number>, last = MN): void {
  const o = mIdx(l.origination_date) + (l.origination_date.endsWith("-01") ? 0 : 1);
  const end = l.payoff ? Math.min(mIdx(l.payoff.date), last) : last;
  const dByM = new Map<number, number>();
  for (const d of draws) if (d.loan_id === l.id && d.funded_date) dByM.set(mIdx(d.funded_date), (dByM.get(mIdx(d.funded_date)) ?? 0) + d.funded_c);
  let bal = l.kind === "construction" || l.kind === "subscription line" ? 0 : l.original_c;
  if (l.kind === "construction" || l.kind === "subscription line") l.original_c = 0;
  const amortStart = l.io_until ? mIdx(l.io_until) + 1 : o;
  const matM = mIdx(maturityNow(l));
  l.schedule = [];
  for (let m = o; m <= end; m++) {
    const rate = rateAt(l, m, sofr);
    const interest = Math.round((bal * rate) / 12);
    let principal = 0;
    if (l.amort_years && m >= amortStart && bal > 0) {
      const nLeft = l.amort_years * 12 - (m - amortStart);
      const i = rate / 12;
      principal = Math.min(bal, Math.round((bal * i) / (Math.pow(1 + i, nLeft) - 1)));
    }
    const draw = dByM.get(m) ?? 0;
    let close = bal - principal + draw;
    if (l.payoff && m === mIdx(l.payoff.date)) { principal += close; close = 0; }
    l.schedule.push({ month: ymStr(m), open_c: bal, rate, interest_c: interest, principal_c: principal, draw_c: draw, close_c: close });
    bal = close;
    void matM;
  }
  if (l.payoff) l.payoff.amount_c = l.schedule.length ? l.schedule[l.schedule.length - 1]!.principal_c : l.original_c;
}

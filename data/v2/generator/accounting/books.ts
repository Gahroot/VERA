/**
 * Property books, Dec 2023 - Nov 2026: tenant billing, cash receipts, credits, write-offs, opex (AP), taxes, insurance,
 * management fees, debt service, capex, depreciation, dispositions and treasury sweeps. Every journal balances.
 */
import { addDays, dateAdd, dayOf, daysIn, firstDay, lastDay, mIdx, monthOf, ymStr, yearOf } from "../lib.ts";
import { AR0, GL0, MN, POOL_ACCTS, TODAY, concessionAmt, contractRecovery, contractRent, leaseActive, opexAnnual, poolAnnual } from "../model/econ.ts";
import type { Lease, Loan, Model, Property, Vendor } from "../model/types.ts";
import { COA, OPEX_VENDOR_CAT } from "./coa.ts";
import { seedsOf } from "../seeds/types.ts";
import { type Aging, LeaseAR } from "./ar.ts";
import { type Line, Ledger } from "./ledger.ts";
import { type FeeAlloc, type FeeInvoice, computeFees } from "./fees.ts";

export interface InvoiceRow { invoice_id: string; invoice_date: string; period: string; property: string; tenant_id: string; lease_id: string; charge_code: string; account: string; description: string; amount: number; journal_id: string }
export interface ReceiptRow { receipt_id: string; receipt_date: string; posted_date: string; period: string; property: string; tenant_id: string; lease_id: string; amount: number; applied_amount: number; unapplied_amount: number; method: string; status: string; reversal_of: string; applied_to: string; journal_id: string }
export interface AdjRow { id: string; date: string; period: string; property: string; tenant_id: string; lease_id: string; account: string; reason: string; amount: number; journal_id: string; approved_by: string }
export interface APRow { property: string; vendor_id: string; vendor: string; invoice_no: string; invoice_date: string; posted_date: string; period: string; account: string; description: string; amount: number; status: string; paid_date: string; journal_id: string }
export interface AgingRow { as_of: string; tenant_id: string; property: string; lease_ids: string; aging: Aging }
export interface RentRollRow { as_of: string; property: string; unit: string; suite_id: string; lease_id: string; tenant_id: string; status: string; area_sf: number; monthly_base_rent: number; annual_rent_psf: string; monthly_recoveries: number; lease_from: string; lease_to: string }
export interface CloseRow { period: string; property: string; status: string; closed_at: string; closed_by: string }

export interface Books {
  ledger: Ledger; ar: Map<string, LeaseAR>;
  invoices: Map<number, InvoiceRow[]>; receipts: Map<number, ReceiptRow[]>; credits: AdjRow[]; writeoffs: AdjRow[]; ap: APRow[];
  aging: Map<number, AgingRow[]>; rentRolls: Map<number, RentRollRow[]>; close: CloseRow[];
  fees: FeeInvoice[];
  pools: PoolRow[]; recons: ReconRow[];
}
export interface PoolRow { property: string; year: number; scope: string; pool: string; account: string; actual_amount: number; excluded_amount: number; eligible_amount: number; occupancy_avg: number; gross_up_amount: number }
export interface ReconRow { property: string; year: number; lease_id: string; tenant_id: string; pool: string; method: string; pro_rata_share: number; months_occupied: number; pool_eligible: number; gross_up_amount: number; base_year: string; base_year_amount: number; cap_amount: number | null; admin_fee: number; tenant_share_due: number; estimates_billed: number; balance_due: number; status: string; invoice_id: string; billed_date: string }

const ym0 = (y: number): number => y * 12;
const NOI_ACCTS = COA.filter((a) => a.in_noi).map((a) => a.code);
const push = <T>(m: Map<number, T[]>, k: number, v: T): void => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const ymk = (m: number): string => ymStr(m).replace("-", "");
const SOUTH = new Set(["TX", "AZ", "FL", "GA"]);
const liabAcct = (l: Loan): string => (l.kind === "construction" ? "2510" : l.kind === "mezzanine" ? "2520" : "2500");

/** Split x across a loan's collateral by allocation (last property takes the rounding remainder). */
function share(l: Loan, x: number, code: string): number {
  const tot = l.collateral.reduce((s, c) => s + c.allocated_c, 0);
  let acc = 0;
  for (let i = 0; i < l.collateral.length; i++) {
    const c = l.collateral[i]!;
    const a = i === l.collateral.length - 1 ? x - acc : Math.round((x * c.allocated_c) / (tot || 1));
    if (c.property === code) return a;
    acc += a;
  }
  return 0;
}

function season(p: Property, acct: string, m: number): number {
  const mo = monthOf(m);
  if (acct === "5200") return SOUTH.has(p.state) ? ([6, 7, 8, 9].includes(mo) ? 1.3 : [12, 1, 2].includes(mo) ? 0.82 : 0.94) : ([12, 1, 2].includes(mo) ? 1.28 : [6, 7, 8].includes(mo) ? 1.08 : 0.86);
  if (acct === "5320") return mo >= 4 && mo <= 10 ? 1.29 : 0.6;
  if (acct === "5340") return ({ 12: 2.9, 1: 3.6, 2: 3.6, 3: 1.9 } as Record<number, number>)[mo] ?? 0;
  return 1;
}

export function buildBooks(model: Model): Books {
  const L = new Ledger();
  const B: Books = { ledger: L, ar: new Map(), invoices: new Map(), receipts: new Map(), credits: [], writeoffs: [], ap: [], aging: new Map(), rentRolls: new Map(), close: [], fees: computeFees(model), pools: [], recons: [] };
  const feeBy = new Map<string, FeeAlloc[]>();
  for (const f of B.fees) for (const a of f.allocations) feeBy.set(a.property, [...(feeBy.get(a.property) ?? []), a]);
  const vendorsByCat = new Map<string, Vendor[]>();
  for (const v of model.vendors) vendorsByCat.set(v.category, [...(vendorsByCat.get(v.category) ?? []), v]);
  const vname = new Map(model.vendors.map((v) => [v.id, v.name] as const));
  for (const f of model.firms) vname.set(f.id, f.name);
  const accountants = model.people.filter((p) => p.role === "Accountant").map((p) => p.id);
  const leasesBy = new Map<string, Lease[]>();
  for (const l of model.leases) leasesBy.set(l.property, [...(leasesBy.get(l.property) ?? []), l]);

  const SD = (k: string) => seedsOf(model.seeds, k);
  const P_ = (x: { params: Record<string, unknown> }, k: string): string => String(x.params[k]);
  const sx = {
    esc: new Map(SD("unbilled escalation").map((x) => [P_(x, "lease"), x] as const)),
    burn: new Map(SD("missed free-rent burn-off").map((x) => [P_(x, "lease"), x] as const)),
    vacant: new Map(SD("billing on vacant suite").map((x) => [P_(x, "lease"), mIdx(`${P_(x, "through")}-01`)] as const)),
    noBill: new Map(SD("occupied suite without billing").map((x) => [P_(x, "lease"), mIdx(`${P_(x, "from")}-01`)] as const)),
    unapplied: new Map(SD("unapplied cash").map((x) => [P_(x, "lease"), mIdx(`${P_(x, "month")}-01`)] as const)),
    dup: new Map([...SD("duplicate charge"), ...SD("duplicate charge credited next month (control/timing)")].map((x) => [P_(x, "lease"), x] as const)),
    capIgnore: new Set(SD("CAM cap not applied").map((x) => P_(x, "lease"))),
    baseYear: new Map(SD("base-year error").map((x) => [P_(x, "lease"), Number(x.params.used_base_year)] as const)),
    grossUp: new Set(SD("gross-up misapplied").map((x) => P_(x, "lease"))),
    icWrong: new Map(SD("intercompany does not net").map((x) => [x.property!, mIdx(`${P_(x, "from")}-01`)] as const)),
  };
  const escrowLoans = new Set(model.loans.filter((l) => l.kind === "mortgage" || l.kind === "pool").filter((l) => model.rng(`escrow:${l.id}`).chance(0.7)).map((l) => l.id));
  model.properties.forEach((p, pi) => {
    const acq = mIdx(p.acquisition.date);
    const sale = p.disposition ? mIdx(p.disposition.date) : null;
    if (sale !== null && sale < GL0) return;
    const start = Math.max(GL0, acq);
    const end = sale ?? MN;
    const lastClosed = mIdx(`${p.last_closed}-01`);
    const r = model.rng(`books:${p.code}`);
    const acc = accountants[pi % accountants.length]!;
    const leases = leasesBy.get(p.code) ?? [];
    const loans = model.loans.filter((l) => l.kind !== "subscription line" && l.collateral.some((c) => c.property === p.code));
    const projects = model.projects.filter((x) => x.property === p.code);
    const vend = (acct: string): Vendor => {
      const list = vendorsByCat.get(OPEX_VENDOR_CAT[acct] ?? "R&M")!;
      const local = list.filter((v) => v.markets.includes(p.market));
      const pool = local.length ? local : list;
      return pool[(pi * 7 + Number(acct)) % pool.length]!;
    };
    const post = (m: number, date: string, source: string, lines: Line[], by = acc, extra: { adjustment?: boolean; reversal_of?: string; effective?: string } = {}): string =>
      L.post({ property: p.code, period: m, posting_date: date, source, entered_by: by, ...(extra.effective ? { effective_date: extra.effective } : {}), ...(extra.adjustment ? { adjustment: true } : {}), ...(extra.reversal_of ? { reversal_of: extra.reversal_of } : {}) }, lines);
    const arOf = (l: Lease): LeaseAR => { let a = B.ar.get(l.id); if (!a) { a = new LeaseAR(); B.ar.set(l.id, a); } return a; };

    // ---------- opening / acquisition
    const ac = p.acquisition;
    const bldgMonthly = (): number => Math.round((L.balance(p.code, "1510") + L.balance(p.code, "1520") + L.balance(p.code, "1550")) / 468);
    let premium = opexAnnual(p, "5100", yearOf(start));
    {
      const lines: Line[] = [
        { account: "1500", amount: ac.land_c, description: "Land (acquisition allocation)" },
        { account: "1510", amount: ac.building_c, description: "Building (acquisition allocation)" },
        { account: "1520", amount: ac.site_improvements_c, description: "Site improvements (acquisition allocation)" },
        { account: "1530", amount: ac.intangibles_c, description: "Acquired lease intangibles" },
      ];
      const cash = 25000000;
      lines.push({ account: "1010", amount: cash, description: "Operating cash" });
      let src = "Acquisition";
      if (acq < start) {
        src = "Conversion";
        const held = start - acq;
        const capex = Math.round((ac.ic.capex_budget_c * Math.min(1, held / 36) * 0.8) / 100) * 100;
        lines.push({ account: "1550", amount: capex, description: "Capital improvements to date (conversion)" });
        const dep = Math.round(((ac.building_c + ac.site_improvements_c) * held) / 468 + (capex * held) / 936 + (ac.intangibles_c * Math.min(held, 84)) / 84);
        lines.push({ account: "1590", amount: -dep, description: "Accumulated depreciation & amortization (conversion)" });
        const renewM = p.opex.insurance_renewal_month;
        const monthsLeft = ((renewM - 1 - (start % 12) + 12) % 12) || 12;
        premium = opexAnnual(p, "5100", yearOf(start) - (monthOf(start) < renewM ? 1 : 0));
        lines.push({ account: "1300", amount: Math.round((premium * monthsLeft) / 12), description: "Prepaid insurance (conversion)" });
        for (const l of loans) {
          if (mIdx(l.origination_date) >= start) continue;
          const e = l.schedule.find((x) => x.month === ymStr(start));
          if (!e || e.open_c === 0) continue;
          lines.push({ account: liabAcct(l), amount: -share(l, e.open_c, p.code), description: `${l.id} principal outstanding (conversion)`, reference: l.id });
        }
      }
      const tot = lines.reduce((s, x) => s + x.amount, 0);
      lines.push({ account: src === "Conversion" ? "3000" : "3100", amount: -tot, description: src === "Conversion" ? "Partners' capital (conversion)" : "Equity contribution for acquisition" });
      post(start, src === "Conversion" ? firstDay(start) : p.acquisition.date, src, lines, "FIN-01");
    }

    const apOpen: APRow[] = [];
    const queue = new Map<string, { date: string; amount: number | "ALL"; kind: string }[]>();
    const skipNext = new Set<string>();
    let rcSeq = 0, adjSeq = 0;
    let lockboxJe = "", lockboxAmt = 0;
    const monthEndRev: { m: number; jid: string; lines: Line[] }[] = [];
    const estBilled = new Map<string, number>();
    const occByM = new Map<number, number>();
    const escrowed = loans.some((l) => l.kind !== "mezzanine" && escrowLoans.has(l.id));
    const tilcRes = p.type !== "Industrial" && p.type !== "Retail";

    const poolActual = (y: number, pool: "CAM" | "TAX" | "INS", upto = 11): Map<string, number> => {
      const out = new Map<string, number>();
      for (const a of POOL_ACCTS[pool]) { let v = 0; for (let k = 0; k <= upto; k++) v += L.activity(p.code, a, ym0(y) + k); if (v) out.set(a, v); }
      return out;
    };
    const recon = (y: number, m: number): void => {
      const occ = [...Array(12).keys()].reduce((s, k) => s + (occByM.get(ym0(y) + k) ?? 0), 0) / 12;
      const pools = new Map<string, { eligible: number; grossUp: number }>();
      for (const pool of ["CAM", "TAX", "INS"] as const) {
        const act = poolActual(y, pool);
        let eligible = 0, gu = 0;
        for (const [a, v] of act) {
          eligible += v;
          const g = (a === "5200" || a === "5310") && occ < 0.95 && occ > 0 ? Math.round(v * (0.95 / occ) - v) : 0;
          gu += g;
          B.pools.push({ property: p.code, year: y, scope: "Full year", pool, account: a, actual_amount: v, excluded_amount: 0, eligible_amount: v, occupancy_avg: occ, gross_up_amount: g });
        }
        pools.set(pool, { eligible, grossUp: gu });
      }
      const rd = dayOf(m, 15);
      for (const l of leases) {
        if (l.recovery.method === "none" || l.recovery.method === "fixed CAM" || l.recovery.pools.length === 0) continue;
        const mo = [...Array(12).keys()].filter((k) => leaseActive(l, ym0(y) + k)).length;
        if (!mo) continue;
        let net = 0;
        const rows: ReconRow[] = [];
        for (const pool of l.recovery.pools) {
          const pl = pools.get(pool)!;
          const share = l.recovery.pro_rata_share;
          // seeded misapplication: no gross-up right, yet variable costs grossed up and fixed pools (TAX/INS) grossed up too
          const gu = l.recovery.gross_up_pct ? pl.grossUp : sx.grossUp.has(l.id) ? (pool === "CAM" ? pl.grossUp : occ > 0 && occ < 0.95 ? Math.round(pl.eligible * (0.95 / occ) - pl.eligible) : 0) : 0;
          const base = l.recovery.method === "base year" ? poolAnnual(p, pool, Math.max(sx.baseYear.get(l.id) ?? l.recovery.base_year ?? y, 2015)) : 0;
          let due = Math.max(0, pl.eligible + gu - base) * share * (mo / 12);
          let cap: number | null = null;
          if (pool === "CAM" && l.recovery.cam_cap && !sx.capIgnore.has(l.id)) {
            const c = l.recovery.cam_cap;
            cap = Math.round(poolAnnual(p, "CAM", c.base_year) * Math.pow(1 + c.pct, y - c.base_year) * share * (mo / 12));
            due = Math.min(due, cap);
          }
          const admin = pool === "CAM" ? Math.round(due * l.recovery.admin_fee_pct) : 0;
          const dueC = Math.round(due) + admin;
          const billed = estBilled.get(`${l.id}|${y}|${pool}`) ?? 0;
          net += dueC - billed;
          rows.push({ property: p.code, year: y, lease_id: l.id, tenant_id: l.tenant_id, pool, method: l.recovery.method, pro_rata_share: share, months_occupied: mo, pool_eligible: pl.eligible, gross_up_amount: gu, base_year: l.recovery.base_year ? String(l.recovery.base_year) : "", base_year_amount: base, cap_amount: cap, admin_fee: admin, tenant_share_due: dueC, estimates_billed: billed, balance_due: dueC - billed, status: "", invoice_id: "", billed_date: "" });
        }
        let status = "Billed", inv = `REC-${l.id}-${y}`;
        if (Math.abs(net) < 5000) { status = "Waived (below $50 threshold)"; inv = ""; }
        else if (!leaseActive(l, m)) { status = "Unbilled - tenant vacated"; inv = ""; }
        else {
          const ar = arOf(l);
          if (net > 0) {
            const fromPre = ar.bill(inv, rd, net);
            const lines: Line[] = [{ account: "1200", amount: net, description: `${y} recovery reconciliation`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv }, { account: "4150", amount: -net, description: `${y} recovery reconciliation`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv }];
            if (fromPre) lines.push({ account: "2150", amount: fromPre, description: "Prepaid applied", tenant_id: l.tenant_id, lease_id: l.id, reference: inv }, { account: "1200", amount: -fromPre, description: "Prepaid applied", tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
            const jid = post(m, rd, "Recovery reconciliation", lines);
            push(B.invoices, m, { invoice_id: inv, invoice_date: rd, period: ymStr(m), property: p.code, tenant_id: l.tenant_id, lease_id: l.id, charge_code: "REC", account: "4150", description: `${y} CAM/tax/insurance reconciliation`, amount: net, journal_id: jid });
            if (!l.payment.stop_from && l.payment.kind !== "partial") { const q = queue.get(l.id) ?? []; q.push({ date: dateAdd(m + 1, l.payment.pay_day), amount: net, kind: "ACH" }); queue.set(l.id, q); }
          } else {
            const res = ar.apply(-net);
            const lines: Line[] = [{ account: "4150", amount: -net, description: `${y} recovery reconciliation credit`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv }];
            if (res.applied) lines.push({ account: "1200", amount: -res.applied, description: "Reconciliation credit applied", tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
            if (res.unapplied) lines.push({ account: "2150", amount: -res.unapplied, description: "Reconciliation credit on account", tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
            const jid = post(m, rd, "Recovery reconciliation", lines);
            push(B.invoices, m, { invoice_id: inv, invoice_date: rd, period: ymStr(m), property: p.code, tenant_id: l.tenant_id, lease_id: l.id, charge_code: "REC", account: "4150", description: `${y} CAM/tax/insurance reconciliation credit`, amount: net, journal_id: jid });
          }
        }
        for (const x of rows) { x.status = status; x.invoice_id = inv; x.billed_date = inv ? rd : ""; B.recons.push(x); }
      }
    };

    for (let m = start; m <= end; m++) {
      const isOpen = m > lastClosed;
      const mm = ymStr(m);
      const eom = lastDay(m);
      for (const x of monthEndRev.filter((y) => y.m === m)) post(m, firstDay(m), "Manual JE", x.lines.map((ln) => ({ ...ln, amount: -ln.amount, description: `Reverse: ${ln.description}` })), "FIN-01", { reversal_of: x.jid, adjustment: true });
      if (lockboxAmt) {
        post(m, firstDay(m), "Treasury", [{ account: "1010", amount: lockboxAmt, description: "Lockbox sweep to operating" }, { account: "1020", amount: -lockboxAmt, description: "Lockbox sweep to operating" }], "system", { reversal_of: lockboxJe });
        lockboxAmt = 0;
      }
      // ---------- billing
      const billLines: Line[] = [];
      const credit = new Map<string, number>();
      let occRsf = 0;
      for (const l of leases) {
        const vacThrough = sx.vacant.get(l.id);
        const vacBill = vacThrough !== undefined && !leaseActive(l, m) && m > mIdx(l.move_out ?? l.end) && m <= vacThrough;
        if (!leaseActive(l, m) && !vacBill) continue;
        if (!vacBill) occRsf += l.rsf;
        if (sx.noBill.has(l.id) && m >= sx.noBill.get(l.id)!) continue;
        const lastM = mIdx(l.move_out ?? l.end);
        let base = vacBill ? contractRent(l, lastM) : contractRent(l, m), conc = vacBill ? 0 : concessionAmt(l, m);
        const rec = vacBill ? contractRecovery(l, lastM) : contractRecovery(l, m);
        const es = sx.esc.get(l.id);
        if (es && m >= mIdx(`${es.params.from}-01`) && m <= mIdx(`${es.params.to}-01`)) base = Number(es.params.billed_monthly_c);
        const bo = sx.burn.get(l.id);
        if (bo && m > mIdx(String(bo.params.from)) && m <= mIdx(String(bo.params.from)) + Number(bo.params.extra_months)) conc = base;
        const items: [string, string, string, number][] = [];
        if (base) items.push(["RNT", "4000", "Base rent", base]);
        if (conc) items.push(["ABT", "4010", l.concessions.some((c) => c.kind === "abatement") ? "Rent abatement" : "Free rent", -conc]);
        if (rec) {
          const pools = l.recovery.pools.length ? l.recovery.pools : (["CAM"] as const);
          const w = pools.map((x) => poolAnnual(p, x, yearOf(m)) || 1);
          const ws = w.reduce((a, b) => a + b, 0);
          let left = rec;
          pools.forEach((pool, i) => {
            const a = i === pools.length - 1 ? left : Math.round((rec * w[i]!) / ws);
            left -= a;
            estBilled.set(`${l.id}|${yearOf(m)}|${pool}`, (estBilled.get(`${l.id}|${yearOf(m)}|${pool}`) ?? 0) + a);
            items.push([pool === "CAM" ? "CAM" : pool === "TAX" ? "RET" : "INS", pool === "CAM" ? "4100" : pool === "TAX" ? "4110" : "4120", `${pool} recovery estimate`, a]);
          });
        }
        if (l.parking_monthly_c) items.push(["PRK", "4200", "Parking", l.parking_monthly_c]);
        const total = items.reduce((s, x) => s + x[3], 0);
        if (total === 0) continue;
        const inv = `INV-${l.id}-${ymk(m)}`;
        const ar = arOf(l);
        const fromPrepaid = ar.bill(inv, firstDay(m), total);
        billLines.push({ account: "1200", amount: total, description: `Charges ${mm}`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
        if (fromPrepaid) {
          billLines.push({ account: "2150", amount: fromPrepaid, description: `Prepaid rent applied ${mm}`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
          billLines.push({ account: "1200", amount: -fromPrepaid, description: `Prepaid rent applied ${mm}`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv });
        }
        for (const [code, a, desc, amt] of items) {
          credit.set(a, (credit.get(a) ?? 0) + amt);
          push(B.invoices, m, { invoice_id: inv, invoice_date: firstDay(m), period: mm, property: p.code, tenant_id: l.tenant_id, lease_id: l.id, charge_code: code, account: a, description: desc, amount: amt, journal_id: "" });
        }
        const dp = sx.dup.get(l.id);
        if (dp && mm === dp.params.month && base > 0) {
          const inv2 = `${inv}-D`;
          const fp = ar.bill(inv2, firstDay(m), base);
          billLines.push({ account: "1200", amount: base, description: `Charges ${mm}`, tenant_id: l.tenant_id, lease_id: l.id, reference: inv2 });
          if (fp) billLines.push({ account: "2150", amount: fp, description: "Prepaid rent applied", tenant_id: l.tenant_id, lease_id: l.id, reference: inv2 }, { account: "1200", amount: -fp, description: "Prepaid rent applied", tenant_id: l.tenant_id, lease_id: l.id, reference: inv2 });
          credit.set("4000", (credit.get("4000") ?? 0) + base);
          push(B.invoices, m, { invoice_id: inv2, invoice_date: firstDay(m), period: mm, property: p.code, tenant_id: l.tenant_id, lease_id: l.id, charge_code: "RNT", account: "4000", description: "Base rent", amount: base, journal_id: "" });
          if (dp.params.credit_month) { const q0 = queue.get(l.id) ?? []; q0.push({ date: dayOf(mIdx(`${dp.params.credit_month}-01`), 6), amount: base, kind: "CREDIT4000" }); queue.set(l.id, q0); }
        }
        // ---- schedule this invoice's payment
        const pf = l.payment;
        const q = queue.get(l.id) ?? [];
        queue.set(l.id, q);
        const stopped = (pf.stop_from !== null && mm >= pf.stop_from) || vacBill;
        const distressed = pf.distress_from !== null && mm >= pf.distress_from;
        const dispute = pf.disputes.filter((d) => d.month === mm).reduce((s, d) => s + d.amount_c, 0);
        if (skipNext.has(l.id)) skipNext.delete(l.id);
        else if (!stopped) {
          let amt = total - dispute, day = pf.pay_day;
          if (distressed) {
            if (pf.kind === "partial" || pf.kind === "slowing") amt = Math.round(total * pf.partial_pct) - dispute;
            if (pf.kind === "slowing") day = pf.pay_day + 12;
            if (pf.kind === "stopped") day = 27;
          }
          if (amt > 0) {
            if (!distressed && pf.kind === "prompt" && r.chance(0.002)) {
              const d0 = dateAdd(m, day);
              q.push({ date: d0, amount: amt, kind: "NSF" }, { date: addDays(d0, 13), amount: amt, kind: "Check" });
            } else q.push({ date: dateAdd(m, day), amount: amt, kind: r.chance(0.7) ? "ACH" : "Check" });
            if (!distressed && pf.kind === "prompt" && m < MN && r.chance(0.015)) {
              q.push({ date: dayOf(m, 27), amount: total, kind: "ACH prepayment" });
              skipNext.add(l.id);
            }
          }
        }
        if (pf.catch_up && mIdx(pf.catch_up.date) === m) q.push({ date: pf.catch_up.date, amount: "ALL", kind: "Wire" });
        if (pf.plan) {
          const a = mIdx(pf.plan.agreed);
          if (m > a && m <= a + pf.plan.months) q.push({ date: dayOf(m, 15), amount: pf.plan.monthly_c, kind: "Payment plan" });
        }
        if (r.chance(0.003) && rec > 0) q.push({ date: dayOf(m, r.int(10, 20)), amount: Math.round(rec * r.range(0.1, 0.5)), kind: "CREDIT" });
      }
      if (billLines.length) {
        const lines = [...billLines, ...[...credit].map(([a, amt]): Line => ({ account: a, amount: -amt, description: `Tenant billing ${mm}` }))];
        const jd = r.chance(0.9) ? firstDay(m) : dayOf(m, r.int(2, 4));
        const jid = post(m, jd, "AR billing", lines, "system");
        for (const row of B.invoices.get(m) ?? []) if (row.property === p.code && !row.journal_id) row.journal_id = jid;
      }

      occByM.set(m, occRsf / p.rsf);
      // ---------- annual recovery reconciliation (prior calendar year), billed in April
      if (monthOf(m) === 4 && ym0(yearOf(m) - 1) >= start) recon(yearOf(m) - 1, m);
      // ---------- receipts, credits, write-offs (dated in month m)
      const byDate = new Map<string, Line[]>();
      let cashIn = 0;
      for (const l of leases) {
        const wo = l.payment.write_off;
        if (wo && mIdx(wo.date) === m) { const q0 = queue.get(l.id) ?? []; q0.push({ date: wo.date, amount: wo.amount_c, kind: "WRITE-OFF" }); queue.set(l.id, q0); }
      }
      for (const l of leases) {
        const q = queue.get(l.id);
        if (!q || q.length === 0) continue;
        const due = q.filter((e) => mIdx(e.date) === m).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        queue.set(l.id, q.filter((e) => mIdx(e.date) !== m));
        const ar = arOf(l);
        for (const e of due) {
          if (e.kind === "WRITE-OFF" || e.kind === "CREDIT" || e.kind === "CREDIT4000") {
            const amt = Math.min(typeof e.amount === "number" ? e.amount : 0, ar.owed());
            if (amt <= 0) continue;
            ar.apply(amt);
            const wo = e.kind === "WRITE-OFF";
            const id = `${wo ? "WO" : "CM"}-${p.code}-${ymk(m)}-${String(++adjSeq).padStart(3, "0")}`;
            const a = wo ? "5700" : e.kind === "CREDIT4000" ? "4000" : "4100";
            const jid = post(m, e.date, wo ? "AR write-off" : "AR credit memo", [
              { account: a, amount: amt, description: wo ? "Write-off of uncollectible receivable" : e.kind === "CREDIT4000" ? "Credit memo: duplicate rent invoice" : "Credit memo: recovery estimate correction", tenant_id: l.tenant_id, lease_id: l.id, reference: id },
              { account: "1200", amount: -amt, description: wo ? "Write-off" : "Credit memo", tenant_id: l.tenant_id, lease_id: l.id, reference: id },
            ], acc, { adjustment: wo });
            (wo ? B.writeoffs : B.credits).push({ id, date: e.date, period: mm, property: p.code, tenant_id: l.tenant_id, lease_id: l.id, account: a, reason: wo ? "Uncollectible after collection efforts" : e.kind === "CREDIT4000" ? "Duplicate invoice" : "Recovery estimate correction", amount: amt, journal_id: jid, approved_by: wo ? "FIN-01" : p.am_id });
            continue;
          }
          const amt = e.amount === "ALL" ? ar.owed() : e.amount;
          if (amt <= 0) continue;
          const rid = `RC-${p.code}-${ymk(m)}-${String(++rcSeq).padStart(4, "0")}`;
          const ua = sx.unapplied.get(l.id);
          const res = ua !== undefined && m >= ua ? { applied: 0, unapplied: 0, invoices: [] as string[] } : ar.apply(amt);
          const toSuspense = ua !== undefined && m >= ua;
          const lines = byDate.get(e.date) ?? [];
          byDate.set(e.date, lines);
          lines.push({ account: "1010", amount: amt, description: "Cash receipt", tenant_id: l.tenant_id, lease_id: l.id, reference: rid });
          if (res.applied) lines.push({ account: "1200", amount: -res.applied, description: "Receipt applied", tenant_id: l.tenant_id, lease_id: l.id, reference: rid });
          if (res.unapplied) lines.push({ account: "2150", amount: -res.unapplied, description: "Receipt unapplied / prepaid", tenant_id: l.tenant_id, lease_id: l.id, reference: rid });
          if (toSuspense) lines.push({ account: "2160", amount: -amt, description: "Receipt held in unapplied cash", tenant_id: l.tenant_id, lease_id: l.id, reference: rid });
          cashIn += amt;
          push(B.receipts, m, { receipt_id: rid, receipt_date: e.date, posted_date: e.date, period: mm, property: p.code, tenant_id: l.tenant_id, lease_id: l.id, amount: amt, applied_amount: res.applied, unapplied_amount: toSuspense ? amt : res.unapplied, method: e.kind === "NSF" ? "Check" : e.kind, status: toSuspense ? "Unapplied" : res.unapplied ? (res.applied ? "Partially applied" : "Unapplied") : "Applied", reversal_of: "", applied_to: res.invoices.join(" "), journal_id: "" });
          if (e.kind === "NSF") {
            const nd = addDays(e.date, 6);
            const nm = mIdx(nd);
            const rev = `${rid}-NSF`;
            if (nm === m) {
              ar.reverse(rev, nd, amt);
              const l2 = byDate.get(nd) ?? [];
              byDate.set(nd, l2);
              const fromPre = Math.min(res.unapplied, amt);
              l2.push({ account: "1010", amount: -amt, description: "NSF returned check", tenant_id: l.tenant_id, lease_id: l.id, reference: rev });
              if (fromPre) l2.push({ account: "2150", amount: fromPre, description: "NSF reversal", tenant_id: l.tenant_id, lease_id: l.id, reference: rev });
              l2.push({ account: "1200", amount: amt - fromPre, description: "NSF reversal", tenant_id: l.tenant_id, lease_id: l.id, reference: rev });
              cashIn -= amt;
              push(B.receipts, m, { receipt_id: rev, receipt_date: nd, posted_date: nd, period: mm, property: p.code, tenant_id: l.tenant_id, lease_id: l.id, amount: -amt, applied_amount: -amt, unapplied_amount: 0, method: "Check", status: "NSF", reversal_of: rid, applied_to: "", journal_id: "" });
            }
          }
        }
      }
      let lateCash = 0;
      for (const [d, lines] of byDate) if (Number(d.slice(8)) >= daysIn(m) - 2) for (const x of lines) if (x.account === "1010") lateCash += x.amount;
      for (const [d, lines] of [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const jid = post(m, d, "Cash receipts", lines, "lockbox");
        const refs = new Set(lines.map((x) => x.reference));
        for (const row of B.receipts.get(m) ?? []) if (row.property === p.code && refs.has(row.receipt_id) && !row.journal_id) row.journal_id = jid;
      }

      // ---------- AP payments (prior-month invoices)
      {
        const due = apOpen.filter((x) => mIdx(x.posted_date) < m);
        const tot = due.reduce((s, x) => s + x.amount, 0);
        if (tot) {
          const pd = dayOf(m, r.int(10, 18));
          const jid = post(m, pd, "AP payments", [{ account: "2000", amount: tot, description: `AP check run ${pd}` }, { account: "1010", amount: -tot, description: `AP check run ${pd}` }]);
          for (const x of due) { x.status = "PAID"; x.paid_date = pd; void jid; apOpen.splice(apOpen.indexOf(x), 1); }
        }
      }

      // ---------- seeded special postings
      for (const sd of model.seeds.items) {
        if (sd.property !== p.code) continue;
        const pr = sd.params;
        const apInv = (acct: string, amt: number, ino: string, vcat: string, desc: string, day: number): void => {
          const v = (vendorsByCat.get(vcat) ?? vendorsByCat.get("R&M")!).find((x) => x.markets.includes(p.market)) ?? vendorsByCat.get(vcat)![0]!;
          const d = dayOf(m, day);
          const jid = post(m, d, "AP invoice", [{ account: acct, amount: amt, description: desc, vendor_id: v.id, reference: ino }, { account: "2000", amount: -amt, description: `${v.name} inv ${ino}`, vendor_id: v.id, reference: ino }]);
          const row: APRow = { property: p.code, vendor_id: v.id, vendor: v.name, invoice_no: ino, invoice_date: dayOf(m, Math.max(1, day - 3)), posted_date: d, period: mm, account: acct, description: desc, amount: amt, status: "OPEN", paid_date: "", journal_id: jid };
          B.ap.push(row); apOpen.push(row);
        };
        if (sd.kind === "duplicate posting" && pr.month === mm) { apInv(String(pr.account), Number(pr.amount_c), String(pr.invoice_no), String(pr.vendor_category), `Property insurance premium inv ${pr.invoice_no}`, 9); apInv(String(pr.account), Number(pr.amount_c), String(pr.invoice_no), String(pr.vendor_category), `Property insurance premium inv ${pr.invoice_no}`, 23); }
        if (sd.kind === "two legitimate same-vendor invoices (control)" && pr.month === mm) { apInv("5100", Number(pr.amount_c), `UMB-${p.code}-26`, "Insurance", "Umbrella liability premium", 9); apInv("5100", Math.round(Number(pr.amount_c) * 1.7), `PRP-${p.code}-26`, "Insurance", "Property coverage endorsement premium", 9); }
        if (sd.kind === "capex posted to opex" && pr.month === mm) apInv(String(pr.account), Number(pr.amount_c), String(pr.invoice_no), String(pr.vendor_category), String(pr.desc), 17);
        if (sd.kind === "opex capitalized" && pr.month === mm) apInv("1550", Number(pr.amount_c), `HV-${p.code}-0825`, "HVAC", String(pr.desc), 14);
        if ((sd.kind === "recurring month-end reversal" || sd.kind === "standard accrual reversals (control)") && m >= mIdx(`${pr.from}-01`)) {
          const ctl = sd.control;
          const amt = Math.round(Number(pr.amount_c) * r.range(0.9, 1.1));
          const lines: Line[] = ctl ? [{ account: "5300", amount: amt, description: `Accrue unbilled R&M ${mm}` }, { account: "2050", amount: -amt, description: `Accrue unbilled R&M ${mm}` }] : [{ account: "1300", amount: amt, description: `Reclass utilities to prepaid ${mm}` }, { account: "5200", amount: -amt, description: `Reclass utilities to prepaid ${mm}` }];
          const jid = post(m, eom, "Manual JE", lines, ctl ? acc : "FIN-01", { adjustment: true });
          if (m < MN) monthEndRev.push({ m: m + 1, jid, lines });
        }
        if (sd.kind === "period-end top-side adjustment" && String(pr.quarters).split(",").includes(mm)) post(m, eom, "Manual JE", [{ account: "2050", amount: Number(pr.amount_c), description: "Top-side adjustment: R&M accrual true-up" }, { account: "5300", amount: -Number(pr.amount_c), description: "Top-side adjustment: R&M accrual true-up" }], "FIN-01", { adjustment: true });
      }
      // ---------- operating expenses
      const occ = occRsf / p.rsf;
      for (const a of Object.keys(p.opex.psf).sort()) {
        if (a === "5000" || a === "5100") continue;
        let amt = (opexAnnual(p, a, yearOf(m)) / 12) * season(p, a, m) * r.range(0.92, 1.08);
        if (a === "5200" || a === "5310") amt *= 0.55 + 0.45 * occ;
        if (a === "5300" && r.chance(0.08)) amt *= r.range(2, 4.5);
        amt = Math.round(amt);
        if (amt <= 0) continue;
        if (isOpen && !r.chance(0.45)) continue; // open period: some invoices not yet posted
        const v = vend(a);
        const idate = dayOf(m, r.int(3, 24));
        const pdate = dayOf(m, Math.min(daysIn(m), Number(idate.slice(8)) + r.int(0, 4)));
        const ino = `${v.id.slice(2)}-${r.int(10000, 99999)}`;
        const jid = post(m, pdate, "AP invoice", [
          { account: a, amount: amt, description: `${v.category} ${mm}`, vendor_id: v.id, reference: ino },
          { account: "2000", amount: -amt, description: `${v.name} inv ${ino}`, vendor_id: v.id, reference: ino },
        ]);
        const row: APRow = { property: p.code, vendor_id: v.id, vendor: v.name, invoice_no: ino, invoice_date: idate, posted_date: pdate, period: mm, account: a, description: `${v.category} services ${mm}`, amount: amt, status: "OPEN", paid_date: "", journal_id: jid };
        B.ap.push(row);
        apOpen.push(row);
      }
      // taxes: monthly accrual, installments paid
      {
        const annual = opexAnnual(p, "5000", yearOf(m));
        post(m, eom, "Recurring JE", [{ account: "5000", amount: Math.round(annual / 12), description: `Real estate tax accrual ${mm}` }, { account: "2060", amount: -Math.round(annual / 12), description: `Real estate tax accrual ${mm}` }]);
        const inst = p.opex.tax_installments;
        if (inst.includes(monthOf(m))) {
          const v = vendorsByCat.get("Tax Authority")![0]!;
          const amt = Math.round(annual / inst.length);
          post(m, dayOf(m, 20), "AP payments", [{ account: "2060", amount: amt, description: `Property tax installment ${mm}`, vendor_id: v.id }, { account: "1010", amount: -amt, description: `Property tax installment ${mm}`, vendor_id: v.id }]);
        }
      }
      // insurance: annual premium prepaid, amortized monthly
      {
        if (monthOf(m) === p.opex.insurance_renewal_month) {
          premium = opexAnnual(p, "5100", yearOf(m));
          const v = vend("5100");
          post(m, dayOf(m, 1), "AP payments", [{ account: "1300", amount: premium, description: `Property insurance premium ${yearOf(m)}-${yearOf(m) + 1}`, vendor_id: v.id }, { account: "1010", amount: -premium, description: "Insurance premium", vendor_id: v.id }]);
        }
        const amort = Math.min(Math.round(premium / 12), Math.max(0, L.balance(p.code, "1300")));
        if (amort) post(m, eom, "Recurring JE", [{ account: "5100", amount: amort, description: `Insurance amortization ${mm}` }, { account: "1300", amount: -amort, description: `Insurance amortization ${mm}` }]);
      }
      // management fee on cash collected
      {
        const fee = Math.round(cashIn * p.opex.mgmt_fee_rate);
        if (fee > 0) {
          const jid = post(m, eom, "AP invoice", [{ account: "5400", amount: fee, description: `Management fee ${(p.opex.mgmt_fee_rate * 100).toFixed(1)}% of receipts ${mm}`, vendor_id: p.pm_firm_id }, { account: "2000", amount: -fee, description: `Management fee ${mm}`, vendor_id: p.pm_firm_id }]);
          const row: APRow = { property: p.code, vendor_id: p.pm_firm_id, vendor: vname.get(p.pm_firm_id) ?? p.pm_firm_id, invoice_no: `MF-${p.code}-${ymk(m)}`, invoice_date: eom, posted_date: eom, period: mm, account: "5400", description: `Management fee ${mm}`, amount: fee, status: "OPEN", paid_date: "", journal_id: jid };
          B.ap.push(row);
          apOpen.push(row);
        }
      }

      // ---------- debt
      for (const l of loans) {
        const la = liabAcct(l);
        if (mIdx(l.origination_date) === m && m >= start && l.kind !== "construction" && l.original_c > 0) {
          const amt = share(l, l.original_c, p.code);
          post(m, l.origination_date, "Loan funding", [{ account: "1010", amount: amt, description: `${l.id} loan proceeds`, reference: l.id }, { account: la, amount: -amt, description: `${l.id} loan funding`, reference: l.id }], "FIN-01");
        }
        const e = l.schedule.find((x) => x.month === mm);
        if (!e) continue;
        const it = share(l, e.interest_c, p.code), pr = share(l, e.principal_c, p.code), dr = share(l, e.draw_c, p.code);
        if (dr) post(m, dayOf(m, 15), "Loan funding", [{ account: "1010", amount: dr, description: `${l.id} construction draw`, reference: l.id }, { account: la, amount: -dr, description: `${l.id} draw`, reference: l.id }], "FIN-01");
        const lines: Line[] = [];
        if (it) lines.push({ account: "7000", amount: it, description: `${l.id} interest ${mm} @ ${(e.rate * 100).toFixed(3)}%`, reference: l.id });
        if (pr) lines.push({ account: la, amount: pr, description: l.payoff && mIdx(l.payoff.date) === m ? `${l.id} payoff` : `${l.id} principal`, reference: l.id });
        if (lines.length) {
          lines.push({ account: "1010", amount: -(it + pr), description: `${l.id} debt service ${mm}`, reference: l.id });
          post(m, eom, "Debt service", lines, "FIN-01");
        }
      }

      // ---------- capex
      for (const pr of projects) {
        const cip = pr.loan_id ? "1560" : "1550";
        for (const i of pr.invoices) {
          if (mIdx(i.posted_date) === m) {
            post(m, i.posted_date, "Job cost", [
              { account: cip, amount: i.amount_c, description: `${pr.id} ${i.line_code}`, vendor_id: i.vendor_id, reference: i.id },
              { account: "2000", amount: -(i.amount_c - i.retainage_c), description: `${pr.id} invoice ${i.id}`, vendor_id: i.vendor_id, reference: i.id },
              ...(i.retainage_c ? [{ account: "2300", amount: -i.retainage_c, description: `${pr.id} retainage`, vendor_id: i.vendor_id, reference: i.id }] : []),
            ]);
          }
          if (i.paid_date && mIdx(i.paid_date) === m && mIdx(i.posted_date) <= m && mIdx(i.posted_date) >= start) {
            const amt = i.amount_c - i.retainage_c;
            post(m, i.paid_date, "AP payments", [{ account: "2000", amount: amt, description: `Pay ${i.id}`, vendor_id: i.vendor_id, reference: i.id }, { account: "1010", amount: -amt, description: `Pay ${i.id}`, vendor_id: i.vendor_id, reference: i.id }]);
          }
        }
        if (pr.actual_completion && mIdx(pr.actual_completion) + 1 === m) {
          const ret = pr.invoices.filter((i) => mIdx(i.posted_date) >= start).reduce((s, i) => s + i.retainage_c, 0);
          if (ret) post(m, dayOf(m, 20), "AP payments", [{ account: "2300", amount: ret, description: `${pr.id} retainage release`, reference: pr.id }, { account: "1010", amount: -ret, description: `${pr.id} retainage release`, reference: pr.id }]);
        }
      }

      // ---------- depreciation & amortization
      {
        const dep = bldgMonthly();
        const amort = m - acq < 84 ? Math.round(ac.intangibles_c / 84) : 0;
        const lines: Line[] = [{ account: "6000", amount: dep, description: `Depreciation ${mm}` }];
        if (amort) lines.push({ account: "6100", amount: amort, description: `Amortization of lease intangibles ${mm}` });
        lines.push({ account: "1590", amount: -(dep + amort), description: `Accumulated D&A ${mm}` });
        post(m, eom, "Recurring JE", lines);
      }

      // ---------- leasing costs: TI allowance and leasing commissions capitalized at lease commencement (TI/LC reserve first)
      for (const l of leases) {
        if (mIdx(l.start) !== m || m <= acq || (l.ti_allowance_c === 0 && l.leasing_commission_c === 0)) continue;
        const tot = l.ti_allowance_c + l.leasing_commission_c;
        const fromRes = Math.min(Math.max(0, L.balance(p.code, "1050")), tot);
        const lines: Line[] = [];
        if (l.ti_allowance_c) lines.push({ account: "1550", amount: l.ti_allowance_c, description: `Tenant improvement allowance ${l.id}`, tenant_id: l.tenant_id, lease_id: l.id, reference: `TI-${l.id}` });
        if (l.leasing_commission_c) lines.push({ account: "1650", amount: l.leasing_commission_c, description: `Leasing commission ${l.id}`, tenant_id: l.tenant_id, lease_id: l.id, reference: `LC-${l.id}` });
        if (fromRes) lines.push({ account: "1050", amount: -fromRes, description: `TI/LC reserve disbursement ${l.id}`, reference: `TI-${l.id}` });
        lines.push({ account: "1010", amount: -(tot - fromRes), description: `Leasing costs paid ${l.id}`, reference: `TI-${l.id}` });
        post(m, dayOf(m, 12), "Leasing costs", lines, acc);
      }
      // ---------- sponsor fees (intercompany payable to HPRP)
      for (const a of feeBy.get(p.code) ?? []) {
        if (a.month === m && a.amount) {
          const dr = a.kind === "AM" ? "7200" : a.kind === "Leasing" ? "1650" : projects.find((x) => x.id === a.project_id)?.loan_id ? "1560" : "1550";
          post(m, eom, "Fee invoice", [{ account: dr, amount: a.amount, description: `${a.kind} fee ${a.fee_invoice_id}${a.project_id ? ` ${a.project_id}` : ""}`, vendor_id: "HPRP", reference: a.fee_invoice_id }, { account: "2400", amount: -a.amount, description: `Due to HPRP ${a.fee_invoice_id}`, vendor_id: "HPRP", reference: a.fee_invoice_id }], "FIN-01");
        }
        if (a.paid_month === m && a.amount && a.month >= start) post(m, dayOf(m, 15), "Intercompany", [{ account: sx.icWrong.has(p.code) && m >= sx.icWrong.get(p.code)! ? "2000" : "2400", amount: a.amount, description: `Pay HPRP ${a.fee_invoice_id}`, vendor_id: "HPRP", reference: a.fee_invoice_id }, { account: "1010", amount: -a.amount, description: `Pay HPRP ${a.fee_invoice_id}`, vendor_id: "HPRP", reference: a.fee_invoice_id }], "FIN-01");
      }
      // ---------- restricted cash: lockbox (pool collateral), tax escrow, replacement and TI/LC reserves (levered assets)
      {
        const activeLoans = loans.filter((l) => l.kind !== "mezzanine" && l.schedule.some((e) => e.month === mm && (e.open_c > 0 || e.draw_c > 0)));
        if (activeLoans.length && sale !== m) {
          if (activeLoans.some((l) => l.kind === "pool") && lateCash > 0) {
            lockboxAmt = lateCash;
            lockboxJe = post(m, eom, "Treasury", [{ account: "1020", amount: lateCash, description: "Lockbox receipts pending sweep" }, { account: "1010", amount: -lateCash, description: "Lockbox receipts pending sweep" }], "system");
          }
          if (escrowed) {
            const dep = Math.round(opexAnnual(p, "5000", yearOf(m)) / 12);
            post(m, dayOf(m, 1), "Escrow", [{ account: "1030", amount: dep, description: `Tax escrow deposit ${mm}` }, { account: "1010", amount: -dep, description: `Tax escrow deposit ${mm}` }], "FIN-01");
            if (p.opex.tax_installments.includes(monthOf(m))) {
              const dis = Math.min(L.balance(p.code, "1030"), Math.round(opexAnnual(p, "5000", yearOf(m)) / p.opex.tax_installments.length));
              if (dis > 0) post(m, dayOf(m, 20), "Escrow", [{ account: "1010", amount: dis, description: `Tax escrow disbursement ${mm}` }, { account: "1030", amount: -dis, description: `Tax escrow disbursement ${mm}` }], "FIN-01");
            }
          }
          const rr = Math.round((p.rsf * 20) / 12);
          post(m, dayOf(m, 1), "Escrow", [{ account: "1040", amount: rr, description: `Replacement reserve deposit ${mm} ($0.20/SF/yr)` }, { account: "1010", amount: -rr, description: `Replacement reserve deposit ${mm}` }], "FIN-01");
          if (tilcRes) {
            const tl = Math.round((p.rsf * 75) / 12);
            post(m, dayOf(m, 1), "Escrow", [{ account: "1050", amount: tl, description: `TI/LC reserve deposit ${mm} ($0.75/SF/yr)` }, { account: "1010", amount: -tl, description: `TI/LC reserve deposit ${mm}` }], "FIN-01");
          }
        }
        if (sale === m || (activeLoans.length === 0 && ["1020", "1030", "1040", "1050"].some((a) => L.balance(p.code, a) !== 0))) {
          const lines: Line[] = [];
          for (const a of ["1020", "1030", "1040", "1050"]) { const b = L.balance(p.code, a); if (b) lines.push({ account: a, amount: -b, description: sale === m ? "Release of restricted cash at sale" : "Release of reserves after loan payoff" }); }
          if (lines.length) { lines.push({ account: "1010", amount: -lines.reduce((x, y) => x + y.amount, 0), description: "Release of restricted cash" }); post(m, eom, "Escrow", lines, "FIN-01"); }
          lockboxAmt = 0;
        }
      }
      // ---------- disposition
      if (sale === m) {
        const d = p.disposition!;
        const lines: Line[] = [{ account: "1010", amount: d.price_c - d.costs_c, description: `Sale proceeds net of costs (${d.buyer})` }];
        for (const a of ["1500", "1510", "1520", "1530", "1550", "1560", "1590"]) { const b = L.balance(p.code, a); if (b) lines.push({ account: a, amount: -b, description: "Derecognize on sale" }); }
        lines.push({ account: "8000", amount: -lines.reduce((s, x) => s + x.amount, 0), description: "Gain (loss) on sale" });
        post(m, d.date, "Disposition", lines, "FIN-01");
        for (const a of ["2000", "2300", "2400"]) { const b = L.balance(p.code, a); if (b) post(m, d.date, "AP payments", [{ account: a, amount: -b, description: "Settle payables at sale" }, { account: "1010", amount: b, description: "Settle payables at sale" }]); }
        apOpen.length = 0;
      }

      // ---------- treasury
      if (!isOpen) {
        const cash = L.balance(p.code, "1010");
        const opexM = Object.keys(p.opex.psf).reduce((s, a) => s + opexAnnual(p, a, yearOf(m)), 0) / 12;
        const target = Math.round(Math.max(25000000, opexM * 2) / 100) * 100;
        if (sale === m) { if (cash) post(m, eom, "Treasury", [{ account: "3200", amount: cash, description: "Distribution of sale proceeds" }, { account: "1010", amount: -cash, description: "Distribution" }], "FIN-01"); }
        else if (cash > target * 2) post(m, eom, "Treasury", [{ account: "3200", amount: cash - target, description: `Distribution to owner ${mm}` }, { account: "1010", amount: -(cash - target), description: `Distribution ${mm}` }], "FIN-01");
        else if (cash < target / 2) post(m, eom, "Treasury", [{ account: "1010", amount: target - cash, description: `Capital call ${mm}` }, { account: "3100", amount: -(target - cash), description: `Owner contribution ${mm}` }], "FIN-01");
      }

      // ---------- seeded covenant pressure: one-time expense sized from the booked T3/T12 NOI and actual debt service
      for (const sd of model.seeds.items) {
        if (sd.property !== p.code || !sd.params.test_month || mm !== sd.params.test_month) continue;
        const loan = model.loans.find((x) => x.id === sd.params.loan)!;
        const cv = loan.covenants[0]!;
        const noiM = (k: number): number => -NOI_ACCTS.reduce((s2, a) => s2 + L.activity(p.code, a, k), 0);
        const sum = (n0: number): number => { let t = 0; for (let k = m - n0 + 1; k <= m; k++) t += noiM(k); return t; };
        let ds = 0;
        for (const e of loan.schedule) { const k = mIdx(`${e.month}-01`); if (k > m - 12 && k <= m) ds += share(loan, e.interest_c, p.code); }
        const thr = cv.threshold;
        let exp = 0, desc = "", acct = "5300", vcat = "Professional Services";
        if (sd.params.mode === "breach") {
          exp = Math.round(sum(3) - (Number(sd.params.target_ratio) * thr * ds) / 4);
          desc = "Environmental remediation - soil and groundwater (one-time)";
        } else {
          const res = Math.round(p.rsf * Number(sd.params.reserves_psf) * 100);
          exp = Math.round(sum(12) - res - (thr + Number(sd.params.target_margin)) * ds);
          desc = `Supplemental property tax bill - reassessment ${yearOf(m) - 1}-${yearOf(m)}`; acct = "5000"; vcat = "Tax Authority";
        }
        if (exp <= 0) continue;
        const v = vendorsByCat.get(vcat)![0]!;
        const ino = `${sd.params.mode === "breach" ? "ENV" : "SUPTAX"}-${p.code}-${ymk(m)}`;
        const d = dayOf(m, 24);
        const jid = post(m, d, "AP invoice", [{ account: acct, amount: exp, description: desc, vendor_id: v.id, reference: ino }, { account: "2000", amount: -exp, description: `${v.name} inv ${ino}`, vendor_id: v.id, reference: ino }]);
        const row: APRow = { property: p.code, vendor_id: v.id, vendor: v.name, invoice_no: ino, invoice_date: dayOf(m, 20), posted_date: d, period: mm, account: acct, description: desc, amount: exp, status: "OPEN", paid_date: "", journal_id: jid };
        B.ap.push(row); apOpen.push(row);
      }
      // ---------- close calendar, aging, rent roll
      B.close.push({ period: mm, property: p.code, status: isOpen ? "Open" : "Closed", closed_at: isOpen ? "" : closeStamp(dayOf(m + 1, r.int(7, 14)), r.int(15, 22), r.int(10, 59)), closed_by: isOpen ? "" : acc });
      if (m >= AR0) {
        const byT = new Map<string, AgingRow>();
        for (const l of leases) {
          const ar = B.ar.get(l.id);
          if (!ar || (ar.open.length === 0 && ar.prepaid === 0)) continue;
          const a = ar.aging(eom);
          const k = l.tenant_id;
          const cur = byT.get(k);
          if (!cur) byT.set(k, { as_of: eom, tenant_id: k, property: p.code, lease_ids: l.id, aging: a });
          else { cur.lease_ids += ` ${l.id}`; cur.aging = { b0: cur.aging.b0 + a.b0, b31: cur.aging.b31 + a.b31, b61: cur.aging.b61 + a.b61, b91: cur.aging.b91 + a.b91, total: cur.aging.total + a.total }; }
        }
        for (const row of byT.values()) push(B.aging, m, row);
      }
      for (const s of p.suites) {
        const l = leases.find((x) => x.suite_ids.includes(s.id) && leaseActive(x, m));
        if (!l) { push(B.rentRolls, m, { as_of: eom, property: p.code, unit: s.name, suite_id: s.id, lease_id: "", tenant_id: "", status: "Vacant", area_sf: s.rsf, monthly_base_rent: 0, annual_rent_psf: "", monthly_recoveries: 0, lease_from: "", lease_to: "" }); continue; }
        const base = contractRent(l, m);
        push(B.rentRolls, m, { as_of: eom, property: p.code, unit: s.name, suite_id: s.id, lease_id: l.id, tenant_id: l.tenant_id, status: "Occupied", area_sf: s.rsf, monthly_base_rent: base, annual_rent_psf: ((base * 12) / 100 / s.rsf).toFixed(2), monthly_recoveries: contractRecovery(l, m), lease_from: l.start, lease_to: l.end });
      }
    }
    if (end === MN && start <= ym0(2026)) {
      const upto = lastClosed - ym0(2026);
      for (const pool of ["CAM", "TAX", "INS"] as const) for (const [a, v] of poolActual(2026, pool, upto)) B.pools.push({ property: p.code, year: 2026, scope: `YTD through ${ymStr(lastClosed)}`, pool, account: a, actual_amount: v, excluded_amount: 0, eligible_amount: v, occupancy_avg: 0, gross_up_amount: 0 });
    }
  });
  return B;
}

/**
 * A close is stamped on its business day. Closes that would land after the data set's as-of date
 * are pulled into the first business days of the month, so a period the story treats as closed is
 * closed as of today (no stamps from the future). Uses no extra random draws (determinism).
 */
function closeStamp(day: string, hour: number, minute: number): string {
  let d = day;
  if (d > TODAY) {
    const dd = Number(d.slice(8, 10));
    const lead = Math.min(Number(TODAY.slice(8, 10)) - 1, 3);
    d = `${d.slice(0, 8)}${String(1 + ((dd - 7) % Math.max(1, lead))).padStart(2, "0")}`;
  }
  return `${d}T${String(hour)}:${String(minute)}:00Z`;
}

/** Accounting (Yardi-style) records: GL, rent rolls, AR, AP, budget, balance sheet. */
import { csv, dateAdd, dayOf, firstDay, lastDay, money, range, rngFor, ym, ymStr, yearOf, monthOf, cents } from "./lib.ts";
import {
  LEASES, LOANS, M0, MN, PROPERTIES, RR0, TENANTS, VACANT_SUITES, activeIn, contractRec, contractRent, lease, loanMaturity,
  loanMonth, monthIdx, prop, tenant, type Lease, type Property, type Variant,
} from "./model.ts";

// ---------------- chart of accounts
export const ACCOUNTS: [string, string, string, boolean][] = [
  ["1010", "Cash - Operating", "Asset", false],
  ["1200", "Accounts Receivable - Tenants", "Asset", false],
  ["1500", "Land", "Asset", false],
  ["1510", "Buildings", "Asset", false],
  ["1550", "Capital Improvements", "Asset", false],
  ["1600", "Deferred Financing Costs", "Asset", false],
  ["2000", "Accounts Payable", "Liability", false],
  ["2150", "Prepaid Rent", "Liability", false],
  ["2500", "Mortgage Notes Payable", "Liability", false],
  ["3000", "Partners' Capital", "Equity", false],
  ["4000", "Base Rent", "Revenue", true],
  ["4100", "Expense Recoveries (CAM/Tax/Insurance/Opex Pass-through)", "Revenue", true],
  ["4200", "Parking Income", "Revenue", true],
  ["4300", "Other Income", "Revenue", true],
  ["5000", "Real Estate Taxes", "Operating Expense", true],
  ["5100", "Property Insurance", "Operating Expense", true],
  ["5200", "Utilities", "Operating Expense", true],
  ["5300", "Repairs & Maintenance (CAM)", "Operating Expense", true],
  ["5310", "Janitorial", "Operating Expense", true],
  ["5320", "Landscaping", "Operating Expense", true],
  ["5330", "Security", "Operating Expense", true],
  ["5400", "Management Fees", "Operating Expense", true],
  ["5500", "General & Administrative", "Operating Expense", true],
  ["5600", "Marketing & Promotion", "Operating Expense", true],
  ["7000", "Interest Expense", "Interest Expense", false],
];
const acctName = (a: string): string => ACCOUNTS.find((x) => x[0] === a)![1];
const acctCat = (a: string): string => ACCOUNTS.find((x) => x[0] === a)![2];

// ---------------- opex assumptions ($/SF/yr) and vendors
const OPEX: Record<string, Record<string, number>> = {
  Office: { "5000": 3.3, "5100": 0.6, "5200": 2.3, "5300": 1.5, "5310": 1.4, "5320": 0.15, "5330": 0.7, "5500": 0.5 },
  Industrial: { "5000": 1.15, "5100": 0.28, "5200": 0.12, "5300": 0.4, "5320": 0.08, "5500": 0.08 },
  Retail: { "5000": 2.6, "5100": 0.55, "5200": 0.6, "5300": 0.95, "5310": 0.35, "5320": 0.3, "5330": 0.4, "5500": 0.3, "5600": 0.2 },
  "Mixed-use": { "5000": 3.0, "5100": 0.6, "5200": 1.9, "5300": 1.3, "5310": 1.1, "5320": 0.2, "5330": 0.6, "5500": 0.45, "5600": 0.1 },
};
const MGMT: Record<string, number> = { Office: 0.03, Industrial: 0.025, Retail: 0.035, "Mixed-use": 0.03 };
const VENDORS: Record<string, string[]> = {
  "5000": ["Property Tax Escrow"],
  "5100": ["Keelstone Property Insurance Co.", "Marrow Ridge Risk Partners", "Lonepine Insurance Brokers, Inc."],
  "5200": ["Prairie Grid Electric", "Bluewater Utility Services", "Sunvale Power & Light", "Copperfield Gas & Water"],
  "5300": ["Allbright Facility Services", "Stoneway Mechanical, Inc.", "TrueNorth Building Repair", "Redcliff HVAC Co."],
  "5310": ["SparkleLine Janitorial", "Clearwell Cleaning Group", "Brightmop Services, LLC"],
  "5320": ["Greenmantle Landscapes", "Fernhill Grounds Care", "Sagebrush Outdoor Services"],
  "5330": ["Watchtower Patrol Services", "Ironclad Security Group", "Northgate Guard Co."],
  "5400": ["Halvorsen Pike Property Services, LLC"],
  "5500": ["Ledgerly Office Supply", "Parcelpoint Courier", "Quillmark Professional Services"],
  "5600": ["Brightsign Marketing Co.", "Plazalink Promotions"],
};
const PFX: Record<string, string> = { "5000": "TAX", "5100": "INS", "5200": "UT", "5300": "RM", "5310": "JN", "5320": "LS", "5330": "SC", "5400": "MF", "5500": "GA", "5600": "MK" };
const isSouth = (p: Property): boolean => ["TX", "AZ", "FL", "GA"].includes(p.state);

// ---------------- construction jobs (accounting job cost)
export interface JobLine { code: string; desc: string; original: number; revised: number; invoiced: number }
export interface Job { id: string; prop: string; name: string; status: string; contractor: string; months: number[]; lines: JobLine[] }
const jl = (code: string, desc: string, o: number, r: number, i: number): JobLine => ({ code, desc, original: cents(o), revised: cents(r), invoiced: cents(i) });
export const JOBS: Job[] = [
  { id: "J-FTW-EFL-2601", prop: "FTW-EFL", name: "Dock door, leveler and LED lighting retrofit", status: "In Progress", contractor: "Lariat Industrial Builders, Inc.", months: range(ym(2026, 6), ym(2026, 11)),
    lines: [jl("01-000", "General conditions", 90000, 95000, 104000), jl("08-300", "Dock doors & levelers", 420000, 455000, 540000), jl("26-500", "LED lighting", 260000, 275000, 298000), jl("26-000", "Electrical", 150000, 170000, 196000), jl("99-000", "Contingency", 60000, 55000, 42000)] },
  { id: "J-DEN-LPT-2601", prop: "DEN-LPT", name: "TI build-out Floors 15-16 for prospective tenant", status: "On Hold", contractor: "Summitline Interiors, LLC", months: [ym(2026, 7), ym(2026, 8)],
    lines: [jl("01-100", "Design & permits", 85000, 85000, 61500), jl("02-400", "Demolition", 140000, 140000, 0), jl("09-000", "Interior build-out", 1890000, 1890000, 0), jl("99-000", "Contingency", 185000, 185000, 0)] },
  { id: "J-CLT-SQO-2502", prop: "CLT-SQO", name: "Lobby and restroom refresh", status: "Complete", contractor: "Piedmont Crest Construction", months: range(ym(2025, 3), ym(2025, 8)),
    lines: [jl("01-000", "General conditions", 60000, 62000, 61400), jl("09-000", "Finishes", 420000, 430000, 428300), jl("22-000", "Plumbing fixtures", 160000, 163000, 161500)] },
  { id: "J-HOU-BRP-2601", prop: "HOU-BRP", name: "Parking lot reseal and restripe", status: "Complete", contractor: "Gulfway Paving Co.", months: [ym(2026, 4), ym(2026, 5)],
    lines: [jl("32-100", "Sealcoat & crack fill", 140000, 140000, 131200), jl("32-170", "Striping & signage", 45000, 45000, 41200)] },
  { id: "J-PHX-SGL-2601", prop: "PHX-SGL", name: "Roof coating Bldg C", status: "In Progress", contractor: "Desert Shield Roofing, LLC", months: range(ym(2026, 8), ym(2026, 11)),
    lines: [jl("07-500", "Roof coating", 280000, 292000, 274000), jl("99-000", "Contingency", 30000, 30000, 24000)] },
];

// ---------------- billing rules (planted findings)
export function billedRent(l: Lease, m: number): number {
  if (l.id === "L-DAL-TCO-001" && m >= ym(2026, 10)) return 11229166; // Amendment No. 2: abated amount 112,291.67/mo
  if (l.id === "L-NSH-GWX-001" && m >= ym(2026, 7)) return 1875000; // 3% escalation not billed
  return contractRent(l, m);
}
export const billedRec = contractRec;

// ---------------- journal model
interface Line { account: string; desc: string; party: string; ref: string; dr: number; cr: number }
interface Journal { m: number; date: string; prop: string; desc: string; lines: Line[]; id?: string; seq: number }
interface Invoice { vendor: string; no: string; date: string; prop: string; account: string; desc: string; amount: number; paid: string | null; j: Journal }
interface LedgerRow { tenant: string; prop: string; lease: string; date: string; type: string; code: string; desc: string; ref: string; amount: number; applied: string }

export interface Acct {
  files: Record<string, string>;
  is: Map<string, number>; // key prop|m|account -> natural amount
  ar: Map<string, number[]>; // tenant -> buckets
  loanBal: Record<string, number>; // loan -> balance after MN
}

export function buildAccounting(v: Variant): Acct {
  const journals: Journal[] = [];
  let seq = 0;
  const J = (m: number, date: string, p: string, desc: string, lines: Line[]): Journal => {
    const j = { m, date, prop: p, desc, lines, seq: seq++ };
    journals.push(j);
    return j;
  };
  const ln = (account: string, desc: string, party: string, ref: string, amt: number): Line =>
    amt >= 0 ? { account, desc, party, ref, dr: amt, cr: 0 } : { account, desc, party, ref, dr: 0, cr: -amt };
  const invoices: Invoice[] = [];
  const ledger: LedgerRow[] = [];
  const glMonths = (p: Property): number[] => range(M0, p.lastGL);

  // ---- revenue per property/month (for tuning and mgmt fees)
  const rev = new Map<string, number>();
  const addRev = (p: string, m: number, c: number): void => void rev.set(`${p}|${m}`, (rev.get(`${p}|${m}`) ?? 0) + c);
  const parking = new Map<string, number>();
  const other = new Map<string, number>();
  for (const p of PROPERTIES) {
    const r = rngFor(`income:${p.code}`);
    const pk = p.code === "DAL-TCO" ? 50000 : p.type === "Office" ? r.range(15000, 32000) : p.type === "Mixed-use" ? 21000 : 0;
    for (const m of glMonths(p)) {
      if (pk) parking.set(`${p.code}|${m}`, cents(pk * r.range(0.94, 1.06)));
      other.set(`${p.code}|${m}`, cents(r.range(400, 2600)));
      addRev(p.code, m, (parking.get(`${p.code}|${m}`) ?? 0) + other.get(`${p.code}|${m}`)!);
    }
  }
  for (const l of LEASES) for (const m of glMonths(prop(l.prop))) if (activeIn(l, m)) addRev(l.prop, m, billedRent(l, m) + billedRec(l, m));

  // ---- baseline opex
  const opex = new Map<string, number>(); // prop|m|acct
  for (const p of PROPERTIES) {
    const r = rngFor(`opex:${p.code}`);
    const f = r.range(0.9, 1.1);
    for (const [a, psf] of Object.entries(OPEX[p.type]!)) {
      const af = f * r.range(0.92, 1.08);
      for (const m of glMonths(p)) {
        const infl = yearOf(m) >= 2026 ? 1.035 : 1;
        let x = (p.rsf * psf * af * infl * 100) / 12;
        if (a === "5200") x *= 1 + (isSouth(p) ? 0.22 : -0.15) * Math.cos(((monthOf(m) - 7) / 12) * 2 * Math.PI);
        else if (a !== "5000" && a !== "5100") x *= r.range(0.88, 1.12);
        if (a === "5100" && p.code === "HOU-WCO") x = 0; // annual premium, below
        opex.set(`${p.code}|${m}|${a}`, x);
      }
    }
  }
  // ---- tune opex so DSCR targets hold (base loan terms; never re-tuned per variant)
  const T12 = range(ym(2025, 12), MN);
  const tune = (codes: string[], interest: number, dscr: number): void => {
    let R = 0, O = 0, mg = 0;
    for (const c of codes) for (const m of T12) {
      const rv = rev.get(`${c}|${m}`)!;
      R += rv;
      mg += rv * MGMT[prop(c).type]!;
      for (const a of Object.keys(OPEX[prop(c).type]!)) O += opex.get(`${c}|${m}|${a}`)!;
    }
    const k = (R - mg - dscr * interest) / O;
    if (process.env.VERA_DEBUG) console.log("opex tune", codes.join("+"), k.toFixed(3));
    for (const c of codes) for (const key of opex.keys()) if (key.startsWith(c + "|")) opex.set(key, opex.get(key)! * k);
  };
  const baseV: Variant = { name: "base", corvanePaid: false, extensionSigned: false, dallasRefi: false };
  const t12Int = (id: string): number => T12.reduce((s, m) => s + loanMonth(LOANS.find((l) => l.id === id)!, m, baseV).interest, 0);
  tune(["DAL-TCO"], t12Int("LN-01"), 1.31);
  tune(["PHX-SGL", "ATL-CRD", "CLT-ICX"], t12Int("LN-03"), 1.46);

  // ---- opening balances
  for (const p of PROPERTIES) {
    const r = rngFor(`open:${p.code}`);
    const lines: Line[] = [];
    let debt = 0;
    for (const l of LOANS) if (l.alloc[p.code]) {
      const share = l.alloc[p.code]! / l.original;
      debt += Math.round(loanMonth(l, M0, baseV).open * share);
      lines.push(ln("2500", `Opening balance ${l.id}`, l.lender, l.id, -Math.round(loanMonth(l, M0, baseV).open * share)));
    }
    const value = cents(debt ? (debt / 100) / 0.6 : p.rsf * r.range(140, 170));
    const cash = cents(p.code === "DAL-TCO" ? 3200000 : r.range(900000, 1800000));
    const land = Math.round(value * 0.2);
    lines.unshift(ln("1010", "Opening balance", "", "OB", cash), ln("1500", "Opening balance", "", "OB", land), ln("1510", "Opening balance", "", "OB", value - land));
    lines.push(ln("3000", "Opening balance", "", "OB", -(cash + value - debt)));
    J(M0, firstDay(M0), p.code, "Opening balances", lines);
  }

  // ---- tenant charges, receipts, ledger
  const leasesByProp = (c: string): Lease[] => LEASES.filter((l) => l.prop === c);
  for (const p of PROPERTIES) for (const m of glMonths(p)) {
    const lines: Line[] = [];
    const receipts: { day: number; t: string; l: Lease; amt: number; ref: string; applied: string; prepay?: boolean }[] = [];
    for (const l of leasesByProp(p.code)) {
      if (!activeIn(l, m)) continue;
      const t = tenant(l.tenant);
      const inv = `INV-${l.id.slice(2)}-${ymStr(m).replace("-", "")}`;
      const rent = billedRent(l, m), rec = billedRec(l, m);
      const d = firstDay(m);
      lines.push(ln("1200", `Charges ${ymStr(m)}`, t.id, inv, rent + rec), ln("4000", `Base rent ${l.id}`, t.id, inv, -rent));
      ledger.push({ tenant: t.id, prop: p.code, lease: l.id, date: d, type: "Charge", code: "RNT", desc: `Base rent ${ymStr(m)}`, ref: inv, amount: rent, applied: "" });
      if (rec) {
        lines.push(ln("4100", `Recoveries ${l.id}`, t.id, inv, -rec));
        ledger.push({ tenant: t.id, prop: p.code, lease: l.id, date: d, type: "Charge", code: l.type === "NNN" ? "CAM" : "OPX", desc: `${l.type === "NNN" ? "CAM/tax/insurance estimate" : "Operating expense pass-through"} ${ymStr(m)}`, ref: inv, amount: rec, applied: "" });
      }
      // payment behaviour
      const due = rent + rec;
      const r = rngFor(`pay:${t.id}:${m}`);
      let amt = due, day = r.int(1, 10);
      if (!l.named && r.chance(0.05)) day = r.int(14, 27);
      if (t.id === "T-1001" && m >= ym(2026, 4)) amt = 0;
      if (t.id === "T-2001" && m >= ym(2026, 10)) amt = 0;
      if (t.id === "T-1201" && m >= ym(2026, 5) && m <= ym(2026, 8)) amt = 0;
      if (t.id === "T-1401" && (m === ym(2026, 7) || m === ym(2026, 8))) amt = 0;
      if (t.id === "T-1601" && m === ym(2026, 7)) amt = due - 725000;
      if (t.id === "T-1601" && m === ym(2026, 8)) amt = 0;
      if (!l.named && m === MN) {
        if (due < 1500000 && r.chance(0.1)) amt = 0;
        else if (r.chance(0.15)) amt = due - cents(r.int(50, 2500));
      }
      if (amt > 0) receipts.push({ day, t: t.id, l, amt, ref: `RCPT-${t.id.slice(2)}-${ymStr(m).replace("-", "")}`, applied: inv });
      if (t.id === "T-1301" && m === MN) receipts.push({ day: 18, t: t.id, l, amt: 1842000, ref: `RCPT-1301-202611P`, applied: "", prepay: true });
    }
    if (v.corvanePaid && p.code === "DAL-TCO" && m === MN) {
      const l = lease("L-DAL-TCO-001");
      for (const k of range(ym(2026, 4), MN)) {
        const inv = `INV-${l.id.slice(2)}-${ymStr(k).replace("-", "")}`;
        receipts.push({ day: 20, t: "T-1001", l, amt: billedRent(l, k) + billedRec(l, k), ref: `RCPT-1001-20261120-${monthOf(k)}`, applied: inv });
      }
    }
    J(m, firstDay(m), p.code, "Monthly tenant charges", lines);
    const other4300 = other.get(`${p.code}|${m}`)!, park = parking.get(`${p.code}|${m}`) ?? 0;
    const misc: Line[] = [ln("1010", "Deposit - parking & other income", "", `DEP-${p.code}-${ymStr(m)}`, other4300 + park)];
    if (park) misc.push(ln("4200", "Monthly parking income", "", `PKG-${ymStr(m)}`, -park));
    misc.push(ln("4300", "Late fees, key cards & misc. income", "", `MISC-${ymStr(m)}`, -other4300));
    J(m, dayOf(m, 15), p.code, "Parking & other income", misc);
    const days = [...new Set(receipts.map((x) => x.day))].sort((a, b) => a - b);
    for (const d of days) {
      const rs = receipts.filter((x) => x.day === d);
      const date = dayOf(m, d);
      const rl: Line[] = [ln("1010", `Deposit ${date}`, "", `DEP-${p.code}-${date}`, rs.reduce((s, x) => s + x.amt, 0))];
      for (const x of rs) {
        rl.push(ln(x.prepay ? "2150" : "1200", x.prepay ? "Tenant prepayment (unapplied)" : `Receipt applied to ${x.applied}`, x.t, x.ref, -x.amt));
        ledger.push({ tenant: x.t, prop: p.code, lease: x.l.id, date, type: "Receipt", code: x.prepay ? "PRE" : "PMT", desc: x.prepay ? "Payment received - unapplied (prepayment)" : "Payment received", ref: x.ref, amount: -x.amt, applied: x.applied });
      }
      J(m, date, p.code, "Tenant receipts", rl);
    }
  }

  // ---- opex invoices
  let invSeq = 0;
  const addInvoice = (p: string, m: number, day: number, account: string, vendor: string, no: string, desc: string, amt: number, journalDesc = "AP invoice"): Invoice => {
    const date = dayOf(m, day);
    const j = J(m, date, p, journalDesc, [ln(account, desc, vendor, no, amt), ln("2000", desc, vendor, no, -amt)]);
    const inv: Invoice = { vendor, no, date, prop: p, account, desc, amount: amt, paid: null, j };
    invoices.push(inv);
    return inv;
  };
  for (const p of PROPERTIES) {
    const r = rngFor(`vendors:${p.code}`);
    const vend: Record<string, string> = {};
    for (const a of Object.keys(VENDORS)) vend[a] = r.pick(VENDORS[a]!);
    if (p.code === "TPA-WSC") vend["5300"] = "Allbright Facility Services";
    for (const m of glMonths(p)) {
      for (const a of Object.keys(OPEX[p.type]!)) {
        const amt = Math.round(opex.get(`${p.code}|${m}|${a}`)!);
        if (!amt) continue;
        const label = a === "5000" ? "Real estate tax escrow" : a === "5100" ? "Property insurance - monthly installment" : acctName(a);
        addInvoice(p.code, m, r.int(3, 26), a, vend[a]!, `${PFX[a]}-${p.code.slice(0, 3)}${(1000 + invSeq++).toString().slice(-4)}${r.int(10, 99)}`, `${label} ${ymStr(m)}`, amt);
      }
      const mg = Math.round(rev.get(`${p.code}|${m}`)! * MGMT[p.type]!);
      addInvoice(p.code, m, 28, "5400", vend["5400"]!, `MF-${p.code}-${ymStr(m)}`, `Management fee ${ymStr(m)} (${(MGMT[p.type]! * 100).toFixed(1)}% of revenue)`, mg);
    }
  }
  // planted AP items
  addInvoice("HOU-WCO", ym(2025, 9), 12, "5100", "Lonepine Insurance Brokers, Inc.", "PI-48211", "Property insurance premium 2025-26", cents(81900));
  addInvoice("HOU-WCO", ym(2026, 9), 10, "5100", "Lonepine Insurance Brokers, Inc.", "PI-55120", "Property insurance premium 2026-27", cents(84350));
  const dup = addInvoice("HOU-WCO", ym(2026, 9), 24, "5100", "Lonepine Insurance Brokers, Inc.", "PI-55120", "Property insurance premium 2026-27", cents(84350));
  const roof = addInvoice("TPA-WSC", ym(2026, 6), 16, "5300", "Suncoast Roofing Co.", "SR-24417", "Roof replacement section B, capital", cents(412000));
  // capex
  for (const job of JOBS) {
    const r = rngFor(`job:${job.id}`);
    for (const line of job.lines) {
      if (!line.invoiced) continue;
      const n = job.months.length;
      let left = line.invoiced;
      job.months.forEach((m, i) => {
        const amt = i === n - 1 ? left : Math.round((line.invoiced / n) * r.range(0.7, 1.3) / 100) * 100;
        left -= amt;
        addInvoice(job.prop, m, 20, "1550", job.contractor, `${job.id.slice(2)}-${line.code}-${String(i + 1).padStart(2, "0")}`, `${job.id} ${job.name}: ${line.desc} (pay app ${i + 1})`, amt, "AP invoice - capital");
      });
    }
  }
  // ---- AP payments: following month; Nov 2026 invoices and the second PI-55120 stay open
  const rp = rngFor("ap-pay");
  for (const inv of invoices) {
    const m = monthIdx(inv.date);
    if (inv === dup) continue;
    let pm = m + 1, day = rp.int(5, 20);
    if (inv === roof) day = 8;
    if (inv.no === "PI-55120") day = 9;
    if (inv.account !== "5400" && m === MN - 1 && rp.chance(0.04)) pm = MN + 1; // a few late October invoices
    if (pm > prop(inv.prop).lastGL) continue;
    inv.paid = dayOf(pm, day);
  }
  for (const p of PROPERTIES) for (const m of glMonths(p)) {
    const paid = invoices.filter((i) => i.prop === p.code && i.paid && monthIdx(i.paid) === m);
    const byDate = [...new Set(paid.map((i) => i.paid!))].sort();
    for (const d of byDate) {
      const xs = paid.filter((i) => i.paid === d);
      J(m, d, p.code, "AP check run", [...xs.map((i) => ln("2000", `Payment ${i.no}`, i.vendor, i.no, i.amount)), ln("1010", `Check run ${d}`, "", `CHK-${p.code}-${d}`, -xs.reduce((s, i) => s + i.amount, 0))]);
    }
  }

  // ---- debt service
  const loanBal: Record<string, number> = {};
  const npRows: Record<string, unknown>[] = [];
  for (const l of LOANS) {
    const props = Object.keys(l.alloc);
    for (const m of range(M0, MN)) {
      const x = loanMonth(l, m, v);
      let ri = x.interest, rpp = x.principal;
      props.forEach((c, i) => {
        const share = l.alloc[c]! / l.original;
        const it = i === props.length - 1 ? ri : Math.round(x.interest * share);
        const pr = i === props.length - 1 ? rpp : Math.round(x.principal * share);
        ri -= it; rpp -= pr;
        const lines = [ln("7000", `Interest ${l.id} ${ymStr(m)}`, l.lender, `${l.id}-${ymStr(m)}`, it)];
        if (pr) lines.push(ln("2500", `Principal ${l.id} ${ymStr(m)}`, l.lender, `${l.id}-${ymStr(m)}`, pr));
        lines.push(ln("1010", `Debt service ${l.id}`, l.lender, `${l.id}-${ymStr(m)}`, -(it + pr)));
        J(m, lastDay(m), c, "Debt service", lines);
      });
      loanBal[l.id] = x.open - x.principal;
    }
  }
  if (v.extensionSigned) {
    const fee = Math.round(loanMonth(LOANS[0]!, MN, v).open * 0.0025);
    J(MN, "2026-11-15", "DAL-TCO", "LN-01 extension fee", [ln("1600", "LN-01 extension fee 0.25% (extension to 2028-08-31)", "Harborline National Bank", "LN-01-EXT", fee), ln("1010", "LN-01 extension fee", "Harborline National Bank", "LN-01-EXT", -fee)]);
  }

  // ---- number journals
  journals.sort((a, b) => a.m - b.m || a.date.localeCompare(b.date) || a.prop.localeCompare(b.prop) || a.seq - b.seq);
  const counters = new Map<number, number>();
  for (const j of journals) {
    const n = (counters.get(j.m) ?? 0) + 1;
    counters.set(j.m, n);
    j.id = `JE-${ymStr(j.m).replace("-", "")}-${String(n).padStart(5, "0")}`;
  }
  for (const j of journals) {
    const d = j.lines.reduce((s, x) => s + x.dr - x.cr, 0);
    if (d !== 0) throw new Error(`unbalanced ${j.id} ${j.desc} ${d}`);
  }

  // ================= files
  const files: Record<string, string> = {};
  const A = (name: string, header: string[], rows: Record<string, unknown>[]): void => void (files[`accounting/${name}`] = csv(header, rows));

  A("properties.csv", ["code", "name", "city", "state", "type", "rsf", "owner_llc"], PROPERTIES.map((p) => ({ ...p })));
  A("tenants.csv", ["tenant_id", "legal_name", "dba", "parent_name"], TENANTS.map((t) => ({ tenant_id: t.id, legal_name: t.legal, dba: t.dba, parent_name: "" })));
  A("leases.csv", ["lease_id", "property", "tenant_id", "suite", "area_sf", "start", "end", "lease_type", "status", "move_out"],
    LEASES.map((l) => ({ lease_id: l.id, property: l.prop, tenant_id: l.tenant, suite: l.suite, area_sf: l.area, start: l.start, end: l.end, lease_type: l.type, status: l.moveOut ? "Moved Out" : "Active", move_out: l.moveOut ?? "" })));
  A("chart_of_accounts.csv", ["account", "account_name", "category", "in_noi"], ACCOUNTS.map(([a, n, c, noi]) => ({ account: a, account_name: n, category: c, in_noi: noi ? "Y" : "N" })));

  // rent rolls
  for (const m of range(RR0, MN)) {
    const rows: Record<string, unknown>[] = [];
    for (const p of PROPERTIES) {
      if (m > p.lastRR) continue;
      const suites = [...new Set(leasesByProp(p.code).map((l) => l.suite))];
      for (const s of suites) {
        const l = leasesByProp(p.code).find((x) => x.suite === s && activeIn(x, m));
        const area = leasesByProp(p.code).find((x) => x.suite === s)!.area;
        if (!l) { rows.push({ property: p.code, unit: s, tenant_name: "VACANT", status: "Vacant", area_sf: area }); continue; }
        const rent = contractRent(l, m);
        rows.push({ property: p.code, unit: s, lease_id: l.id, tenant_id: l.tenant, tenant_name: tenant(l.tenant).legal, status: "Occupied", area_sf: l.area,
          monthly_base_rent: money(rent), annual_rent_psf: ((rent * 12) / 100 / l.area).toFixed(2), monthly_recoveries: money(contractRec(l, m)), lease_from: l.start, lease_to: l.end });
      }
      for (const vs of VACANT_SUITES.filter((x) => x.prop === p.code)) rows.push({ property: p.code, unit: vs.suite, tenant_name: "VACANT", status: "Vacant", area_sf: vs.area });
    }
    A(`rent_roll_${ymStr(m)}.csv`, ["property", "unit", "lease_id", "tenant_id", "tenant_name", "status", "area_sf", "monthly_base_rent", "annual_rent_psf", "monthly_recoveries", "lease_from", "lease_to"], rows);
  }

  // GL detail + income statement
  const is = new Map<string, number>();
  for (const m of range(M0, MN)) {
    const rows: Record<string, unknown>[] = [];
    for (const j of journals.filter((x) => x.m === m)) for (const x of j.lines) {
      rows.push({ journal_id: j.id, date: j.date, period: ymStr(m), property: j.prop, account: x.account, account_name: acctName(x.account), description: x.desc, vendor_tenant: x.party, reference: x.ref, debit: x.dr ? money(x.dr) : "", credit: x.cr ? money(x.cr) : "" });
      const cat = acctCat(x.account);
      if (["Revenue", "Operating Expense", "Interest Expense"].includes(cat)) {
        const k = `${j.prop}|${m}|${x.account}`;
        is.set(k, (is.get(k) ?? 0) + (cat === "Revenue" ? x.cr - x.dr : x.dr - x.cr));
      }
    }
    A(`gl_detail_${ymStr(m)}.csv`, ["journal_id", "date", "period", "property", "account", "account_name", "description", "vendor_tenant", "reference", "debit", "credit"], rows);
  }
  const isRows = [...is.entries()].map(([k, a]) => { const [p, m, acc] = k.split("|"); return { p: p!, m: Number(m), acc: acc! , a }; })
    .sort((x, y) => x.p.localeCompare(y.p) || x.m - y.m || x.acc.localeCompare(y.acc))
    .map((x) => ({ property: x.p, month: ymStr(x.m), account: x.acc, account_name: acctName(x.acc), category: acctCat(x.acc), amount: money(x.a) }));
  A("income_statement_monthly.csv", ["property", "month", "account", "account_name", "category", "amount"], isRows);

  // balance sheet 2026-11 and notes payable
  const balTo = (c: string, m: number): Map<string, number> => {
    const b = new Map<string, number>();
    for (const j of journals) if (j.prop === c && j.m <= m) for (const x of j.lines) b.set(x.account, (b.get(x.account) ?? 0) + x.dr - x.cr);
    return b;
  };
  const npSplit = (l: (typeof LOANS)[number], m: number, share: number): { bal: number; cur: number; mat: string } => {
    const mat = l.id === "LN-01" && v.extensionSigned && m >= MN ? "2028-08-31" : l.maturity;
    const after = loanMonth(l, m, v);
    const bal = Math.round((after.open - after.principal) * share);
    const horizon = ym(yearOf(m) + 1, monthOf(m));
    if (monthIdx(mat) <= horizon) return { bal, cur: bal, mat };
    let cur = 0;
    for (let k = m + 1; k <= horizon; k++) cur += loanMonth(l, k, v).principal;
    return { bal, cur: Math.round(cur * share), mat };
  };
  void loanMaturity;
  const bsRows: Record<string, unknown>[] = [];
  for (const p of PROPERTIES) {
    const end = p.lastGL;
    const b = balTo(p.code, end);
    let ni = 0, re = 0;
    for (const j of journals) if (j.prop === p.code && j.m <= end) for (const x of j.lines) {
      const cat = acctCat(x.account);
      if (["Revenue", "Operating Expense", "Interest Expense"].includes(cat)) {
        const net = x.cr - x.dr;
        if (yearOf(j.m) === yearOf(end)) ni += net; else re += net;
      }
    }
    const row = (account: string, name: string, cls: string, amt: number, loanRef = ""): void => void bsRows.push({ property: p.code, as_of: lastDay(end), account, account_name: name, classification: cls, amount: money(amt), loan_ref: loanRef });
    for (const a of ["1010", "1200"]) row(a, acctName(a), "Current Asset", b.get(a) ?? 0);
    for (const a of ["1500", "1510", "1550", "1600"]) if (b.get(a)) row(a, acctName(a), "Noncurrent Asset", b.get(a)!);
    row("2000", acctName("2000"), "Current Liability", -(b.get("2000") ?? 0));
    if (b.get("2150")) row("2150", acctName("2150"), "Current Liability", -b.get("2150")!);
    for (const l of LOANS) if (l.alloc[p.code]) {
      const s = npSplit(l, end, l.alloc[p.code]! / l.original);
      row("2500", "Mortgage Notes Payable - Current", "Current Liability", s.cur, l.id);
      row("2500", "Mortgage Notes Payable - Long-term", "Long-term Liability", s.bal - s.cur, l.id);
    }
    row("3000", acctName("3000"), "Equity", -(b.get("3000") ?? 0));
    row("3100", "Retained Earnings (prior years)", "Equity", re);
    row("3900", "Current Year Net Income", "Equity", ni);
    const assets = ["1010", "1200", "1500", "1510", "1550", "1600"].reduce((s, a) => s + (b.get(a) ?? 0), 0);
    const le = -(b.get("2000") ?? 0) - (b.get("2150") ?? 0) - (b.get("2500") ?? 0) - (b.get("3000") ?? 0) + re + ni;
    if (assets !== le) throw new Error(`BS out of balance ${p.code} ${assets - le}`);
  }
  A("balance_sheet_2026-11.csv", ["property", "as_of", "account", "account_name", "classification", "amount", "loan_ref"], bsRows);
  for (const l of LOANS) for (const m of range(ym(2026, 1), MN)) for (const c of Object.keys(l.alloc)) {
    const s = npSplit(l, m, l.alloc[c]! / l.original);
    npRows.push({ month: ymStr(m), property: c, loan_ref: l.id, lender: l.lender, balance: money(s.bal), current_portion: money(s.cur), long_term_portion: money(s.bal - s.cur), maturity_date: s.mat });
  }
  A("notes_payable_2026.csv", ["month", "property", "loan_ref", "lender", "balance", "current_portion", "long_term_portion", "maturity_date"], npRows);

  // AR aging + tenant ledger
  const asOf = Date.UTC(2026, 10, 30);
  const ar = new Map<string, number[]>();
  const open = new Map<string, { t: string; date: string; amt: number }>();
  for (const r of ledger) {
    if (r.type === "Charge") { const o = open.get(r.ref) ?? { t: r.tenant, date: r.date, amt: 0 }; o.amt += r.amount; open.set(r.ref, o); }
    else if (r.applied) open.get(r.applied)!.amt += r.amount;
    else open.set(r.ref, { t: r.tenant, date: r.date, amt: r.amount });
  }
  for (const o of open.values()) {
    if (!o.amt) continue;
    const days = Math.round((asOf - Date.parse(o.date)) / 86400000);
    const b = days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : 3;
    const arr = ar.get(o.t) ?? [0, 0, 0, 0];
    arr[b]! += o.amt;
    ar.set(o.t, arr);
  }
  const agingRows = TENANTS.filter((t) => ar.has(t.id)).map((t) => {
    const a = ar.get(t.id)!;
    return { tenant_id: t.id, tenant_name: t.legal, property: t.prop, current_0_30: money(a[0]!), days_31_60: money(a[1]!), days_61_90: money(a[2]!), days_91_plus: money(a[3]!), total: money(a[0]! + a[1]! + a[2]! + a[3]!) };
  });
  A("ar_aging_2026-11-30.csv", ["tenant_id", "tenant_name", "property", "current_0_30", "days_31_60", "days_61_90", "days_91_plus", "total"], agingRows);
  ledger.sort((a, b) => a.tenant.localeCompare(b.tenant) || a.date.localeCompare(b.date) || (a.type === b.type ? 0 : a.type === "Charge" ? -1 : 1));
  const runBal = new Map<string, number>();
  A("tenant_ledger.csv", ["tenant_id", "property", "lease_id", "date", "type", "charge_code", "description", "reference", "applied_to", "amount", "balance"], ledger.map((r) => {
    const b = (runBal.get(r.tenant) ?? 0) + r.amount;
    runBal.set(r.tenant, b);
    return { tenant_id: r.tenant, property: r.prop, lease_id: r.lease, date: r.date, type: r.type, charge_code: r.code, description: r.desc, reference: r.ref, applied_to: r.applied, amount: money(r.amount), balance: money(b) };
  }));

  // payables register
  const apRows = invoices.filter((i) => !i.paid || (i.date >= "2026-01-01" && /capital|roof|replacement/i.test(i.desc)))
    .sort((a, b) => a.prop.localeCompare(b.prop) || a.date.localeCompare(b.date) || a.no.localeCompare(b.no))
    .map((i) => ({ property: i.prop, vendor: i.vendor, invoice_no: i.no, invoice_date: i.date, account: i.account, account_name: acctName(i.account), description: i.desc, amount: money(i.amount), status: i.paid ? "PAID" : "OPEN", paid_date: i.paid ?? "", journal_id: i.j.id }));
  A("payables_open_2026-11-30.csv", ["property", "vendor", "invoice_no", "invoice_date", "account", "account_name", "description", "amount", "status", "paid_date", "journal_id"], apRows);

  // budget 2026
  const bud: Record<string, unknown>[] = [];
  for (const p of PROPERTIES) for (const m of range(ym(2026, 1), ym(2026, 12))) {
    const add = (a: string, c: number): void => void (c && bud.push({ property: p.code, month: ymStr(m), account: a, account_name: acctName(a), amount: money(Math.round(c)) }));
    let br = 0, bc = 0;
    for (const l of leasesByProp(p.code)) {
      const ok = monthIdx(l.start) <= m && m <= monthIdx(l.end); // budget ignores unplanned early move-outs
      if (!ok) continue;
      const pre = { ...l, moveOut: null };
      br += contractRent(pre, m);
      bc += contractRec(pre, m);
    }
    const prior = (a: string): number => is.get(`${p.code}|${m - 12}|${a}`) ?? 0;
    add("4000", br); add("4100", bc); add("4200", prior("4200") * 1.02); add("4300", prior("4300"));
    const revB = br + bc + prior("4200") * 1.02 + prior("4300");
    for (const a of Object.keys(OPEX[p.type]!)) {
      const avg2025 = range(ym(2025, 1), ym(2025, 12)).reduce((s, k) => s + (is.get(`${p.code}|${k}|${a}`) ?? 0), 0) / 12;
      if (a === "5100" && p.code === "HOU-WCO") { add(a, monthOf(m) === 9 ? cents(84000) : 0); continue; }
      add(a, avg2025 * 1.03);
    }
    add("5400", revB * MGMT[p.type]!);
    for (const l of LOANS) if (l.alloc[p.code]) add("7000", loanMonth(l, Math.min(m, MN), baseV).interest * (l.alloc[p.code]! / l.original));
  }
  A("budget_2026.csv", ["property", "month", "account", "account_name", "amount"], bud);

  // construction jobs
  A("construction_jobs.csv", ["job_id", "property", "job_name", "status", "contractor", "cost_code", "line_description", "original_budget", "revised_budget", "invoiced_to_date"],
    JOBS.flatMap((j) => j.lines.map((x) => ({ job_id: j.id, property: j.prop, job_name: j.name, status: j.status, contractor: j.contractor, cost_code: x.code, line_description: x.desc, original_budget: money(x.original), revised_budget: money(x.revised), invoiced_to_date: money(x.invoiced) }))));

  void dateAdd;
  return { files, is, ar, loanBal };
}

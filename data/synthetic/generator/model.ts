/** Story constants (STORY.md) plus deterministic filler tenants and leases. */
import { cents, rngFor, ym } from "./lib.ts";

export const COMPANY = "Halvorsen Pike Realty Partners";
export const M0 = ym(2024, 12); // first GL month
export const MN = ym(2026, 11); // last closed month
export const RR0 = ym(2025, 11); // first rent roll
export const monthIdx = (iso: string): number => ym(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)));

export type PropType = "Office" | "Retail" | "Industrial" | "Mixed-use";
export interface Property {
  code: string; name: string; city: string; state: string; type: PropType; rsf: number;
  owner_llc: string; loan: string | null; am: string; pm: string;
  lastGL: number; lastRR: number; // last month with GL / rent roll
}

const AM_TX = "Priya Natarajan", AM_W = "Owen Castellano", AM_SE = "Renee Okafor";
const P = (code: string, name: string, cs: string, type: PropType, rsf: number, llc: string, loan: string | null, am: string, pm: string): Property => {
  const [city, state] = cs.split(", ") as [string, string];
  return { code, name, city, state, type, rsf, owner_llc: llc, loan, am, pm, lastGL: MN, lastRR: MN };
};
export const PROPERTIES: Property[] = [
  P("DAL-TCO", "Trinity Crossing Office Center", "Dallas, TX", "Office", 310000, "HPRP Trinity Crossing LLC", "LN-01", AM_TX, "Celeste Marchand"),
  P("HOU-BRP", "Bayou Ridge Plaza", "Houston, TX", "Retail", 185000, "HPRP Bayou Ridge LLC", "LN-02", AM_TX, "Tobias Lindqvist"),
  P("PHX-SGL", "Sonoran Gateway Logistics Park", "Phoenix, AZ", "Industrial", 420000, "HPRP Sonoran Gateway LLC", "LN-03", AM_W, "Marisol Ybarra"),
  P("ATL-CRD", "Chattahoochee Ridge Distribution Center", "Atlanta, GA", "Industrial", 360000, "HPRP Chattahoochee Ridge LLC", "LN-03", AM_SE, "Desmond Achterberg"),
  P("CLT-ICX", "Catawba Interchange Industrial", "Charlotte, NC", "Industrial", 240000, "HPRP Catawba Interchange LLC", "LN-03", AM_SE, "Lydia Fairweather"),
  P("DEN-LPT", "Larimer Point Tower", "Denver, CO", "Office", 265000, "HPRP Larimer Point LLC", "LN-04", AM_W, "Anselm Corrigan"),
  P("CLT-SQO", "Selwyn Quarter Offices", "Charlotte, NC", "Office", 150000, "HPRP Selwyn Quarter LLC", "LN-05", AM_SE, "Bettina Oyelaran"),
  P("NSH-GWX", "Gulch West Exchange", "Nashville, TN", "Mixed-use", 210000, "HPRP Gulch West LLC", "LN-06", AM_SE, "Harlan Vossberg"),
  P("TPA-WSC", "Westshore Commons", "Tampa, FL", "Retail", 160000, "HPRP Westshore Commons LLC", "LN-07", AM_SE, "Inez Calloway"),
  P("FTW-EFL", "Elm Fork Logistics", "Fort Worth, TX", "Industrial", 300000, "HPRP Elm Fork LLC", "LN-08", AM_TX, "Ruben Szymanski"),
  P("HOU-WCO", "Westchase Commerce Office", "Houston, TX", "Office", 175000, "HPRP Westchase Commerce LLC", "LN-09", AM_TX, "Greta Halloway"),
  P("PHX-CMS", "Camelback Mesa Shops", "Phoenix, AZ", "Retail", 120000, "HPRP Camelback Mesa LLC", null, AM_W, "Joaquin Pellerin"),
  P("DEN-SPI", "South Platte Industrial", "Denver, CO", "Industrial", 210000, "HPRP South Platte LLC", "LN-10", AM_W, "Wendell Strauss"),
  P("NSH-HVC", "Harpeth Valley Center", "Nashville, TN", "Retail", 140000, "HPRP Harpeth Valley LLC", null, AM_SE, "Odessa Brightwater"),
];
export const prop = (code: string): Property => PROPERTIES.find((p) => p.code === code)!;
prop("DEN-SPI").lastRR = ym(2026, 9);
prop("NSH-HVC").lastGL = ym(2026, 10);
prop("NSH-HVC").lastRR = ym(2026, 10);

// ---------------- loans
export interface Loan {
  id: string; props: string[]; alloc: Record<string, number>; lender: string; original: number;
  amortYears: number | null; fixed: number | null; spread: number | null; origination: string; maturity: string;
  covenants: string; extension: string; guarantor: string; notes: string;
}
const L = (id: string, props: string[], lender: string, orig: number, amort: number | null, fixed: number | null, spread: number | null, origination: string, maturity: string, covenants: string, extension = "None", notes = ""): Loan => ({
  id, props, alloc: { [props[0]!]: cents(orig) }, lender, original: cents(orig), amortYears: amort, fixed, spread, origination, maturity,
  covenants, extension, guarantor: "HPRP Operating Partnership, LP (non-recourse carve-outs)", notes,
});
export const LOANS: Loan[] = [
  L("LN-01", ["DAL-TCO"], "Harborline National Bank", 48500000, null, null, 0.0275, "2022-08-31", "2027-08-31",
    "DSCR >= 1.25x (T12, tested quarterly); cash sweep below 1.25x", "One 12-month option; requires DSCR >= 1.35x and 0.25% fee"),
  L("LN-02", ["HOU-BRP"], "Cobalt Mutual Life", 31200000, null, null, 0.031, "2022-03-31", "2027-03-31",
    "DSCR >= 1.20x", "None", "Interest rate cap, strike 4.50% on 1M Term SOFR, expires 2027-01-31"),
  L("LN-03", ["PHX-SGL", "ATL-CRD", "CLT-ICX"], "Harborline National Bank", 74000000, null, 0.0535, null, "2022-05-31", "2029-05-31",
    "Pool DSCR >= 1.30x; Sec. 9.3 cross-default to other Harborline loans to borrower affiliates with principal > $10M", "None", "Cross-collateralized pool"),
  L("LN-04", ["DEN-LPT"], "Granite Peak Bank", 41000000, null, 0.0485, null, "2021-11-30", "2028-11-30", "DSCR >= 1.20x"),
  L("LN-05", ["CLT-SQO"], "Sundial Capital Credit", 22750000, 25, 0.051, null, "2020-07-01", "2027-06-30", "DSCR >= 1.25x"),
  L("LN-06", ["NSH-GWX"], "Cumberland Trust Bank", 36400000, null, 0.046, null, "2023-02-28", "2030-02-28", "DSCR >= 1.25x"),
  L("LN-07", ["TPA-WSC"], "Gulfline Bank", 18900000, 30, 0.0575, null, "2019-10-01", "2029-09-30", "DSCR >= 1.20x"),
  L("LN-08", ["FTW-EFL"], "Cobalt Mutual Life", 27300000, null, 0.044, null, "2021-01-31", "2031-01-31", "DSCR >= 1.25x"),
  L("LN-09", ["HOU-WCO"], "Granite Peak Bank", 25600000, null, null, 0.029, "2023-04-30", "2028-04-30", "DSCR >= 1.20x"),
  L("LN-10", ["DEN-SPI"], "Sundial Capital Credit", 15800000, 30, 0.0595, null, "2020-11-01", "2030-10-31", "DSCR >= 1.25x"),
];
prop("PHX-SGL"); // pool allocation (sums to 74,000,000)
LOANS[2]!.alloc = { "PHX-SGL": cents(30000000), "ATL-CRD": cents(24500000), "CLT-ICX": cents(19500000) };
export const loan = (id: string): Loan => LOANS.find((l) => l.id === id)!;

/** 1M Term SOFR by month (2026: 4.05% all year, per STORY). */
export function sofr(m: number): number {
  if (m >= ym(2025, 12)) return 0.0405;
  const path = [0.0436, 0.0431, 0.0432, 0.0431, 0.0432, 0.0431, 0.0432, 0.0433, 0.0432, 0.0422, 0.0420, 0.0412, 0.0405];
  return path[m - M0] ?? 0.0405;
}
export interface Variant { name: string; corvanePaid: boolean; extensionSigned: boolean; dallasRefi: boolean }
export const VARIANTS = ["corvane-paid", "extension-signed", "dallas-refi"] as const;
export function variant(name: string): Variant {
  return { name, corvanePaid: name === "corvane-paid", extensionSigned: name === "extension-signed", dallasRefi: name === "dallas-refi" };
}
export function loanRate(l: Loan, m: number, v: Variant): number {
  if (l.fixed !== null) return l.fixed;
  let spread = l.spread!;
  if (l.id === "LN-01" && v.dallasRefi && m >= ym(2026, 9)) spread = 0.0375;
  return sofr(m) + spread;
}
export const loanMaturity = (l: Loan, v: Variant): string => (l.id === "LN-01" && v.extensionSigned ? "2028-08-31" : l.maturity);

/** Monthly balance schedule: balance at start of month m, interest (rate/12, 30/360) and principal. */
export function loanMonth(l: Loan, m: number, v: Variant): { open: number; interest: number; principal: number } {
  const o = monthIdx(l.origination) + (l.origination.endsWith("-01") ? 0 : 1);
  let bal = l.original;
  for (let k = o; k <= m; k++) {
    const r = loanRate(l, k, v) / 12;
    const interest = Math.round(bal * r);
    let principal = 0;
    if (l.amortYears) {
      const n = l.amortYears * 12;
      const pmt = Math.round((l.original * (l.fixed! / 12)) / (1 - Math.pow(1 + l.fixed! / 12, -n)));
      principal = pmt - interest;
    }
    if (k === m) return { open: bal, interest, principal };
    bal -= principal;
  }
  throw new Error("loanMonth before origination");
}

// ---------------- tenants & leases
export interface Tenant { id: string; legal: string; dba: string; parent: string | null; prop: string }
export interface Step { from: number; c: number }
export interface Lease {
  id: string; prop: string; tenant: string; suite: string; area: number; start: string; end: string;
  type: "Full Service" | "NNN" | "Modified Gross"; rent: Step[]; rec: Step[]; moveOut: string | null; named: boolean;
}
export const TENANTS: Tenant[] = [];
export const LEASES: Lease[] = [];
export const VACANT_SUITES: { prop: string; suite: string; area: number }[] = [];
export const tenant = (id: string): Tenant => TENANTS.find((t) => t.id === id)!;
export const lease = (id: string): Lease => LEASES.find((l) => l.id === id)!;

const stepAt = (s: Step[], m: number): number => {
  let c = 0;
  for (const x of s) if (x.from <= m) c = x.c;
  return c;
};
export const endMonth = (l: Lease): number => monthIdx(l.moveOut ?? l.end);
export const activeIn = (l: Lease, m: number): boolean => monthIdx(l.start) <= m && m <= endMonth(l);
/** Contractual monthly base rent (what the rent roll shows). */
export const contractRent = (l: Lease, m: number): number => (activeIn(l, m) ? stepAt(l.rent, m) : 0);
export const contractRec = (l: Lease, m: number): number => (activeIn(l, m) ? stepAt(l.rec, m) : 0);

/** Annual escalations of `esc` on the start anniversary, monthly rent at window start = area*psf/12. */
function escSteps(area: number, psf: number, start: string, esc = 0.03): Step[] {
  const anniv = Number(start.slice(5, 7));
  let c = Math.round((area * psf * 100) / 12);
  const out: Step[] = [{ from: monthIdx(start), c }];
  for (let m = M0 + 1; m <= MN; m++) {
    if ((m % 12) + 1 === anniv && m > monthIdx(start)) {
      c = Math.round(c * (1 + esc));
      out.push({ from: m, c });
    }
  }
  return out;
}
const flat = (from: string, c: number): Step[] => [{ from: monthIdx(from), c }];

function addTenant(id: string, prop: string, legal: string, dba = legal, parent: string | null = null): void {
  TENANTS.push({ id, legal, dba, parent, prop });
}
function addLease(x: Omit<Lease, "named" | "moveOut"> & { moveOut?: string | null; named?: boolean }): Lease {
  const l: Lease = { moveOut: null, named: true, ...x };
  LEASES.push(l);
  return l;
}

// ---- named story tenants
const CH = "Corvane Holdings, LLC";
addTenant("T-1001", "DAL-TCO", "Corvane Logistics Group, Inc.", "Corvane Logistics", CH);
addTenant("T-2001", "PHX-SGL", "Corvane Logistics West, LLC", "Corvane West", CH);
addTenant("T-3001", "ATL-CRD", "Corvane Distribution Southeast, LLC", "Corvane Distribution", CH);
addTenant("T-1101", "HOU-WCO", "Meridian Health Partners, PLLC", "Meridian Health Partners");
addTenant("T-1102", "FTW-EFL", "Meridian Health Partners of Texas, P.A.", "Meridian Health Partners");
addTenant("T-1201", "HOU-BRP", "Saltgrass & Ember Kitchen, LLC", "Saltgrass & Ember Kitchen");
addTenant("T-1301", "PHX-CMS", "Halcyon Pharmacy, Inc.", "Halcyon Pharmacy");
addTenant("T-1401", "TPA-WSC", "IronLine Fitness, LLC", "IronLine Fitness");
addTenant("T-1501", "NSH-GWX", "Harbor & Pine Outfitters, LLC", "Harbor & Pine Outfitters");
addTenant("T-1601", "DEN-LPT", "Brightpath Learning Co.", "Brightpath Learning");
addTenant("T-1602", "DEN-LPT", "Alder & Finch LLP", "Alder & Finch");
addTenant("T-1603", "DEN-LPT", "Quarry Peak Software, Inc.", "Quarry Peak Software");
addTenant("T-1604", "DEN-LPT", "Sterling Ascent Advisors, LLC", "Sterling Ascent Advisors");

addLease({ id: "L-DAL-TCO-001", prop: "DAL-TCO", tenant: "T-1001", suite: "Floors 9-14", area: 98000, start: "2019-09-01", end: "2029-08-31", type: "Full Service", rent: flat("2019-09-01", 22458333), rec: flat("2019-09-01", 1850000) });
addLease({ id: "L-PHX-SGL-001", prop: "PHX-SGL", tenant: "T-2001", suite: "Bldg A", area: 180000, start: "2021-04-01", end: "2030-03-31", type: "NNN", rent: flat("2021-04-01", 14100000), rec: flat("2021-04-01", 3600000) });
addLease({ id: "L-ATL-CRD-001", prop: "ATL-CRD", tenant: "T-3001", suite: "Bldg 1", area: 150000, start: "2022-01-01", end: "2028-12-31", type: "NNN", rent: flat("2022-01-01", 8875000), rec: flat("2022-01-01", 2750000) });
addLease({ id: "L-HOU-WCO-001", prop: "HOU-WCO", tenant: "T-1101", suite: "Suite 400", area: 16500, start: "2021-03-01", end: "2031-02-28", type: "Full Service", rent: escSteps(16500, 27, "2021-03-01"), rec: flat("2021-03-01", 0) });
addLease({ id: "L-FTW-EFL-001", prop: "FTW-EFL", tenant: "T-1102", suite: "Flex F-110", area: 6800, start: "2023-05-01", end: "2028-04-30", type: "NNN", rent: escSteps(6800, 9.75, "2023-05-01"), rec: flat("2023-05-01", cents((6800 * 2.4) / 12)) });
addLease({ id: "L-HOU-BRP-001", prop: "HOU-BRP", tenant: "T-1201", suite: "Unit 120", area: 7200, start: "2020-06-01", end: "2030-05-31", type: "NNN", rent: flat("2020-06-01", 1800000), rec: flat("2020-06-01", 615000) });
addLease({ id: "L-PHX-CMS-001", prop: "PHX-CMS", tenant: "T-1301", suite: "Unit B-4", area: 9600, start: "2021-10-01", end: "2031-09-30", type: "NNN", rent: flat("2021-10-01", 1440000), rec: flat("2021-10-01", 402000) });
addLease({ id: "L-TPA-WSC-001", prop: "TPA-WSC", tenant: "T-1401", suite: "Unit 200", area: 14000, start: "2020-02-01", end: "2030-01-31", type: "NNN", rent: flat("2020-02-01", 2158333), rec: [{ from: monthIdx("2020-02-01"), c: 608000 }, { from: ym(2026, 1), c: 741667 }] });
addLease({ id: "L-NSH-GWX-001", prop: "NSH-GWX", tenant: "T-1501", suite: "Retail 105", area: 9000, start: "2018-07-01", end: "2028-06-30", type: "NNN",
  rent: [{ from: monthIdx("2018-07-01"), c: 1820388 }, { from: ym(2025, 7), c: 1875000 }, { from: ym(2026, 7), c: 1931250 }], rec: flat("2018-07-01", 570000) });
addLease({ id: "L-DEN-LPT-001", prop: "DEN-LPT", tenant: "T-1601", suite: "Suite 300", area: 13500, start: "2022-02-01", end: "2029-01-31", type: "Full Service", rent: flat("2022-02-01", 3375000), rec: flat("2022-02-01", 0) });
addLease({ id: "L-DEN-LPT-002", prop: "DEN-LPT", tenant: "T-1602", suite: "Floors 15-16", area: 52000, start: "2014-05-01", end: "2026-04-30", moveOut: "2026-04-30", type: "Full Service", rent: escSteps(52000, 31.5, "2014-05-01"), rec: flat("2014-05-01", 0) });
addLease({ id: "L-DEN-LPT-003", prop: "DEN-LPT", tenant: "T-1603", suite: "Floors 11-12", area: 38000, start: "2019-09-01", end: "2029-08-31", moveOut: "2026-08-31", type: "Full Service", rent: escSteps(38000, 29, "2019-09-01"), rec: flat("2019-09-01", 0) });
addLease({ id: "L-DEN-LPT-004", prop: "DEN-LPT", tenant: "T-1604", suite: "Floors 8-9", area: 36000, start: "2017-03-01", end: "2027-02-28", type: "Full Service", rent: escSteps(36000, 30.5, "2017-03-01"), rec: flat("2017-03-01", 0) });

// ---- filler
interface FillCfg { code: string; idBase: number; occ: number; n: number; psf: [number, number]; recPsf: [number, number] | null; suite: (i: number) => string }
const FILL: FillCfg[] = [
  { code: "DAL-TCO", idBase: 1002, occ: 0.92, n: 14, psf: [26, 32], recPsf: null, suite: (i) => `Suite ${200 + i * 100}` },
  { code: "HOU-BRP", idBase: 1202, occ: 0.93, n: 16, psf: [20, 30], recPsf: [7, 8.5], suite: (i) => `Unit ${130 + i * 10}` },
  { code: "PHX-SGL", idBase: 2002, occ: 0.93, n: 7, psf: [6.6, 7.4], recPsf: [2.1, 2.5], suite: (i) => `Bldg ${"BCDEFGH"[i]}` },
  { code: "ATL-CRD", idBase: 3002, occ: 0.92, n: 6, psf: [6.5, 7.0], recPsf: [1.9, 2.3], suite: (i) => `Bldg ${i + 2}` },
  { code: "CLT-ICX", idBase: 4001, occ: 0.93, n: 8, psf: [7.0, 7.6], recPsf: [2.0, 2.4], suite: (i) => `Unit ${100 + i * 100}` },
  { code: "DEN-LPT", idBase: 1605, occ: 241000 / 265000, n: 9, psf: [27, 31], recPsf: null, suite: (i) => `Suite ${1300 + i * 100}` },
  { code: "CLT-SQO", idBase: 1701, occ: 0.93, n: 11, psf: [27, 32], recPsf: null, suite: (i) => `Suite ${110 + i * 40}` },
  { code: "NSH-GWX", idBase: 1502, occ: 0.94, n: 13, psf: [24, 32], recPsf: [6.5, 8], suite: (i) => `Suite ${200 + i * 50}` },
  { code: "TPA-WSC", idBase: 1402, occ: 0.94, n: 15, psf: [20, 30], recPsf: [5.5, 6.5], suite: (i) => `Unit ${210 + i * 10}` },
  { code: "FTW-EFL", idBase: 1801, occ: 0.95, n: 6, psf: [6.6, 7.8], recPsf: [2.0, 2.4], suite: (i) => `Bldg ${"ABCDEF"[i]}-${100 + i}` },
  { code: "HOU-WCO", idBase: 1103, occ: 0.9, n: 12, psf: [24, 29], recPsf: null, suite: (i) => `Suite ${500 + i * 50}` },
  { code: "PHX-CMS", idBase: 1302, occ: 0.94, n: 14, psf: [22, 32], recPsf: [6.5, 8], suite: (i) => `Unit C-${i + 1}` },
  { code: "DEN-SPI", idBase: 1901, occ: 0.95, n: 6, psf: [7.5, 9.5], recPsf: [2.2, 2.6], suite: (i) => `Unit ${100 + i * 100}` },
  { code: "NSH-HVC", idBase: 2101, occ: 0.93, n: 13, psf: [19, 27], recPsf: [6, 7.5], suite: (i) => `Unit ${300 + i * 10}` },
];

const A1 = ["Bluestem", "Cedarline", "Ironvale", "Larkmoor", "Quillfield", "Redhaven", "Stonebrook", "Thistledown", "Verdane", "Wrenfield", "Ashgrove", "Bramblewick", "Copperleaf", "Driftmere", "Elmsworth", "Fenwright", "Glenhollow", "Hartsell", "Juniperra", "Kestrelton", "Lowmarsh", "Mossbank", "Northvale", "Oakhurst", "Pellridge", "Ravenmoor", "Saltmarsh", "Tidewell", "Umberly", "Valecrest", "Westerly", "Yarrowby", "Zephyrine", "Amberfold", "Birchmont", "Coldwater", "Dunmore", "Emberly", "Foxlane", "Greywell"];
const SUF: Record<PropType, string[]> = {
  Office: ["Advisors, LLC", "Partners LLP", "Insurance Services, Inc.", "Engineering Group, Inc.", "Analytics, LLC", "Capital Management, LLC", "Consulting Group, LLC", "Title & Escrow, LLC", "Software, Inc.", "Wealth Partners, LLC", "Architects, PLLC", "Staffing Solutions, Inc."],
  Industrial: ["Logistics, LLC", "Supply Co.", "Fulfillment, Inc.", "Packaging Corp.", "Freight Systems, LLC", "Building Products, Inc.", "Cold Storage, LLC", "Distribution, Inc.", "Components, LLC"],
  Retail: ["Coffee Roasters, LLC", "Nail Studio, LLC", "Mattress Co.", "Wireless, Inc.", "Taqueria, LLC", "Dental Group, PLLC", "Cleaners, LLC", "Pet Supply, Inc.", "Burger Co., LLC", "Yoga Studio, LLC", "Optical, Inc.", "Tea House, LLC", "Bank & Trust", "Urgent Care, PLLC", "Books & Games, LLC", "Barbershop, LLC"],
  "Mixed-use": [],
};
SUF["Mixed-use"] = [...SUF.Office.slice(0, 6), ...SUF.Retail.slice(0, 8)];

const usedNames = new Set<string>();
function fillerName(r: ReturnType<typeof rngFor>, t: PropType): { legal: string; dba: string } {
  for (;;) {
    const a = r.pick(A1), s = r.pick(SUF[t]);
    const legal = `${a} ${s}`;
    if (usedNames.has(legal)) continue;
    usedNames.add(legal);
    return { legal, dba: `${a} ${s.replace(/,? ?(LLC|LLP|Inc\.|PLLC|Corp\.)$/, "").replace(/,$/, "")}` };
  }
}

const round100 = (x: number): number => Math.round(x / 100) * 100;
for (const f of FILL) {
  const p = prop(f.code);
  const r = rngFor(`filler:${f.code}`);
  const namedArea = LEASES.filter((l) => l.prop === f.code).reduce((s, l) => s + l.area, 0);
  const target = round100(p.rsf * f.occ) - namedArea;
  const w = Array.from({ length: f.n }, () => r.range(0.5, 2.2));
  const ws = w.reduce((a, b) => a + b, 0);
  const areas = w.map((x) => round100((x / ws) * target));
  areas[areas.length - 1]! += target - areas.reduce((a, b) => a + b, 0);
  let lseq = LEASES.filter((l) => l.prop === f.code).length;
  areas.forEach((area, i) => {
    const id = `T-${f.idBase + i}`;
    const kind: PropType = p.type === "Mixed-use" ? (i % 2 === 0 ? "Retail" : "Office") : p.type;
    const nm = fillerName(r, kind);
    addTenant(id, f.code, nm.legal, nm.dba);
    const sy = r.int(2016, 2024), sm = r.int(1, 12);
    const start = `${sy}-${String(sm).padStart(2, "0")}-01`;
    const term = r.pick([5, 7, 10]);
    let ey = sy + term, em = sm - 1;
    if (em === 0) { em = 12; ey -= 1; }
    while (ey * 12 + em < 2027 * 12 + 2) ey += term; // keep filler leases running through the window
    const end = `${ey}-${String(em).padStart(2, "0")}-${new Date(Date.UTC(ey, em, 0)).getUTCDate()}`;
    const nnn = f.recPsf !== null && kind !== "Office";
    const psf = r.range(f.psf[0], f.psf[1]);
    const recAnnual = nnn ? r.range(f.recPsf![0], f.recPsf![1]) : r.chance(0.3) ? r.range(0.4, 1.2) : 0;
    const rec0 = Math.round((area * recAnnual * 100) / 12);
    const rec: Step[] = [{ from: monthIdx(start), c: rec0 }];
    const tpaUp = f.code === "TPA-WSC" ? 1.22 : 1.03; // TPA-WSC: inflated 2026 CAM estimate
    rec.push({ from: ym(2025, 1), c: Math.round(rec0 * 1.03) }, { from: ym(2026, 1), c: Math.round(rec0 * 1.03 * tpaUp) });
    lseq += 1;
    addLease({
      id: `L-${f.code}-${String(lseq).padStart(3, "0")}`, prop: f.code, tenant: id, suite: f.suite(i), area, start, end,
      type: nnn ? "NNN" : recAnnual > 0 ? "Modified Gross" : "Full Service", rent: escSteps(area, psf, start), rec: rec0 ? rec : flat(start, 0), named: false,
    });
  });
  // vacant suites fill the rest of RSF
  const vac = p.rsf - round100(p.rsf * f.occ);
  const nv = vac > 20000 ? 3 : vac > 8000 ? 2 : 1;
  let left = vac;
  for (let k = 0; k < nv; k++) {
    const a = k === nv - 1 ? left : round100(vac / nv);
    left -= a;
    VACANT_SUITES.push({ prop: f.code, suite: `${f.suite(f.n + k)}`, area: a });
  }
}

/** Tune DAL-TCO filler rents so Corvane is 33.5% of in-place base rent on the Nov 2026 rent roll. */
{
  const dal = LEASES.filter((l) => l.prop === "DAL-TCO" && !l.named);
  const corv = contractRent(lease("L-DAL-TCO-001"), MN);
  const want = Math.round(corv / 0.335) - corv;
  const have = dal.reduce((s, l) => s + contractRent(l, MN), 0);
  const k = want / have;
  for (const l of dal) for (const s of l.rent) s.c = Math.round(s.c * k);
}

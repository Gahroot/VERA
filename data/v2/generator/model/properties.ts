/** Properties: the 14 v1 story assets (same codes) plus generated active and disposed assets. */
import { type Rng, round100 } from "../lib.ts";
import { AM_REGIONS, STORY_PMS } from "./people.ts";
import { MARKETS, PLACE, TYPE_MARKETS, TYPE_NOUN } from "./names.ts";
import type { Fund, Market, OpexProfile, Person, Property, PropType } from "./types.ts";

export const SNOW_MARKETS = new Set(["DEN", "SLC", "CHI", "IND", "CMH", "KCY", "BOS", "SEA"]);
export const market = (code: string): Market => MARKETS.find((m) => m.code === code)!;

/** Opex $/SF/yr at 2024 levels by account (see accounting/coa.ts). */
const OPEX: Record<PropType, Record<string, number>> = {
  Office: { "5000": 3.3, "5100": 0.62, "5200": 2.3, "5300": 1.5, "5310": 1.4, "5320": 0.15, "5330": 0.7, "5350": 0.25, "5360": 0.04, "5500": 0.5 },
  Industrial: { "5000": 1.15, "5100": 0.28, "5200": 0.12, "5300": 0.4, "5320": 0.08, "5360": 0.02, "5500": 0.08 },
  Retail: { "5000": 2.6, "5100": 0.55, "5200": 0.6, "5300": 0.95, "5310": 0.35, "5320": 0.3, "5330": 0.4, "5360": 0.05, "5500": 0.3, "5600": 0.2 },
  "Mixed-use": { "5000": 3.0, "5100": 0.6, "5200": 1.9, "5300": 1.3, "5310": 1.1, "5320": 0.2, "5330": 0.6, "5350": 0.15, "5360": 0.04, "5500": 0.45, "5600": 0.1 },
  "Life Science/Flex": { "5000": 3.6, "5100": 0.8, "5200": 3.2, "5300": 1.8, "5310": 0.9, "5320": 0.2, "5330": 0.5, "5360": 0.04, "5500": 0.5 },
};
const MGMT: Record<PropType, number> = { Office: 0.03, Industrial: 0.025, Retail: 0.035, "Mixed-use": 0.03, "Life Science/Flex": 0.025 };
const CAP: Record<PropType, number> = { Industrial: 0.063, Office: 0.0855, Retail: 0.0775, "Mixed-use": 0.0765, "Life Science/Flex": 0.0755 };

function opexProfile(r: Rng, type: PropType, mkt: string): OpexProfile {
  const psf: Record<string, number> = {};
  for (const [a, v] of Object.entries(OPEX[type])) psf[a] = Math.round(v * r.range(0.85, 1.18) * 1000) / 1000;
  const snow = SNOW_MARKETS.has(mkt);
  if (snow) psf["5340"] = Math.round((type === "Industrial" ? 0.12 : 0.22) * r.range(0.8, 1.2) * 1000) / 1000;
  const inst = r.pick([[1], [1, 7], [3, 9], [6, 12], [11]]);
  return { psf, inflation: r.range(0.028, 0.045), tax_installments: inst, insurance_renewal_month: r.int(1, 12), snow, mgmt_fee_rate: MGMT[type] };
}

interface StoryDef { code: string; name: string; mkt: string; type: PropType; rsf: number; fund: Fund["id"]; acq: string; built: number }
export const STORY_PROPS: StoryDef[] = [
  { code: "DAL-TCO", name: "Trinity Crossing Office Center", mkt: "DAL", type: "Office", rsf: 310000, fund: "FUND-II", acq: "2019-07-15", built: 2008 },
  { code: "HOU-BRP", name: "Bayou Ridge Plaza", mkt: "HOU", type: "Retail", rsf: 185000, fund: "FUND-II", acq: "2018-11-20", built: 2002 },
  { code: "PHX-SGL", name: "Sonoran Gateway Logistics Park", mkt: "PHX", type: "Industrial", rsf: 420000, fund: "FUND-III", acq: "2021-03-18", built: 2016 },
  { code: "ATL-CRD", name: "Chattahoochee Ridge Distribution Center", mkt: "ATL", type: "Industrial", rsf: 360000, fund: "FUND-III", acq: "2021-09-30", built: 2014 },
  { code: "CLT-ICX", name: "Catawba Interchange Industrial", mkt: "CLT", type: "Industrial", rsf: 240000, fund: "FUND-III", acq: "2022-02-25", built: 2011 },
  { code: "DEN-LPT", name: "Larimer Point Tower", mkt: "DEN", type: "Office", rsf: 265000, fund: "CPIF", acq: "2017-06-28", built: 2001 },
  { code: "CLT-SQO", name: "Selwyn Quarter Offices", mkt: "CLT", type: "Office", rsf: 150000, fund: "CPIF", acq: "2016-05-12", built: 1999 },
  { code: "NSH-GWX", name: "Gulch West Exchange", mkt: "NSH", type: "Mixed-use", rsf: 210000, fund: "FUND-III", acq: "2023-02-15", built: 2019 },
  { code: "TPA-WSC", name: "Westshore Commons", mkt: "TPA", type: "Retail", rsf: 160000, fund: "FUND-II", acq: "2019-09-24", built: 1998 },
  { code: "FTW-EFL", name: "Elm Fork Logistics", mkt: "FTW", type: "Industrial", rsf: 300000, fund: "JV-NORTHWALL", acq: "2021-01-14", built: 2018 },
  { code: "HOU-WCO", name: "Westchase Commerce Office", mkt: "HOU", type: "Office", rsf: 175000, fund: "CPIF", acq: "2020-02-27", built: 2006 },
  { code: "PHX-CMS", name: "Camelback Mesa Shops", mkt: "PHX", type: "Retail", rsf: 120000, fund: "CPIF", acq: "2016-08-30", built: 2004 },
  { code: "DEN-SPI", name: "South Platte Industrial", mkt: "DEN", type: "Industrial", rsf: 210000, fund: "FUND-II", acq: "2020-10-22", built: 2009 },
  { code: "NSH-HVC", name: "Harpeth Valley Center", mkt: "NSH", type: "Retail", rsf: 140000, fund: "CPIF", acq: "2017-04-11", built: 2000 },
];

/** v2 anchor: the JV-Northwall asset where a Corvane affiliate also leases (contagion seed). */
export const CORVANE_JV_ASSET = { code: "KCY-MRD", name: "Missouri River Distribution Center", mkt: "KCY", type: "Industrial" as PropType, rsf: 385000, fund: "JV-NORTHWALL" as Fund["id"], acq: "2022-06-23", built: 2017 };

const RSF: Record<PropType, [number, number]> = { Industrial: [80000, 420000], Office: [60000, 240000], Retail: [40000, 170000], "Mixed-use": [100000, 220000], "Life Science/Flex": [45000, 140000] };

const PM_MARKETS: Record<string, string> = {
  "PM-15": "PHX", "PM-16": "ATL", "PM-17": "HOU", "PM-18": "TPA", "PM-19": "IND", "PM-20": "CMH", "PM-21": "CHI", "PM-22": "KCY",
  "PM-23": "RIV", "PM-24": "SEA", "PM-25": "SAN", "PM-26": "SLC", "PM-27": "ORL", "PM-28": "RDU", "PM-29": "AUS", "PM-30": "BOS",
};

export function amFor(mkt: string, fund: Fund["id"]): string {
  if (fund === "JV-TIDEWATER" && !["DAL", "HOU", "FTW", "AUS"].includes(mkt)) return "AM-08";
  for (const [am, mk] of Object.entries(AM_REGIONS)) if (mk.includes(mkt)) return am;
  return "AM-08";
}

function codeFor(name: string, mkt: string, used: Set<string>): string {
  const letters = name.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean);
  const cands = [letters.map((w) => w[0]).join("").slice(0, 3), letters[0]!.slice(0, 2) + (letters[1] ?? "X")[0], letters[0]!.slice(0, 3), letters[0]![0]! + letters[0]!.slice(-2)];
  for (const c of cands) {
    const code = `${mkt}-${c.toUpperCase().padEnd(3, "X")}`;
    if (!used.has(code)) { used.add(code); return code; }
  }
  for (let i = 2; ; i++) {
    const code = `${mkt}-${cands[0]!.toUpperCase().slice(0, 2)}${i}`;
    if (!used.has(code)) { used.add(code); return code; }
  }
}

export interface PropSeedInfo { acq: string; value_add: boolean }

export function buildProperties(r: Rng, people: Person[]): { props: Property[]; info: Map<string, PropSeedInfo> } {
  const props: Property[] = [];
  const info = new Map<string, PropSeedInfo>();
  const used = new Set<string>();
  const usedNames = new Set<string>();
  const pmName = new Map(people.map((p) => [p.name, p.id] as const));
  const pmByMarket = new Map<string, string[]>();
  for (const [code, n] of Object.entries(STORY_PMS)) {
    const mk = code.slice(0, 3);
    pmByMarket.set(mk, [...(pmByMarket.get(mk) ?? []), pmName.get(n)!]);
  }
  for (const [pm, mk] of Object.entries(PM_MARKETS)) pmByMarket.set(mk, [...(pmByMarket.get(mk) ?? []), pm]);
  const rr = new Map<string, number>();
  const pmFor = (mk: string): string => {
    const list = pmByMarket.get(mk)!;
    const i = rr.get(mk) ?? 0;
    rr.set(mk, i + 1);
    return list[i % list.length]!;
  };
  const firmOf = (pm: string): string => people.find((p) => p.id === pm)!.firm_id;

  const mk = (code: string, name: string, mkt: string, type: PropType, rsf: number, fund: Fund["id"], _acq: string, built: number, story: boolean, pm: string, status: Property["status"] = "active"): Property => {
    const m = market(mkt);
    const p: Property = {
      code, name, market: mkt, city: m.city, state: m.state, region: m.region, type, rsf, year_built: built,
      land_acres: Math.round((rsf / (type === "Industrial" ? 17000 : type === "Office" ? 45000 : 11000)) * r.range(0.8, 1.3) * 10) / 10,
      owner_entity_id: `E-${code}`, fund_id: fund, am_id: amFor(mkt, fund), pm_id: pm, pm_firm_id: firmOf(pm), status,
      acquisition: null as unknown as Property["acquisition"], disposition: null, suites: [], opex: opexProfile(r, type, mkt),
      assignments: [], cap_rate: Math.round(Math.min(0.085, Math.max(0.05, CAP[type] + m.capAdj + r.range(-0.004, 0.006))) * 10000) / 10000, story, last_closed: "2026-11",
    };
    usedNames.add(name);
    used.add(code);
    return p;
  };

  for (const s of STORY_PROPS) {
    const pm = pmName.get(STORY_PMS[s.code]!)!;
    const p = mk(s.code, s.name, s.mkt, s.type, s.rsf, s.fund, s.acq, s.built, true, pm);
    props.push(p);
    info.set(p.code, { acq: s.acq, value_add: s.code === "NSH-GWX" || s.code === "DEN-LPT" });
  }
  rr.clear();
  {
    const a = CORVANE_JV_ASSET;
    const p = mk(a.code, a.name, a.mkt, a.type, a.rsf, a.fund, a.acq, a.built, false, pmFor(a.mkt));
    props.push(p);
    info.set(p.code, { acq: a.acq, value_add: false });
  }

  const newName = (type: PropType): string => {
    for (;;) {
      const n = `${r.pick(PLACE)} ${r.pick(TYPE_NOUN[type])}`;
      if (!usedNames.has(n)) return n;
    }
  };
  const acqDate = (fund: Fund["id"]): string => {
    const [a, b] = fund === "FUND-II" ? [2018, 2020] : fund === "FUND-III" ? [2021, 2024] : fund === "CPIF" ? [2015, 2025] : fund === "JV-NORTHWALL" ? [2019, 2024] : [2020, 2025];
    const y = r.int(a, b);
    const mo = y === 2025 ? r.int(1, 9) : r.int(1, 12);
    return `${y}-${String(mo).padStart(2, "0")}-${String(r.int(5, 28)).padStart(2, "0")}`;
  };

  // generated active assets: 54 industrial (+KCY-MRD = 55), 34 office, 26 retail, 7 mixed, 14 LS
  const types: PropType[] = [...Array(54).fill("Industrial"), ...Array(34).fill("Office"), ...Array(26).fill("Retail"), ...Array(7).fill("Mixed-use"), ...Array(14).fill("Life Science/Flex")];
  const funds: Fund["id"][] = [];
  let jvnw = 22, jvtw = 20;
  const rest: Fund["id"][] = r.shuffle([...Array(17).fill("FUND-II"), ...Array(34).fill("FUND-III"), ...Array(42).fill("CPIF")]);
  let ri = 0;
  for (const t of types) {
    if (t === "Industrial" && jvnw > 0 && r.chance(0.45)) { funds.push("JV-NORTHWALL"); jvnw--; continue; }
    if ((t === "Life Science/Flex" || t === "Office") && jvtw > 0 && (t === "Life Science/Flex" ? r.chance(0.85) : r.chance(0.3))) { funds.push("JV-TIDEWATER"); jvtw--; continue; }
    funds.push(rest[ri++ % rest.length]!);
  }
  types.forEach((t, i) => {
    const mkt = r.pick(TYPE_MARKETS[t]);
    const name = newName(t);
    const code = codeFor(name, mkt, used);
    const [lo, hi] = RSF[t];
    const rsf = round100(lo + (hi - lo) * Math.pow(r.next(), 1.4));
    const fund = funds[i]!;
    const acq = acqDate(fund);
    const built = Math.min(Number(acq.slice(0, 4)) - 1, r.int(1985, 2022));
    const p = mk(code, name, mkt, t, rsf, fund, acq, built, false, pmFor(mkt));
    props.push(p);
    info.set(code, { acq, value_add: r.chance(0.25) });
  });

  // disposed assets (12): 8 sold before the GL window, 4 sold inside it
  const disp: [PropType, Fund["id"], string, string][] = [
    ["Industrial", "FUND-II", "2018-04-12", "2019-06-27"], ["Office", "CPIF", "2015-06-18", "2020-11-19"], ["Retail", "CPIF", "2015-09-30", "2021-05-20"],
    ["Industrial", "FUND-II", "2018-07-26", "2021-10-28"], ["Office", "FUND-II", "2018-10-04", "2022-03-30"], ["Retail", "FUND-II", "2019-02-21", "2022-08-25"],
    ["Mixed-use", "CPIF", "2016-11-17", "2023-01-26"], ["Industrial", "JV-NORTHWALL", "2019-08-15", "2023-06-29"], ["Office", "FUND-II", "2018-12-13", "2024-03-28"],
    ["Retail", "CPIF", "2017-03-09", "2024-11-15"], ["Industrial", "FUND-III", "2021-05-27", "2025-06-30"], ["Office", "FUND-II", "2019-05-16", "2026-05-29"],
  ];
  for (const [t, fund, acq, sold] of disp) {
    const mkt = r.pick(TYPE_MARKETS[t]);
    const name = newName(t);
    const code = codeFor(name, mkt, used);
    const [lo, hi] = RSF[t];
    const rsf = round100(lo + (hi - lo) * r.next());
    const p = mk(code, name, mkt, t, rsf, fund, acq, r.int(1988, 2012), false, pmFor(mkt), "disposed");
    p.disposition = { date: sold, price_c: 0, costs_c: 0, buyer: "", ic_approval_date: "" };
    props.push(p);
    info.set(code, { acq, value_add: false });
  }
  return { props, info };
}

/** People, roles and third-party PM firms. */
import type { Rng } from "../lib.ts";
import { FIRST, LAST } from "./names.ts";
import type { Firm, Person } from "./types.ts";

export const FIRMS: Firm[] = [
  { id: "HPRP", name: "Halvorsen Pike Realty Partners", kind: "sponsor" },
  { id: "PMF-LKS", name: "Lakeshore Property Services, LLC", kind: "third-party PM" },
  { id: "PMF-SRM", name: "Summit Ridge Management Co.", kind: "third-party PM" },
  { id: "PMF-CCR", name: "Canyon Crest Realty Services, Inc.", kind: "third-party PM" },
];

const email = (name: string, firm: string): string => {
  const [f, ...l] = name.toLowerCase().replace(/[^a-z ]/g, "").split(" ");
  const dom = firm === "HPRP" ? "hprp.example" : `${firm.toLowerCase()}.example`;
  return `${f![0]}${l.join("")}@${dom}`;
};
const P = (id: string, name: string, role: Person["role"], firm = "HPRP", executive = false): Person => ({ id, name, role, firm_id: firm, email: email(name, firm), executive });

/** Story people keep their v1 names; AM ids are stable (AM-01..AM-08). */
export const AM_REGIONS: Record<string, string[]> = {
  "AM-01": ["DAL", "HOU", "FTW", "AUS"], // Priya Natarajan (TX)
  "AM-02": ["PHX", "DEN", "SLC"], // Owen Castellano (AZ/CO/UT)
  "AM-03": ["ATL", "CLT", "NSH", "TPA"], // Renee Okafor (GA/NC/TN/FL)
  "AM-04": ["IND", "CMH", "CHI"],
  "AM-05": ["RIV", "SEA", "SAN"],
  "AM-06": ["BOS", "RDU"],
  "AM-07": ["KCY", "ORL"],
  "AM-08": [], // portfolio AM for JV assets (assigned by fund)
};

/** v1 property managers by story property code. */
export const STORY_PMS: Record<string, string> = {
  "DAL-TCO": "Celeste Marchand", "HOU-BRP": "Tobias Lindqvist", "PHX-SGL": "Marisol Ybarra", "ATL-CRD": "Desmond Achterberg",
  "CLT-ICX": "Lydia Fairweather", "DEN-LPT": "Anselm Corrigan", "CLT-SQO": "Bettina Oyelaran", "NSH-GWX": "Harlan Vossberg",
  "TPA-WSC": "Inez Calloway", "FTW-EFL": "Ruben Szymanski", "HOU-WCO": "Greta Halloway", "PHX-CMS": "Joaquin Pellerin",
  "DEN-SPI": "Wendell Strauss", "NSH-HVC": "Odessa Brightwater",
};

export function buildPeople(r: Rng): Person[] {
  const out: Person[] = [
    P("EX-01", "Annika Halvorsen", "CEO", "HPRP", true),
    P("EX-02", "Dana Whitcombe", "CFO", "HPRP", true),
    P("EX-03", "Marcus Ellery", "COO", "HPRP", true),
    P("EX-04", "Theo Marchetti", "IC Member", "HPRP", true),
    P("EX-05", "Imogen Strand", "Capital Markets", "HPRP", true),
    P("FIN-01", "Lucinda Farrow", "Controller", "HPRP", true),
    P("AM-01", "Priya Natarajan", "Asset Manager"),
    P("AM-02", "Owen Castellano", "Asset Manager"),
    P("AM-03", "Renee Okafor", "Asset Manager"),
    P("AM-04", "Caleb Thorsby", "Asset Manager"),
    P("AM-05", "Maren Holt", "Asset Manager"),
    P("AM-06", "Julian Abernethy", "Asset Manager"),
    P("AM-07", "Sofia Delacroix", "Asset Manager"),
    P("AM-08", "Ravi Mendelsohn", "Asset Manager"),
    P("CM-01", "Gideon Wainwright", "Construction Manager"),
    P("CM-02", "Tamsin Galbraith", "Construction Manager"),
    P("CM-03", "Lorcan Dunleavy", "Construction Manager"),
    P("LS-01", "Elodie Pemberton", "Leasing Director"),
    P("ACC-01", "Keziah Lockridge", "Accountant"),
    P("ACC-02", "Florian Iverson", "Accountant"),
    P("ACC-03", "Nadia Sandoval", "Accountant"),
    P("ACC-04", "Perrin Jessop", "Accountant"),
    P("ACC-05", "Linnea Skovgaard", "Accountant"),
    P("ACC-06", "Rufus Hallworth", "Accountant"),
  ];
  const used = new Set(out.map((p) => p.name));
  Object.values(STORY_PMS).forEach((n, i) => { out.push(P(`PM-${String(i + 1).padStart(2, "0")}`, n, "Property Manager")); used.add(n); });
  // 16 more PMs: 4 internal, 12 third-party (4 per firm)
  const firms = ["HPRP", "HPRP", "HPRP", "HPRP", "PMF-LKS", "PMF-LKS", "PMF-LKS", "PMF-LKS", "PMF-SRM", "PMF-SRM", "PMF-SRM", "PMF-SRM", "PMF-CCR", "PMF-CCR", "PMF-CCR", "PMF-CCR"];
  firms.forEach((f, i) => {
    let n = "";
    do n = `${r.pick(FIRST)} ${r.pick(LAST)}`; while (used.has(n));
    used.add(n);
    out.push(P(`PM-${String(15 + i).padStart(2, "0")}`, n, "Property Manager", f));
  });
  return out;
}

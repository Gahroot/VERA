/** Legal entities and the ownership chain property LLC -> (holdco) -> fund/JV, with effective and recorded dates. */
import { type Rng, addDays } from "../lib.ts";
import { FUNDS, SPONSOR_ENTITIES } from "./funds.ts";
import type { LegalEntity, Loan, OwnershipLink, Property } from "./types.ts";

const STORY_LLC: Record<string, string> = {
  "DAL-TCO": "HPRP Trinity Crossing LLC", "HOU-BRP": "HPRP Bayou Ridge LLC", "PHX-SGL": "HPRP Sonoran Gateway LLC", "ATL-CRD": "HPRP Chattahoochee Ridge LLC",
  "CLT-ICX": "HPRP Catawba Interchange LLC", "DEN-LPT": "HPRP Larimer Point LLC", "CLT-SQO": "HPRP Selwyn Quarter LLC", "NSH-GWX": "HPRP Gulch West LLC",
  "TPA-WSC": "HPRP Westshore Commons LLC", "FTW-EFL": "HPRP Elm Fork LLC", "HOU-WCO": "HPRP Westchase Commerce LLC", "PHX-CMS": "HPRP Camelback Mesa LLC",
  "DEN-SPI": "HPRP South Platte LLC", "NSH-HVC": "HPRP Harpeth Valley LLC",
};
const llcName = (p: Property): string => STORY_LLC[p.code] ?? `HPRP ${p.name.split(" ").slice(0, 2).join(" ")} Owner LLC`;
const fundEntity = (f: Property["fund_id"]): string => FUNDS.find((x) => x.id === f)!.entity_id;

/** Holdco used between property LLC and fund, if any. */
function holdco(p: Property, fund: Property["fund_id"]): string | null {
  if (fund === "FUND-III" && p.type === "Industrial") return "E-H3IND";
  if (fund === "CPIF" && p.type === "Retail") return "E-HCPRET";
  return null;
}

export interface Transfer { property: string; from_fund: Property["fund_id"]; to_fund: Property["fund_id"]; date: string; recorded_at: string }

export function buildOwnership(r: Rng, props: Property[], loans: Loan[]): { entities: LegalEntity[]; links: OwnershipLink[]; transfers: Transfer[] } {
  const entities: LegalEntity[] = [...SPONSOR_ENTITIES];
  const links: OwnershipLink[] = [];
  let n = 1;
  const link = (child: string, parent: string, pct: number, from: string, to: string | null, basis: OwnershipLink["basis"], recorded = from): void => {
    links.push({ id: `OWN-${String(n++).padStart(4, "0")}`, child_id: child, parent_id: parent, pct, from, to, recorded_at: recorded, basis });
  };
  // fund-level links
  link("E-HPOP", "E-HPRP", 1, "2009-03-02", null, "formation");
  link("E-HPNW", "E-HPOP", 1, "2019-05-01", null, "formation");
  link("E-HPTW", "E-HPOP", 1, "2020-03-10", null, "formation");
  link("E-H3IND", "E-F3", 1, "2021-03-01", null, "formation");
  link("E-HCPRET", "E-CPIF", 1, "2016-04-01", null, "formation");
  for (const f of FUNDS.filter((x) => x.kind === "joint venture"))
    for (const pt of f.partners) link(f.entity_id, pt.entity_id, pt.pct, pt.from, pt.to ? pt.to : null, pt.from === "2025-07-01" ? "JV interest assignment" : "JV agreement", pt.from === "2025-07-01" ? "2025-09-15" : pt.from);

  // asset transfers between vehicles (3)
  const transfers: Transfer[] = [];
  const cand = props.filter((p) => p.status === "active" && !p.story && p.fund_id === "FUND-II" && p.acquisition.date < "2021-01-01");
  const plan: [Property["fund_id"], string, number][] = [["CPIF", "2024-06-30", 34], ["CPIF", "2025-12-31", 71], ["JV-TIDEWATER", "2026-03-31", 12]];
  for (const [to, date, lag] of plan) {
    const p = cand.shift();
    if (!p) break;
    if (to === "JV-TIDEWATER" && p.type !== "Office") { const q = cand.find((x) => x.type === "Office"); if (!q) continue; cand.splice(cand.indexOf(q), 1); transfers.push({ property: q.code, from_fund: q.fund_id, to_fund: to, date, recorded_at: addDays(date, lag) }); q.fund_id = to; continue; }
    transfers.push({ property: p.code, from_fund: p.fund_id, to_fund: to, date, recorded_at: addDays(date, lag) });
    p.fund_id = to;
  }

  const mezz = new Map(loans.filter((l) => l.kind === "mezzanine").map((l) => [l.collateral[0]!.property, l] as const));
  for (const p of props) {
    entities.push({ id: p.owner_entity_id, name: llcName(p), kind: "property llc", state: "DE", formed: addDays(p.acquisition.date, -r.int(20, 60)), tax_id: `${r.int(81, 93)}-${r.int(1000000, 9999999)}` });
    const tr = transfers.find((t) => t.property === p.code);
    const start = p.acquisition.date;
    const end = p.disposition?.date ?? null;
    const chain = (fund: Property["fund_id"], from: string, to: string | null, basis: OwnershipLink["basis"], recorded: string): void => {
      const m = mezz.get(p.code);
      let child = p.owner_entity_id;
      if (m && !to) {
        entities.push({ id: m.borrower_entity_id, name: `${llcName(p).replace(" Owner LLC", "").replace(" LLC", "")} Mezz LLC`, kind: "holdco", state: "DE", formed: addDays(m.origination_date, -10), tax_id: null });
        link(child, m.borrower_entity_id, 1, m.origination_date, null, "LLC agreement", m.origination_date);
        link(m.borrower_entity_id, fundEntity(fund), 1, m.origination_date, null, "LLC agreement", m.origination_date);
        if (from < m.origination_date) link(child, fundEntity(fund), 1, from, m.origination_date, basis, recorded);
        return;
      }
      const hc = holdco(p, fund);
      if (hc) { link(child, hc, 1, from, to, basis, recorded); child = hc; return; }
      link(child, fundEntity(fund), 1, from, to, basis, recorded);
    };
    if (tr) {
      chain(tr.from_fund, start, tr.date, "LLC agreement", start);
      chain(tr.to_fund, tr.date, end, "transfer amendment", tr.recorded_at);
    } else chain(p.fund_id, start, end, "LLC agreement", start);
  }
  return { entities, links, transfers };
}

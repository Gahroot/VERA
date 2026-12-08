/** Funds, JVs and the sponsor-side legal entities. Partner economics are restricted to executives. */
import type { Fund, LegalEntity } from "./types.ts";

export const SPONSOR_ENTITIES: LegalEntity[] = [
  { id: "E-HPRP", name: "Halvorsen Pike Realty Partners, LLC", kind: "sponsor", state: "DE", formed: "2009-03-02", tax_id: "84-3301927" },
  { id: "E-HPOP", name: "HPRP Operating Partnership, LP", kind: "operating partnership", state: "DE", formed: "2009-03-02", tax_id: "84-3301928" },
  { id: "E-F2", name: "Halvorsen Pike Value Fund II, LP", kind: "fund", state: "DE", formed: "2018-02-15", tax_id: "82-4419020" },
  { id: "E-F3", name: "Halvorsen Pike Value Fund III, LP", kind: "fund", state: "DE", formed: "2021-01-20", tax_id: "86-1180331" },
  { id: "E-CPIF", name: "Halvorsen Pike Core Plus Income Fund, LP", kind: "fund", state: "DE", formed: "2015-01-12", tax_id: "47-2716604" },
  { id: "E-JVNW", name: "HPRP Northwall Industrial Venture, LLC", kind: "jv", state: "DE", formed: "2019-05-01", tax_id: "84-1902245" },
  { id: "E-JVTW", name: "HPRP Tidewater Office & Science Venture, LLC", kind: "jv", state: "DE", formed: "2020-03-10", tax_id: "84-5150672" },
  { id: "E-NWPT", name: "Northwall Pension Trust", kind: "jv partner", state: "NY", formed: "1971-01-01", tax_id: "13-6022417" },
  { id: "E-TWSP", name: "Tidewater Sovereign Partners Ltd.", kind: "jv partner", state: "Cayman", formed: "2012-06-01", tax_id: null },
  { id: "E-HPNW", name: "HPRP Northwall Co-Invest, LLC", kind: "holdco", state: "DE", formed: "2019-05-01", tax_id: "84-1902246" },
  { id: "E-HPTW", name: "HPRP Tidewater Co-Invest, LLC", kind: "holdco", state: "DE", formed: "2020-03-10", tax_id: "84-5150673" },
  { id: "E-H3IND", name: "HPRP Industrial Holdings III, LLC", kind: "holdco", state: "DE", formed: "2021-03-01", tax_id: "86-1180340" },
  { id: "E-HCPRET", name: "HPRP Core Plus Retail Holdings, LLC", kind: "holdco", state: "DE", formed: "2016-04-01", tax_id: "47-2716610" },
];

export const FUNDS: Fund[] = [
  {
    id: "FUND-II", name: "Halvorsen Pike Value Fund II", kind: "closed-end fund", vintage: 2018, status: "winding down", entity_id: "E-F2",
    committed_c: 85000000000, partners: [{ name: "Fund II limited partners (pooled)", entity_id: "E-F2", pct: 1, from: "2018-02-15", to: null }], promote: { hurdle_irr: 0.08, promote_pct: 0.2 },
    fees: { am_fee_rate: 0.0125, am_fee_basis: "invested equity", am_fee_cap_annual_c: null, cm_fee_rate: 0.03, cm_fee_basis: "hard costs", cm_fee_cap_per_project_c: null, dev_fee_rate: 0.03, leasing_fee_rate: 0.04, agreement_doc_hint: "Fund II LPA §8" },
    restricted: false,
  },
  {
    id: "FUND-III", name: "Halvorsen Pike Value Fund III", kind: "closed-end fund", vintage: 2021, status: "harvesting", entity_id: "E-F3",
    committed_c: 120000000000, partners: [{ name: "Fund III limited partners (pooled)", entity_id: "E-F3", pct: 1, from: "2021-01-20", to: null }], promote: { hurdle_irr: 0.08, promote_pct: 0.2 },
    fees: { am_fee_rate: 0.0125, am_fee_basis: "invested equity", am_fee_cap_annual_c: null, cm_fee_rate: 0.03, cm_fee_basis: "hard costs", cm_fee_cap_per_project_c: null, dev_fee_rate: 0.03, leasing_fee_rate: 0.04, agreement_doc_hint: "Fund III LPA §8" },
    restricted: false,
  },
  {
    id: "CPIF", name: "Halvorsen Pike Core Plus Income Fund", kind: "open-end fund", vintage: 2015, status: "open", entity_id: "E-CPIF",
    committed_c: 150000000000, partners: [{ name: "CPIF unitholders (pooled)", entity_id: "E-CPIF", pct: 1, from: "2015-01-12", to: null }], promote: null,
    fees: { am_fee_rate: 0.0085, am_fee_basis: "gross asset value", am_fee_cap_annual_c: null, cm_fee_rate: 0.025, cm_fee_basis: "hard costs", cm_fee_cap_per_project_c: null, dev_fee_rate: 0.025, leasing_fee_rate: 0.03, agreement_doc_hint: "CPIF Investment Management Agreement §5" },
    restricted: false,
  },
  {
    id: "JV-NORTHWALL", name: "JV-Northwall (HPRP Northwall Industrial Venture)", kind: "joint venture", vintage: 2019, status: "investing", entity_id: "E-JVNW",
    committed_c: 60000000000,
    partners: [
      { name: "Northwall Pension Trust", entity_id: "E-NWPT", pct: 0.8, from: "2019-05-01", to: null },
      { name: "HPRP Northwall Co-Invest, LLC", entity_id: "E-HPNW", pct: 0.2, from: "2019-05-01", to: null },
    ],
    promote: { hurdle_irr: 0.09, promote_pct: 0.15 },
    fees: { am_fee_rate: 0.005, am_fee_basis: "invested equity", am_fee_cap_annual_c: 120000000, cm_fee_rate: 0.03, cm_fee_basis: "hard costs", cm_fee_cap_per_project_c: 25000000, dev_fee_rate: 0.03, leasing_fee_rate: 0.035, agreement_doc_hint: "JV-Northwall LLC Agreement §6.2 (AM fee), §6.3 (CM fee)" },
    restricted: true,
  },
  {
    id: "JV-TIDEWATER", name: "JV-Tidewater (HPRP Tidewater Office & Science Venture)", kind: "joint venture", vintage: 2020, status: "investing", entity_id: "E-JVTW",
    committed_c: 50000000000,
    partners: [
      { name: "Tidewater Sovereign Partners Ltd.", entity_id: "E-TWSP", pct: 0.7, from: "2020-03-10", to: "2025-06-30" },
      { name: "HPRP Tidewater Co-Invest, LLC", entity_id: "E-HPTW", pct: 0.3, from: "2020-03-10", to: "2025-06-30" },
      { name: "Tidewater Sovereign Partners Ltd.", entity_id: "E-TWSP", pct: 0.75, from: "2025-07-01", to: null },
      { name: "HPRP Tidewater Co-Invest, LLC", entity_id: "E-HPTW", pct: 0.25, from: "2025-07-01", to: null },
    ],
    promote: { hurdle_irr: 0.1, promote_pct: 0.2 },
    fees: { am_fee_rate: 0.02, am_fee_basis: "effective gross revenue", am_fee_cap_annual_c: null, cm_fee_rate: 0.04, cm_fee_basis: "hard costs", cm_fee_cap_per_project_c: null, dev_fee_rate: 0.035, leasing_fee_rate: 0.04, agreement_doc_hint: "JV-Tidewater LLC Agreement §7.1 (AM fee on EGR), §7.2 (CM fee)" },
    restricted: true,
  },
];

/** Project tracker (Monday-style) board exports. */
import { money, moneyFmt, ym } from "./lib.ts";
import { JOBS } from "./accounting.ts";
import { LOANS, PROPERTIES, loanMonth, loanRate, type Variant } from "./model.ts";

const EXPORT = "2026-12-03T17:42:00Z";
type ColType = "text" | "numbers" | "date" | "status" | "people" | "long_text" | "dropdown";
interface Col { id: string; title: string; type: ColType }
type Row = { name: string; group: string; updated_at: string; vals: Record<string, string | number | null> };

function cellValue(type: ColType, text: string): string | null {
  if (text === "") return null;
  switch (type) {
    case "date": return JSON.stringify({ date: text });
    case "numbers": return JSON.stringify(text);
    case "status": return JSON.stringify({ label: text });
    case "people": return JSON.stringify({ personsAndTeams: [{ name: text, kind: "person" }] });
    case "long_text": return JSON.stringify({ text });
    case "dropdown": return JSON.stringify({ labels: text.split(", ") });
    default: return JSON.stringify(text);
  }
}

function board(id: number, name: string, cols: Col[], rows: Row[]): string {
  const items = rows.map((r, i) => ({
    id: String(id * 1000 + 101 + i),
    name: r.name,
    group: r.group,
    column_values: cols.map((c) => {
      const t = r.vals[c.id] === null || r.vals[c.id] === undefined ? "" : String(r.vals[c.id]);
      return { id: c.id, text: t, value: cellValue(c.type, t) };
    }),
    updated_at: r.updated_at,
  }));
  return JSON.stringify({ synthetic: true, exported_at: EXPORT, board: { id: String(id), name, updated_at: EXPORT }, columns: [{ id: "name", title: "Name", type: "name" }, ...cols], items }, null, 2) + "\n";
}

const C = (id: string, title: string, type: ColType = "text"): Col => ({ id, title, type });
const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

export function buildTracker(v: Variant): Record<string, string> {
  const out: Record<string, string> = {};

  // ---- loan master
  const lmCols = [C("lender", "Lender"), C("collateral", "Collateral", "dropdown"), C("original_balance", "Original Balance", "numbers"), C("current_balance", "Current Balance", "numbers"),
    C("balance_as_of", "Balance As Of", "date"), C("rate_type", "Rate Type", "status"), C("index", "Index"), C("spread", "Spread"), C("fixed_rate", "Fixed Rate"),
    C("current_rate", "All-in Rate"), C("amortization", "Amortization"), C("maturity", "Maturity", "date"), C("extension_status", "Extension Status", "status"),
    C("covenants", "Covenants", "long_text"), C("guarantor", "Guarantor"), C("notes", "Notes", "long_text"), C("last_updated", "Last Updated", "date")];
  const lmRows: Row[] = LOANS.map((l) => {
    const stale = l.id === "LN-05";
    const asOf = stale ? ym(2026, 6) : ym(2026, 11);
    const x = loanMonth(l, asOf, v);
    const bal = x.open - x.principal;
    const isLn01 = l.id === "LN-01";
    const lastUpd = stale ? "2026-06-30" : isLn01 ? (v.extensionSigned ? "2026-11-16" : v.dallasRefi ? "2026-11-03" : "2026-10-17") : "2026-11-30";
    return {
      name: l.id, group: l.props.length > 1 ? "Pool loans" : "Single-asset loans", updated_at: `${lastUpd}T15:00:00Z`,
      vals: {
        lender: l.lender, collateral: l.props.join(", "), original_balance: money(l.original), current_balance: money(bal),
        balance_as_of: stale ? "2026-06-30" : "2026-11-30", rate_type: l.fixed !== null ? "Fixed" : "Floating",
        index: l.fixed !== null ? "" : "1M Term SOFR",
        spread: l.spread === null ? "" : pct(isLn01 && v.dallasRefi ? 0.0375 : l.spread),
        fixed_rate: l.fixed === null ? "" : pct(l.fixed), current_rate: pct(loanRate(l, ym(2026, 11), v)),
        amortization: l.amortYears ? `${l.amortYears}-yr amortizing` : "Interest only",
        maturity: isLn01 ? "2028-08-31" : l.maturity,
        extension_status: isLn01 ? "Executed" : l.extension === "None" ? "N/A" : "Not exercised",
        covenants: l.covenants, guarantor: l.guarantor,
        notes: [l.notes, isLn01 ? (v.extensionSigned ? "Extension executed 2026-11-15; fee 0.25% paid." : "Extended 12 months per extension option.") : "",
          isLn01 && v.dallasRefi ? "Spread reset to SOFR + 3.75% effective 2026-09-01." : ""].filter(Boolean).join(" "),
        last_updated: lastUpd,
      },
    };
  });
  out["tracker/loan_master.json"] = board(7301, "Loan Master", lmCols, lmRows);

  // ---- property list
  const plCols = [C("property_code", "Property Code"), C("property_name", "Property Name"), C("market", "Market"), C("type", "Type", "status"), C("rsf", "RSF", "numbers"),
    C("asset_manager", "Asset Manager", "people"), C("property_manager", "Property Manager", "people"), C("loan", "Loan")];
  out["tracker/property_list.json"] = board(7302, "Property List", plCols, PROPERTIES.map((p) => ({
    name: p.name, group: p.type, updated_at: "2026-11-02T14:10:00Z",
    vals: { property_code: p.code, property_name: p.name, market: `${p.city}, ${p.state}`, type: p.type, rsf: p.rsf, asset_manager: p.am, property_manager: p.pm, loan: p.loan ?? "None" },
  })));

  // ---- leasing pipeline
  const lpCols = [C("property_code", "Property"), C("tenant_id", "Tenant ID"), C("deal_type", "Deal Type", "status"), C("stage", "Stage", "status"), C("suite", "Suite"),
    C("area_sf", "Area (SF)", "numbers"), C("proposed_rent_psf", "Proposed Rent $/SF", "numbers"), C("target_start", "Target Start", "date"), C("broker", "Broker"), C("notes", "Notes", "long_text")];
  const deal = (name: string, group: string, upd: string, vals: Row["vals"]): Row => ({ name, group, updated_at: `${upd}T16:20:00Z`, vals });
  out["tracker/leasing_pipeline.json"] = board(7303, "Leasing Pipeline", lpCols, [
    deal("Sterling Ascent Advisors - renewal", "Renewals", "2026-11-18", { property_code: "DEN-LPT", tenant_id: "T-1604", deal_type: "Renewal", stage: "Renewal — verbal yes / LOI out", suite: "Floors 8-9", area_sf: 36000, proposed_rent_psf: "31.00", target_start: "2027-03-01", broker: "Front Range Tenant Advisors", notes: "Tenant gave verbal yes on 5-yr renewal; LOI sent. Expires 2027-02-28." }),
    deal("Kestrel Ridge Energy - Floors 15-16", "New deals", "2026-11-20", { property_code: "DEN-LPT", tenant_id: "", deal_type: "New lease", stage: "Proposal", suite: "Floors 15-16", area_sf: 52000, proposed_rent_psf: "29.50", target_start: "2027-07-01", broker: "Altitude Commercial Partners", notes: "Backfill for Alder & Finch space. TI build-out job on hold pending decision." }),
    deal("Larkspur Health Systems - Floors 11-12", "New deals", "2026-11-12", { property_code: "DEN-LPT", tenant_id: "", deal_type: "New lease", stage: "Tour", suite: "Floors 11-12", area_sf: 38000, proposed_rent_psf: "28.75", target_start: "2027-09-01", broker: "Mile High Office Group", notes: "Backfill for Quarry Peak space. Second tour scheduled." }),
    deal("Tinmouth Robotics - Floor 11 part", "New deals", "2026-10-29", { property_code: "DEN-LPT", tenant_id: "", deal_type: "New lease", stage: "Prospect", suite: "Floors 11-12", area_sf: 14500, proposed_rent_psf: "29.00", target_start: "2027-05-01", broker: "", notes: "Early-stage inquiry." }),
    deal("Cobblestone Bakery - HOU-BRP", "New deals", "2026-11-05", { property_code: "HOU-BRP", tenant_id: "", deal_type: "New lease", stage: "Lease drafting", suite: "Vacant inline", area_sf: 2400, proposed_rent_psf: "27.00", target_start: "2027-02-01", broker: "Bayou Retail Advisors", notes: "" }),
    deal("Northvale Freight - FTW-EFL expansion", "Expansions", "2026-11-24", { property_code: "FTW-EFL", tenant_id: "", deal_type: "Expansion", stage: "LOI signed", suite: "Vacant bay", area_sf: 15000, proposed_rent_psf: "7.40", target_start: "2027-01-15", broker: "", notes: "" }),
    deal("Pinecrest Title - CLT-SQO", "New deals", "2026-10-21", { property_code: "CLT-SQO", tenant_id: "", deal_type: "New lease", stage: "Proposal", suite: "Vacant", area_sf: 4200, proposed_rent_psf: "31.50", target_start: "2027-04-01", broker: "Queen City Office Partners", notes: "" }),
  ]);

  // ---- capex projects
  const cpCols = [C("property_code", "Property"), C("job_id", "Job ID"), C("status", "Status", "status"), C("contractor", "Contractor"), C("original_budget", "Original Budget", "numbers"),
    C("revised_budget", "Revised Budget", "numbers"), C("invoiced_to_date", "Invoiced to Date", "numbers"), C("pct_complete", "% Complete", "numbers"), C("notes", "Notes", "long_text")];
  const notes: Record<string, [string, string]> = {
    "J-FTW-EFL-2601": ["85", "Change orders on dock levelers; PM tracking to revised budget."],
    "J-DEN-LPT-2601": ["3", "On hold pending prospective tenant decision (see leasing pipeline)."],
    "J-CLT-SQO-2502": ["100", "Closed out."],
    "J-HOU-BRP-2601": ["100", "Closed out under budget."],
    "J-PHX-SGL-2601": ["90", ""],
  };
  out["tracker/capex_projects.json"] = board(7304, "CapEx Projects", cpCols, JOBS.map((j) => {
    const s = (k: "original" | "revised" | "invoiced"): string => money(j.lines.reduce((a, x) => a + x[k], 0));
    return { name: j.name, group: j.status === "Complete" ? "Completed" : "Active", updated_at: "2026-11-25T13:05:00Z",
      vals: { property_code: j.prop, job_id: j.id, status: j.status, contractor: j.contractor, original_budget: s("original"), revised_budget: s("revised"), invoiced_to_date: s("invoiced"), pct_complete: notes[j.id]![0], notes: notes[j.id]![1] } };
  }));

  // ---- tenant watchlist
  const twCols = [C("tenant_id", "Tenant ID"), C("property_code", "Property"), C("parent", "Parent"), C("status", "Status", "status"), C("owner", "Owner", "people"), C("note", "Note", "long_text"), C("next_step", "Next Step")];
  const paid = v.corvanePaid;
  const w = (name: string, upd: string, vals: Row["vals"]): Row => ({ name, group: String(vals.parent || "") ? "Corvane Holdings family" : "Other watch", updated_at: `${upd}T18:00:00Z`, vals });
  out["tracker/tenant_watchlist.json"] = board(7305, "Tenant Watchlist", twCols, [
    w("Corvane Logistics Group, Inc.", paid ? "2026-11-23" : "2026-11-21", { tenant_id: "T-1001", property_code: "DAL-TCO", parent: "Corvane Holdings, LLC",
      status: paid ? "Resolved — paid in full 2026-11-20" : "Watch — slow pay", owner: "Priya Natarajan",
      note: paid ? "Paid all Apr-Nov 2026 arrears in full on 2026-11-20; account current." : "Promised catch-up payment in December; relationship strong, expect resolution.",
      next_step: paid ? "Return to standard monitoring" : "Follow up mid-December" }),
    w("Corvane Logistics West, LLC", paid ? "2026-11-23" : "2026-11-21", { tenant_id: "T-2001", property_code: "PHX-SGL", parent: "Corvane Holdings, LLC", status: "Watch — slow pay", owner: "Owen Castellano",
      note: paid ? "Oct/Nov 2026 rent still outstanding; Dallas affiliate paid its arrears 2026-11-20." : "Oct/Nov rent pending; part of Corvane catch-up.", next_step: "" }),
    w("Corvane Distribution Southeast, LLC", paid ? "2026-11-23" : "2026-11-21", { tenant_id: "T-3001", property_code: "ATL-CRD", parent: "Corvane Holdings, LLC", status: "Monitor — family exposure", owner: "Renee Okafor",
      note: paid ? "Current on rent; watch because affiliate Corvane Logistics West (PHX-SGL) has Oct/Nov arrears." : "Current on rent; watch because parent Corvane Holdings has arrears at Dallas.", next_step: "" }),
    w("Saltgrass & Ember Kitchen", "2026-11-14", { tenant_id: "T-1201", property_code: "HOU-BRP", parent: "", status: "Collections", owner: "Priya Natarajan", note: "Four months past due; default notice under review.", next_step: "Legal review" }),
    w("IronLine Fitness", "2026-11-10", { tenant_id: "T-1401", property_code: "TPA-WSC", parent: "", status: "Watch — slow pay", owner: "Renee Okafor", note: "Jul/Aug unpaid; disputing 2026 CAM estimate.", next_step: "CAM reconciliation" }),
    w("Brightpath Learning Co.", "2026-11-08", { tenant_id: "T-1601", property_code: "DEN-LPT", parent: "", status: "Watch — slow pay", owner: "Owen Castellano", note: "Partial July and missed August; current since.", next_step: "Payment plan discussion" }),
  ]);
  void moneyFmt;
  return out;
}

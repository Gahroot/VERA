/** Tracker (Monday-like) boards with 3 years of cell history, derived from the model and books; imperfect only where seeds say. */
import { addDays, dayOf, firstDay, lastDay, mIdx, money, ym, ymStr } from "../lib.ts";
import { GL0, MN, TODAY, leaseActive } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import { seedsOf } from "../seeds/types.ts";
import type { Books } from "../accounting/books.ts";
import { COA } from "../accounting/coa.ts";
import { Board, C, ts } from "./board.ts";

export const EXPORT = "2026-12-03T17:42:00Z";
const IMPORT = "2023-11-28";
const pct = (x: number, d = 1): string => `${(x * 100).toFixed(d)}%`;
const capped = (iso: string): string | null => (iso <= "2026-12-03" ? iso : null);

export interface TrackerOut { files: Record<string, string>; boards: Board[] }

export function buildTracker(m: Model, B: Books): TrackerOut {
  const name = new Map(m.people.map((p) => [p.id, p.name] as const));
  const nm = (id: string): string => name.get(id) ?? id;
  const lender = new Map(m.lenders.map((l) => [l.id, l.name] as const));
  const tname = new Map(m.tenants.map((t) => [t.id, t.legal_name] as const));
  const P = new Map(m.properties.map((p) => [p.code, p] as const));
  const S = (kind: string) => seedsOf(m.seeds, kind);
  const COO = nm("EX-03"), CAPM = nm("EX-05"), CTRL = nm("FIN-01");
  const noiAccts = COA.filter((a) => a.in_noi).map((a) => a.code);
  const noi = (code: string, mm: number): number => -noiAccts.reduce((s, a) => s + B.ledger.activity(code, a, mm), 0);
  const occAt = (code: string, mm: number): number => {
    const p = P.get(code)!;
    return m.leases.filter((l) => l.property === code && leaseActive(l, mm)).reduce((s, l) => s + l.rsf, 0) / p.rsf;
  };
  const amAt = (code: string, iso: string, role: "AM" | "PM"): string => {
    const a = P.get(code)!.assignments.filter((x) => x.role === role);
    return (a.find((x) => x.from <= iso && (x.to === null || iso < x.to)) ?? a[a.length - 1]!).person_id;
  };
  const boards: Board[] = [];

  // ---------------- property list
  const pl = new Board(7302, "Property List", [C("property_code", "Property Code"), C("property_name", "Property Name"), C("market", "Market"), C("type", "Type", "status"), C("rsf", "RSF", "numbers"),
    C("fund", "Fund / Vehicle", "status"), C("asset_manager", "Asset Manager", "people"), C("property_manager", "Property Manager", "people"), C("pm_firm", "PM Firm"), C("status", "Status", "status"),
    C("occupancy", "Occupancy %", "numbers"), C("occupancy_as_of", "Occupancy As Of", "date"), C("loan", "Loan(s)", "dropdown"), C("acquisition_date", "Acquisition Date", "date"), C("notes", "Notes", "long_text")], EXPORT);
  boards.push(pl);
  const rsfSeed = new Map(S("tracker-rsf-mismatch").map((s) => [s.property!, Number(s.params.tracker_rsf)] as const));
  const statusSeed = new Set(S("tracker-status-stale").map((s) => s.property!));
  const occStale = new Map(S("tracker-occupancy-stale").map((s) => [s.property!, mIdx(`${s.params.last_month}-01`)] as const));
  const firmName = new Map(m.firms.map((f) => [f.id, f.name] as const));
  for (const p of m.properties) {
    if (p.disposition && p.disposition.date < IMPORT) continue;
    const r = m.rng(`tracker:pl:${p.code}`);
    const created = p.acquisition.date < IMPORT ? IMPORT : addDays(p.acquisition.date, r.int(1, 6));
    const by = p.acquisition.date < IMPORT ? "System import" : nm(amAt(p.code, created, "AM"));
    const it = pl.item(p.code, p.name, p.type, ts(created, 14), by);
    const loans = m.loans.filter((l) => l.collateral.some((c) => c.property === p.code) && l.origination_date <= created && (!l.payoff || l.payoff.date > created)).map((l) => l.id);
    const pm0 = amAt(p.code, created, "PM");
    const init: Record<string, string | number> = { property_code: p.code, property_name: p.name, market: `${p.city}, ${p.state}`, type: p.type, rsf: rsfSeed.get(p.code) ?? p.rsf, fund: p.acquisition.date < "2023-12-01" ? fundName(m, p.code, created) : fundName(m, p.code, p.acquisition.date),
      asset_manager: nm(amAt(p.code, created, "AM")), property_manager: nm(pm0), pm_firm: firmName.get(m.people.find((x) => x.id === pm0)!.firm_id) ?? "", status: "Active", loan: loans.join(", "), acquisition_date: p.acquisition.date };
    for (const [k, v] of Object.entries(init)) pl.set(it, k, v, ts(created, 14), by, true);
    // events in time order
    const ev: { at: string; by: string; col: string; val: string }[] = [];
    for (const a of p.assignments) if (a.from > created) {
      const d = addDays(a.from, r.int(0, 9));
      if (capped(d)) ev.push({ at: ts(d, 16), by: COO, col: a.role === "AM" ? "asset_manager" : "property_manager", val: nm(a.person_id) });
      if (a.role === "PM" && capped(d)) ev.push({ at: ts(d, 16, 1), by: COO, col: "pm_firm", val: firmName.get(m.people.find((x) => x.id === a.person_id)!.firm_id) ?? "" });
    }
    for (const l of m.loans) if (l.collateral.some((c) => c.property === p.code)) {
      if (l.origination_date > created) { const d = addDays(l.origination_date, r.int(1, 12)); if (capped(d)) ev.push({ at: ts(d, 11), by: CAPM, col: "loan", val: `+${l.id}` }); }
      if (l.payoff && l.payoff.date > created) { const d = addDays(l.payoff.date, r.int(2, 20)); if (capped(d)) ev.push({ at: ts(d, 11, 5), by: CAPM, col: "loan", val: `-${l.id}` }); }
    }
    const lastM = p.disposition ? mIdx(p.disposition.date) - 1 : MN;
    for (let mm = Math.max(GL0 - 1, mIdx(created) - 1); mm <= lastM; mm++) {
      if (occStale.has(p.code) && mm > occStale.get(p.code)!) break;
      const d = dayOf(mm + 1, r.int(3, 12));
      if (!capped(d)) continue;
      ev.push({ at: ts(d, 13, r.int(0, 59)), by: nm(amAt(p.code, d, "PM")), col: "occupancy", val: (occAt(p.code, mm) * 100).toFixed(1) });
      ev.push({ at: ts(d, 13, 59), by: nm(amAt(p.code, d, "PM")), col: "occupancy_as_of", val: lastDay(mm) });
    }
    if (p.disposition && !statusSeed.has(p.code)) {
      ev.push({ at: ts(addDays(p.disposition.ic_approval_date, r.int(20, 40)), 10), by: nm(amAt(p.code, p.disposition.ic_approval_date, "AM")), col: "status", val: "Under Contract" });
      ev.push({ at: ts(addDays(p.disposition.date, r.int(2, 20)), 10), by: nm(amAt(p.code, p.disposition.date, "AM")), col: "status", val: "Sold" });
    }
    ev.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const e of ev) {
      if (e.col === "loan") {
        const cur = (it.vals.get("loan") ?? "").split(", ").filter(Boolean);
        const id = e.val.slice(1);
        const next = e.val[0] === "+" ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
        pl.set(it, "loan", next.join(", "), e.at, e.by);
      } else pl.set(it, e.col, e.val, e.at, e.by);
    }
    for (const s of S("tracker-property-note").filter((x) => x.property === p.code)) pl.set(it, "notes", String(s.params.note), ts(String(s.params.date), 9), String(s.params.by));
  }

  // ---------------- loan master
  const lm = new Board(7301, "Loan Master", [C("loan_type", "Loan Type", "status"), C("lender", "Lender"), C("collateral", "Collateral", "dropdown"), C("fund", "Fund"), C("original_balance", "Original Balance", "numbers"), C("current_balance", "Current Balance", "numbers"),
    C("balance_as_of", "Balance As Of", "date"), C("rate_type", "Rate Type", "status"), C("index", "Index"), C("spread", "Spread"), C("fixed_rate", "Fixed Rate"), C("current_rate", "All-in Rate"), C("amortization", "Amortization"),
    C("maturity", "Maturity", "date"), C("extension_status", "Extension Status", "status"), C("rate_cap_expiry", "Rate Cap Expiry", "date"), C("covenants", "Covenants", "long_text"), C("guarantor", "Guarantor"), C("status", "Status", "status"), C("notes", "Notes", "long_text"), C("last_updated", "Last Updated", "date")], EXPORT);
  boards.push(lm);
  const stale = new Map(S("tracker-loan-stale").map((s) => [String(s.params.loan), String(s.params.as_of)] as const));
  const matConf = S("tracker-maturity-conflict").filter((x) => !x.resolved_in_variant);
  const collSeed = new Map(S("tracker-collateral-wrong").map((s) => [String(s.params.loan), String(s.params.tracker_collateral)] as const));
  for (const l of m.loans) {
    if (l.payoff && l.payoff.date < IMPORT) continue;
    const r = m.rng(`tracker:lm:${l.id}`);
    const created = l.origination_date < IMPORT ? IMPORT : addDays(l.origination_date, r.int(1, 7));
    if (!capped(created)) continue;
    const by = l.origination_date < IMPORT ? "System import" : CAPM;
    const it = lm.item(l.id, l.id, l.kind === "pool" ? "Pool loans" : l.kind === "construction" ? "Construction loans" : l.kind === "mezzanine" || l.kind === "subscription line" ? "Mezzanine & fund-level" : "Single-asset loans", ts(created, 12), by);
    const covs = l.covenants.map((c) => `${c.metric} ${c.direction} ${c.metric === "DSCR" ? c.threshold.toFixed(2) + "x" : pct(c.threshold, 2)} (${c.definition.noi_basis}, ${c.frequency}); ${c.consequence}`).join("; ");
    const g = m.guaranties.filter((x) => l.guaranty_ids.includes(x.id)).map((x) => `${x.kind}${x.cap_c ? ` (cap ${money(x.cap_c)})` : ""}`).join("; ");
    const first = l.schedule.find((e) => e.month >= ymStr(mIdx(created) - 1));
    const init: Record<string, string | number> = {
      loan_type: l.kind, lender: lender.get(l.lender_id)!, collateral: collSeed.get(l.id) ?? l.collateral.map((c) => c.property).join(", "), fund: l.fund_id, original_balance: money(l.original_c || l.commitment_c),
      current_balance: money(first?.open_c ?? l.original_c), balance_as_of: first ? firstDay(mIdx(`${first.month}-01`)) : l.origination_date, rate_type: l.rate.type === "fixed" ? "Fixed" : "Floating", index: l.rate.index ?? "",
      spread: l.rate.spread !== null ? pct(l.rate.spread, 2) : "", fixed_rate: l.rate.fixed !== null ? pct(l.rate.fixed, 3) : "", current_rate: first ? pct(first.rate, 3) : "", amortization: l.amort_years ? `${l.amort_years}-yr${l.io_until ? `, IO to ${l.io_until}` : ""}` : "Interest only",
      maturity: l.maturity_original, extension_status: l.extensions.length ? "Available" : "None", rate_cap_expiry: l.rate_cap?.expiry ?? "", covenants: covs, guarantor: g, status: "Active", last_updated: created,
    };
    for (const [k, v] of Object.entries(init)) lm.set(it, k, v, ts(created, 12), by, true);
    const ev: { at: string; col: string; val: string; by?: string }[] = [];
    const stop = stale.get(l.id);
    for (const e of l.schedule) {
      const mm = mIdx(`${e.month}-01`);
      if (mm < mIdx(created)) continue;
      const amort = l.amort_years !== null || l.kind === "construction" || l.kind === "subscription line";
      const d = dayOf(mm + 1, r.int(4, 14));
      if (!capped(d) || (stop && lastDay(mm) > stop)) continue;
      if (amort || (mm + 1) % 3 === 0) { ev.push({ at: ts(d, 10), col: "current_balance", val: money(e.close_c) }, { at: ts(d, 10, 1), col: "balance_as_of", val: lastDay(mm) }); }
      if (l.rate.type === "floating") ev.push({ at: ts(d, 10, 2), col: "current_rate", val: pct(e.rate, 3) });
      ev.push({ at: ts(d, 10, 3), col: "last_updated", val: d });
    }
    for (const a of l.amendments) if (a.executed && a.recorded_date) {
      const d = addDays(a.recorded_date, r.int(0, 18));
      if (!capped(d) || (stop && d > stop)) continue;
      for (const c of a.changes) {
        if (c.field === "maturity") ev.push({ at: ts(d, 15), col: "maturity", val: c.new }, { at: ts(d, 15, 1), col: "extension_status", val: a.kind === "extension" ? "Executed" : "Available" });
        if (c.field === "spread") ev.push({ at: ts(d, 15), col: "spread", val: pct(Number(c.new), 2) });
        if (c.field === "fixed_rate") ev.push({ at: ts(d, 15), col: "fixed_rate", val: pct(Number(c.new), 3) });
      }
    }
    for (const x of l.extensions) if (x.status === "expired unexercised") { const d = addDays(x.notice_window_close, r.int(3, 30)); if (capped(d) && !S("tracker-extension-stale").some((s) => s.params.loan === l.id)) ev.push({ at: ts(d, 9), col: "extension_status", val: "Expired" }); }
    if (l.payoff) { const d = addDays(l.payoff.date, r.int(2, 15)); if (capped(d)) ev.push({ at: ts(d, 9), col: "status", val: l.status === "refinanced" ? "Refinanced" : "Repaid" }, { at: ts(d, 9, 1), col: "current_balance", val: "0.00" }, { at: ts(d, 9, 2), col: "balance_as_of", val: l.payoff.date }); }
    for (const s of matConf.filter((x) => x.params.loan === l.id)) ev.push({ at: ts(String(s.params.date), 16, 20), col: "maturity", val: String(s.params.tracker_maturity), by: String(s.params.by) }, { at: ts(String(s.params.date), 16, 21), col: "extension_status", val: String(s.params.tracker_status), by: String(s.params.by) }, { at: ts(String(s.params.date), 16, 22), col: "notes", val: String(s.params.note), by: String(s.params.by) }, { at: ts(String(s.params.date), 16, 23), col: "last_updated", val: String(s.params.date), by: String(s.params.by) });
    for (const s of S("tracker-loan-note").filter((x) => x.params.loan === l.id)) ev.push({ at: ts(String(s.params.date), 9, 30), col: "notes", val: String(s.params.note), by: String(s.params.by) });
    ev.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const e of ev) lm.set(it, e.col, e.val, e.at, e.by ?? CAPM);
  }

  // ---------------- leasing pipeline & renewals
  const lp = new Board(7303, "Leasing Pipeline & Renewals", [C("property_code", "Property Code"), C("tenant_id", "Tenant ID"), C("deal_type", "Deal Type", "status"), C("stage", "Stage", "status"), C("suite", "Suite"), C("area_sf", "Area (SF)", "numbers"),
    C("proposed_rent_psf", "Proposed Rent $/SF", "numbers"), C("target_start", "Target Start", "date"), C("lease_id", "Lease ID"), C("broker", "Broker"), C("owner", "Owner", "people"), C("notes", "Notes", "long_text")], EXPORT);
  boards.push(lp);
  const BROKERS = ["Cresthaven Realty Advisors", "Meridian Tenant Partners", "Northline Commercial", "Ashby & Vale Brokerage", "Direct (no broker)"];
  const renewed = new Set(m.leases.filter((l) => l.renewal_of).map((l) => l.renewal_of!));
  const pipeSeed = new Map(S("tracker-pipeline-unsupported").map((s) => [String(s.params.lease), s] as const));
  for (const l of m.leases) {
    if (l.story && !pipeSeed.has(l.id)) continue;
    const r = m.rng(`tracker:lp:${l.id}`);
    const p = P.get(l.property)!;
    const owner = (d: string): string => nm(amAt(p.code, d, "AM"));
    if (l.executed_date >= "2023-12-15" && l.executed_date <= TODAY) {
      const t0 = addDays(l.executed_date, -r.int(110, 200));
      const it = lp.item(l.id, `${tname.get(l.tenant_id)} - ${p.code} ${l.suite_label}`, l.renewal_of ? "Renewals" : "New leases", ts(t0 < IMPORT ? IMPORT : t0, 10), owner(t0));
      const psf = l.rent_steps[0]!.annual_psf;
      const init = { property_code: p.code, tenant_id: l.tenant_id, deal_type: l.renewal_of ? "Renewal" : "New Lease", suite: l.suite_label, area_sf: l.rsf, proposed_rent_psf: (psf * r.range(1.0, 1.06)).toFixed(2), target_start: l.start, broker: r.pick(BROKERS), owner: owner(t0) };
      for (const [k, v] of Object.entries(init)) lp.set(it, k, v, ts(t0, 10), owner(t0), true);
      const stages: [string, number][] = [["Prospect", -r.int(100, 170)], ["Proposal", -r.int(60, 95)], ["LOI Signed", -r.int(30, 55)], ["Lease Negotiation", -r.int(8, 25)], ["Executed", r.int(1, 12)]];
      for (const [st, off] of stages) { const d = addDays(l.executed_date, off); if (capped(d) && d >= IMPORT) lp.set(it, "stage", st, ts(d, 11), owner(d)); }
      const de = addDays(l.executed_date, r.int(1, 12));
      if (capped(de)) { lp.set(it, "proposed_rent_psf", psf.toFixed(2), ts(de, 11, 5), owner(de)); lp.set(it, "lease_id", l.id, ts(de, 11, 6), owner(de)); }
      const dc = addDays(l.start, r.int(1, 15));
      if (capped(dc)) lp.set(it, "stage", "Commenced", ts(dc, 11), owner(dc));
    }
    // upcoming expirations without a renewal: renewal tracking item
    const endM = mIdx(l.end);
    if (l.status === "active" && !renewed.has(l.id) && endM >= ym(2026, 12) && endM <= ym(2028, 6)) {
      const t0 = lastDay(endM - r.int(12, 18));
      const start = t0 < "2024-06-01" ? "2024-06-03" : t0;
      if (!capped(start)) continue;
      const it = lp.item(`R-${l.id}`, `${tname.get(l.tenant_id)} - ${p.code} renewal`, "Renewals", ts(start, 10), owner(start));
      const init = { property_code: p.code, tenant_id: l.tenant_id, deal_type: "Renewal", suite: l.suite_label, area_sf: l.rsf, target_start: firstDay(endM + 1), lease_id: l.id, broker: "Direct (no broker)", owner: owner(start), stage: "Early Discussions" };
      for (const [k, v] of Object.entries(init)) lp.set(it, k, v, ts(start, 10), owner(start), true);
      const seed = pipeSeed.get(l.id);
      const path = seed ? [["Proposal Out", -200], [String(seed.params.stage), -96]] as [string, number][] : r.chance(0.55) ? [["Proposal Out", -r.int(150, 240)], [r.pick(["Tenant Reviewing", "Negotiating", "Tenant Undecided"]), -r.int(60, 140)]] as [string, number][] : r.chance(0.5) ? [["Tenant Vacating", -r.int(90, 200)]] as [string, number][] : [];
      for (const [st, off] of path) { const d = addDays(l.end, off); if (capped(d) && d > start) lp.set(it, "stage", st, ts(d, 12), owner(d)); }
      if (seed) lp.set(it, "notes", String(seed.params.note), ts(addDays(l.end, -96), 12, 5), owner(addDays(l.end, -96)));
    }
  }

  // ---------------- capex tracker and construction draw log
  const cx = new Board(7304, "Capex & Project Tracker", [C("property_code", "Property Code"), C("job_id", "Job ID"), C("project_type", "Type", "status"), C("status", "Status", "status"), C("contractor", "Contractor"), C("approved_budget", "Approved Budget", "numbers"),
    C("revised_budget", "Revised Budget", "numbers"), C("invoiced_to_date", "Invoiced to Date", "numbers"), C("committed", "Committed", "numbers"), C("pct_complete", "% Complete", "numbers"), C("planned_completion", "Planned Completion", "date"), C("forecast_completion", "Forecast Completion", "date"), C("project_manager", "Construction Manager", "people"), C("notes", "Notes", "long_text")], EXPORT);
  boards.push(cx);
  const vname = new Map(m.vendors.map((v) => [v.id, v.name] as const));
  for (const pr of m.projects) {
    const r = m.rng(`tracker:cx:${pr.id}`);
    const d0 = addDays(pr.approval_date, r.int(1, 8));
    if (!capped(d0)) continue;
    const it = cx.item(pr.id, pr.name, pr.loan_id ? "Construction-financed" : "Capital projects", ts(d0 < IMPORT ? IMPORT : d0, 10), nm(pr.manager_id));
    const init = { property_code: pr.property, job_id: pr.id, project_type: pr.kind, status: "Planning", contractor: vname.get(pr.commitments.find((c) => c.line_code !== "01-100")?.vendor_id ?? "") ?? "", approved_budget: money(pr.approved_budget_c), revised_budget: money(pr.approved_budget_c), invoiced_to_date: "0.00", committed: "0.00", pct_complete: "0", planned_completion: pr.planned_completion, forecast_completion: pr.planned_completion, project_manager: nm(pr.manager_id) };
    for (const [k, v] of Object.entries(init)) cx.set(it, k, v, ts(d0, 10), nm(pr.manager_id), true);
    const s0 = mIdx(pr.start);
    const lastM = Math.min(MN, pr.actual_completion ? mIdx(pr.actual_completion) + 1 : MN);
    const totalRevised = pr.lines.reduce((s, x) => s + x.revised_c, 0);
    for (let mm = Math.max(s0, GL0 - 1); mm <= lastM; mm++) {
      const d = dayOf(mm + 1, r.int(6, 16));
      if (!capped(d)) continue;
      const at = ts(d, 14), by = nm(pr.manager_id);
      const inv = pr.invoices.filter((i) => i.posted_date <= lastDay(mm)).reduce((s, i) => s + i.amount_c, 0);
      const com = pr.commitments.filter((c) => c.date <= lastDay(mm)).reduce((s, c) => s + c.amount_c, 0);
      cx.set(it, "status", pr.actual_completion && pr.actual_completion <= lastDay(mm) ? "Complete" : pr.status === "On Hold" && mm >= mIdx(pr.forecast_completion) - 2 ? "On Hold" : "In Progress", at, by);
      cx.set(it, "invoiced_to_date", money(inv), at, by);
      cx.set(it, "committed", money(com), at, by);
      cx.set(it, "pct_complete", String(Math.round(Math.min(pr.actual_completion && pr.actual_completion <= lastDay(mm) ? 1 : 0.98, inv / Math.max(1, totalRevised)) * 100)), at, by);
      const fc = pr.milestones.find((x) => x.name === "Final completion");
      if (fc && mm >= s0 + 1) cx.set(it, "forecast_completion", mm >= mIdx(fc.planned) - 3 ? pr.forecast_completion : pr.planned_completion, at, by);
      if (totalRevised !== pr.approved_budget_c && inv > pr.approved_budget_c * 0.8) cx.set(it, "revised_budget", money(totalRevised), at, by);
    }
    for (const s of S("tracker-capex-note").filter((x) => x.params.project === pr.id)) cx.set(it, "notes", String(s.params.note), ts(String(s.params.date), 16), nm(pr.manager_id));
  }
  const dl = new Board(7305, "Construction Draw Log", [C("loan_id", "Loan"), C("job_id", "Job ID"), C("property_code", "Property Code"), C("draw_number", "Draw #", "numbers"), C("requested_date", "Requested", "date"), C("requested_amount", "Requested Amount", "numbers"),
    C("approved_amount", "Approved Amount", "numbers"), C("funded_date", "Funded", "date"), C("funded_amount", "Funded Amount", "numbers"), C("status", "Status", "status"), C("inspector_note", "Inspector Note", "long_text")], EXPORT);
  boards.push(dl);
  for (const d of m.draws) {
    const l = m.loans.find((x) => x.id === d.loan_id)!;
    const pr = m.projects.find((x) => x.id === d.project_id)!;
    const by = nm(pr.manager_id);
    const it = dl.item(d.id, d.id, d.loan_id, ts(d.requested_date, 9), by);
    const init = { loan_id: d.loan_id, job_id: d.project_id, property_code: l.collateral[0]!.property, draw_number: d.seq, requested_date: d.requested_date, requested_amount: money(d.requested_c), status: "Submitted" };
    for (const [k, v] of Object.entries(init)) dl.set(it, k, v, ts(d.requested_date, 9), by, true);
    const ap = addDays(d.requested_date, 6);
    if (d.approved_c && capped(ap)) { dl.set(it, "approved_amount", money(d.approved_c), ts(ap, 15), CAPM); dl.set(it, "status", "Approved", ts(ap, 15, 1), CAPM); }
    if (d.funded_date && capped(d.funded_date)) { dl.set(it, "funded_date", d.funded_date, ts(addDays(d.funded_date, 1), 10), CAPM); dl.set(it, "funded_amount", money(d.funded_c), ts(addDays(d.funded_date, 1), 10, 1), CAPM); dl.set(it, "status", "Funded", ts(addDays(d.funded_date, 1), 10, 2), CAPM); }
  }

  // ---------------- tenant watchlist & collections notes (driven by monthly aging, updated ~10 days after month end)
  const wl = new Board(7306, "Tenant Watchlist & Collections", [C("tenant_id", "Tenant ID"), C("property_code", "Property Code"), C("parent", "Parent / Guarantor"), C("status", "Status", "status"), C("past_due_61_plus", "61+ Days Past Due", "numbers"), C("total_ar", "Total AR", "numbers"),
    C("owner", "Owner", "people"), C("note", "Note", "long_text"), C("next_step", "Next Step"), C("as_of", "Aging As Of", "date")], EXPORT);
  boards.push(wl);
  const fam = new Map<string, string>();
  for (const f of m.families) for (const c of f.confirmed) fam.set(c.tenant_id, f.parent_name);
  const wlSeed = new Map(S("tracker-watchlist-note").map((s) => [String(s.params.tenant), s] as const));
  const agingMonths = [...B.aging.keys()].sort((a, b) => a - b);
  const onList = new Set<string>();
  for (const mm of agingMonths) {
    for (const row of B.aging.get(mm)!) {
      const k = `${row.tenant_id}|${row.property}`;
      const a = row.aging;
      const late = a.b61 + a.b91;
      if (!onList.has(k) && late <= 0 && a.b31 <= 0) continue;
      const r = m.rng(`tracker:wl:${k}:${mm}`);
      const d = dayOf(mm + 1, r.int(8, 15));
      if (!capped(d)) continue;
      const by = nm(amAt(row.property, d, "AM"));
      const at = ts(d, 15, r.int(0, 59));
      const it = wl.item(k, tname.get(row.tenant_id)!, onList.has(k) ? "Watch" : "Watch", at, by);
      if (!onList.has(k)) { onList.add(k); for (const [c0, v] of Object.entries({ tenant_id: row.tenant_id, property_code: row.property, parent: fam.get(row.tenant_id) ?? "", owner: by })) wl.set(it, c0, v, at, by, true); }
      const status = a.total <= 0 ? "Resolved" : a.b91 > 0 ? "Default risk" : late > 0 ? "Watch — slow pay" : "Monitor";
      wl.set(it, "status", status, at, by);
      wl.set(it, "past_due_61_plus", money(Math.max(0, late)), at, by);
      wl.set(it, "total_ar", money(a.total), at, by);
      wl.set(it, "as_of", row.as_of, at, by);
      wl.set(it, "next_step", status === "Resolved" ? "" : status === "Default risk" ? "Send default notice; review guaranty" : status === "Watch — slow pay" ? "Call tenant; request payment plan" : "Monitor", at, by);
      const seed = wlSeed.get(row.tenant_id);
      if (seed && mm >= mIdx(`${seed.params.from}-01`)) { wl.set(it, "note", String(seed.params.note), at, by); if (seed.params.status) wl.set(it, "status", String(seed.params.status), at, by); }
      else wl.set(it, "note", status === "Resolved" ? "Balance cleared." : `Aging ${row.as_of}: 31-60 ${money(a.b31)}, 61-90 ${money(a.b61)}, 91+ ${money(a.b91)}.`, at, by);
    }
    // tenants who dropped off the aging entirely become Resolved
    for (const k of onList) {
      if ((B.aging.get(mm) ?? []).some((x) => `${x.tenant_id}|${x.property}` === k)) continue;
      const it = wl.get(k)!;
      if (it.vals.get("status") === "Resolved") continue;
      const d = dayOf(mm + 1, 12);
      if (!capped(d)) continue;
      const by = nm(amAt(k.split("|")[1]!, d, "AM"));
      wl.set(it, "status", "Resolved", ts(d, 16), by); wl.set(it, "past_due_61_plus", "0.00", ts(d, 16), by); wl.set(it, "total_ar", "0.00", ts(d, 16), by); wl.set(it, "next_step", "", ts(d, 16), by);
    }
  }

  // ---------------- operations incidents log
  const inc = new Board(7307, "Operations Incidents", [C("property_code", "Property Code"), C("incident_date", "Incident Date", "date"), C("category", "Category", "status"), C("vendor", "Vendor"), C("vendor_id", "Vendor ID"), C("pm_firm", "PM Firm"),
    C("estimated_cost", "Estimated Cost", "numbers"), C("status", "Status", "status"), C("reported_by", "Reported By", "people"), C("description", "Description", "long_text")], EXPORT);
  boards.push(inc);
  const CATS: [string, string, string[]][] = [["HVAC failure", "HVAC", ["RTU compressor failure", "Chiller trip", "Boiler lockout"]], ["Roof leak", "Roofing", ["Leak at drain", "Membrane puncture", "Flashing failure"]], ["Plumbing", "R&M", ["Water line break", "Sewer backup", "Restroom flood"]],
    ["Elevator outage", "Elevator", ["Car out of service", "Entrapment"]], ["Security", "Security", ["Break-in reported", "Vandalism", "Unsecured door"]], ["Life safety", "Fire & Life Safety", ["Alarm panel fault", "Sprinkler head damaged"]], ["Parking lot", "Paving", ["Pothole", "Light pole out"]], ["Janitorial complaint", "Janitorial", ["Missed service", "Tenant complaint"]]];
  const cluster = S("incident-cluster");
  let incN = 0;
  for (const p of m.properties) {
    if (p.disposition && p.disposition.date < "2024-01-01") continue;
    const r = m.rng(`tracker:inc:${p.code}`);
    const age = 2026 - p.year_built;
    for (let mm = Math.max(GL0, mIdx(p.acquisition.date)); mm <= Math.min(MN, p.disposition ? mIdx(p.disposition.date) - 1 : MN); mm++) {
      const firm = m.people.find((x) => x.id === amAt(p.code, firstDay(mm), "PM"))!.firm_id;
      const cl = cluster.find((c) => c.params.pm_firm === firm && firstDay(mm) >= String(c.params.from));
      let lam = (0.12 + p.rsf / 2500000) * (1 + Math.max(0, age - 15) / 30);
      if (cl) lam *= Number(cl.params.multiplier);
      let n = 0;
      for (let k = 0; k < 4; k++) if (r.chance(lam / 4 * 1.3)) n++;
      for (let k = 0; k < n; k++) {
        const [cat, vcat, descs] = r.pick(cl && r.chance(0.6) ? CATS.slice(0, 3) : CATS);
        if (vcat === "Elevator" && p.type === "Industrial") continue;
        const list = m.vendors.filter((v) => v.category === vcat && v.markets.includes(p.market));
        let v = list.length ? r.pick(list) : r.pick(m.vendors.filter((x) => x.category === vcat));
        if (cl && r.chance(0.7) && cl.params.vendor) v = m.vendors.find((x) => x.id === cl.params.vendor)!;
        const d = dayOf(mm, r.int(1, 28));
        if (!capped(d)) continue;
        const pmId = amAt(p.code, d, "PM");
        const it = inc.item(`INC-${++incN}`, `INC-${String(incN).padStart(5, "0")} ${p.code} ${cat}`, cat, ts(d, r.int(7, 20)), nm(pmId));
        const cost = Math.round(r.range(400, cat === "Roof leak" || cat === "HVAC failure" ? 28000 : 9000) * (cl ? 1.4 : 1)) * 100;
        for (const [c0, val] of Object.entries({ property_code: p.code, incident_date: d, category: cat, vendor: v.name, vendor_id: v.id, pm_firm: firmName.get(firm) ?? "", estimated_cost: money(cost), status: "Open", reported_by: nm(pmId), description: r.pick(descs) })) inc.set(it, c0, val, ts(d, 7), nm(pmId), true);
        const dc = addDays(d, r.int(1, cl ? 40 : 18));
        if (capped(dc)) inc.set(it, "status", "Closed", ts(dc, 17), nm(amAt(p.code, dc, "PM")));
      }
    }
  }

  // ---------------- lender reporting calendar
  const lc = new Board(7308, "Lender Reporting Calendar", [C("loan_id", "Loan"), C("lender", "Lender"), C("requirement", "Requirement", "status"), C("period_end", "Period End", "date"), C("due_date", "Due Date", "date"), C("status", "Status", "status"), C("submitted_date", "Submitted", "date"), C("owner", "Owner", "people"), C("notes", "Notes", "long_text")], EXPORT);
  boards.push(lc);
  const missed = new Set(S("tracker-extension-stale").map((s) => String(s.params.loan)));
  for (const l of m.loans) {
    if (l.payoff && l.payoff.date < "2024-01-01") continue;
    const r = m.rng(`tracker:lc:${l.id}`);
    const by = CAPM;
    const add = (key: string, req: string, pe: string, due: string, done: boolean, note = ""): void => {
      const created = addDays(due, -120) < IMPORT ? IMPORT : addDays(due, -120);
      if (!capped(created)) return;
      const it = lc.item(key, `${l.id} ${req} ${pe}`, req, ts(created, 8), by);
      for (const [c0, v] of Object.entries({ loan_id: l.id, lender: lender.get(l.lender_id)!, requirement: req, period_end: pe, due_date: due, status: "Upcoming", owner: by, notes: note })) lc.set(it, c0, v, ts(created, 8), by, true);
      if (due <= TODAY && done) { const sd = addDays(due, -r.int(0, 12)); if (capped(sd)) { lc.set(it, "status", "Submitted", ts(sd, 17), by); lc.set(it, "submitted_date", sd, ts(sd, 17, 1), by); } }
      else if (due < TODAY && !done) { const d = addDays(due, 1); lc.set(it, "status", "Overdue", ts(d, 8), "System automation"); }
    };
    for (const c of l.covenants) {
      const step = c.frequency === "quarterly" ? 3 : 12;
      for (let mm = Math.max(mIdx(l.origination_date) + step, ym(2023, 12)); mm <= ym(2027, 6); mm += step) {
        if (c.frequency === "quarterly" && (mm + 1) % 3 !== 0) { mm -= step - 1; continue; }
        if (l.payoff && lastDay(mm) > l.payoff.date) break;
        add(`${c.id}|${mm}`, `${c.metric} compliance certificate`, lastDay(mm), addDays(lastDay(mm), 45), true);
      }
    }
    for (const x of l.extensions) if (x.notice_window_close >= "2024-01-01" && x.notice_window_close <= "2028-12-31") add(`${l.id}|ext${x.seq}`, "Extension notice", x.notice_window_open, x.notice_window_close, x.status === "exercised", `Window ${x.notice_window_open} to ${x.notice_window_close}; conditions: ${x.conditions.dscr_min ? `DSCR >= ${x.conditions.dscr_min}x ` : ""}${x.conditions.debt_yield_min ? `DY >= ${pct(x.conditions.debt_yield_min)} ` : ""}${x.conditions.ltv_max ? `LTV <= ${pct(x.conditions.ltv_max, 0)}` : ""}`.trim() + (missed.has(l.id) ? "" : ""));
    if (l.rate_cap && l.rate_cap.expiry >= "2024-01-01") add(`${l.id}|cap`, "Rate cap replacement", l.rate_cap.expiry, addDays(l.rate_cap.expiry, -30), l.rate_cap.expiry < "2026-06-01");
    if (!l.payoff || l.payoff.date >= "2024-01-01") add(`${l.id}|mat`, "Maturity", l.maturity_current, l.maturity_current, !!l.payoff);
  }

  // ---------------- asset review board (one group per asset manager, monthly ratings)
  const ar = new Board(7309, "Asset Manager Reviews", [C("property_code", "Property Code"), C("asset_manager", "Asset Manager", "people"), C("risk_rating", "Risk Rating", "status"), C("noi_t3", "NOI (T3, $)", "numbers"), C("occupancy", "Occupancy %", "numbers"),
    C("ar_61_plus", "AR 61+ ($)", "numbers"), C("next_maturity", "Next Loan Maturity", "date"), C("top_issue", "Top Issue", "long_text"), C("next_action", "Next Action", "long_text"), C("review_date", "Review Date", "date")], EXPORT);
  boards.push(ar);
  const reviewNote = S("tracker-review-note");
  for (const p of m.properties) {
    const lastM = p.disposition ? mIdx(p.disposition.date) - 1 : MN - 1;
    for (let mm = Math.max(ym(2024, 3), mIdx(p.acquisition.date) + 3); mm <= lastM; mm++) {
      const r = m.rng(`tracker:ar:${p.code}:${mm}`);
      const d = dayOf(mm + 1, r.int(18, 26));
      if (!capped(d)) continue;
      const amId = amAt(p.code, d, "AM");
      const k = p.code;
      const it = ar.item(k, p.name, nm(amId), ts(d, 10), nm(amId));
      const t3 = noi(p.code, mm) + noi(p.code, mm - 1) + noi(p.code, mm - 2);
      const prevT3 = noi(p.code, mm - 12) + noi(p.code, mm - 13) + noi(p.code, mm - 14);
      const occ = occAt(p.code, mm);
      const ag = (B.aging.get(mm) ?? []).filter((x) => x.property === p.code).reduce((s, x) => s + Math.max(0, x.aging.b61 + x.aging.b91), 0);
      const nextMat = m.loans.filter((l) => l.collateral.some((c) => c.property === p.code) && (!l.payoff || l.payoff.date > lastDay(mm))).map((l) => l.maturity_current).sort()[0] ?? "";
      const issues: string[] = [];
      if (prevT3 > 0 && t3 < prevT3 * 0.9) issues.push(`T3 NOI down ${Math.round((1 - t3 / prevT3) * 100)}% YoY`);
      if (occ < 0.85) issues.push(`occupancy ${pct(occ)}`);
      if (ag > 5000000) issues.push(`AR 61+ ${money(ag)}`);
      if (nextMat && mIdx(nextMat) - mm <= 12) issues.push(`loan matures ${nextMat}`);
      const rating = issues.length >= 3 ? "High" : issues.length === 2 ? "Elevated" : issues.length === 1 ? "Moderate" : "Low";
      const at = ts(d, 10, r.int(0, 59)), by = nm(amId);
      ar.set(it, "property_code", p.code, at, by, it.vals.size === 0);
      ar.set(it, "asset_manager", nm(amId), at, by);
      ar.set(it, "risk_rating", rating, at, by);
      ar.set(it, "noi_t3", money(t3), at, by);
      ar.set(it, "occupancy", (occ * 100).toFixed(1), at, by);
      ar.set(it, "ar_61_plus", money(ag), at, by);
      ar.set(it, "next_maturity", nextMat, at, by);
      const seeded = reviewNote.find((s) => s.property === p.code && mm >= mIdx(`${s.params.from}-01`));
      ar.set(it, "top_issue", seeded ? String(seeded.params.note) : issues.join("; ") || "No material issues", at, by);
      ar.set(it, "next_action", issues.length ? (issues[0]!.startsWith("loan") ? "Engage lender on refinance/extension" : issues[0]!.startsWith("AR") ? "Collections escalation" : "Leasing plan update") : "Routine monitoring", at, by);
      ar.set(it, "review_date", d, at, by);
    }
  }

  // ---------------- monthly portfolio review snapshots (as reported then)
  const files: Record<string, string> = {};
  for (const b of boards) files[`tracker/${slug(b.name)}.json`] = b.json();
  for (const [mm, prepared] of [[ym(2026, 9), "2026-10-21"], [ym(2026, 10), "2026-11-19"]] as const) {
    const asOf = ts(prepared, 23, 59);
    const props = m.properties.filter((p) => p.status === "active" || (p.disposition && p.disposition.date > lastDay(mm)));
    const kpis = props.map((p) => {
      const n1 = noi(p.code, mm), t3 = n1 + noi(p.code, mm - 1) + noi(p.code, mm - 2);
      const ag = (B.aging.get(mm) ?? []).filter((x) => x.property === p.code);
      const it = ar.get(p.code);
      const hist = it ? ar.log.filter((l) => l.item_id === it.id && l.changed_at <= asOf && l.column === "risk_rating").pop()?.new ?? "Low" : "Low";
      const issue = it ? ar.log.filter((l) => l.item_id === it.id && l.changed_at <= asOf && l.column === "top_issue").pop()?.new ?? "" : "";
      return { property_code: p.code, property_name: p.name, fund: fundName(m, p.code, lastDay(mm)), asset_manager: nm(amAt(p.code, lastDay(mm), "AM")), noi_month: money(n1), noi_t3: money(t3), occupancy_pct: (occAt(p.code, mm) * 100).toFixed(1),
        ar_total: money(ag.reduce((s, x) => s + x.aging.total, 0)), ar_61_plus: money(ag.reduce((s, x) => s + Math.max(0, x.aging.b61 + x.aging.b91), 0)), risk_rating: hist, top_issue: issue };
    });
    const debt = m.loans.filter((l) => l.status !== "repaid" && l.status !== "refinanced" || (l.payoff && l.payoff.date > lastDay(mm)));
    const bal = (l: (typeof m.loans)[number]): number => l.schedule.find((e) => e.month === ymStr(mm))?.close_c ?? 0;
    const mat12 = debt.filter((l) => mIdx(lastConf(m, l.id, asOf) ?? l.maturity_current) <= mm + 12 && bal(l) > 0);
    const rank = { High: 0, Elevated: 1, Moderate: 2, Low: 3 } as Record<string, number>;
    const top = [...kpis].sort((a, b) => (rank[a.risk_rating]! - rank[b.risk_rating]!) || Number(b.ar_61_plus) - Number(a.ar_61_plus)).slice(0, 10);
    const snap = {
      synthetic: true, package: `Monthly Portfolio Review ${ymStr(mm)}`, period: ymStr(mm), prepared_date: prepared, prepared_by: CTRL, exported_at: EXPORT,
      portfolio_kpis: { properties: kpis.length, noi_month: money(kpis.reduce((s, k) => s + Math.round(Number(k.noi_month) * 100), 0)), noi_t3: money(kpis.reduce((s, k) => s + Math.round(Number(k.noi_t3) * 100), 0)),
        occupancy_pct_rsf_weighted: (props.reduce((s, p) => s + occAt(p.code, mm) * p.rsf, 0) / props.reduce((s, p) => s + p.rsf, 0) * 100).toFixed(1), ar_61_plus: money(kpis.reduce((s, k) => s + Math.round(Number(k.ar_61_plus) * 100), 0)),
        debt_outstanding: money(debt.reduce((s, l) => s + bal(l), 0)), loans_maturing_12m: mat12.map((l) => l.id).join(" "), debt_maturing_12m: money(mat12.reduce((s, l) => s + bal(l), 0)) },
      top_risks: top.map((k, i) => ({ rank: i + 1, property_code: k.property_code, risk_rating: k.risk_rating, issue: k.top_issue, asset_manager: k.asset_manager })),
      properties: kpis,
      notes: S("review-snapshot-note").filter((s) => s.params.period === ymStr(mm)).map((s) => String(s.params.note)),
    };
    files[`tracker/portfolio_review_${ymStr(mm)}.json`] = JSON.stringify(snap, null, 1) + "\n";
  }
  return { files, boards };
}

const slug = (s: string): string => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
function fundName(m: Model, code: string, iso: string): string {
  let ent = m.properties.find((p) => p.code === code)!.owner_entity_id;
  for (let i = 0; i < 6; i++) {
    const f = m.funds.find((x) => x.entity_id === ent);
    if (f) return f.id;
    const up = m.ownership.find((o) => o.child_id === ent && o.from <= iso && (o.to === null || iso < o.to));
    if (!up) break;
    ent = up.parent_id;
  }
  return m.properties.find((p) => p.code === code)!.fund_id;
}
/** Tracker maturity as known at a timestamp (seeded conflicts shown as the tracker had them). */
function lastConf(m: Model, loan: string, asOf: string): string | null {
  const s = seedsOf(m.seeds, "tracker-maturity-conflict").find((x) => !x.resolved_in_variant && x.params.loan === loan && ts(String(x.params.date), 16, 20) <= asOf);
  return s ? String(s.params.tracker_maturity) : null;
}

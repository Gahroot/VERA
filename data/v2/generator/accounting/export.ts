/** Accounting CSV exports (v1 column names where they exist). Large tables: one file per month. */
import { csv, money, ymStr } from "../lib.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";
import { COA } from "./coa.ts";
import { GL_HEADER } from "./ledger.ts";
import { seedsOf } from "../seeds/types.ts";

export function exportAccounting(model: Model, B: Books): Record<string, string> {
  const out: Record<string, string> = {};
  const D = "accounting/";
  const tname = new Map(model.tenants.map((t) => [t.id, t.legal_name] as const));
  const ent = new Map(model.entities.map((e) => [e.id, e.name] as const));
  const months = [...B.ledger.rows.keys()].sort((a, b) => a - b);

  out[`${D}chart_of_accounts.csv`] = csv(["account", "account_name", "category", "group", "in_noi", "noncash", "restricted"], COA.map((a) => ({ account: a.code, account_name: a.name, category: a.cat, group: a.group, in_noi: a.in_noi ? "Y" : "N", noncash: a.noncash ? "Y" : "N", restricted: a.restricted ? "Y" : "N" })));
  out[`${D}properties.csv`] = csv(["code", "name", "city", "state", "market", "type", "rsf", "owner_llc", "owner_entity_id", "year_built", "acquisition_date", "status", "disposition_date"],
    model.properties.map((p) => ({ ...p, owner_llc: ent.get(p.owner_entity_id), owner_entity_id: p.owner_entity_id, acquisition_date: p.acquisition.date, status: p.status === "active" ? "Active" : "Disposed", disposition_date: p.disposition?.date ?? "" })));
  out[`${D}tenants.csv`] = csv(["tenant_id", "legal_name", "dba", "parent_name", "tax_id", "state_of_inc", "industry"], model.tenants.map((t) => ({ tenant_id: t.id, legal_name: t.legal_name, dba: t.dba, parent_name: "", tax_id: t.tax_id ?? "", state_of_inc: t.state_of_inc, industry: t.industry })));
  out[`${D}leases.csv`] = csv(["lease_id", "property", "tenant_id", "suite", "area_sf", "start", "end", "lease_type", "status", "move_out", "executed_date", "renewal_of", "security_deposit"],
    model.leases.map((l) => ({ lease_id: l.id, property: l.property, tenant_id: l.tenant_id, suite: l.suite_label, area_sf: l.rsf, start: l.start, end: l.end, lease_type: l.type, status: l.status[0]!.toUpperCase() + l.status.slice(1), move_out: l.move_out ?? "", executed_date: l.executed_date, renewal_of: l.renewal_of ?? "", security_deposit: money(l.security_deposit_c) })));
  out[`${D}close_calendar.csv`] = csv(["period", "property", "status", "closed_at", "closed_by"], B.close);

  for (const m of months) {
    const s = ymStr(m);
    out[`${D}gl/gl_detail_${s}.csv`] = csv(GL_HEADER, B.ledger.rows.get(m)!);
    const inv = B.invoices.get(m);
    if (inv) out[`${D}invoices/tenant_invoices_${s}.csv`] = csv(["invoice_id", "invoice_date", "period", "property", "tenant_id", "lease_id", "charge_code", "account", "description", "amount", "journal_id"], inv.map((r) => ({ ...r, amount: money(r.amount) })));
    const rc = B.receipts.get(m);
    if (rc) out[`${D}receipts/cash_receipts_${s}.csv`] = csv(["receipt_id", "receipt_date", "posted_date", "period", "property", "tenant_id", "lease_id", "amount", "applied_amount", "unapplied_amount", "method", "status", "reversal_of", "applied_to", "journal_id"], rc.map((r) => ({ ...r, amount: money(r.amount), applied_amount: money(r.applied_amount), unapplied_amount: money(r.unapplied_amount) })));
    const ag = B.aging.get(m);
    if (ag) out[`${D}ar_aging/ar_aging_${B.aging.get(m)![0]!.as_of}.csv`] = csv(["as_of", "tenant_id", "tenant_name", "property", "lease_ids", "current_0_30", "days_31_60", "days_61_90", "days_91_plus", "total"],
      ag.map((r) => ({ as_of: r.as_of, tenant_id: r.tenant_id, tenant_name: tname.get(r.tenant_id), property: r.property, lease_ids: r.lease_ids, current_0_30: money(r.aging.b0), days_31_60: money(r.aging.b31), days_61_90: money(r.aging.b61), days_91_plus: money(r.aging.b91), total: money(r.aging.total) })));
    const failing = seedsOf(model.seeds, "extraction scope failing").filter((x) => x.params.scope === "rent_roll" && s > String(x.params.last_ok)).map((x) => x.property);
    const rr = B.rentRolls.get(m)?.filter((r) => !failing.includes(r.property));
    if (rr) out[`${D}rent_roll/rent_roll_${s}.csv`] = csv(["as_of", "property", "unit", "suite_id", "lease_id", "tenant_id", "tenant_name", "status", "area_sf", "monthly_base_rent", "annual_rent_psf", "monthly_recoveries", "lease_from", "lease_to"],
      rr.map((r) => ({ ...r, tenant_name: r.tenant_id ? tname.get(r.tenant_id) : "", monthly_base_rent: money(r.monthly_base_rent), monthly_recoveries: money(r.monthly_recoveries) })));
  }
  const adj = ["id", "date", "period", "property", "tenant_id", "lease_id", "account", "reason", "amount", "journal_id", "approved_by"];
  out[`${D}credits.csv`] = csv(adj, B.credits.map((r) => ({ ...r, amount: money(r.amount) })));
  out[`${D}write_offs.csv`] = csv(adj, B.writeoffs.map((r) => ({ ...r, amount: money(r.amount) })));
  out[`${D}payables.csv`] = csv(["property", "vendor_id", "vendor", "invoice_no", "invoice_date", "posted_date", "period", "account", "description", "amount", "status", "paid_date", "journal_id"], B.ap.map((r) => ({ ...r, amount: money(r.amount) })));
  out[`${D}vendors.csv`] = csv(["vendor_id", "name", "category", "tax_id"], model.vendors.map((v) => ({ vendor_id: v.id, name: v.name, category: v.category, tax_id: v.tax_id })));
  return out;
}

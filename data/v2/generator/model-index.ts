/** model-index.json: ids, names and relationships only (no answers, no seeded facts). */
import type { Model } from "./model/types.ts";

export function modelIndex(m: Model): unknown {
  return {
    synthetic: true, company: `${m.company} (synthetic)`, as_of: m.today, variant: m.variant.name, seed: m.seed,
    funds: m.funds.map((f) => ({ id: f.id, name: f.name, kind: f.kind, entity_id: f.entity_id })),
    entities: m.entities.map((e) => ({ id: e.id, name: e.name, kind: e.kind })),
    ownership: m.ownership.map((o) => ({ id: o.id, child: o.child_id, parent: o.parent_id, from: o.from, to: o.to })),
    people: m.people.map((p) => ({ id: p.id, name: p.name, role: p.role, firm: p.firm_id })),
    properties: m.properties.map((p) => ({ code: p.code, name: p.name, market: p.market, type: p.type, status: p.status, owner_entity: p.owner_entity_id, fund: p.fund_id, am: p.am_id, pm: p.pm_id, suites: p.suites.map((s) => s.id) })),
    tenants: m.tenants.map((t) => ({ id: t.id, name: t.legal_name })),
    leases: m.leases.map((l) => ({ id: l.id, property: l.property, tenant: l.tenant_id, suites: l.suite_ids, renewal_of: l.renewal_of })),
    lenders: m.lenders.map((l) => ({ id: l.id, name: l.name })),
    loans: m.loans.map((l) => ({ id: l.id, name: l.name, kind: l.kind, lender: l.lender_id, borrower: l.borrower_entity_id, fund: l.fund_id, collateral: l.collateral.map((c) => c.property), guaranties: l.guaranty_ids })),
    projects: m.projects.map((p) => ({ id: p.id, property: p.property, name: p.name, loan: p.loan_id })),
    vendors: m.vendors.map((v) => ({ id: v.id, name: v.name, category: v.category })),
  };
}

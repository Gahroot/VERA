/** Intercompany balances: property LLC payable to HPRP (GL 2400) vs HPRP's receivable per its fee ledger. */
import { csv, lastDay, mIdx, money, ymStr } from "../lib.ts";
import { GL0, MN } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";

export function exportIntercompany(model: Model, B: Books): Record<string, string> {
  const rows: Record<string, unknown>[] = [];
  const recv = new Map<string, number>(); // HPRP side: billed - received, by property|month delta
  for (const f of B.fees) for (const a of f.allocations) {
    recv.set(`${a.property}|${a.month}`, (recv.get(`${a.property}|${a.month}`) ?? 0) + a.amount);
    if (a.paid_month <= MN) recv.set(`${a.property}|${a.paid_month}`, (recv.get(`${a.property}|${a.paid_month}`) ?? 0) - a.amount);
  }
  for (const p of model.properties) {
    const first = Math.max(GL0, mIdx(p.acquisition.date)), last = p.disposition ? mIdx(p.disposition.date) : MN;
    if (last < GL0) continue;
    let pay = 0, rc = 0;
    for (let m = first; m <= last; m++) {
      pay += -B.ledger.activity(p.code, "2400", m);
      rc += recv.get(`${p.code}|${m}`) ?? 0;
      if (p.disposition && m === last) rc = 0;
      if (pay === 0 && rc === 0) continue;
      rows.push({ as_of: lastDay(m), period: ymStr(m), entity_id: p.owner_entity_id, property: p.code, counterparty_entity_id: "E-HPRP", account: "2400", payable_per_property_gl: money(pay), receivable_per_counterparty: money(rc), difference: money(rc - pay) });
    }
  }
  return { "accounting/intercompany/intercompany_balances.csv": csv(["as_of", "period", "entity_id", "property", "counterparty_entity_id", "account", "payable_per_property_gl", "receivable_per_counterparty", "difference"], rows) };
}

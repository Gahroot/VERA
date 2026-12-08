/** Double-entry ledger: balanced journals, running balances, per-month rows. Amounts in cents; debit positive. */
import { mIdx, money, p2, ymStr } from "../lib.ts";
import { acct } from "./coa.ts";

export interface Line {
  account: string; amount: number; // + debit, - credit
  description: string; tenant_id?: string; lease_id?: string; vendor_id?: string; reference?: string;
}
export interface JournalMeta {
  property: string; period: number; posting_date: string; effective_date?: string; source: string; entered_by: string;
  reversal_of?: string; adjustment?: boolean;
}
export interface GLRow {
  journal_id: string; period: string; posting_date: string; effective_date: string; property: string; account: string; account_name: string;
  debit: string; credit: string; description: string; tenant_id: string; lease_id: string; vendor_id: string; reference: string;
  reversal_of: string; adjustment_flag: string; source: string; entered_by: string;
}
export const GL_HEADER: (keyof GLRow)[] = ["journal_id", "period", "posting_date", "effective_date", "property", "account", "account_name", "debit", "credit", "description", "tenant_id", "lease_id", "vendor_id", "reference", "reversal_of", "adjustment_flag", "source", "entered_by"];

export class Ledger {
  rows = new Map<number, GLRow[]>();
  bal = new Map<string, number>(); // prop|acct
  act = new Map<string, number>(); // prop|acct|m
  sub = new Map<string, number>(); // acct|lease  (tenant sub-ledger)
  journals = new Map<string, { lines: Line[]; meta: JournalMeta }>();
  private seq = new Map<string, number>();

  post(meta: JournalMeta, lines: Line[]): string {
    const sum = lines.reduce((s, l) => s + l.amount, 0);
    if (sum !== 0) throw new Error(`unbalanced journal ${meta.property} ${ymStr(meta.period)} ${meta.source}: ${sum}`);
    for (const l of lines) if (!Number.isInteger(l.amount)) throw new Error(`non-integer ${l.amount}`);
    const k = `${meta.property}|${meta.period}`;
    const n = (this.seq.get(k) ?? 0) + 1;
    this.seq.set(k, n);
    const ymk = ymStr(meta.period).replace("-", "");
    const id = `JE-${meta.property}-${ymk}-${String(n).padStart(4, "0")}`;
    const out = this.rows.get(meta.period) ?? [];
    for (const l of lines) {
      if (l.amount === 0) continue;
      out.push({
        journal_id: id, period: ymStr(meta.period), posting_date: meta.posting_date, effective_date: meta.effective_date ?? meta.posting_date, property: meta.property,
        account: l.account, account_name: acct(l.account).name, debit: l.amount > 0 ? money(l.amount) : "", credit: l.amount < 0 ? money(-l.amount) : "",
        description: l.description, tenant_id: l.tenant_id ?? "", lease_id: l.lease_id ?? "", vendor_id: l.vendor_id ?? "", reference: l.reference ?? "",
        reversal_of: meta.reversal_of ?? "", adjustment_flag: meta.adjustment ? "Y" : "N", source: meta.source, entered_by: meta.entered_by,
      });
      const bk = `${meta.property}|${l.account}`;
      this.bal.set(bk, (this.bal.get(bk) ?? 0) + l.amount);
      const ak = `${bk}|${meta.period}`;
      this.act.set(ak, (this.act.get(ak) ?? 0) + l.amount);
      if (l.lease_id && (l.account === "1200" || l.account === "2150")) {
        const sk = `${l.account}|${l.lease_id}`;
        this.sub.set(sk, (this.sub.get(sk) ?? 0) + l.amount);
      }
    }
    this.rows.set(meta.period, out);
    this.journals.set(id, { lines, meta });
    return id;
  }
  balance(prop: string, a: string): number { return this.bal.get(`${prop}|${a}`) ?? 0; }
  activity(prop: string, a: string, m: number): number { return this.act.get(`${prop}|${a}|${m}`) ?? 0; }
}

export const isoDay = (m: number, d: number): string => `${ymStr(m)}-${p2(d)}`;
export const monthOfIso = mIdx;

/** Tenant receivables sub-ledger per lease: open invoices (FIFO), prepaid credits, aging. Amounts in cents. */
import { daysBetween } from "../lib.ts";

export interface OpenItem { invoice_id: string; date: string; remaining: number }
export interface Aging { b0: number; b31: number; b61: number; b91: number; total: number }

export class LeaseAR {
  open: OpenItem[] = [];
  prepaid = 0; // unapplied credit (positive = tenant credit)

  owed(): number { return this.open.reduce((s, o) => s + o.remaining, 0); }
  /** New invoice; returns the amount satisfied from prepaid credit. */
  bill(invoice_id: string, date: string, amount: number): number {
    const fromPrepaid = Math.min(this.prepaid, Math.max(0, amount));
    this.prepaid -= fromPrepaid;
    if (amount - fromPrepaid !== 0) this.open.push({ invoice_id, date, remaining: amount - fromPrepaid });
    return fromPrepaid;
  }
  /** Apply cash or credit FIFO; returns { applied, unapplied }. */
  apply(amount: number): { applied: number; unapplied: number; invoices: string[] } {
    let left = amount;
    const invoices: string[] = [];
    for (const o of this.open) {
      if (left <= 0) break;
      if (o.remaining <= 0) continue;
      const a = Math.min(o.remaining, left);
      o.remaining -= a;
      left -= a;
      invoices.push(o.invoice_id);
    }
    this.open = this.open.filter((o) => o.remaining !== 0);
    this.prepaid += left;
    return { applied: amount - left, unapplied: left, invoices };
  }
  /** Reverse a receipt (NSF): re-open as a charge-back item, first consuming any prepaid it created. */
  reverse(invoice_id: string, date: string, amount: number): void {
    const fromPrepaid = Math.min(this.prepaid, amount);
    this.prepaid -= fromPrepaid;
    if (amount - fromPrepaid > 0) this.open.unshift({ invoice_id, date, remaining: amount - fromPrepaid });
  }
  aging(asOf: string): Aging {
    const a: Aging = { b0: -this.prepaid, b31: 0, b61: 0, b91: 0, total: 0 };
    for (const o of this.open) {
      const d = daysBetween(o.date, asOf);
      if (d <= 30) a.b0 += o.remaining;
      else if (d <= 60) a.b31 += o.remaining;
      else if (d <= 90) a.b61 += o.remaining;
      else a.b91 += o.remaining;
    }
    a.total = a.b0 + a.b31 + a.b61 + a.b91;
    return a;
  }
}

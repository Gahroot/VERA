/**
 * Property financials from the accounting income statement: NOI per the
 * chart of accounts (in_noi = Y), trailing windows, and which months exist.
 * A missing month is reported, never treated as zero.
 */
import type { CsvRow } from "./csv.js";
import { type Dataset, rowsOf } from "./dataset.js";
import { D, ZERO } from "./money.js";
import type { Decimal } from "@vera/metric-engine";

export interface MonthLine {
  row: CsvRow;
  property: string;
  month: string;
  account: string;
  accountName: string;
  category: string;
  amount: Decimal;
}

export function incomeLines(ds: Dataset): MonthLine[] {
  return rowsOf(ds, "income_statement_monthly").map((r) => ({
    row: r,
    property: String(r.property),
    month: String(r.month),
    account: String(r.account),
    accountName: String(r.account_name),
    category: String(r.category),
    amount: D(String(r.amount)),
  }));
}

export function noiAccounts(ds: Dataset): Map<string, { name: string; category: string }> {
  return new Map(rowsOf(ds, "chart_of_accounts").filter((a) => a.in_noi === "Y").map((a) => [String(a.account), { name: String(a.account_name), category: String(a.category) }]));
}

export function monthsBack(endMonth: string, n: number): string[] {
  const [y, m] = endMonth.split("-").map(Number);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y!, m! - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

export interface NoiWindow {
  property: string;
  months: string[];
  missingMonths: string[];
  revenue: Decimal;
  opex: Decimal;
  noi: Decimal;
  interest: Decimal;
  /** Revenue by tenant is not in the income statement; callers adjust from the tenant ledger. */
  lines: MonthLine[];
}

/** NOI over the months ending at endMonth (inclusive); interest is reported beside it, not in NOI. */
export function noiWindow(ds: Dataset, property: string, endMonth: string, n = 12): NoiWindow {
  const months = monthsBack(endMonth, n);
  const accts = noiAccounts(ds);
  const lines = incomeLines(ds).filter((l) => l.property === property && months.includes(l.month));
  const present = new Set(lines.map((l) => l.month));
  let revenue = ZERO;
  let opex = ZERO;
  let interest = ZERO;
  for (const l of lines) {
    if (l.category === "Interest Expense") interest = interest.add(l.amount);
    if (!accts.has(l.account)) continue;
    if (l.category === "Revenue") revenue = revenue.add(l.amount);
    else opex = opex.add(l.amount);
  }
  return { property, months, missingMonths: months.filter((m) => !present.has(m)), revenue, opex, noi: revenue.subtract(opex), interest, lines };
}

/** The latest month the income statement has for a property. */
export function latestMonth(ds: Dataset, property: string): string | null {
  let best: string | null = null;
  for (const r of rowsOf(ds, "income_statement_monthly")) if (r.property === property && (!best || String(r.month) > best)) best = String(r.month);
  return best;
}

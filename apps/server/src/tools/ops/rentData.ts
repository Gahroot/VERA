/**
 * Monthly rent-roll and general-ledger base-rent views, keyed by lease id.
 * Joins use the lease id written on each GL line, never tenant names.
 */
import type { Decimal } from "@vera/metric-engine";
import type { CsvRow } from "../../engine/csv.js";
import { type Dataset, type Table, rowsOf } from "../../engine/dataset.js";
import { D, ZERO } from "../../engine/money.js";

export const baseRentAccounts = (ds: Dataset): Set<string> =>
  new Set(rowsOf(ds, "chart_of_accounts").filter((a) => /base rent/i.test(String(a.account_name))).map((a) => String(a.account)));

const leaseIdsCache = new WeakMap<Dataset, Set<string>>();
export function leaseIds(ds: Dataset): Set<string> {
  let s = leaseIdsCache.get(ds);
  if (!s) {
    s = new Set([...rowsOf(ds, "leases").map((l) => String(l.lease_id)), ...[...ds.tables.values()].filter((t) => t.recordType === "rent_roll").flatMap((t) => t.rows.map((r) => String(r.lease_id ?? "")))].filter(Boolean));
    leaseIdsCache.set(ds, s);
  }
  return s;
}

/** The lease id a GL line names in its description or reference, if any. */
export function leaseOnLine(ds: Dataset, row: CsvRow): string | undefined {
  const ids = leaseIds(ds);
  for (const field of [row.description, row.reference, row.lease_id]) {
    for (const m of String(field ?? "").matchAll(/\bL-[A-Za-z0-9-]+/g)) {
      let tok = m[0];
      while (tok.includes("-")) {
        if (ids.has(tok)) return tok;
        tok = tok.slice(0, tok.lastIndexOf("-"));
      }
    }
  }
  return undefined;
}

export interface RentRollMonth {
  month: string;
  table: Table | undefined;
  /** Properties that have rows on this roll. */
  properties: Set<string>;
  byLease: Map<string, { row: CsvRow; rent: Decimal | null; property: string }>;
}

const rrCache = new WeakMap<Dataset, Map<string, RentRollMonth>>();
export function rentRoll(ds: Dataset, month: string): RentRollMonth {
  let c = rrCache.get(ds);
  if (!c) rrCache.set(ds, (c = new Map()));
  const hit = c.get(month);
  if (hit) return hit;
  const table = ds.tables.get(`rent_roll_${month}`);
  const byLease = new Map<string, { row: CsvRow; rent: Decimal | null; property: string }>();
  const properties = new Set<string>();
  for (const r of table?.rows ?? []) {
    properties.add(String(r.property));
    const id = String(r.lease_id ?? "");
    if (!id) continue;
    const v = String(r.monthly_base_rent ?? "").trim();
    byLease.set(id, { row: r, rent: v ? D(v) : null, property: String(r.property) });
  }
  const out = { month, table, properties, byLease };
  c.set(month, out);
  return out;
}

export interface GlRentMonth {
  month: string;
  table: Table | undefined;
  /** Properties with any GL activity this month (i.e. the month is closed for them). */
  properties: Set<string>;
  byLease: Map<string, { amount: Decimal; rows: CsvRow[]; property: string }>;
  unattributed: { row: CsvRow; amount: Decimal; property: string }[];
}

const glCache = new WeakMap<Dataset, Map<string, GlRentMonth>>();
export function glBaseRent(ds: Dataset, month: string): GlRentMonth {
  let c = glCache.get(ds);
  if (!c) glCache.set(ds, (c = new Map()));
  const hit = c.get(month);
  if (hit) return hit;
  const table = ds.tables.get(`gl_detail_${month}`);
  const accts = baseRentAccounts(ds);
  const properties = new Set<string>();
  const byLease = new Map<string, { amount: Decimal; rows: CsvRow[]; property: string }>();
  const unattributed: GlRentMonth["unattributed"] = [];
  for (const r of table?.rows ?? []) {
    properties.add(String(r.property));
    if (!accts.has(String(r.account))) continue;
    const amount = D(String(r.credit ?? "")).subtract(D(String(r.debit ?? "")));
    const lease = leaseOnLine(ds, r);
    if (!lease) {
      unattributed.push({ row: r, amount, property: String(r.property) });
      continue;
    }
    const cur = byLease.get(lease) ?? { amount: ZERO, rows: [], property: String(r.property) };
    cur.amount = cur.amount.add(amount);
    cur.rows.push(r);
    byLease.set(lease, cur);
  }
  const out = { month, table, properties, byLease, unattributed };
  c.set(month, out);
  return out;
}

/** Months that have a rent roll, oldest first. */
export const rentRollMonths = (ds: Dataset): string[] => [...ds.tables.values()].filter((t) => t.recordType === "rent_roll" && t.name !== "rent_roll").map((t) => t.name.slice("rent_roll_".length)).sort();
export const glMonths = (ds: Dataset): string[] => [...ds.tables.values()].filter((t) => t.recordType === "gl_detail" && t.name !== "gl_detail").map((t) => t.name.slice("gl_detail_".length)).sort();

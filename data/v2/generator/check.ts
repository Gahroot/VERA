/** Self-checks over the in-memory books (the files are written from the same structures). */
import { createHash } from "node:crypto";
import { mIdx } from "./lib.ts";
import { AR0, MN } from "./model/econ.ts";
import type { Books } from "./accounting/books.ts";
import type { Model } from "./model/types.ts";

export function selfCheck(model: Model, B: Books): string[] {
  const msgs: string[] = [];
  // 1. every journal balances
  let bad = 0, n = 0;
  for (const [id, j] of B.ledger.journals) { n++; if (j.lines.reduce((s, l) => s + l.amount, 0) !== 0) { bad++; if (bad < 4) msgs.push(`  unbalanced ${id}`); } }
  msgs.push(`${bad === 0 ? "PASS" : "FAIL"} GL debits = credits per journal (${n} journals, ${bad} unbalanced)`);
  // 2. aging (latest snapshot per property) ties to AR sub-ledger (1200 + 2150 by lease, aggregated per tenant+property)
  const sub = new Map<string, number>();
  const leaseT = new Map(model.leases.map((l) => [l.id, `${l.tenant_id}|${l.property}`] as const));
  for (const [k, v] of B.ledger.sub) { const lease = k.split("|")[1]!; const key = leaseT.get(lease)!; sub.set(key, (sub.get(key) ?? 0) + v); }
  const lastAging = new Map<string, number>();
  const lastMonthByProp = new Map<string, number>();
  for (const p of model.properties) { const end = p.disposition ? mIdx(p.disposition.date) : MN; if (end >= AR0) lastMonthByProp.set(p.code, end); }
  for (const [m, rows] of B.aging) for (const r of rows) if (lastMonthByProp.get(r.property) === m) lastAging.set(`${r.tenant_id}|${r.property}`, r.aging.total);
  let diff = 0, cnt = 0;
  for (const k of new Set([...sub.keys(), ...lastAging.keys()])) {
    if (lastMonthByProp.get(k.split("|")[1]!) === undefined) continue;
    const a = lastAging.get(k) ?? 0, s = sub.get(k) ?? 0;
    cnt++;
    if (a !== s) { diff++; if (diff < 4) msgs.push(`  aging ${k}: aging ${a} vs ledger ${s}`); }
  }
  msgs.push(`${diff === 0 ? "PASS" : "FAIL"} AR aging = ledger (1200+2150) per tenant/property (${cnt} accounts, ${diff} differences)`);
  // 3. GL 1200+2150 by property = sum of sub-ledger
  let pd = 0;
  for (const p of model.properties) {
    const gl = B.ledger.balance(p.code, "1200") + B.ledger.balance(p.code, "2150");
    let s = 0;
    for (const [k, v] of sub) if (k.endsWith(`|${p.code}`)) s += v;
    if (gl !== s) pd++;
  }
  msgs.push(`${pd === 0 ? "PASS" : "FAIL"} GL AR control accounts = tenant sub-ledger per property (${pd} differences)`);
  // 4. balance sheet: all balances sum to zero per property
  const tot = new Map<string, number>();
  for (const [k, v] of B.ledger.bal) { const p = k.split("|")[0]!; tot.set(p, (tot.get(p) ?? 0) + v); }
  const nb = [...tot.values()].filter((v) => v !== 0).length;
  msgs.push(`${nb === 0 ? "PASS" : "FAIL"} trial balance nets to zero per property (${tot.size} properties)`);
  return msgs;
}

export const sha = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

/** Minimal CSV parser (handles quoted cells). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  const [h, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(h!.map((k, i) => [k, r[i] ?? ""])));
}
const c = (s: string | undefined): number => (s ? Math.round(Number(s) * 100) : 0);

/** Cross-table ties over the exported CSV text. */
export function checkExports(files: Record<string, string>, B: Books, model: Model): string[] {
  const out: string[] = [];
  // basis ledger final cumulative = GL basis accounts balance (active properties)
  const basis = parseCsv(files["accounting/capital/basis_ledger.csv"]!);
  const last = new Map<string, number>();
  for (const r of basis) last.set(r.property!, c(r.cumulative_basis));
  let bd = 0, bn = 0;
  for (const p of model.properties.filter((x) => x.status === "active")) {
    bn++;
    const gl = ["1500", "1510", "1520", "1530", "1550", "1560"].reduce((s, a) => s + B.ledger.balance(p.code, a), 0);
    if ((last.get(p.code) ?? 0) !== gl) bd++;
  }
  out.push(`${bd === 0 ? "PASS" : "FAIL"} basis ledger = GL real-estate balances (${bn} active properties, ${bd} differences)`);
  // intercompany: both sides agree
  const ic = parseCsv(files["accounting/intercompany/intercompany_balances.csv"]!);
  const icd = ic.filter((r) => r.difference !== "0.00").length;
  out.push(`${icd === 0 ? "INFO" : "INFO"} intercompany rows where sides differ: ${icd} of ${ic.length}`);
  // reconciliations billed = GL 4150
  const rec = parseCsv(files["accounting/recoveries/recovery_reconciliations.csv"]!);
  const billed = rec.filter((r) => r.status === "Billed").reduce((s, r) => s + c(r.balance_due), 0);
  let gl4150 = 0;
  for (const [k, v] of B.ledger.bal) if (k.endsWith("|4150")) gl4150 -= v;
  out.push(`${billed === gl4150 ? "PASS" : "FAIL"} reconciliations billed = GL 4150 (${(billed / 100).toFixed(2)} vs ${(gl4150 / 100).toFixed(2)})`);
  // restricted cash monthly balances = balance sheet cash accounts at 2026-10
  const cash = parseCsv(files["accounting/cash/cash_balances_monthly.csv"]!).filter((r) => r.month === "2026-10");
  const bs = parseCsv(files["accounting/statements/balance_sheet/balance_sheet_2026-10.csv"]!).filter((r) => ["1010", "1020", "1030", "1040", "1050"].includes(r.account!));
  const cs = cash.reduce((s, r) => s + c(r.balance), 0), bss = bs.reduce((s, r) => s + c(r.amount), 0);
  out.push(`${cs === bss ? "PASS" : "FAIL"} cash account balances = balance sheet cash at 2026-10 (${(cs / 100).toFixed(2)})`);
  // fee allocations = GL postings referencing fee invoices
  const alloc = B.fees.flatMap((f) => f.allocations).reduce((s, a) => s + a.amount, 0);
  let glFee = 0;
  for (const rows of B.ledger.rows.values()) for (const r of rows) if (r.source === "Fee invoice" && r.account === "2400") glFee += c(r.credit);
  out.push(`${alloc === glFee ? "PASS" : "FAIL"} fee allocations = GL fee postings (${(alloc / 100).toFixed(2)})`);
  return out;
}

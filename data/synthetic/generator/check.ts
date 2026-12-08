/** Quick self-check computed from the written files (not ground truth). */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function readCsv(p: string): Record<string, string>[] {
  const lines = readFileSync(p, "utf8").trimEnd().split("\n");
  const parse = (l: string): string[] => {
    const out: string[] = []; let cur = "", q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i]!;
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur); return out;
  };
  const h = parse(lines[0]!);
  return lines.slice(1).map((l) => { const c = parse(l); return Object.fromEntries(h.map((k, i) => [k, c[i] ?? ""])); });
}
const n = (s: string | undefined): number => Math.round(Number(s || 0) * 100);
const $ = (c: number): string => (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const T12 = ["2025-12", ...Array.from({ length: 11 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`)];

/** GL interest per loan/month vs opening balance x annual rate / 12 (30/360), rebuilt from CSVs + loan terms. */
function interestCheck(root: string): string {
  const np = readCsv(join(root, "accounting", "notes_payable_2026.csv"));
  const lm = existsSync(join(root, "tracker", "loan_master.json")) ? JSON.parse(readFileSync(join(root, "tracker", "loan_master.json"), "utf8")) : null;
  if (!lm) return "interest check: no loan master";
  const cv = (it: any, id: string): string => it.column_values.find((c: any) => c.id === id)?.text ?? "";
  let checked = 0, maxDiff = 0;
  const fails: string[] = [];
  for (const it of lm.items) {
    const id = it.name as string;
    const fixed = cv(it, "fixed_rate"), spread = cv(it, "spread");
    const orig = n(cv(it, "original_balance"));
    for (let mo = 1; mo <= 11; mo++) {
      const m = `2026-${String(mo).padStart(2, "0")}`;
      const rate = fixed ? Number(fixed.replace("%", "")) / 100 : 0.0405 + Number(spread.replace("%", "")) / 100;
      const prev = mo === 1 ? null : np.filter((r) => r.loan_ref === id && r.month === `2026-${String(mo - 1).padStart(2, "0")}`).reduce((s, r) => s + n(r.balance), 0);
      const amort = cv(it, "amortization") !== "Interest only";
      if (amort && prev === null) continue;
      const open = amort ? prev! : orig;
      // dallas-refi: spread on the tracker applies from 2026-09 only
      const sp = id === "LN-01" && spread === "3.75%" && mo < 9 ? 0.0405 + 0.0275 : rate;
      const expect = Math.round((open * sp) / 12);
      const gl = readCsv(join(root, "accounting", `gl_detail_${m}.csv`)).filter((r) => r.account === "7000" && r.reference === `${id}-${m}`).reduce((s, r) => s + n(r.debit) - n(r.credit), 0);
      const d = Math.abs(gl - expect);
      maxDiff = Math.max(maxDiff, d);
      if (d > 1) fails.push(`${id} ${m} gl ${gl} vs ${expect}`);
      checked++;
    }
  }
  return `interest = balance x rate / 12 (30/360): ${checked} loan-months, max diff ${maxDiff} cents${fails.length ? ` FAIL ${fails.slice(0, 3).join("; ")}` : ""}`;
}

export function selfCheck(root: string, name: string): void {
  const A = (f: string): string => join(root, "accounting", f);
  const is = readCsv(A("income_statement_monthly.csv")).filter((r) => T12.includes(r.month!));
  const noi = (props: string[]): number => is.filter((r) => props.includes(r.property!)).reduce((s, r) => s + (r.category === "Revenue" ? n(r.amount) : r.category === "Operating Expense" ? -n(r.amount) : 0), 0);
  const int = (props: string[]): number => is.filter((r) => props.includes(r.property!) && r.account === "7000").reduce((s, r) => s + n(r.amount), 0);
  const tenantRev = (props: string[], ts: string[]): number => {
    let s = 0;
    for (const m of T12) for (const r of readCsv(A(`gl_detail_${m}.csv`))) if (props.includes(r.property!) && ts.includes(r.vendor_tenant!) && (r.account === "4000" || r.account === "4100")) s += n(r.credit) - n(r.debit);
    return s;
  };
  const dal = ["DAL-TCO"], pool = ["PHX-SGL", "ATL-CRD", "CLT-ICX"];
  const out: string[] = [];
  const dN = noi(dal), dI = int(dal), dC = tenantRev(dal, ["T-1001"]);
  out.push(`DAL-TCO DSCR ${(dN / dI).toFixed(3)}x (NOI ${$(dN)} / int ${$(dI)}); ex-Corvane ${((dN - dC) / dI).toFixed(3)}x  [target 1.29-1.33, <1.0]`);
  const rr = readCsv(A("rent_roll_2026-11.csv"));
  const dalRR = rr.filter((r) => r.property === "DAL-TCO");
  const tot = dalRR.reduce((s, r) => s + n(r.monthly_base_rent), 0), cv = dalRR.filter((r) => r.tenant_id === "T-1001").reduce((s, r) => s + n(r.monthly_base_rent), 0);
  out.push(`Corvane share of DAL-TCO in-place base rent ${((100 * cv) / tot).toFixed(2)}%  [32-35]`);
  const pN = noi(pool), pI = int(pool), pC = tenantRev(pool, ["T-2001", "T-3001"]);
  out.push(`LN-03 pool DSCR ${(pN / pI).toFixed(3)}x; ex-T-2001/T-3001 ${((pN - pC) / pI).toFixed(3)}x  [1.42-1.50, <1.30]`);
  const occ = (f: string): string => { const rows = readCsv(A(f)).filter((r) => r.property === "DEN-LPT"); const all = rows.reduce((s, r) => s + Number(r.area_sf), 0); const occ = rows.filter((r) => r.status === "Occupied").reduce((s, r) => s + Number(r.area_sf), 0); return `${((100 * occ) / all).toFixed(1)}% (RSF ${all})`; };
  out.push(`DEN-LPT occupancy Nov-2025 ${occ("rent_roll_2025-11.csv")} -> Nov-2026 ${occ("rent_roll_2026-11.csv")}  [~91 -> ~57]`);
  const ag = readCsv(A("ar_aging_2026-11-30.csv"));
  for (const t of ["T-1001", "T-2001", "T-1201", "T-1401", "T-1601", "T-1301"]) {
    const r = ag.find((x) => x.tenant_id === t);
    out.push(`AR ${t}: ${r ? `0-30 ${r.current_0_30} | 31-60 ${r.days_31_60} | 61-90 ${r.days_61_90} | 91+ ${r.days_91_plus} | total ${r.total}` : "none"}`);
  }
  const led = readCsv(A("tenant_ledger.csv"));
  const lb = new Map<string, number>();
  for (const r of led) lb.set(r.tenant_id!, (lb.get(r.tenant_id!) ?? 0) + n(r.amount));
  const bad = [...lb.entries()].filter(([t, b]) => b !== n(ag.find((x) => x.tenant_id === t)?.total));
  out.push(`ledger vs aging: ${bad.length === 0 ? "reconciles" : `MISMATCH ${bad.map((x) => x[0]).join(" ")}`}`);
  const badSum = ag.filter((r) => n(r.current_0_30) + n(r.days_31_60) + n(r.days_61_90) + n(r.days_91_plus) !== n(r.total)).map((r) => r.tenant_id);
  const t1001 = ag.find((x) => x.tenant_id === "T-1001");
  out.push(`aging buckets sum = total: ${badSum.length ? `MISMATCH ${badSum.join(" ")}` : "all tenants"}; T-1001 aging ${t1001?.total ?? "0.00"} vs ledger ${((lb.get("T-1001") ?? 0) / 100).toFixed(2)}`);
  out.push(interestCheck(root));
  const gl11 = readCsv(A("gl_detail_2026-11.csv"));
  const glRent = gl11.filter((r) => r.property === "DAL-TCO" && r.account === "4000").reduce((s, r) => s + n(r.credit) - n(r.debit), 0);
  out.push(`DAL-TCO Nov-2026 rent roll base ${$(tot)} vs GL base rent ${$(glRent)}: diff ${$(tot - glRent)}  [112,291.67]`);
  const nshRR = rr.find((r) => r.tenant_id === "T-1501")!, nshGL = gl11.find((r) => r.vendor_tenant === "T-1501" && r.account === "4000")!;
  out.push(`T-1501 Nov rent roll ${nshRR.monthly_base_rent} vs GL ${nshGL.credit}  [diff 562.50]`);
  const rm = (y: string): number => readCsv(A("income_statement_monthly.csv")).filter((r) => r.property === "TPA-WSC" && r.account === "5300" && r.month!.startsWith(y) && r.month! <= `${y}-11`).reduce((s, r) => s + n(r.amount), 0);
  out.push(`TPA-WSC CAM R&M Jan-Nov 2025 ${$(rm("2025"))} vs 2026 ${$(rm("2026"))}`);
  const pi = readCsv(A("gl_detail_2026-09.csv")).filter((r) => r.reference === "PI-55120" && r.account === "5100");
  out.push(`HOU-WCO PI-55120 expense postings in 2026-09: ${pi.length} x ${pi[0]?.debit}`);
  const bs = readCsv(A("balance_sheet_2026-11.csv")).filter((r) => r.loan_ref === "LN-01" && n(r.amount) !== 0);
  out.push(`LN-01 balance sheet: ${bs.map((r) => `${r.classification} ${r.amount}`).join("; ")}`);
  if (existsSync(join(root, "tracker", "loan_master.json"))) {
    const lm = JSON.parse(readFileSync(join(root, "tracker", "loan_master.json"), "utf8"));
    const it = lm.items.find((i: any) => i.name === "LN-01");
    const cv2 = (id: string): string => it.column_values.find((c: any) => c.id === id)?.text;
    out.push(`Tracker LN-01 maturity ${cv2("maturity")} / extension ${cv2("extension_status")} / spread ${cv2("spread")}`);
  }
  console.log(out.map((l) => `  [${name}] ${l}`).join("\n"));
}

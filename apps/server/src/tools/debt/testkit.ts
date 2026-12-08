/** Test helpers: independent arithmetic on raw rows (integer cents, no shared money code). */
import type { InvestigationResult } from "@vera/investigation";
import type { Dataset } from "../../engine/dataset.js";
import type { ToolContext } from "../registry.js";

export const cents = (s: unknown): bigint => {
  const t = String(s ?? "").trim();
  if (!t) return 0n;
  const neg = t.startsWith("-");
  const [i, f = ""] = t.replace("-", "").split(".");
  const v = BigInt(i!) * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -v : v;
};
/** a/b rounded half-up to `dp` decimals, as a string. */
export const div = (a: bigint, b: bigint, dp = 2): string => {
  const scale = 10n ** BigInt(dp);
  const q = (a * scale * 10n) / b;
  const r = (q + (q >= 0n ? 5n : -5n)) / 10n;
  const s = (r < 0n ? -r : r).toString().padStart(dp + 1, "0");
  return `${r < 0n ? "-" : ""}${s.slice(0, -dp)}.${s.slice(-dp)}`;
};
export const money = (c: bigint) => `${c < 0n ? "-" : ""}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, "0")}`;

export function months12(end: string): string[] {
  const [y, m] = end.split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y!, m! - 12 + i, 1)).toISOString().slice(0, 7));
}

/** T12 NOI and interest for properties, straight from income statement rows. */
export function t12(ds: Dataset, props: string[], end: string) {
  const inNoi = new Set(ds.tables.get("chart_of_accounts")!.rows.filter((r) => r.in_noi === "Y").map((r) => String(r.account)));
  const ms = new Set(months12(end));
  let noi = 0n;
  let interest = 0n;
  for (const r of ds.tables.get("income_statement_monthly")!.rows) {
    if (!props.includes(String(r.property)) || !ms.has(String(r.month))) continue;
    if (r.category === "Interest Expense") interest += cents(r.amount);
    else if (inNoi.has(String(r.account))) noi += r.category === "Revenue" ? cents(r.amount) : -cents(r.amount);
  }
  return { noi, interest };
}

/** T12 GL revenue billed to tenants at properties. */
export function tenantT12(ds: Dataset, tenants: string[], props: string[], end: string): bigint {
  const rev = new Set(ds.tables.get("chart_of_accounts")!.rows.filter((r) => r.in_noi === "Y" && r.category === "Revenue").map((r) => String(r.account)));
  const ms = new Set(months12(end));
  let t = 0n;
  for (const tb of ds.tables.values()) {
    if (!tb.name.startsWith("gl_detail_")) continue;
    for (const r of tb.rows) if (tenants.includes(String(r.vendor_tenant)) && props.includes(String(r.property)) && ms.has(String(r.period)) && rev.has(String(r.account))) t += cents(r.credit) - cents(r.debit);
  }
  return t;
}

export function ctx(): ToolContext & { steps: string[] } {
  const steps: string[] = [];
  return { investigationId: "test", steps, emitStep: (l) => void steps.push(l) };
}

/** Contract checks every result must pass. */
export function assertResultShape(r: InvestigationResult, expect: (v: unknown) => { toBe: (x: unknown) => void; toBeGreaterThanOrEqual: (x: number) => void }) {
  const claimIds = new Set(r.claims.map((c) => c.id));
  const evIds = new Set(r.evidence.map((e) => e.id));
  const calcIds = new Set(r.calcs.map((c) => c.id));
  for (const c of r.claims) {
    for (const e of c.evidenceIds) expect(evIds.has(e)).toBe(true);
    if (c.kind === "computed" || c.kind === "estimate") if (c.calcId) expect(calcIds.has(c.calcId)).toBe(true);
    if (c.value !== undefined && c.kind !== "assumption" && c.unit !== "count") expect(c.evidenceIds.length).toBeGreaterThanOrEqual(1);
  }
  for (const c of r.calcs) expect(c.inputs.length).toBeGreaterThanOrEqual(1);
  expect(new Set(r.visuals.map((v) => v.type)).size).toBeGreaterThanOrEqual(3);
  for (const v of r.visuals) {
    const ids: string[] = [];
    if (v.type === "kpis") ids.push(...v.tiles.flatMap((t) => (t.claimId ? [t.claimId] : [])));
    if (v.type === "bars") ids.push(...v.bars.flatMap((t) => (t.claimId ? [t.claimId] : [])));
    for (const id of ids) expect(claimIds.has(id)).toBe(true);
  }
  expect(r.spoken.length).toBeGreaterThanOrEqual(10);
  expect(r.followUps.length).toBeGreaterThanOrEqual(1);
}

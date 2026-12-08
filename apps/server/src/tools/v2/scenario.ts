/**
 * DSCR stress for the v2 debt tools, from the precomputed covenant test (store/precompute.ts):
 * each loan's contract NOI and annual debt service at the test date, plus the collateral's T12 NOI
 * revenue at the same month (noi metric, one portfolio read per store). A cell is exact decimal
 * arithmetic: DSCR = (NOI − occ% × T12 revenue) ÷ (debt service + bps × balance). With no stress the
 * store's own DSCR is returned unchanged.
 */
import { D } from "../../engine/money.js";
import type { Store } from "../../store/index.js";
import { type MetricResult, runMetric } from "../../store/metrics.js";
import type { V2Builder } from "./common.js";
import { covenantTests } from "./loans.js";

export interface LoanStress {
  loan: string;
  noi: string;
  debtService: string;
  threshold: string | null;
  dscr: string;
  /** Collateral T12 NOI revenue at the test month (the base an occupancy drop removes). */
  revenue: string;
  period: string;
  evs: string[];
}

const revCache = new WeakMap<Store, Map<string, MetricResult>>();
function t12Revenue(b: V2Builder, month: string): MetricResult {
  let m = revCache.get(b.store);
  if (!m) revCache.set(b.store, (m = new Map()));
  const key = `${b.asOf}|${month}`;
  let r = m.get(key);
  if (!r) m.set(key, (r = runMetric(b.store, b.access, { metric: "noi", window: "t12", end_month: month })));
  return r;
}

export function loanStress(b: V2Builder, loan: string): LoanStress | null {
  const cov = covenantTests(b);
  const row = cov.rows.find((x) => x.values.loan_id === loan && x.values.covenant === "dscr");
  const v = row?.values;
  if (!v?.value || !v.noi || !v.debt_service || D(v.debt_service).isZero()) return null;
  const month = cov.period.replace(/^test date /, "");
  const rev = t12Revenue(b, month);
  b.evidence(rev.evidence);
  const props = String(v.collateral ?? "").split(",").filter(Boolean);
  const revRows = props.map((p) => rev.rows.find((x) => x.key === p));
  if (!props.length || revRows.some((x) => !x?.values.revenue)) return null;
  const revenue = revRows.reduce((t, x) => t.add(D(x!.values.revenue!)), D("0")).toFixed(2);
  return { loan, noi: v.noi, debtService: v.debt_service, threshold: v.threshold ?? null, dscr: v.value, revenue, period: `${cov.period}; revenue T12 ending ${month}`, evs: [...row!.evidenceIds, ...revRows.flatMap((x) => x!.evidenceIds.slice(0, 2))] };
}

/** DSCR under an occupancy drop (% of revenue) and a rate rise (bps on the balance, only when rate-exposed). */
export function stressedDscr(s: LoanStress, occ: number, bps: number, rateExposed: boolean, balance: string | null): { noi: string; ds: string; dscr: string } {
  const applyRate = rateExposed && bps > 0 && balance !== null;
  const noi = D(s.noi).subtract(D(s.revenue).multiply(String(occ)).divide("100", { scale: 2, rounding: "half-up" }));
  const ds = D(s.debtService).add(applyRate ? D(balance!).multiply(String(bps)).divide("10000", { scale: 2, rounding: "half-up" }) : D("0"));
  if (occ === 0 && !applyRate) return { noi: s.noi, ds: s.debtService, dscr: s.dscr };
  return { noi: noi.toFixed(2), ds: ds.toFixed(2), dscr: ds.isZero() ? "0" : noi.divide(ds, { scale: 12 }).toFixed(2, "half-up") };
}

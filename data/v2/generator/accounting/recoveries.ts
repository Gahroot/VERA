/** Recovery pools, lease recovery terms and annual reconciliations. */
import { csv, money } from "../lib.ts";
import { poolAnnual } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";
import { acct } from "./coa.ts";

export function exportRecoveries(model: Model, B: Books): Record<string, string> {
  const P = new Map(model.properties.map((p) => [p.code, p] as const));
  const terms = model.leases.filter((l) => l.recovery.method !== "none").map((l) => {
    const p = P.get(l.property)!;
    const r = l.recovery;
    return {
      lease_id: l.id, property: l.property, tenant_id: l.tenant_id, method: r.method, pools: r.pools.join(" "), pro_rata_share: r.pro_rata_share.toFixed(6), share_denominator_rsf: r.share_denominator_rsf, lease_rsf: l.rsf,
      base_year: r.base_year ?? "", base_year_cam: r.base_year ? money(poolAnnual(p, "CAM", Math.max(r.base_year, 2015))) : "", base_year_tax: r.base_year ? money(poolAnnual(p, "TAX", Math.max(r.base_year, 2015))) : "", base_year_ins: r.base_year ? money(poolAnnual(p, "INS", Math.max(r.base_year, 2015))) : "",
      cam_cap_type: r.cam_cap?.kind ?? "", cam_cap_pct: r.cam_cap?.pct ?? "", cam_cap_base_year: r.cam_cap?.base_year ?? "", cam_cap_base_amount: r.cam_cap ? money(poolAnnual(p, "CAM", r.cam_cap.base_year)) : "",
      exclusions: r.exclusions.join("; "), gross_up_pct: r.gross_up_pct ?? "", admin_fee_pct: r.admin_fee_pct,
      estimate_2024_monthly: money(r.estimates.find((e) => e.year === 2024)?.monthly_c ?? 0), estimate_2025_monthly: money(r.estimates.find((e) => e.year === 2025)?.monthly_c ?? 0), estimate_2026_monthly: money(r.estimates.find((e) => e.year === 2026)?.monthly_c ?? 0),
    };
  });
  const pools = B.pools.map((x) => ({ ...x, account_name: acct(x.account).name, actual_amount: money(x.actual_amount), excluded_amount: money(x.excluded_amount), eligible_amount: money(x.eligible_amount), gross_up_amount: money(x.gross_up_amount), occupancy_avg: x.occupancy_avg ? x.occupancy_avg.toFixed(4) : "" }));
  const rec = B.recons.map((x) => ({ ...x, pro_rata_share: x.pro_rata_share.toFixed(6), pool_eligible: money(x.pool_eligible), gross_up_amount: money(x.gross_up_amount), base_year_amount: money(x.base_year_amount), cap_amount: x.cap_amount === null ? "" : money(x.cap_amount), admin_fee: money(x.admin_fee), tenant_share_due: money(x.tenant_share_due), estimates_billed: money(x.estimates_billed), balance_due: money(x.balance_due) }));
  return {
    "accounting/recoveries/lease_recovery_terms.csv": csv(Object.keys(terms[0]!), terms),
    "accounting/recoveries/recovery_pools.csv": csv(["property", "year", "scope", "pool", "account", "account_name", "actual_amount", "excluded_amount", "eligible_amount", "occupancy_avg", "gross_up_amount"], pools),
    "accounting/recoveries/recovery_reconciliations.csv": csv(["property", "year", "lease_id", "tenant_id", "pool", "method", "pro_rata_share", "months_occupied", "pool_eligible", "gross_up_amount", "base_year", "base_year_amount", "cap_amount", "admin_fee", "tenant_share_due", "estimates_billed", "balance_due", "status", "invoice_id", "billed_date"], rec),
  };
}

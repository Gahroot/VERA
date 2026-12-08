/** Cash accounts (operating, lockbox, escrows, reserves) with restricted flags and monthly balances from the GL. */
import { csv, mIdx, money, ymStr } from "../lib.ts";
import { GL0, MN } from "../model/econ.ts";
import type { Model } from "../model/types.ts";
import type { Books } from "./books.ts";

const CASH: [string, string, boolean][] = [["1010", "Operating", false], ["1020", "Lockbox", true], ["1030", "Tax & Insurance Escrow", true], ["1040", "Replacement Reserve", true], ["1050", "TI/LC Reserve", true]];
const BANKS = ["First Meridian Trust", "Coastal Plains Bank", "Summit National Bank", "Riverstone Bank & Trust"];

export function exportCash(model: Model, B: Books): Record<string, string> {
  const accts: Record<string, unknown>[] = [], bals: Record<string, unknown>[] = [];
  for (const p of model.properties) {
    const first = Math.max(GL0, mIdx(p.acquisition.date)), last = p.disposition ? mIdx(p.disposition.date) : MN;
    if (last < GL0) continue;
    const r = model.rng(`cash:${p.code}`);
    const bank = r.pick(BANKS);
    for (const [gl, type, restricted] of CASH) {
      let bal = 0, used = false;
      const rows: Record<string, unknown>[] = [];
      for (let m = first; m <= last; m++) {
        const act = B.ledger.activity(p.code, gl, m);
        bal += act;
        if (act !== 0 || bal !== 0) used = true;
        rows.push({ month: ymStr(m), property: p.code, cash_account_id: `CA-${p.code}-${gl}`, gl_account: gl, account_type: type, restricted: restricted ? "Y" : "N", activity: money(act), balance: money(bal) });
      }
      if (!used) continue;
      const loan = model.loans.find((l) => l.collateral.some((c) => c.property === p.code) && l.kind !== "mezzanine");
      accts.push({ cash_account_id: `CA-${p.code}-${gl}`, property: p.code, gl_account: gl, account_type: type, bank: restricted && loan ? `${model.lenders.find((x) => x.id === loan.lender_id)!.name} (controlled)` : bank, account_last4: String(r.int(1000, 9999)), restricted: restricted ? "Y" : "N", restriction: restricted ? (gl === "1020" ? "Lender-controlled lockbox, swept next business day" : gl === "1030" ? "Lender escrow for real estate taxes" : gl === "1040" ? "Lender replacement reserve; release requires lender approval" : "Lender TI/LC reserve; disbursed against approved leasing costs") : "", loan_ref: restricted && loan ? loan.id : "" });
      bals.push(...rows);
    }
  }
  return {
    "accounting/cash/cash_accounts.csv": csv(["cash_account_id", "property", "gl_account", "account_type", "bank", "account_last4", "restricted", "restriction", "loan_ref"], accts),
    "accounting/cash/cash_balances_monthly.csv": csv(["month", "property", "cash_account_id", "gl_account", "account_type", "restricted", "activity", "balance"], bals),
  };
}

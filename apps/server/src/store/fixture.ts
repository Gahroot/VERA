/** A tiny v2-shaped raw dataset (recorded dates, activity log, effective-dated terms) for store tests. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "vera-store-"));
  const w = (p: string, s: string) => {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), s);
  };
  w("manifest.json", JSON.stringify({ as_of: "2026-12-04", company: "Fixture (synthetic)" }));
  w("accounting/properties.csv", "code,name,type,rsf\nP1,Alpha Park,Industrial,100000\nP2,Beta Tower,Office,50000\n");
  w("accounting/chart_of_accounts.csv", "account,account_name,category,in_noi\n4000,Base Rent,Revenue,Y\n5000,Real Estate Taxes,Operating Expense,Y\n7000,Interest Expense,Interest Expense,N\n");
  w(
    "accounting/gl_detail_2026-10.csv",
    "journal_id,date,period,posting_date,property,account,account_name,description,vendor_tenant,reference,debit,credit\n" +
      "JE-1,2026-10-01,2026-10,2026-10-01,P1,4000,Base Rent,Rent,T1,INV-1,,1000.00\n" +
      "JE-2,2026-10-31,2026-10,2026-11-20,P1,5000,Real Estate Taxes,Late accrual,V1,TAX-1,250.00,\n" +
      "JE-3,2026-10-01,2026-10,2026-10-01,P2,4000,Base Rent,Rent,T2,INV-2,,700.00\n",
  );
  w("accounting/loan_history.csv", "loan_id,effective_date,recorded_at,rate,maturity_date\nL1,2025-01-01,2025-01-05,5.0,2027-01-31\nL1,2026-09-01,2026-11-15,6.0,2028-01-31\n");
  w(
    "tracker/property_list.json",
    JSON.stringify({
      board: { id: 1, name: "Properties" },
      columns: [{ id: "property_code", title: "Property Code" }, { id: "asset_manager", title: "Asset Manager" }],
      items: [
        { id: "11", name: "Alpha Park", column_values: [{ id: "property_code", text: "P1" }, { id: "asset_manager", text: "Ann Lee" }] },
        { id: "12", name: "Beta Tower", column_values: [{ id: "property_code", text: "P2" }, { id: "asset_manager", text: "Bob Ray" }] },
      ],
    }),
  );
  w(
    "tracker/loan_master.json",
    JSON.stringify({
      board: { id: 2, name: "Loans" },
      columns: [{ id: "collateral", title: "Collateral" }, { id: "maturity", title: "Maturity" }],
      items: [{ id: "21", name: "L1", created_at: "2025-01-05", column_values: [{ id: "collateral", text: "P1" }, { id: "maturity", text: "2028-01-31" }] }],
      activity_log: [{ id: "a1", item_id: "21", column_id: "maturity", previous_value: "2027-01-31", value: "2028-01-31", changed_at: "2026-11-10T15:00:00Z", changed_by: "Ann Lee" }],
    }),
  );
  w(
    "documents/L1 Amendment.md",
    `---\nid: "DOC-9"\ntitle: "L1 First Amendment"\ndoc_type: "loan_amendment"\nexecuted: true\nsigned_date: "2026-09-01"\neffective_date: "2026-09-01"\nuploaded_at: "2026-11-20"\nloan_id: "L1"\nrelated:\n  - "L1"\n---\n\n§1.1 "Debt Yield" means NOI for the trailing twelve (12) months on an accrual basis divided by the outstanding principal.\n\n§2.1 Borrower shall maintain a Debt Yield of not less than 8.0%.\n`,
  );
  return root;
}

import { afterAll, describe, expect, it } from "vitest";
import { loadDataset, switchDataset } from "../../engine/dataset.js";
import { runDebtMaturities } from "./debtMaturities.js";
import { assertResultShape, cents, ctx, money } from "./testkit.js";

const base = loadDataset("base");
/** Maturity per the executed agreement's Maturity Date clause (independent parse). */
function agreementMaturity(ds: typeof base, loan: string): string | null {
  const ext = ds.documents.find((d) => d.executed && d.docType === "loan_extension" && d.related.includes(loan));
  if (ext) return /extended from \d{4}-\d{2}-\d{2} to \*\*(\d{4}-\d{2}-\d{2})/.exec(ext.body)?.[1] ?? null;
  const doc = ds.documents.find((d) => d.executed && d.docType === "loan_agreement" && d.related.includes(loan));
  return doc ? (/Maturity Date\. The "Maturity Date" is \*\*(\d{4}-\d{2}-\d{2})/.exec(doc.body)?.[1] ?? null) : null;
}

describe("debt_maturities", () => {
  afterAll(() => void switchDataset("base"));

  it("lists loans maturing within 12 months on the executed-document date, with balances from the balance sheet", async () => {
    const r = await runDebtMaturities(12, ctx(), base);
    const end = "2027-11-30";
    const expected = base.boards.get("loan_master")!.items.map((i) => i.name).filter((id) => (agreementMaturity(base, id) ?? "9999") <= end).sort();
    expect(r.interpreted.entities.map((e) => e.id).sort()).toEqual(expected);
    const bs = base.tables.get("balance_sheet_2026-11")!.rows;
    const total = expected.reduce((a, id) => a + bs.filter((b) => b.loan_ref === id).reduce((p, b) => p + cents(b.amount), 0n), 0n);
    expect(r.claims.find((c) => /^Balance of loans maturing/.test(c.text))!.value).toBe(money(total));
    assertResultShape(r, expect);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["timeline", "table", "bars", "compare"]));
  });

  it("flags the maturity conflict, an expiring rate cap and a stale tracker balance", async () => {
    const r = await runDebtMaturities(12, ctx(), base);
    expect(r.issues.some((i) => /maturity disagrees/.test(i.text))).toBe(true);
    const cap = base.documents.find((d) => d.executed && d.docType === "rate_cap_confirmation")!;
    const loan = cap.related.find((x) => x.startsWith("LN-"))!;
    if (r.interpreted.entities.some((e) => e.id === loan)) expect(r.issues.some((i) => i.text.startsWith(`${loan} is unhedged`))).toBe(true);
    const stale = base.boards.get("loan_master")!.items.find((i) => i.values["Balance As Of"]! < base.asOf && r.interpreted.entities.some((e) => e.id === i.name));
    if (stale) expect(r.issues.some((i) => i.kind === "stale" && i.text.startsWith(stale.name))).toBe(true);
  });

  it("extension-signed: no maturity conflict and the extended loan drops out of the window", async () => {
    const ds = switchDataset("extension-signed");
    const r = await runDebtMaturities(12, ctx(), ds);
    expect(r.issues.some((i) => /maturity disagrees/.test(i.text))).toBe(false);
    const ext = ds.documents.find((d) => d.executed && d.docType === "loan_extension")!;
    const loan = ext.related.find((x) => x.startsWith("LN-"))!;
    expect(r.interpreted.entities.some((e) => e.id === loan)).toBe(false);
  });
});

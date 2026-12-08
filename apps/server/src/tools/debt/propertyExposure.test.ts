import { afterAll, describe, expect, it } from "vitest";
import { loadDataset, switchDataset } from "../../engine/dataset.js";
import { runPropertyExposure } from "./propertyExposure.js";
import { assertResultShape, cents, ctx, div, money, t12, tenantT12 } from "./testkit.js";

const base = loadDataset("base");
const claim = (r: Awaited<ReturnType<typeof runPropertyExposure>>, re: RegExp) => r.claims.find((c) => re.test(c.text));

describe("property_exposure", () => {
  afterAll(() => void switchDataset("base"));

  it("Dallas: DSCR = T12 NOI / T12 interest from the income statement, covenant from the agreement", async () => {
    const r = await runPropertyExposure("Dallas", ctx(), base);
    const code = String(base.tables.get("properties")!.rows.find((p) => p.city === "Dallas")!.code);
    const { noi, interest } = t12(base, [code], base.asOf.slice(0, 7));
    expect(claim(r, /T12 NOI for/)!.value).toBe(money(noi));
    expect(claim(r, /DSCR: T12 NOI/)!.value).toBe(div(noi, interest));
    const loan = base.boards.get("loan_master")!.items.find((i) => i.values.Collateral === code)!;
    const bal = base.tables.get("balance_sheet_2026-11")!.rows.filter((b) => b.loan_ref === loan.name).reduce((a, b) => a + cents(b.amount), 0n);
    expect(claim(r, /balance per the balance sheet/)!.value).toBe(money(bal));
    expect(r.interpreted.entities[0]!.id).toBe(code);
    assertResultShape(r, expect);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["kpis", "gauge", "share", "network", "timeline", "compare", "explainer", "document"]));
  });

  it("flags the maturity conflict and the tracker-executed vs unsigned-draft extension", async () => {
    const r = await runPropertyExposure("Dallas", ctx(), base);
    const draft = base.documents.find((d) => d.docType === "loan_extension")!;
    expect(draft.executed).toBe(false);
    expect(r.issues.some((i) => i.kind === "conflict" && i.severity === "material" && /maturity disagrees/.test(i.text))).toBe(true);
    expect(r.issues.some((i) => /unsigned draft/.test(i.text))).toBe(true);
    const cmp = r.visuals.find((v) => v.type === "compare");
    expect(cmp && cmp.type === "compare" && cmp.rows.find((x) => x.label === "Maturity")!.agree).toBe(false);
  });

  it("concentration, AR 91+ (credits not netted), guaranty cap and the without-top-tenant estimate", async () => {
    const r = await runPropertyExposure("Dallas", ctx(), base);
    const code = String(base.tables.get("properties")!.rows.find((p) => p.city === "Dallas")!.code);
    const roll = base.tables.get("rent_roll_2026-11")!.rows.filter((x) => x.property === code && x.status === "Occupied");
    const total = roll.reduce((a, x) => a + cents(x.monthly_base_rent), 0n);
    const topRow = [...roll].sort((a, b) => Number(cents(b.monthly_base_rent) - cents(a.monthly_base_rent)))[0]!;
    expect(claim(r, new RegExp(`^${String(topRow.tenant_name).replace(/[.,]/g, ".")} is .*% of`))!.value).toBe(div(cents(topRow.monthly_base_rent) * 100n, total, 1));
    const ar = base.tables.get("ar_aging_2026-11-30")!.rows.filter((x) => x.property === code);
    const b91 = ar.reduce((a, x) => a + (cents(x.days_91_plus) > 0n ? cents(x.days_91_plus) : 0n), 0n);
    expect(claim(r, /Receivables over 90 days/)!.value).toBe(money(b91));
    expect(r.claims.some((c) => /capped at/.test(c.text))).toBe(true);
    const { noi, interest } = t12(base, [code], "2026-11");
    const without = tenantT12(base, [String(topRow.tenant_id)], [code], "2026-11");
    const est = r.claims.find((c) => c.kind === "estimate")!;
    expect(est.value).toBe(div(noi - without, interest));
    expect(r.claims.some((c) => c.kind === "assumption")).toBe(true);
    expect(r.followUps[0]).toMatch(/stops paying/);
    // A signed abatement that equals (rent roll − billed) is explained, not a conflict.
    expect(r.issues.some((i) => /rent roll shows/.test(i.text))).toBe(false);
    expect(r.claims.some((c) => /equals the monthly abated amount/.test(c.text))).toBe(true);
  });

  it("variants change the answer", async () => {
    const ext = await runPropertyExposure("Dallas", ctx(), switchDataset("extension-signed"));
    expect(ext.issues.some((i) => /maturity disagrees/.test(i.text))).toBe(false);
    expect(claim(ext, /matures/)!.value).toBe("2028-08-31");
    const paid = await runPropertyExposure("Dallas", ctx(), switchDataset("corvane-paid"));
    const top = base.tables.get("ar_aging_2026-11-30")!.rows.find((x) => cents(x.days_91_plus) > 0n && x.property === "DAL-TCO");
    expect(paid.claims.some((c) => c.text.includes(String(top!.tenant_name)) && /more than 90 days/.test(c.text))).toBe(false);
    const b = await runPropertyExposure("Dallas", ctx(), base);
    const refi = await runPropertyExposure("Dallas", ctx(), switchDataset("dallas-refi"));
    expect(Number(claim(refi, /DSCR: T12 NOI/)!.value)).toBeLessThan(Number(claim(b, /DSCR: T12 NOI/)!.value));
  });

  it("asks which property when a city has two, and bounds a not-found", async () => {
    const amb = await runPropertyExposure("Charlotte", ctx(), base);
    expect(amb.issues[0]!.kind).toBe("ambiguous");
    expect(amb.interpreted.entities.length).toBe(2);
    expect(amb.spoken).toMatch(/Which one/);
    const nf = await runPropertyExposure("Boise", ctx(), base);
    expect(nf.coverage.state).toBe("unavailable");
    expect(nf.issues[0]!.kind).toBe("missing");
  });
});

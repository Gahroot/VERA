import { afterAll, describe, expect, it } from "vitest";
import { loadDataset, switchDataset } from "../../engine/dataset.js";
import { runTenantExposure } from "./tenantExposure.js";
import { assertResultShape, cents, ctx, div, money, t12, tenantT12 } from "./testkit.js";

const base = loadDataset("base");
/** The family, found independently: tenants whose watchlist Parent matches the first watchlist parent. */
function watchFamily(ds = base) {
  const items = ds.boards.get("tenant_watchlist")!.items.filter((i) => i.values.Parent);
  const parent = items[0]!.values.Parent!;
  return { parent, ids: items.filter((i) => i.values.Parent === parent).map((i) => i.values["Tenant ID"]!).sort() };
}
const firstWord = (s: string) => s.split(/[\s,]/)[0]!;

describe("tenant_exposure", () => {
  afterAll(() => void switchDataset("base"));

  it("finds every related tenant record by evidence and says which evidence linked each", async () => {
    const fam = watchFamily();
    const r = await runTenantExposure(firstWord(fam.parent), "stops_paying", ctx(), base);
    const tenants = r.interpreted.entities.filter((e) => e.kind === "tenant").map((e) => e.id).sort();
    expect(tenants).toEqual(fam.ids);
    for (const id of fam.ids) {
      const link = r.claims.find((c) => c.text.includes(`(${id}) is linked to`))!;
      expect(link.evidenceIds.some((e) => e.startsWith("doc:"))).toBe(true);
      expect(link.evidenceIds.some((e) => e.startsWith("trk:"))).toBe(true);
    }
    assertResultShape(r, expect);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["network", "diagram", "bars", "kpis", "explainer", "table"]));
  });

  it("DSCR before/after per loan matches raw rows, and the cross-default path is found", async () => {
    const fam = watchFamily();
    const r = await runTenantExposure(firstWord(fam.parent), "stops_paying", ctx(), base);
    const props = base.tables.get("leases")!.rows.filter((l) => fam.ids.includes(String(l.tenant_id)) && l.status === "Active").map((l) => String(l.property));
    const loans = base.boards.get("loan_master")!.items.filter((i) => i.values.Collateral!.split(",").some((c) => props.includes(c.trim())));
    expect(loans.length).toBeGreaterThanOrEqual(2);
    for (const loan of loans) {
      const coll = loan.values.Collateral!.split(",").map((c) => c.trim());
      const { noi, interest } = t12(base, coll, "2026-11");
      expect(r.claims.find((c) => c.text.startsWith(`${loan.name} DSCR: T12 NOI`))!.value).toBe(div(noi, interest));
      const removed = tenantT12(base, fam.ids, coll, "2026-11");
      const est = r.claims.find((c) => c.kind === "estimate" && c.text.includes(`${loan.name} DSCR if`))!;
      expect(est.value).toBe(div(noi - removed, interest));
    }
    // cross-default: an agreement with a cross-default clause on a loan from the same lender
    const cdDoc = base.documents.find((d) => d.executed && d.sections.some((s) => /^Cross-Default/.test(s.text)))!;
    const target = cdDoc.related.find((x) => x.startsWith("LN-"))!;
    const path = r.claims.find((c) => c.kind === "interpretation" && /Contagion path/.test(c.text))!;
    expect(path.text).toContain(target);
    expect(path.evidenceIds.some((e) => e.startsWith(`doc:${cdDoc.id}#`))).toBe(true);
    const net = r.visuals.find((v) => v.type === "network");
    expect(net?.type === "network" && net.edges.some((e) => e.tone === "risk" && e.to === target && /cross-default/.test(e.label))).toBe(true);
    const dia = r.visuals.find((v) => v.type === "diagram");
    expect(dia?.type === "diagram" && dia.mermaid.includes("cross-default")).toBe(true);
    expect(r.claims.filter((c) => c.kind === "assumption").length).toBeGreaterThanOrEqual(2);
    // AR from the aging, never netted
    const ar = base.tables.get("ar_aging_2026-11-30")!.rows.filter((x) => fam.ids.includes(String(x.tenant_id)));
    const owed = ar.reduce((a, x) => a + [x.current_0_30, x.days_31_60, x.days_61_90, x.days_91_plus].map(cents).filter((v) => v > 0n).reduce((p, q) => p + q, 0n), 0n);
    expect(r.claims.find((c) => /^Receivables owed by the/.test(c.text))!.value).toBe(money(owed));
  });

  it("variants: corvane-paid removes the 91+ balance; dallas-refi lowers the DSCR", async () => {
    const fam = watchFamily();
    const paid = await runTenantExposure(firstWord(fam.parent), "stops_paying", ctx(), switchDataset("corvane-paid"));
    expect(paid.claims.find((c) => /more than 90 days past due/.test(c.text))!.value).toBe("0.00");
    const b = await runTenantExposure(firstWord(fam.parent), "stops_paying", ctx(), base);
    const refi = await runTenantExposure(firstWord(fam.parent), "stops_paying", ctx(), switchDataset("dallas-refi"));
    const d = (x: typeof b) => Number(x.claims.find((c) => /^LN-01 DSCR: T12/.test(c.text))!.value);
    expect(d(refi)).toBeLessThan(d(b));
  });

  it("unrelated look-alike names are ambiguous, unknown names are not found", async () => {
    const tenants = base.tables.get("tenants")!.rows;
    const words = new Map<string, Set<string>>();
    for (const t of tenants) { const w = firstWord(String(t.legal_name)); (words.get(w) ?? words.set(w, new Set()).get(w)!).add(String(t.tenant_id)); }
    const fam = watchFamily();
    const lookAlike = [...words.entries()].find(([w, ids]) => ids.size === 2 && w !== firstWord(fam.parent) && ![...ids].some((i) => fam.ids.includes(i)))!;
    const amb = await runTenantExposure(lookAlike[0], "stops_paying", ctx(), base);
    expect(amb.issues[0]!.kind).toBe("ambiguous");
    const nf = await runTenantExposure("Zyxwv Unknown Tenant", "stops_paying", ctx(), base);
    expect(nf.coverage.state).toBe("unavailable");
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { rawRootFor, switchDataset } from "../../engine/dataset.js";
import { receivablesAging } from "./receivablesAging.js";
import { cents, checkResult, raw, runTool, toUsd } from "./testkit.js";

const aging = raw("accounting/ar_aging_2026-11-30.csv");
const claimValue = (r: { claims: { text: string; value?: string }[] }, re: RegExp) => r.claims.find((c) => re.test(c.text))?.value;

describe("receivables_aging (base)", () => {
  afterAll(() => switchDataset("base"));

  it("91+ total equals the aging column sum of positive balances, credits not netted", async () => {
    switchDataset("base");
    const { result, steps } = await runTool(receivablesAging, {});
    checkResult(result);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    const expected91 = aging.reduce((s, r) => s + (cents(r.days_91_plus) > 0n ? cents(r.days_91_plus) : 0n), 0n);
    expect(claimValue(result, /^Owed 91\+ days past due/)).toBe(toUsd(expected91));
    expect(claimValue(result, /^Owed in the 91\+ days bucket/)).toBe(toUsd(expected91));
    const negatives = aging.flatMap((r) => [r.current_0_30, r.days_31_60, r.days_61_90, r.days_91_plus].map(cents)).filter((c) => c < 0n);
    expect(negatives.length).toBeGreaterThan(0);
    const credit = negatives.reduce((a, c) => a + c, 0n);
    expect(claimValue(result, /^Tenant credit balances/)).toBe(toUsd(credit));
    // Total owed excludes the credit: it is the positive buckets only, larger than the netted aging total.
    const positive = aging.flatMap((r) => [r.current_0_30, r.days_31_60, r.days_61_90, r.days_91_plus].map(cents)).filter((c) => c > 0n).reduce((a, c) => a + c, 0n);
    const netted = aging.reduce((s, r) => s + cents(r.total), 0n);
    expect(claimValue(result, /^Total owed by tenants/)).toBe(toUsd(positive));
    expect(positive).toBe(netted - credit);
    // The credit tenant is never on the overdue ranking.
    const creditTenant = aging.find((r) => cents(r.total) < 0n)!;
    expect(result.claims.some((c) => c.text.includes(creditTenant.tenant_id!) && c.text.includes("owes"))).toBe(false);
  });

  it("reconciles every aging balance to the tenant ledger", async () => {
    switchDataset("base");
    const { result } = await runTool(receivablesAging, { minDaysOverdue: 0 });
    checkResult(result);
    const ledger = raw("accounting/tenant_ledger.csv");
    for (const a of aging) {
      const s = ledger.filter((l) => l.tenant_id === a.tenant_id && l.property === a.property && l.date! <= "2026-11-30").reduce((x, l) => x + cents(l.amount), 0n);
      expect(s).toBe(cents(a.total));
    }
    expect(claimValue(result, /aging balances agree exactly/)).toBe(String(aging.length));
    expect(result.issues.filter((i) => i.kind === "conflict" && /tenant ledger sums/.test(i.text))).toHaveLength(0);
  });

  it("ranks the largest debtor first, notes related-tenant families without merging, and filters by property", async () => {
    switchDataset("base");
    const { result } = await runTool(receivablesAging, {});
    const top = [...aging].sort((a, b) => Number(cents(b.days_91_plus) - cents(a.days_91_plus)))[0]!;
    const bars = result.visuals.find((v) => v.type === "bars")!;
    expect(bars.type === "bars" && bars.bars[0]!.label.startsWith(top.tenant_name!)).toBe(true);
    expect(result.issues.some((i) => i.kind === "unverified" && /share a parent/.test(i.text))).toBe(true);
    expect(result.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["kpis", "bars", "heatmap", "share", "table", "explainer"]));

    const prop = top.property!;
    const { result: one } = await runTool(receivablesAging, { property: prop });
    checkResult(one);
    const expected = aging.filter((r) => r.property === prop).reduce((s, r) => s + (cents(r.days_91_plus) > 0n ? cents(r.days_91_plus) : 0n), 0n);
    expect(claimValue(one, /^Owed 91\+ days past due/)).toBe(toUsd(expected));
  });

  it("variant corvane-paid changes the 91+ total", async () => {
    switchDataset("base");
    const base = claimValue((await runTool(receivablesAging, {})).result, /^Owed 91\+ days past due/);
    switchDataset("corvane-paid");
    const { result } = await runTool(receivablesAging, {});
    checkResult(result);
    const vAging = raw("accounting/ar_aging_2026-11-30.csv", rawRootFor("corvane-paid"));
    const expected = vAging.reduce((s, r) => s + (cents(r.days_91_plus) > 0n ? cents(r.days_91_plus) : 0n), 0n);
    const v = claimValue(result, /^Owed 91\+ days past due/);
    expect(v).toBe(toUsd(expected));
    expect(v).not.toBe(base);
  });
});

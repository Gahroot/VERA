import { describe, expect, it } from "vitest";
import { switchDataset } from "../../engine/dataset.js";
import { reconcileRentRollToGl } from "./reconcileRentRoll.js";
import { cents, checkResult, raw, runTool, toUsd } from "./testkit.js";

/** Independent per-lease reconciliation from the raw files. */
function independent(period: string) {
  const rr = new Map(raw(`accounting/rent_roll_${period}.csv`).filter((r) => r.lease_id && r.monthly_base_rent).map((r) => [r.lease_id!, r]));
  const gl = new Map<string, bigint>();
  const glProps = new Set<string>();
  for (const r of raw(`accounting/gl_detail_${period}.csv`)) {
    glProps.add(r.property!);
    if (r.account !== "4000") continue;
    const lease = /L-[A-Z]+-[A-Z]+-\d+/.exec(r.description!)?.[0];
    if (lease) gl.set(lease, (gl.get(lease) ?? 0n) + cents(r.credit) - cents(r.debit));
  }
  const rrProps = new Set([...rr.values()].map((r) => r.property!));
  const diffs = new Map<string, bigint>();
  for (const id of new Set([...rr.keys(), ...gl.keys()])) {
    const p = rr.get(id)?.property ?? id.split("-").slice(1, 3).join("-");
    if (!rrProps.has(p) || !glProps.has(p)) continue;
    const d = (gl.get(id) ?? 0n) - cents(rr.get(id)?.monthly_base_rent);
    if (d !== 0n) diffs.set(id, d);
  }
  return { diffs, rr };
}

describe("reconcile_rent_roll_to_gl (base)", () => {
  it("explains the Dallas difference by the signed amendment and quantifies the unbilled escalation", async () => {
    switchDataset("base");
    const { result } = await runTool(reconcileRentRollToGl, { period: "2026-11" });
    checkResult(result);
    const { diffs, rr } = independent("2026-11");
    expect(diffs.size).toBeGreaterThan(0);

    // Dallas: the only DAL-TCO difference, explained by an executed amendment cited as evidence.
    const dal = [...diffs].find(([id]) => rr.get(id)?.property === "DAL-TCO")!;
    const dalClaim = result.claims.find((c) => c.text.startsWith(dal[0]))!;
    expect(dalClaim.value).toBe(toUsd(dal[1] < 0n ? -dal[1] : dal[1]));
    expect(dalClaim.text).toMatch(/explained by .*Amendment/);
    expect(dalClaim.evidenceIds.some((e) => e.startsWith("doc:"))).toBe(true);
    expect(result.evidence.find((e) => dalClaim.evidenceIds.includes(e.id) && e.system === "documents")!.excerpt).toContain(toUsd(-dal[1]).replace(/\B(?=(\d{3})+(?!\d))/g, ","));

    // Escalation: rent roll rent rose and the GL kept billing the prior rent; cumulative computed month by month.
    const esc = [...diffs].find(([id]) => id !== dal[0])!;
    const monthly = -esc[1];
    const escClaim = result.claims.find((c) => c.text.startsWith(esc[0]) && /never billed/.test(c.text))!;
    expect(escClaim.value).toBe(toUsd(monthly));
    const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
    let cumulative = 0n;
    let changed = false;
    for (const m of months) {
      const r = raw(`accounting/rent_roll_${m}.csv`).find((x) => x.lease_id === esc[0])!;
      const g = raw(`accounting/gl_detail_${m}.csv`).filter((x) => x.account === "4000" && x.description!.includes(esc[0])).reduce((s, x) => s + cents(x.credit) - cents(x.debit), 0n);
      const gap = cents(r.monthly_base_rent) - g;
      if (gap !== 0n) changed = true;
      if (changed) cumulative += gap;
    }
    const cum = result.claims.find((c) => c.text.startsWith(`${esc[0]}:`) && /unbilled from/.test(c.text))!;
    expect(cum.value).toBe(toUsd(cumulative));
    expect(result.issues.some((i) => i.kind === "anomaly" && i.severity === "material" && i.text.includes(esc[0]))).toBe(true);

    // The amendment states the abated amount; rent roll − GL equals it exactly, so no penny conflict.
    expect(result.issues.some((i) => /rounding/.test(i.text))).toBe(false);
    // A property billed in the GL but with an older rent roll is stale coverage, not a data error.
    expect(result.issues.some((i) => i.kind === "stale" && /rent roll export is stale/.test(i.text))).toBe(true);
    // Totals and coverage: properties without a close or rent roll are missing, never zero.
    expect(result.coverage.state).toBe("partial");
    expect(result.issues.filter((i) => i.kind === "missing").length).toBeGreaterThanOrEqual(1);
    expect(result.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["waterfall", "compare", "table", "explainer", "document"]));
  });

  it("an earlier month before the escalation and abatement agrees", async () => {
    switchDataset("base");
    const { result } = await runTool(reconcileRentRollToGl, { period: "2026-06" });
    checkResult(result);
    expect(independent("2026-06").diffs.size).toBe(0);
    expect(result.headline).toMatch(/agree/);
  });
});

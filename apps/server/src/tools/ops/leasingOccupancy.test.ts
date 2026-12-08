import { describe, expect, it } from "vitest";
import { switchDataset } from "../../engine/dataset.js";
import { leasingOccupancy } from "./leasingOccupancy.js";
import { cents, checkResult, raw, runTool, toUsd } from "./testkit.js";

const props = raw("accounting/properties.csv");
const occ = (month: string, code: string) => {
  const rows = raw(`accounting/rent_roll_${month}.csv`).filter((r) => r.property === code);
  const leased = rows.filter((r) => r.status === "Occupied").reduce((s, r) => s + Number(r.area_sf), 0);
  return { leased, pct: ((leased * 100) / Number(props.find((p) => p.code === code)!.rsf)).toFixed(1) };
};

describe("leasing_occupancy (base)", () => {
  it("focuses the biggest decline, explains it by lease-register move-outs, and flags the unverified renewal", async () => {
    switchDataset("base");
    const { result } = await runTool(leasingOccupancy, {});
    checkResult(result);
    // Biggest decline computed independently.
    const declines = props.map((p) => ({ code: p.code!, d: Number(occ("2026-11", p.code!).pct || 0) - Number(occ("2025-11", p.code!).pct) })).filter((x) => occ("2026-11", x.code).leased > 0);
    const worst = declines.sort((a, b) => a.d - b.d)[0]!;
    expect(result.interpreted.entities[0]!.id).toBe(worst.code);
    expect(result.claims.some((c) => c.value === occ("2025-11", worst.code).pct && c.unit === "pct")).toBe(true);
    expect(result.claims.some((c) => c.value === occ("2026-11", worst.code).pct && c.unit === "pct")).toBe(true);
    const outs = raw("accounting/leases.csv").filter((l) => l.property === worst.code && l.move_out && l.move_out > "2025-11-30" && l.move_out <= "2026-11-30");
    const outSf = outs.reduce((s, l) => s + Number(l.area_sf), 0);
    expect(result.claims.find((c) => /moved out of/.test(c.text))!.value).toBe(String(outSf));
    expect(occ("2025-11", worst.code).leased - outSf).toBe(occ("2026-11", worst.code).leased);
    // Tracker renewal with no signed paper -> unverified; deadline in the lease clause -> conflict.
    expect(result.issues.some((i) => i.kind === "unverified" && /no signed renewal or LOI|not backed/.test(i.text))).toBe(true);
    expect(result.issues.some((i) => /renewal-notice deadline/.test(i.text))).toBe(true);
    // Stale rent rolls.
    expect(result.issues.filter((i) => i.kind === "stale").length).toBeGreaterThanOrEqual(1);
    expect(result.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["trend", "waterfall", "timeline", "table", "bars"]));
  });

  it("rollover windows are cumulative and match 12 × monthly rent from the rent roll", async () => {
    switchDataset("base");
    const { result } = await runTool(leasingOccupancy, { property: "DEN-LPT", horizonDays: 365 });
    checkResult(result);
    const rr = raw("accounting/rent_roll_2026-11.csv");
    const leases = raw("accounting/leases.csv").filter((l) => l.property === "DEN-LPT" && !l.move_out && l.end! >= "2026-11-30" && l.end! <= "2027-11-30");
    const total = leases.reduce((s, l) => s + cents(rr.find((r) => r.lease_id === l.lease_id)!.monthly_base_rent) * 12n, 0n);
    const c = result.claims.find((x) => /expire within 365 days/.test(x.text))!;
    expect(c.value).toBe(toUsd(total));
    const vals = result.claims.filter((x) => /expire within \d+ days/.test(x.text)).map((x) => Number(x.value));
    expect([...vals].sort((a, b) => a - b)).toEqual(vals);
  });
});

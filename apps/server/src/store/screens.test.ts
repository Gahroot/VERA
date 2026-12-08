import { describe, expect, it } from "vitest";
import { getStore, V1_ROOT } from "./index.js";
import { runMetric } from "./metrics.js";

const store = getStore(V1_ROOT);
const access = store.access();

describe("covenant_test", () => {
  const r = runMetric(store, access, { metric: "covenant_test" });
  const tests = r.rows.filter((x) => x.key !== "summary");

  it("tests each loan on its own executed definitions at the latest closed quarter-end", () => {
    expect(r.period).toMatch(/^test date \d{4}-(03|06|09|12)$/);
    expect(tests.length).toBeGreaterThan(0);
    const end = r.period.slice(-7);
    for (const t of tests) {
      const one = runMetric(store, access, { metric: t.values.covenant as "dscr", loan_id: t.values.loan_id!, end_month: end });
      expect(t.values.value).toBe(one.value);
      expect(t.values.threshold).toBe(one.rows.find((x) => x.key === t.values.loan_id)?.values.threshold ?? null);
    }
  });

  it("status follows value vs threshold with the near band, and counts add up", () => {
    for (const t of tests) {
      if (t.values.status === "unavailable") continue;
      const cushion = Number(t.values.cushion);
      const pct = Number(t.values.cushion_pct);
      expect(t.values.status).toBe(cushion < 0 ? "breach" : pct <= 10 ? "near" : "pass");
      if (t.values.covenant !== "ltv") expect(t.values.generic_t12 === null || /^\d+\.\d{2}$/.test(t.values.generic_t12!)).toBe(true);
    }
    const s = r.rows[0]!.values;
    expect(Number(s.loans_tested)).toBe(Number(s.loans_in_breach) + Number(s.loans_near) + Number(s.loans_pass));
    expect(r.value).toBe(s.loans_in_breach);
    const loans = new Set(tests.filter((t) => t.values.status === "breach").map((t) => t.values.loan_id));
    expect(loans.size).toBe(Number(s.loans_in_breach));
  });

  it("filters loans and widens the near band on request", () => {
    const one = runMetric(store, access, { metric: "covenant_test", loans: ["LN-01"], near_pct: 50 });
    expect(new Set(one.rows.slice(1).map((x) => x.values.loan_id))).toEqual(new Set(["LN-01"]));
    expect(one.rows.slice(1).every((x) => x.values.status !== "pass" || Number(x.values.cushion_pct) > 50)).toBe(true);
    expect(runMetric(store, access, { metric: "covenant_test", loans: ["LN-99"] }).flags).toContain("no_executed_covenant:LN-99");
  });
});

describe("property_screen", () => {
  const r = runMetric(store, access, { metric: "property_screen" });
  it("one panel row per property, consistent with the governed metrics", () => {
    const props = runMetric(store, access, { metric: "occupancy" }).rows.filter((x) => x.key !== "TOTAL").map((x) => x.key);
    expect(r.rows.length).toBeGreaterThanOrEqual(props.length);
    const p = r.rows.find((x) => x.values.noi_t3 !== null)!;
    const end = /T3 ending (\d{4}-\d{2})/.exec(r.period)![1]!;
    expect(p.values.noi_t3).toBe(runMetric(store, access, { metric: "noi", properties: [p.key], window: "t3", end_month: end }).value);
    const ar = runMetric(store, access, { metric: "aging", properties: [p.key], min_days_past_due: 61 });
    expect(p.values.ar61_now).toBe(ar.value);
    for (const x of r.rows) {
      for (const k of ["rent_expiring_12m_pct", "rent_expiring_24m_pct"]) if (x.values[k] !== null) expect(Number(x.values[k])).toBeLessThanOrEqual(100);
      if (x.values.rent_expiring_12m_pct !== null) expect(Number(x.values.rent_expiring_12m_pct)).toBeLessThanOrEqual(Number(x.values.rent_expiring_24m_pct));
      if (x.values.noi_change !== null) expect(Number(x.values.noi_change)).toBeCloseTo(Number(x.values.noi_t3) - Number(x.values.noi_t3_prior_year), 2);
    }
    expect(r.rows.some((x) => x.values.covenant_status !== null)).toBe(true);
  });
  it("signals follow the stated thresholds and rows rank by signal count", () => {
    for (const x of r.rows) {
      const sig = (x.values.signals ?? "").split(" ").filter(Boolean);
      expect(sig.length).toBe(Number(x.values.signal_count));
      expect(sig.includes("noi_decline")).toBe(x.values.noi_change_pct !== null && Number(x.values.noi_change_pct) < -5);
      expect(sig.includes("rollover_12m")).toBe(x.values.rent_expiring_12m_pct !== null && Number(x.values.rent_expiring_12m_pct) >= 10);
    }
    const counts = r.rows.map((x) => Number(x.values.signal_count));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    const strict = runMetric(store, access, { metric: "property_screen", include_covenants: false, expiring_pct: 101 });
    expect(strict.rows.some((x) => (x.values.signals ?? "").includes("rollover_12m"))).toBe(false);
  });

  it("covenant status can be left out", () => {
    const q = runMetric(store, access, { metric: "property_screen", properties: [r.rows[0]!.key], include_covenants: false });
    expect(q.rows).toHaveLength(1);
    expect(q.rows[0]!.values.covenant_status).toBeNull();
  });
});

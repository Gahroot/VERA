/** Engine latency per tool (in-process, warm), N runs each: p50/p95/max in ms. pnpm tsx scripts/measure-latency.ts */
import { loadDataset, switchDataset } from "../apps/server/src/engine/dataset.js";
import { defaultRegistry } from "../apps/server/src/tools/registry.js";

const N = Number(process.env.N ?? 20);
const cold = loadDataset("base");
console.log(`dataset load (cold): ${cold.loadMs} ms, ${cold.tables.size} tables, ${cold.boards.size} boards, ${cold.documents.length} documents`);
switchDataset("base");
const r = defaultRegistry();
const cases: [string, Record<string, unknown>][] = [
  ["portfolio_briefing", {}],
  ["property_exposure", { property: "Dallas" }],
  ["tenant_exposure", { tenant: "Corvane", scenario: "stops_paying" }],
  ["debt_maturities", { months: 12 }],
  ["cross_system_check", { subject: "LN-01" }],
  ["scenario_analysis", { occupancyDropPct: 10, rateIncreaseBps: 200 }],
  ["receivables_aging", { minDaysOverdue: 91 }],
  ["leasing_occupancy", {}],
  ["reconcile_rent_roll_to_gl", {}],
  ["cost_anomalies", {}],
  ["find_records", { query: "cross-default" }],
];
const q = (a: number[], p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))]!;
console.log("| Tool | p50 ms | p95 ms | max ms |\n|---|---:|---:|---:|");
for (const [name, args] of cases) {
  const t = r.get(name)!;
  const times: number[] = [];
  for (let i = 0; i < N; i++) {
    const s = performance.now();
    await t.run(args, { investigationId: "m", emitStep: () => {} });
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  console.log(`| ${name} | ${q(times, 0.5).toFixed(0)} | ${q(times, 0.95).toFixed(0)} | ${times.at(-1)!.toFixed(0)} |`);
}

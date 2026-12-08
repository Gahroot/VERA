/** In-process audit of every route and voice tool on a data root (VERA_STORE=v2 by default). Never touches running servers. */
process.env.VERA_STORE ??= "v2";
const { createApp } = await import("../apps/server/src/app.js");
const { defaultRegistry } = await import("../apps/server/src/tools/registry.js");
const { getStore } = await import("../apps/server/src/store/index.js");
const t0 = performance.now();
getStore();
console.log(`store load ${Math.round(performance.now() - t0)} ms`);
const registry = defaultRegistry();
/** Typical voice arguments, so per-entity tools answer something rather than "which one?". */
const SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
  property_exposure: { property: "DAL-TCO" },
  tenant_exposure: { tenant: "Corvane" },
  cross_system_check: { subject: "LN-01" },
  find_records: { query: "LN-01" },
  scenario_analysis: { occupancyDropPct: 10, rateIncreaseBps: 100 },
};
if (process.env.AUDIT_WARM) {
  const { precomputeScreens } = await import("../apps/server/src/store/precompute.js");
  const tw = performance.now();
  await precomputeScreens(getStore());
  console.log(`screens precomputed ${Math.round(performance.now() - tw)} ms`);
}
const app = createApp({ registry, paths: { voiceAuth: "/tmp/vera-audit-none.json", codexAuth: "/tmp/none", ggAuth: "/tmp/none" } as never });
const only = process.argv[2];
const routes: [string, string, unknown?][] = [
  ["GET", "/api/dataset"],
  ["GET", "/api/sources"],
  ["GET", "/api/records/properties"],
  ["GET", "/api/records/tenants"],
  ["GET", "/api/records/leases"],
  ["GET", "/api/records/loans"],
  ["GET", "/api/records/documents"],
  ...["overview", "leasing", "receivables", "debt", "expenses"].map((t) => ["GET", `/api/dashboard?tab=${t}`] as [string, string]),
  ["GET", "/api/review"],
  ...registry.list().filter((t) => !t.name.startsWith("store_") && t.name !== "investigate").map((t) => ["POST", `/api/tools/${t.name}`, { args: SAMPLE_ARGS[t.name] ?? {} }] as [string, string, unknown]),
];
for (const [method, path, body] of routes) {
  if (only && !new RegExp(only).test(path)) continue;
  const s = performance.now();
  let line = "";
  try {
    const res = await app.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
    const text = await res.text();
    let info = text.slice(0, 160).replace(/\s+/g, " ");
    try {
      const j = JSON.parse(text);
      if (j.headline !== undefined) info = `cov=${j.coverage?.state} claims=${j.claims?.length} visuals=${j.visuals?.length} ev=${j.evidence?.length} :: ${String(j.headline).slice(0, 140)}`;
      else if (j.counts) info = `counts=${JSON.stringify(j.counts)} ${JSON.stringify(j).slice(0, 200)}`;
      else if (!Array.isArray(j)) info = Object.entries(j).map(([k, v]) => `${k}=${Array.isArray(v) ? `[${v.length}]` : JSON.stringify(v)?.slice(0, 60)}`).join(" ");
      else if (Array.isArray(j)) info = `array len=${j.length}`;
      if (j.kpis) info = `kpis=${j.kpis.map((k: { label: string; value: string }) => `${k.label}:${k.value}`).join(", ")} results=${j.results.map((r: { headline: string; coverage: { state: string } }) => `${r.coverage.state}:${r.headline.slice(0, 60)}`).join(" | ")} notes=${JSON.stringify(j.notes).slice(0, 120)}`;
    } catch {}
    line = `${res.status} ${info}`;
  } catch (e) {
    line = `THROW ${(e as Error).message}`;
  }
  console.log(`${method} ${path} ${Math.round(performance.now() - s)}ms :: ${line}`);
}
process.exit(0);

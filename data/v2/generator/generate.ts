/** Entry: pnpm tsx data/v2/generator/generate.ts [--variant=<name>|--all] */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBooks } from "./accounting/books.ts";
import { exportAccounting } from "./accounting/export.ts";
import { buildBudgets, exportBudgets } from "./accounting/budgets.ts";
import { exportCash } from "./accounting/cash.ts";
import { exportDebt } from "./accounting/debt.ts";
import { exportCapital } from "./accounting/capital.ts";
import { exportFees } from "./accounting/fees.ts";
import { exportIntercompany } from "./accounting/intercompany.ts";
import { exportRecoveries } from "./accounting/recoveries.ts";
import { buildStatements, checkStatements, exportStatements } from "./accounting/statements.ts";
import { checkExports, selfCheck, sha } from "./check.ts";
import { VARIANTS, buildModel } from "./model.ts";
import type { Model, VariantName } from "./model/types.ts";
import { modelIndex } from "./model-index.ts";
import { writeDocuments } from "./documents/index.ts";
import { buildTracker } from "./tracker/boards.ts";
import { seedsJson, writeAnswerKey, writeSeedsMd } from "./answer-key.ts";
import { buildIdMap, rewrite } from "./shuffle.ts";
import { calibrateIC, icSummary, signalSummary } from "./seeds/calibrate.ts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative } from "node:path";
import { COA } from "./accounting/coa.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const V2 = join(HERE, "..");

function summary(m: Model): void {
  const active = m.properties.filter((p) => p.status === "active");
  const latest = new Map<string, number>();
  for (const a of m.appraisals) latest.set(a.property, a.value_c);
  const aum = active.reduce((s, p) => s + latest.get(p.code)!, 0);
  const al = m.loans.filter((l) => l.status === "active" || l.status === "matured - unresolved");
  console.log(`  properties ${active.length} active + ${m.properties.length - active.length} disposed; RSF ${(active.reduce((s, p) => s + p.rsf, 0) / 1e6).toFixed(1)}M; AUM $${(aum / 1e11).toFixed(2)}B`);
  console.log(`  tenants ${m.tenants.length}; leases ${m.leases.length} (active ${m.leases.filter((l) => l.status === "active").length}); loans ${m.loans.length} (current ${al.length}); projects ${m.projects.length}; Nov-open ${active.filter((p) => p.last_closed === "2026-10").length}`);
}

function run(name: VariantName): void {
  const t0 = Date.now();
  const m = buildModel(undefined, name);
  const t1 = Date.now();
  const B = buildBooks(m);
  const icTests = calibrateIC(m, B);
  const t2 = Date.now();
  const S = buildStatements(m, B);
  const files: Record<string, string> = { "model-index.json": JSON.stringify(modelIndex(m), null, 1) + "\n", ...exportAccounting(m, B), ...exportStatements(S), ...exportBudgets(buildBudgets(m, B)), ...exportCash(m, B), ...exportDebt(m, B), ...exportCapital(m, B), ...exportFees(B.fees), ...exportIntercompany(m, B), ...exportRecoveries(m, B), ...buildTracker(m, B).files };
  const root = name === "base" ? join(V2, "raw") : join(V2, "variants", name, "raw");
  const checks = [...selfCheck(m, B), ...checkStatements(B, S), ...checkExports(files, B, m), ...icSummary(icTests), ...signalSummary(m, B)];
  const idmap = name === "negative-shuffle" ? buildIdMap(m) : null;
  const rw = (t: string): string => (idmap ? rewrite(t, idmap) : t);
  if (idmap) { m.idmap = Object.fromEntries([...idmap].filter(([k]) => /\d|-/.test(k))); for (const k of Object.keys(files)) { const v = rw(files[k]!); delete files[k]; files[rw(k)] = v; } }
  writeAnswerKey(join(V2, "answer-key"), name, rw(seedsJson(m)));
  if (name === "base") writeSeedsMd(m, join(HERE, "SEEDS.md"));
  rmSync(join(root, "accounting"), { recursive: true, force: true });
  rmSync(join(root, "tracker"), { recursive: true, force: true });
  const list: { path: string; rows: number | null; bytes: number; sha256: string }[] = [];
  for (const [rel, body] of Object.entries(files).sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
    list.push({ path: rel, rows: rel.endsWith(".csv") ? body.split("\n").length - 2 : null, bytes: Buffer.byteLength(body), sha256: sha(body) });
  }
  const noiAccts = COA.filter((a) => a.in_noi).map((a) => a.code);
  const docs = writeDocuments(m, root, (p, i) => -noiAccts.reduce((s, a) => s + (B.ledger.act.get(`${p}|${a}|${i}`) ?? 0), 0));
  if (idmap) for (const f of walk(join(root, "documents"))) {
    const body = readFileSync(f, "utf8");
    const nf = join(root, rw(relative(root, f)));
    rmSync(f);
    mkdirSync(dirname(nf), { recursive: true });
    writeFileSync(nf, rw(body));
  }
  if (idmap) pruneEmpty(join(root, "documents"));
  for (const f of walk(join(root, "documents"))) {
    const buf = readFileSync(f);
    const rel = relative(root, f).split("\\").join("/");
    list.push({ path: rel, rows: rel.endsWith(".csv") ? buf.toString("utf8").split("\n").length - 2 : null, bytes: buf.length, sha256: sha(buf) });
  }
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = {
    company: `${m.company} (synthetic)`, synthetic: true, as_of: m.today, books_closed_through: m.last_closed_all, variant: name, seed: m.seed,
    generated_by: "data/v2/generator/generate.ts",
    notes: ["SYNTHETIC DEMO DATA: every company, person, tenant, lender and figure is fictional.", "Amounts are dollars with 2 decimals; GL debit/credit columns are positive.", "2026-11 is open for properties whose close_calendar status is Open."],
    files: list,
  };
  writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
  const bytes = list.reduce((s, f) => s + f.bytes, 0);
  const gl = list.filter((f) => f.path.includes("/gl/")).reduce((s, f) => s + (f.rows ?? 0), 0);
  console.log(`[${name}] model ${t1 - t0} ms, books ${t2 - t1} ms, total ${Date.now() - t0} ms; ${list.length} files, ${(bytes / 1048576).toFixed(1)} MB; GL rows ${gl}`);
  summary(m);
  for (const s of checks) console.log(`  ${s}`);
  console.log(`  manifest sha256 ${sha(JSON.stringify(list))}`);
  console.log(`  documents ${docs.count} (${(docs.bytes / 1048576).toFixed(1)} MB), document facts ${docs.facts.length}`);
}

function pruneEmpty(dir: string): boolean {
  let empty = true;
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory() && pruneEmpty(p)) rmSync(p, { recursive: true }); else empty = false; }
  return empty;
}
function walk(dir: string): string[] {
  let out: string[] = [];
  try { for (const n of readdirSync(dir).sort()) { const p = join(dir, n); out = statSync(p).isDirectory() ? [...out, ...walk(p)] : [...out, p]; } } catch { /* none */ }
  return out;
}

const args = process.argv.slice(2);
const want: VariantName[] = args.includes("--all") ? ["base", ...VARIANTS] : [(args.find((a) => a.startsWith("--variant="))?.split("=")[1] ?? "base") as VariantName];
for (const n of want) run(n);

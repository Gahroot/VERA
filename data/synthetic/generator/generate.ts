/** Entry: pnpm tsx data/synthetic/generator/generate.ts [--variant=<name>|--all] */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAccounting } from "./accounting.ts";
import { selfCheck } from "./check.ts";
import { buildTracker } from "./tracker.ts";
import { COMPANY, VARIANTS, variant } from "./model.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SYN = join(HERE, "..");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function write(name: string): void {
  const v = variant(name);
  const root = name === "base" ? join(SYN, "raw") : join(SYN, "variants", name, "raw");
  const files: Record<string, string> = { ...buildAccounting(v).files };
  Object.assign(files, buildTracker(v));
  for (const sub of ["accounting", "tracker", "documents"]) rmSync(join(root, sub), { recursive: true, force: true });
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  const docSrc = join(HERE, "documents-src");
  if (existsSync(docSrc)) cpSync(docSrc, join(root, "documents"), { recursive: true });
  const overlay = join(HERE, "overlays", name, "documents");
  if (name !== "base" && existsSync(overlay)) cpSync(overlay, join(root, "documents"), { recursive: true });
  const list = walk(root).filter((p) => !p.endsWith("manifest.json")).map((p) => {
    const buf = readFileSync(p);
    const rel = relative(root, p).split("\\").join("/");
    let rows: number | null = null;
    if (rel.endsWith(".csv")) rows = buf.toString("utf8").trimEnd().split("\n").length - 1;
    else if (rel.endsWith(".json")) { try { rows = JSON.parse(buf.toString("utf8")).items?.length ?? null; } catch { rows = null; } }
    return { path: rel, rows, sha256: createHash("sha256").update(buf).digest("hex") };
  });
  const manifest = {
    company: `${COMPANY} (synthetic)`, synthetic: true, as_of: "2026-11-30", generated_by: "data/synthetic/generator/generate.ts (seed 20261204)",
    variant: name,
    notes: [
      "SYNTHETIC DEMO DATA: every company, person, tenant, lender and figure is fictional.",
      "CSV files carry no comment header; the synthetic marker lives here (and as \"synthetic\": true in tracker JSON).",
      "payables_open_2026-11-30.csv lists invoices open at 2026-11-30 plus 2026 invoices of $100,000 or more already paid (status PAID).",
      "tenant_ledger.csv reconciles to ar_aging_2026-11-30.csv per tenant; unapplied prepayments post to GL 2150 Prepaid Rent, other balances to 1200.",
      "income_statement_monthly.csv amounts are natural-sign (revenue and expense positive); NOI = Revenue - Operating Expense (chart_of_accounts in_noi = Y).",
    ],
    files: list,
  };
  writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const bytes = list.reduce((s, f) => s + statSync(join(root, f.path)).size, 0);
  console.log(`[${name}] ${list.length} files, ${(bytes / 1048576).toFixed(2)} MB -> ${relative(process.cwd(), root)}`);
  selfCheck(root, name);
}

const args = process.argv.slice(2);
const want = args.includes("--all") ? ["base", ...VARIANTS] : [args.find((a) => a.startsWith("--variant="))?.split("=")[1] ?? "base"];
for (const n of want) {
  if (n !== "base" && !(VARIANTS as readonly string[]).includes(n)) throw new Error(`unknown variant ${n}`);
  write(n);
}

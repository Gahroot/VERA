/**
 * Release gate: every material figure VERA's tools produce must match the
 * independently computed ground truth (data/ground-truth/answers*.json,
 * produced by a separate Python code path). Runs the real tools on the base
 * dataset and each variant. Exit 1 on any mismatch.
 *
 *   pnpm tsx scripts/verify-accuracy.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InvestigationResult } from "@vera/investigation";
import { REPO_ROOT, switchDataset } from "../apps/server/src/engine/dataset.js";
import { defaultRegistry } from "../apps/server/src/tools/registry.js";

const registry = defaultRegistry();
const failures: string[] = [];
let passes = 0;

async function run(tool: string, args: Record<string, unknown>): Promise<InvestigationResult> {
  const t = registry.get(tool);
  if (!t) throw new Error(`no tool ${tool}`);
  return t.run(args, { investigationId: `verify-${tool}`, emitStep: () => {} });
}

/** Does any claim carry this value (compared at the claim's own precision, tolerance half a unit of its last digit)? */
function hasValue(r: InvestigationResult, expected: number, what: string, ctx: string) {
  const hit = r.claims.find((c) => {
    if (c.value === undefined || !/^-?\d+(\.\d+)?$/.test(c.value)) return false;
    const dec = c.value.split(".")[1]?.length ?? 0;
    return Math.abs(Number(c.value) - expected) <= 0.5 * 10 ** -dec + 1e-9 && Math.abs(Number(c.value) - expected) <= Math.max(0.005, Math.abs(expected) * 0.0005);
  });
  check(Boolean(hit), `${ctx}: ${what} = ${expected}`, hit ? `claim "${hit.text}" = ${hit.value}` : `no claim with that value (tool ${r.tool})`);
}

function check(ok: boolean, label: string, detail: string) {
  if (ok) passes++;
  else failures.push(`${label} -> ${detail}`);
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  (${detail})`);
}

function spokenNumbersAreClaims(r: InvestigationResult, ctx: string) {
  const values = new Set(r.claims.map((c) => c.value).filter(Boolean));
  // Ignore identifiers (LN-01, PI-55120, T-1001), dates and the question's own window ("90 days", "12 months").
  const text = r.spoken
    .replace(/\b[A-Z]{1,4}(-[A-Z0-9]+)+\b/g, " ")
    .replace(/\b\d{4}-\d{2}(-\d{2})?\b/g, " ")
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}(st|nd|rd|th)?,? \d{4}\b/g, " ")
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b/g, " ")
    .replace(/\b\d+\+? (days?|months?)\b/g, " ");
  const nums = (text.match(/\d[\d,]*(\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, ""));
  const bad = nums.filter((n) => ![...values].some((v) => v === n || Number(v) === Number(n) || (v && Number(v).toFixed(Math.max(0, (n.split(".")[1] ?? "").length)) === n) || (v && Math.abs(Number(v)) >= 1e5 && near(Number(v), Number(n)))));
  check(bad.length === 0, `${ctx}: every number spoken traces to a claim`, bad.length ? `untraced: ${bad.join(", ")}` : `${nums.length} numbers`);
}
// Spoken money is often rounded ("1.72 million"); accept a spoken number that is a rounding of a claim in millions/thousands.
function near(v: number, n: number): boolean {
  return [1e6, 1e3].some((u) => Math.abs(v / u - n) < 0.051 * Math.max(1, Math.abs(n) / 10));
}

const VARIANTS = ["base", "corvane-paid", "extension-signed", "dallas-refi"];
for (const variant of VARIANTS) {
  switchDataset(variant);
  const file = variant === "base" ? "answers.json" : `answers.${variant}.json`;
  const gt = JSON.parse(readFileSync(join(REPO_ROOT, "data/ground-truth", file), "utf8")) as { headline: Record<string, any> };
  const h = gt.headline;
  const v = `[${variant}]`;

  const dallas = await run("property_exposure", { property: "the Dallas property" });
  hasValue(dallas, h.dallas_dscr, "Dallas DSCR", v);
  hasValue(dallas, h.dallas_t12_noi, "Dallas T12 NOI", v);
  hasValue(dallas, h.dallas_t12_debt_service, "Dallas T12 debt service", v);
  const conflictFlagged = dallas.issues.some((i) => i.kind === "conflict" && /matur/i.test(i.text));
  const shouldConflict = h.dallas_maturity.tracker !== h.dallas_maturity.executed_documents;
  check(conflictFlagged === shouldConflict, `${v} Dallas maturity conflict flagged = ${shouldConflict}`, `flagged=${conflictFlagged}`);
  check(dallas.claims.some((c) => c.value === h.dallas_maturity.authoritative || c.text.includes(h.dallas_maturity.authoritative)), `${v} authoritative maturity ${h.dallas_maturity.authoritative} stated`, "");
  spokenNumbersAreClaims(dallas, `${v} property_exposure`);

  const fam = await run("tenant_exposure", { tenant: "Corvane", scenario: "stops_paying" });
  for (const [loan, dscr] of Object.entries(h.corvane_scenario_dscr as Record<string, number>)) hasValue(fam, Number(dscr.toFixed(2)), `Corvane scenario DSCR ${loan}`, v);
  spokenNumbersAreClaims(fam, `${v} tenant_exposure`);

  const ar = await run("receivables_aging", { minDaysOverdue: 91 });
  hasValue(ar, h.ar_91_plus_total, "AR 91+ total", v);
  spokenNumbersAreClaims(ar, `${v} receivables_aging`);

  const mat = await run("debt_maturities", { months: 12 });
  const named = (h.loans_maturing_within_12_months as string[]).every((id) => JSON.stringify(mat.visuals).includes(id));
  const countClaim = mat.claims.find((c) => c.unit === "count" && Number(c.value) === h.loans_maturing_within_12_months.length);
  check(named && Boolean(countClaim), `${v} loans maturing within 12 months = ${h.loans_maturing_within_12_months.join(", ")}`, countClaim ? `count claim ${countClaim.value}` : "count claim missing or loans not shown");
  spokenNumbersAreClaims(mat, `${v} debt_maturities`);

  const rec = await run("reconcile_rent_roll_to_gl", { period: "2026-11", property: "Dallas" });
  hasValue(rec, h.dallas_rent_roll_vs_gl_2026_11, "Dallas rent roll vs GL (Nov 2026)", v);

  const cost = await run("cost_anomalies", {});
  hasValue(cost, h.tampa_capital_in_opex, "Tampa capital-in-opex", v);
  for (const [ref, amt] of h.duplicate_postings as [string, number][]) {
    hasValue(cost, amt, `duplicate posting ${ref}`, v);
  }
  spokenNumbersAreClaims(cost, `${v} cost_anomalies`);
}

console.log(`\n${passes} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join("\n"));
  process.exit(1);
}

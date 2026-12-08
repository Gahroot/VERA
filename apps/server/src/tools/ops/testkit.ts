/** Test helpers for the operations tools: raw-file reads and result invariants. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { InvestigationResult } from "@vera/investigation";
import { csvObjects } from "../../engine/csv.js";
import { REPO_ROOT } from "../../engine/dataset.js";
import type { ToolContext, VeraTool } from "../registry.js";

export const RAW = join(REPO_ROOT, "data/synthetic/raw");
export const raw = (rel: string, root = RAW) => csvObjects(readFileSync(join(root, rel), "utf8")).rows.map((r) => r as unknown as Record<string, string>);
/** Exact cents as bigint, independent of the engine's decimal. */
export const cents = (v: string | undefined): bigint => {
  const s = (v ?? "").trim();
  if (!s) return 0n;
  const neg = s.startsWith("-");
  const [i, f = ""] = s.replace("-", "").split(".");
  const c = BigInt(i!) * 100n + BigInt((f + "00").slice(0, 2));
  return neg ? -c : c;
};
export const toUsd = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
};

export async function runTool(tool: VeraTool, args: Record<string, unknown>) {
  const steps: string[] = [];
  const ctx: ToolContext = { investigationId: "test", emitStep: (l) => steps.push(l) };
  const result = await tool.run(args, ctx);
  return { result, steps };
}

/** Contract checks every ops result must pass. */
export function checkResult(r: InvestigationResult) {
  expect(r.visuals.length).toBeGreaterThanOrEqual(3);
  expect(r.headline.length).toBeGreaterThan(0);
  expect(r.spoken.replace(/\b(Inc|Co|Corp|Ltd|L\.P|P\.A|No)\./g, "$1").split(/(?<=[.?!])\s+/).length, r.spoken).toBeLessThanOrEqual(3);
  const ev = new Set(r.evidence.map((e) => e.id));
  const claimIds = new Set(r.claims.map((c) => c.id));
  const calcIds = new Set(r.calcs.map((c) => c.id));
  for (const c of r.claims) {
    for (const id of c.evidenceIds) expect(ev.has(id), `claim ${c.id} cites ${id}`).toBe(true);
    if (c.kind === "computed") expect(c.calcId && calcIds.has(c.calcId), `computed claim ${c.id} has a calc`).toBeTruthy();
    if (c.value !== undefined && c.kind !== "assumption" && c.unit !== "count") expect(c.evidenceIds.length + (c.calcId ? 1 : 0), `claim ${c.id} has evidence`).toBeGreaterThan(0);
  }
  for (const i of r.issues) for (const id of i.evidenceIds) expect(ev.has(id)).toBe(true);
  for (const v of r.visuals) {
    const refs = JSON.stringify(v).match(/"claimId":"([^"]+)"/g) ?? [];
    for (const m of refs) expect(claimIds.has(m.slice(11, -1)), `visual ${v.id} ${m}`).toBe(true);
  }
  // Every number spoken is a claim value.
  const values = new Set(r.claims.flatMap((c) => (c.value ? [norm(c.value)] : [])));
  for (const m of r.spoken.matchAll(/(?<![\w-])-?\$?\d[\d,]*(?:\.\d+)?/g)) expect(values.has(norm(m[0])), `spoken number ${m[0]} in claims`).toBe(true);
}
const norm = (s: string) => {
  const n = s.replace(/[$,]/g, "");
  return n.includes(".") ? n.replace(/0+$/, "").replace(/\.$/, "") : n;
};

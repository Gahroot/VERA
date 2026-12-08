/** reconcile_rent_roll_to_gl on v2: rent roll base rent vs base rent billed in the GL, lease by lease, for one month. */
import type { InvestigationResult, Tone } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { pickProperty, properties, propertyNotPinned, s, sqlStr, strArg, V2Builder } from "./common.js";

export async function runReconcileRentRollV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("reconcile_rent_roll_to_gl", ctx);
  const question = strArg(args.question) || "Does the rent roll agree with the GL?";
  const pick = pickProperty(b, strArg(args.property));
  if (pick.state === "many" || pick.state === "not_found") return propertyNotPinned(b, question, pick);
  const closed = s(b.sql("SELECT max(period) AS p FROM close_status WHERE status_at_as_of = 'closed'").rows[0]?.p);
  const period = /^\d{4}-\d{2}$/.test(strArg(args.period)) ? strArg(args.period) : closed || s(b.sql("SELECT max(month) AS p FROM rent_roll").rows[0]?.p);
  const scope = pick.state === "one" ? ` AND property_code = ${sqlStr(pick.p.code)}` : "";
  const baseAcct = s(b.sql("SELECT CAST(account AS TEXT) AS a FROM chart_of_accounts WHERE lower(account_name) = 'base rent'").rows[0]?.a) || "4000";
  ctx.emitStep(`Reading the ${period} rent roll`, "accounting");
  const rr = b.sql(`SELECT min(_lid) AS _lid, lease_id, property_code, max(tenant_name) AS tenant, sum(monthly_base_rent) AS rent FROM rent_roll WHERE month = ${sqlStr(period)} AND lower(status) = 'occupied' AND lease_id IS NOT NULL${scope} GROUP BY lease_id, property_code`, 50_000);
  ctx.emitStep(`Reading base rent billed in the GL (account ${baseAcct})`, "accounting");
  const gl = b.sql(`SELECT min(_lid) AS _lid, lease_id, property_code, sum(COALESCE(credit,0)) - sum(COALESCE(debit,0)) AS billed FROM gl WHERE period = ${sqlStr(period)} AND CAST(account AS TEXT) = ${sqlStr(baseAcct)}${scope} GROUP BY lease_id, property_code`, 50_000);
  // grain: lease by lease when the GL carries lease ids; otherwise property by property (billing posted in total)
  const byLease = gl.rows.some((r) => s(r.lease_id));
  if (!byLease) {
    const group = <T extends { rows: Record<string, unknown>[]; ev: string[][] }>(src: T, val: string) => {
      const m = new Map<string, { row: Record<string, unknown>; ev: string[] }>();
      src.rows.forEach((r, i) => {
        const k = s(r.property_code);
        const e = m.get(k) ?? { row: { lease_id: `${k} (all leases)`, property_code: k, tenant: "", [val]: 0 }, ev: [] };
        e.row[val] = Number(e.row[val]) + Number(r[val] ?? 0);
        e.ev.push(...(src.ev[i] ?? []).slice(0, 1));
        m.set(k, e);
      });
      src.rows.splice(0, src.rows.length, ...[...m.values()].map((x) => x.row));
      src.ev.splice(0, src.ev.length, ...[...m.values()].map((x) => x.ev.slice(0, 20)));
    };
    group(rr, "rent");
    group(gl, "billed");
    for (const r of gl.rows) r.lease_id = `${s(r.property_code)} (all leases)`;
  }
  const glBy = new Map(gl.rows.map((r, i) => [`${s(r.lease_id)}|${s(r.property_code)}`, { v: D(Number(r.billed).toFixed(2)), ev: gl.ev[i] ?? [] }]));
  const seen = new Set<string>();
  const rows = rr.rows.map((r, i) => {
    const k = `${s(r.lease_id)}|${s(r.property_code)}`;
    seen.add(k);
    const g = glBy.get(k);
    const roll = D(Number(r.rent ?? 0).toFixed(2));
    const billed = g?.v ?? ZERO;
    return { lease: s(r.lease_id), property: s(r.property_code), tenant: s(r.tenant), roll, billed, diff: billed.subtract(roll), ev: [...(rr.ev[i] ?? []), ...(g?.ev ?? [])] };
  });
  gl.rows.forEach((r, i) => {
    const k = `${s(r.lease_id)}|${s(r.property_code)}`;
    if (seen.has(k)) return;
    const billed = D(Number(r.billed).toFixed(2));
    rows.push({ lease: s(r.lease_id) || "(no lease id)", property: s(r.property_code), tenant: "", roll: ZERO, billed, diff: billed, ev: gl.ev[i] ?? [] });
  });
  const rrTotal = sum(rows.map((r) => r.roll));
  const glTotal = sum(rows.map((r) => r.billed));
  const diffs = rows.filter((r) => !r.diff.isZero()).sort((a, c) => c.diff.abs().compare(a.diff.abs()));
  const unavailable = !rr.rows.length || !gl.rows.length;
  const unit = byLease ? "leases" : "properties";
  if (!byLease && gl.rows.length) b.issue("partial", "info", `The GL posts base rent per property, not per lease, for ${period}; the comparison is property by property.`);
  const rrId = b.claim("computed", `Rent roll base rent ${period}: ${usd(rrTotal)} (${rr.rows.length} ${byLease ? "occupied leases" : "properties"})`, { value: usd(rrTotal), unit: "USD", evidenceIds: rr.ev.slice(0, 30).flat() });
  const glId = b.claim("computed", `GL base rent billed ${period} (account ${baseAcct}, credits − debits): ${usd(glTotal)}`, { value: usd(glTotal), unit: "USD", evidenceIds: gl.ev.slice(0, 30).flat() });
  const diffTotal = glTotal.subtract(rrTotal);
  const diffId = b.computed(`GL − rent roll for ${period}: ${usd(diffTotal)} across ${diffs.length} ${unit}`, { label: "Difference", formula: "GL base rent billed − rent roll base rent", definition: "Lease by lease, same month.", period, inputs: diffs.slice(0, 30).map((d) => ({ label: `${d.lease} (${d.property})`, value: usd(d.diff), unit: "USD" as const, evidenceIds: d.ev })), result: usd(diffTotal), unit: "USD", excluded: diffs.length > 30 ? [{ label: `${diffs.length - 30} smaller differences`, reason: "summed, not listed" }] : [] });
  if (unavailable) b.issue("missing", "material", `${!rr.rows.length ? "No rent roll" : "No base rent in the GL"} for ${period}: the reconciliation is unavailable, not zero.`);
  for (const d of diffs.slice(0, 5)) b.issue("conflict", "watch", `${d.lease} (${d.property}): rent roll ${usd(d.roll)}, GL billed ${usd(d.billed)}, difference ${usd(d.diff)}. The cause is not established.`, d.ev);
  const names = new Map(properties(b).map((p) => [p.code, p.name]));
  b.visual({ type: "kpis", id: b.vid(), title: `Rent roll vs GL, ${period}`, tiles: [{ label: "Rent roll base rent", value: usd(rrTotal), unit: "USD", claimId: rrId }, { label: "GL base rent billed", value: usd(glTotal), unit: "USD", claimId: glId }, { label: "Difference", value: usd(diffTotal), unit: "USD", tone: diffTotal.isZero() ? "good" : "risk", claimId: diffId }, { label: byLease ? "Leases that differ" : "Properties that differ", value: String(diffs.length), unit: "count", tone: diffs.length ? "watch" : "good", claimId: diffId }] });
  b.visual({ type: "bars", id: b.vid(), title: `Largest ${byLease ? "lease" : "property"} differences (GL − rent roll)`, unit: "USD", bars: diffs.slice(0, 12).map((d) => ({ label: `${d.lease} · ${d.property}`, value: usd(d.diff), tone: "watch" as Tone })) });
  b.visual({ type: "table", id: b.vid(), title: byLease ? "Leases that differ" : "Properties that differ", columns: [{ key: "lease", label: "Lease" }, { key: "tenant", label: "Tenant" }, { key: "property", label: "Property" }, { key: "roll", label: "Rent roll", unit: "USD" }, { key: "billed", label: "GL billed", unit: "USD" }, { key: "diff", label: "Difference", unit: "USD" }], rows: diffs.slice(0, 60).map((d) => ({ lease: d.lease, tenant: d.tenant, property: names.get(d.property) ?? d.property, roll: usd(d.roll), billed: usd(d.billed), diff: usd(d.diff) })) });
  b.visual({ type: "explainer", id: b.vid(), title: "How the difference is built", steps: [{ label: "Rent roll base rent", value: usd(rrTotal), unit: "USD", op: "start", claimId: rrId }, ...diffs.slice(0, 10).map((d) => ({ label: d.lease, value: usd(d.diff), unit: "USD" as const, op: "add" as const, evidenceIds: d.ev })), ...(diffs.length > 10 ? [{ label: `${diffs.length - 10} more ${unit}`, value: usd(sum(diffs.slice(10).map((d) => d.diff))), unit: "USD" as const, op: "add" as const }] : []), { label: "GL base rent billed", value: usd(glTotal), unit: "USD", op: "result", claimId: glId }] });
  const where = pick.state === "one" ? ` at ${pick.p.name}` : "";
  return b.finish({
    question,
    entities: pick.state === "one" ? [{ id: pick.p.code, label: pick.p.name, kind: "property" }] : [],
    period,
    headline: unavailable ? `Rent roll vs GL${where} unavailable for ${period}` : diffs.length ? `Rent roll and GL differ by ${usd(diffTotal)}${where} for ${period} (${diffs.length} ${unit})` : `Rent roll and GL agree${where} for ${period}`,
    spoken: unavailable ? `I can't reconcile ${period}: one side is missing.` : diffs.length ? `For ${period}, the GL billed ${speakUsd(usd(glTotal))} of base rent against ${speakUsd(usd(rrTotal))} on the rent roll; ${diffs.length} ${unit} differ.` : `For ${period}, the rent roll and the GL agree at ${speakUsd(usd(rrTotal))}.`,
    coverage: unavailable ? { state: "unavailable", note: "One side of the reconciliation is missing." } : { state: "complete", note: `Every occupied lease and every base-rent GL line compared, by ${byLease ? "lease" : "property"}.` },
    followUps: diffs.slice(0, 1).map((d) => `Show ${d.lease}'s lease and GL entries`),
  });
}

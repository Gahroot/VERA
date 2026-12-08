/** leasing_occupancy on v2: occupancy (store metric) a year apart, move-outs, rollover from the rent roll, renewal claims from the pipeline. */
import type { InvestigationResult, Tone } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { runMetric } from "../../store/metrics.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { addMonths, daysBetween, inSql, pickProperty, properties, propertyNotPinned, s, sqlStr, strArg, V2Builder } from "./common.js";

const minusYear = (m: string) => addMonths(`${m}-01`, -12).slice(0, 7);

export async function runLeasingOccupancyV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("leasing_occupancy", ctx);
  const question = strArg(args.question) || "Why is occupancy declining, and what leases are about to roll?";
  const hz = Number(args.horizonDays);
  const horizon = Number.isInteger(hz) && hz >= 1 && hz <= 1095 ? hz : 365;
  const pick = pickProperty(b, strArg(args.property));
  if (pick.state === "many" || pick.state === "not_found") return propertyNotPinned(b, question, pick);
  const asOf = b.asOf;
  const names = new Map(properties(b).map((p) => [p.code, p.name]));
  ctx.emitStep("Reading the rent rolls: occupancy now and a year ago", "accounting");
  const now = runMetric(b.store, b.access, { metric: "occupancy" });
  const endMonth = now.period.slice(0, 7);
  const startMonth = minusYear(endMonth);
  const before = runMetric(b.store, b.access, { metric: "occupancy", month: startMonth });
  b.evidence(now.evidence);
  b.evidence(before.evidence);
  const occ = (r: typeof now, code: string) => r.rows.find((x) => x.key === code);
  // focus: the property asked about, else the biggest decline in physical occupancy
  let focus = pick.state === "one" ? pick.p.code : null;
  if (!focus) {
    let worst = 0;
    for (const r of now.rows) {
      if (r.key === "TOTAL") continue;
      const a = occ(before, r.key);
      if (!a?.values.physical_occupancy_pct || !r.values.physical_occupancy_pct) continue;
      const d = Number(r.values.physical_occupancy_pct) - Number(a.values.physical_occupancy_pct);
      if (d < worst) (worst = d), (focus = r.key);
    }
  }
  const fEnd = focus ? occ(now, focus) : null;
  const fStart = focus ? occ(before, focus) : null;
  let startId: string | null = null;
  let endId: string | null = null;
  let deltaId: string | null = null;
  if (focus && fEnd?.values.physical_occupancy_pct && fStart?.values.physical_occupancy_pct) {
    startId = b.claim("computed", `${names.get(focus)} physical occupancy ${startMonth}: ${fStart.values.physical_occupancy_pct}%`, { value: fStart.values.physical_occupancy_pct, unit: "pct", evidenceIds: fStart.evidenceIds });
    endId = b.claim("computed", `${names.get(focus)} physical occupancy ${endMonth}: ${fEnd.values.physical_occupancy_pct}%`, { value: fEnd.values.physical_occupancy_pct, unit: "pct", evidenceIds: fEnd.evidenceIds });
    const delta = D(fEnd.values.physical_occupancy_pct).subtract(D(fStart.values.physical_occupancy_pct)).toFixed(1);
    deltaId = b.computed(`${names.get(focus)} occupancy change ${startMonth} → ${endMonth}: ${delta} points`, { label: "Occupancy change", formula: "occupancy end − occupancy start", definition: now.definition, period: `${startMonth} to ${endMonth}`, inputs: [{ label: startMonth, value: fStart.values.physical_occupancy_pct, unit: "pct", evidenceIds: fStart.evidenceIds }, { label: endMonth, value: fEnd.values.physical_occupancy_pct, unit: "pct", evidenceIds: fEnd.evidenceIds }], result: delta, unit: "pct", excluded: [] });
  }

  ctx.emitStep("Reading move-outs and the leasing pipeline", "tracker");
  const scope = pick.state === "one" ? ` AND property_code = ${sqlStr(pick.p.code)}` : "";
  // move-outs: leases occupied on the start rent roll and no longer occupied on the latest one (vacated, not renewed)
  const outs = focus
    ? b.sql(`SELECT a._lid, a.lease_id, COALESCE(a.tenant_name, a.tenant_id) AS tenant_id, a.property_code, a.area_sf, COALESCE(l.move_out, a.lease_to) AS move_out FROM rent_roll a LEFT JOIN leases l ON l.lease_id = a.lease_id WHERE a.month = ${sqlStr(startMonth)} AND a.property_code = ${sqlStr(focus)} AND lower(a.status) = 'occupied' AND a.lease_id NOT IN (SELECT lease_id FROM rent_roll WHERE month = ${sqlStr(endMonth)} AND property_code = ${sqlStr(focus)} AND lower(status) = 'occupied' AND lease_id IS NOT NULL)`)
    : { rows: [], ev: [] };
  const outSf = sum(outs.rows.map((r) => D(s(r.area_sf) || "0")));
  const outId = outs.rows.length ? b.claim("fact", `${outs.rows.length} move-out(s) at ${focus} since ${startMonth}: ${outSf.toFixed(0)} SF`, { value: outSf.toFixed(0), unit: "sf", evidenceIds: outs.ev.flat() }) : null;

  ctx.emitStep(`Finding leases that expire within ${horizon} days`, "accounting");
  const horizonEnd = new Date(Date.parse(`${asOf}T00:00:00Z`) + horizon * 86_400_000).toISOString().slice(0, 10);
  const rr = b.sql(`SELECT _lid, property_code, lease_id, tenant_id, tenant_name, area_sf, monthly_base_rent, lease_to FROM rent_roll WHERE month = ${sqlStr(endMonth)} AND lower(status) = 'occupied'${scope}`, 20000);
  const rolls = rr.rows
    .map((r, i) => ({ lease: s(r.lease_id), tenant: s(r.tenant_name) || s(r.tenant_id), property: s(r.property_code), end: s(r.lease_to).slice(0, 10), sf: D(s(r.area_sf) || "0"), annual: D(s(r.monthly_base_rent) || "0").multiply("12"), monthly: D(s(r.monthly_base_rent) || "0"), ev: rr.ev[i] ?? [] }))
    .filter((r) => r.end && r.end > asOf && r.end <= horizonEnd)
    .map((r) => ({ ...r, days: daysBetween(asOf, r.end) }))
    .sort((a, c) => a.end.localeCompare(c.end));
  const pipe = rolls.length ? b.sql(`SELECT _lid, lease_id, stage, deal_type FROM leasing_pipeline WHERE lease_id IN ${inSql([...new Set(rolls.map((r) => r.lease))])}`) : { rows: [], ev: [] };
  const stageBy = new Map(pipe.rows.map((r, i) => [s(r.lease_id), { stage: s(r.stage), ev: pipe.ev[i] ?? [] }]));
  const unverified = rolls.filter((r) => /renew|verbal|loi/i.test(stageBy.get(r.lease)?.stage ?? "") && !/executed|commenced/i.test(stageBy.get(r.lease)?.stage ?? ""));
  for (const u of unverified) b.issue("unverified", "watch", `${u.tenant} (${u.lease}): tracker says “${stageBy.get(u.lease)!.stage}”, but no executed renewal is recorded.`, [...u.ev, ...stageBy.get(u.lease)!.ev]);
  const windows = [90, 180, 365, horizon].filter((w, i, a) => w <= horizon && a.indexOf(w) === i).sort((a, c) => a - c);
  const windowClaims = windows.map((w) => {
    const inW = rolls.filter((r) => r.days <= w);
    const total = sum(inW.map((r) => r.annual));
    return { w, count: inW.length, total, id: b.computed(`Annual base rent expiring within ${w} days: ${usd(total)} (${inW.length} leases)`, { label: `Rent expiring ≤ ${w} days`, formula: "Σ 12 × monthly base rent of occupied leases expiring in the window", definition: "Latest rent roll at or before as-of.", period: `${asOf} +${w} days`, inputs: inW.slice(0, 40).map((r) => ({ label: `${r.lease} ${r.tenant}`, value: usd(r.annual), unit: "USD" as const, evidenceIds: r.ev })), result: usd(total), unit: "USD", excluded: inW.length > 40 ? [{ label: `${inW.length - 40} more leases`, reason: "summed, not listed" }] : [] }) };
  });
  // concentration: share of each property's in-place rent expiring within the horizon
  const inPlace = new Map<string, ReturnType<typeof D>>();
  for (const r of rr.rows) inPlace.set(s(r.property_code), (inPlace.get(s(r.property_code)) ?? ZERO).add(D(s(r.monthly_base_rent) || "0")));
  const rolling = new Map<string, ReturnType<typeof D>>();
  for (const r of rolls) rolling.set(r.property, (rolling.get(r.property) ?? ZERO).add(r.monthly));
  const conc = [...rolling].filter(([code]) => inPlace.get(code)?.compare(ZERO) === 1).map(([code, v]) => {
    const share = v.multiply("100").divide(inPlace.get(code)!, { scale: 12 }).toFixed(1, "half-up");
    return { code, share, high: Number(share) >= 25, id: b.claim("computed", `${code}: ${share}% of in-place base rent expires within ${horizon} days`, { value: share, unit: "pct" }) };
  }).sort((a, c) => Number(c.share) - Number(a.share));

  b.visual({ type: "timeline", id: b.vid(), title: `Lease events: move-outs and expiries in the next ${horizon} days`, events: [...outs.rows.map((r, i) => ({ date: s(r.move_out).slice(0, 10), label: `${s(r.tenant_id)} moved out · ${s(r.area_sf)} SF`, tone: "risk" as Tone, evidenceIds: outs.ev[i] ?? [] })), ...rolls.slice(0, 20).map((r) => ({ date: r.end, label: `${r.tenant} (${r.property}) expires · ${r.sf.toFixed(0)} SF · ${usd(r.annual)}/yr`, tone: (r.days <= 90 ? "risk" : r.days <= 180 ? "watch" : "neutral") as Tone, evidenceIds: r.ev }))].sort((a, c) => a.date.localeCompare(c.date)) });
  b.visual({ type: "bars", id: b.vid(), title: "Annual base rent expiring (cumulative windows)", unit: "USD", bars: windowClaims.map((w) => ({ label: `≤ ${w.w} days (${w.count} leases)`, value: usd(w.total), tone: (w.w <= 90 ? "risk" : "watch") as Tone, claimId: w.id })) });
  b.visual({ type: "table", id: b.vid(), title: `Leases expiring within ${horizon} days`, columns: [{ key: "lease", label: "Lease" }, { key: "tenant", label: "Tenant" }, { key: "property", label: "Property" }, { key: "end", label: "Expires", unit: "date" }, { key: "days", label: "Days", unit: "days" }, { key: "sf", label: "Area", unit: "sf" }, { key: "annual", label: "Annual rent (12 × monthly)", unit: "USD" }, { key: "status", label: "Renewal evidence" }], rows: rolls.slice(0, 200).map((r) => ({ lease: r.lease, tenant: r.tenant, property: r.property, end: r.end, days: String(r.days), sf: r.sf.toFixed(0), annual: usd(r.annual), status: stageBy.get(r.lease) ? `tracker: “${stageBy.get(r.lease)!.stage}”` : "nothing in the pipeline" })) });
  if (conc.length) b.visual({ type: "bars", id: b.vid(), title: `Rollover concentration (share of in-place rent expiring within ${horizon} days)`, unit: "pct", bars: conc.slice(0, 8).map((c) => ({ label: `${names.get(c.code) ?? c.code} (${c.code})`, value: c.share, tone: (c.high ? "risk" : "neutral") as Tone, claimId: c.id })) });
  if (focus && startId && endId && fStart && fEnd) b.visual({ type: "kpis", id: b.vid(), title: `${names.get(focus)} at a glance`, tiles: [{ label: `Occupancy ${startMonth}`, value: fStart.values.physical_occupancy_pct!, unit: "pct", claimId: startId }, { label: `Occupancy ${endMonth}`, value: fEnd.values.physical_occupancy_pct!, unit: "pct", tone: Number(fEnd.values.physical_occupancy_pct) < Number(fStart.values.physical_occupancy_pct) ? "risk" : "good", claimId: endId }, ...(deltaId ? [{ label: "Change (points)", value: D(fEnd.values.physical_occupancy_pct!).subtract(D(fStart.values.physical_occupancy_pct!)).toFixed(1), unit: "pct" as const, tone: "risk" as Tone, claimId: deltaId }] : []), { label: "Moved out", value: outSf.toFixed(0), unit: "sf", tone: "risk", ...(outId ? { claimId: outId } : {}) }, { label: "Unverified renewals", value: String(unverified.length), unit: "count", tone: unverified.length ? "watch" : "good" }] });

  const w = windowClaims.at(-1);
  const parts: string[] = [];
  if (focus && fStart && fEnd && startId) parts.push(`${names.get(focus)} went from ${fStart.values.physical_occupancy_pct}% to ${fEnd.values.physical_occupancy_pct}% occupied${outs.rows.length ? `, with ${outs.rows.length} move-out${outs.rows.length > 1 ? "s" : ""}, ${outSf.toFixed(0)} square feet in all` : ""}.`);
  if (unverified[0]) parts.push(`The tracker shows ${unverified[0].tenant} as renewing, but no executed renewal is recorded.`);
  if (w) parts.push(`${speakUsd(usd(w.total))} of annual rent expires in the next ${w.w} days.`);
  return b.finish({
    question,
    entities: [...(focus ? [{ id: focus, label: names.get(focus) ?? focus, kind: "property" }] : []), ...unverified.map((u) => ({ id: u.lease, label: u.tenant, kind: "lease" }))],
    period: `${startMonth} to ${endMonth}; rollover ${asOf} +${horizon} days`,
    headline: focus && startId ? `${names.get(focus)} occupancy ${fStart!.values.physical_occupancy_pct}% → ${fEnd!.values.physical_occupancy_pct}%${outs.rows.length ? `: ${outs.rows.length} move-out(s), ${outSf.toFixed(0)} SF` : ""}${unverified.length ? `; ${unverified.length} renewal claim(s) unverified` : ""}` : "Occupancy and rollover",
    spoken: parts.slice(0, 3).join(" ") || "No occupancy change or rollover to report.",
    coverage: now.flags.length ? { state: "partial", note: `Store flags: ${now.flags.join(", ")}.` } : undefined,
    followUps: [...(unverified[0] ? [`What's the rent at risk if ${unverified[0].tenant} leaves?`] : []), "Show the leasing pipeline for the vacant space", "Which properties have the most rollover next year?"],
  });
}

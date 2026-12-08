/** receivables_aging on v2: the store's aging metric (latest report ≤ as-of; credits never netted). */
import type { InvestigationResult, Tone } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { runMetric } from "../../store/metrics.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { pickProperty, propertyNotPinned, s, strArg, V2Builder } from "./common.js";

const BUCKETS = [
  { key: "b0_30", label: "0–30" },
  { key: "b31_60", label: "31–60" },
  { key: "b61_90", label: "61–90" },
  { key: "b91_plus", label: "91+" },
] as const;

export async function runReceivablesAgingV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("receivables_aging", ctx);
  const question = strArg(args.question) || "Who owes us money, and what's more than 90 days overdue?";
  const t = Number(args.minDaysOverdue);
  const threshold = t === 0 || t === 31 || t === 61 || t === 91 ? t : 91;
  const pick = pickProperty(b, strArg(args.property));
  if (pick.state === "many" || pick.state === "not_found") return propertyNotPinned(b, question, pick);
  const props = pick.state === "one" ? [pick.p.code] : undefined;
  ctx.emitStep("Reading the latest receivables aging report", "accounting");
  const m = runMetric(b.store, b.access, { metric: "aging", properties: props, min_days_past_due: threshold });
  b.evidence(m.evidence);
  const reportDate = m.period;
  const rows = m.rows.filter((r) => r.key !== "TOTAL").map((r) => ({
    tenantId: s(r.values.tenant_id),
    name: s(r.values.tenant_name) || s(r.values.tenant_id),
    property: s(r.values.property_code),
    owed: BUCKETS.map((bk) => D(r.values[bk.key] ?? "0")),
    credit: D(r.values.credit_balance ?? "0"),
    exposure: D(r.values.overdue ?? "0"),
    ev: r.evidenceIds,
  }));
  if (!rows.length) {
    const c = b.claim("fact", "No receivables aging report at or before the as-of date", { value: "0", unit: "count" });
    b.issue("missing", "material", "No receivables aging report exists in the accounting exports.");
    b.visual({ type: "kpis", id: b.vid(), title: "Receivables aging", tiles: [{ label: "Aging reports found", value: "0", unit: "count", tone: "watch", claimId: c }] });
    b.visual({ type: "explainer", id: b.vid(), title: "Why there is no figure", steps: [{ label: "Looked for an AR aging export", op: "start" }, { label: "None found: missing, not zero", op: "result" }] });
    return b.finish({ question, entities: [], period: b.asOf, headline: "No receivables aging report in the data", spoken: "There's no receivables aging report in the data, so I can't say who owes what.", followUps: [], coverage: { state: "unavailable", note: "No aging report." } });
  }
  ctx.emitStep(`Ranking ${rows.length} tenant balances`, "accounting");
  const pos = (d: ReturnType<typeof D>) => d.compare(ZERO) > 0;
  const ranked = rows.filter((r) => pos(r.exposure)).sort((a, c) => c.exposure.compare(a.exposure) || a.tenantId.localeCompare(c.tenantId));
  const label = threshold === 0 ? "Total owed" : `${threshold}+ days overdue`;
  const overdue = sum(ranked.map((r) => r.exposure));
  const where = pick.state === "one" ? ` at ${pick.p.name}` : "";
  const tenantClaims = new Map<string, string>();
  for (const r of ranked) tenantClaims.set(r.tenantId + r.property, b.claim("fact", `${r.name} (${r.property}) owes ${usd(r.exposure)} ${threshold === 0 ? "in total" : `${threshold}+ days past due`}`, { value: usd(r.exposure), unit: "USD", evidenceIds: r.ev }));
  const overdueId = b.computed(`${label}${where}: ${usd(overdue)} across ${ranked.length} tenants`, { label, formula: `sum of each tenant's positive buckets at or beyond ${threshold} days`, definition: m.definition, period: `aging at ${reportDate}`, inputs: ranked.slice(0, 60).map((r) => ({ label: `${r.name} · ${r.property}`, value: usd(r.exposure), unit: "USD" as const, evidenceIds: r.ev })), result: usd(overdue), unit: "USD", excluded: ranked.length > 60 ? [{ label: `${ranked.length - 60} smaller balances`, reason: "summed but not listed" }] : [] });
  const bucketTotals = BUCKETS.map((bk, i) => {
    const v = sum(rows.map((r) => (pos(r.owed[i]!) ? r.owed[i]! : ZERO)));
    return { v, id: b.claim("computed", `${bk.label} days bucket: ${usd(v)} owed (positive balances only)`, { value: usd(v), unit: "USD", evidenceIds: rows.filter((r) => pos(r.owed[i]!)).slice(0, 40).flatMap((r) => r.ev) }) };
  });
  const totalOwed = sum(bucketTotals.map((x) => x.v));
  const totalOwedId = b.claim("computed", `Total owed${where}: ${usd(totalOwed)} (sum of positive buckets; credits not netted)`, { value: usd(totalOwed), unit: "USD" });
  const creditRows = rows.filter((r) => r.credit.compare(ZERO) < 0);
  const totalCredit = sum(creditRows.map((r) => r.credit));
  const creditId = b.claim("computed", `Credit balances: ${usd(totalCredit)} across ${creditRows.length} tenants, reported separately`, { value: usd(totalCredit), unit: "USD", evidenceIds: creditRows.slice(0, 40).flatMap((r) => r.ev) });
  const top = ranked[0];
  const topShare = top && pos(overdue) ? top.exposure.multiply("100").divide(overdue, { scale: 12 }).toFixed(1, "half-up") : null;
  const topShareId = top && topShare ? b.computed(`${top.name} is ${topShare}% of ${label.toLowerCase()}`, { label: "Top tenant share", formula: "top tenant exposure ÷ total × 100", definition: "Share of the overdue total.", period: `aging at ${reportDate}`, inputs: [{ label: top.name, value: usd(top.exposure), unit: "USD", evidenceIds: top.ev }, { label, value: usd(overdue), unit: "USD", evidenceIds: [] }], result: topShare, unit: "pct", excluded: [] }) : null;

  b.visual({ type: "kpis", id: b.vid(), title: `Receivables at ${reportDate}`, tiles: [{ label: "Total owed", value: usd(totalOwed), unit: "USD", claimId: totalOwedId }, ...(threshold !== 91 ? [{ label, value: usd(overdue), unit: "USD" as const, tone: "watch" as Tone, claimId: overdueId }] : []), { label: "91+ days", value: usd(bucketTotals[3]!.v), unit: "USD", tone: "risk", claimId: bucketTotals[3]!.id }, { label: "Credits (not netted)", value: usd(totalCredit), unit: "USD", tone: "neutral", claimId: creditId }, { label: "Tenants overdue", value: String(ranked.length), unit: "count", claimId: overdueId }] });
  b.visual({ type: "bars", id: b.vid(), title: `Tenants ranked by ${label.toLowerCase()}`, unit: "USD", bars: ranked.slice(0, 12).map((r, i) => ({ label: `${r.name} · ${r.property}`, value: usd(r.exposure), tone: i === 0 ? "risk" : "watch", claimId: tenantClaims.get(r.tenantId + r.property)! })) });
  const heat = [...rows].sort((a, c) => sum(c.owed).compare(sum(a.owed)) || a.tenantId.localeCompare(c.tenantId)).slice(0, 14);
  b.visual({ type: "heatmap", id: b.vid(), title: "Tenants × aging buckets (credits shown in their own column)", unit: "USD", rows: heat.map((r) => `${r.name} · ${r.property}`), columns: [...BUCKETS.map((bk) => bk.label), "Credit"], cells: heat.map((r) => [...r.owed.map((v) => (v.isZero() ? null : usd(v))), r.credit.compare(ZERO) < 0 ? usd(r.credit) : null]), tones: heat.map((r) => [...r.owed.map((v, i) => (v.isZero() ? null : i === 3 ? "risk" : i >= 1 ? "watch" : "neutral")), r.credit.compare(ZERO) < 0 ? "good" : null] as (Tone | null)[]) });
  if (top && topShareId) b.visual({ type: "share", id: b.vid(), title: `Concentration of ${label.toLowerCase()}`, unit: "USD", total: usd(overdue), slices: [{ label: top.name, value: usd(top.exposure), tone: "risk", claimId: topShareId }, ...ranked.slice(1, 5).map((r) => ({ label: r.name, value: usd(r.exposure), tone: "watch" as Tone, claimId: tenantClaims.get(r.tenantId + r.property)! })), ...(ranked.length > 5 ? [{ label: "All other tenants", value: usd(sum(ranked.slice(5).map((r) => r.exposure))), tone: "neutral" as Tone }] : [])] });
  b.visual({ type: "table", id: b.vid(), title: "Receivables roster", columns: [{ key: "tenant", label: "Tenant" }, { key: "id", label: "Tenant id" }, { key: "property", label: "Property" }, ...BUCKETS.map((bk, i) => ({ key: `b${i}`, label: bk.label, unit: "USD" as const })), { key: "credit", label: "Credit", unit: "USD" }, { key: "exposure", label, unit: "USD" }], rows: [...rows].sort((a, c) => c.exposure.compare(a.exposure) || sum(c.owed).compare(sum(a.owed))).slice(0, 200).map((r) => ({ tenant: r.name, id: r.tenantId, property: r.property, credit: r.credit.compare(ZERO) < 0 ? usd(r.credit) : null, exposure: usd(r.exposure), ...Object.fromEntries(r.owed.map((v, i) => [`b${i}`, usd(v)])) })) });
  if (pick.state === "all") {
    const byProp = new Map<string, ReturnType<typeof D>>();
    for (const r of ranked) byProp.set(r.property, (byProp.get(r.property) ?? ZERO).add(r.exposure));
    const propBars = [...byProp].sort((a, c) => c[1].compare(a[1])).slice(0, 15).map(([code, v]) => ({ label: code, value: usd(v) }));
    if (propBars.length > 1) b.visual({ type: "bars", id: b.vid(), title: `${label} by property`, unit: "USD", bars: propBars });
  }
  const spoken: string[] = [];
  if (top && topShare) spoken.push(`Tenants${where} owe ${speakUsd(usd(overdue))} ${threshold === 0 ? "in total" : `${threshold} or more days past due`}, and ${top.name} alone is ${speakUsd(usd(top.exposure))} of it, ${topShare}%.`);
  else spoken.push(threshold === 0 ? "No tenant owes anything on the latest aging report." : `No tenant has a balance ${threshold} or more days past due on the latest aging report.`);
  if (creditRows.length) spoken.push(`Credits of ${speakUsd(usd(totalCredit.abs()))} are shown separately, not netted.`);
  return b.finish({
    question,
    entities: [...(pick.state === "one" ? [{ id: pick.p.code, label: pick.p.name, kind: "property" }] : []), ...ranked.slice(0, 5).map((r) => ({ id: r.tenantId, label: r.name, kind: "tenant" }))],
    period: `aging at ${reportDate}`,
    headline: top && topShare ? `$${Number(usd(overdue)).toLocaleString("en-US", { minimumFractionDigits: 2 })} is ${threshold === 0 ? "owed" : `${threshold}+ days overdue`}${where}; ${top.name} is ${topShare}% of it` : `Nothing ${threshold === 0 ? "owed" : `${threshold}+ days overdue`}${where} at ${reportDate}`,
    spoken: spoken.join(" "),
    coverage: m.flags.length ? { state: "partial", note: `Store flags: ${m.flags.join(", ")}.` } : { state: "complete", note: `Latest aging report at or before ${b.asOf} read from the store.` },
    followUps: [...(top ? [`What happens if ${top.name} stops paying?`] : []), "What's 61 or more days overdue?", ...(top ? [`What's our exposure on ${top.property}?`] : [])],
  });
}

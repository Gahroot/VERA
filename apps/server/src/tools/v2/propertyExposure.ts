/** property_exposure on v2: one property's debt, covenants, tenants and receivables, from the store. */
import type { InvestigationResult, Tone, Visual } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { runMetric } from "../../store/metrics.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { addMonths, pickProperty, propertyNotPinned, s, sqlStr, strArg, V2Builder } from "./common.js";
import { dscrTest, toneOf, v2Loans } from "./loans.js";

type Tile = Extract<Visual, { type: "kpis" }>["tiles"][number];

export async function runPropertyExposureV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("property_exposure", ctx);
  const query = strArg(args.property);
  const question = `What's our exposure on ${query}?`;
  const pick = pickProperty(b, query);
  if (pick.state !== "one") return propertyNotPinned(b, question, pick.state === "all" ? { state: "not_found", query } : pick);
  const { code, name } = pick.p;
  const asOf = b.asOf;
  ctx.emitStep("Reading the loans secured by the property", "tracker");
  const loans = v2Loans(b).filter((l) => l.collateral.includes(code)).sort((a, c) => Number(c.acc.balance ?? 0) - Number(a.acc.balance ?? 0));
  const primary = loans[0] ?? null;
  ctx.emitStep("Reading the rent roll and receivables", "accounting");
  const occ = runMetric(b.store, b.access, { metric: "occupancy", properties: [code] });
  b.evidence(occ.evidence);
  const month = occ.period.slice(0, 7);
  const rr = b.sql(`SELECT _lid, lease_id, tenant_id, tenant_name, area_sf, monthly_base_rent, lease_to FROM rent_roll WHERE month = ${sqlStr(month)} AND property_code = ${sqlStr(code)} AND lower(status) = 'occupied'`);
  const byTenant = new Map<string, { name: string; rent: ReturnType<typeof D>; ev: string[]; end: string }>();
  rr.rows.forEach((r, i) => {
    const k = s(r.tenant_id);
    const e = byTenant.get(k) ?? { name: s(r.tenant_name) || k, rent: ZERO, ev: [], end: "" };
    e.rent = e.rent.add(D(s(r.monthly_base_rent) || "0"));
    e.ev.push(...(rr.ev[i] ?? []));
    e.end = [e.end, s(r.lease_to).slice(0, 10)].filter(Boolean).sort()[0] ?? "";
    byTenant.set(k, e);
  });
  const totalBase = sum([...byTenant.values()].map((t) => t.rent));
  const ranked = [...byTenant].sort((a, c) => c[1].rent.compare(a[1].rent));
  const shareClaims = new Map<string, { pct: string; claim: string }>();
  for (const [id, t] of ranked.slice(0, 6)) {
    if (totalBase.isZero()) break;
    const pct = t.rent.multiply("100").divide(totalBase, { scale: 12 }).toFixed(1, "half-up");
    shareClaims.set(id, { pct, claim: b.computed(`${t.name} is ${pct}% of ${name}'s in-place monthly base rent`, { label: `${t.name} share`, formula: "tenant monthly base rent ÷ property monthly base rent × 100", definition: `Occupied leases on the ${month} rent roll.`, period: month, inputs: [{ label: t.name, value: usd(t.rent), unit: "USD", evidenceIds: t.ev }, { label: "Property total", value: usd(totalBase), unit: "USD", evidenceIds: [] }], result: pct, unit: "pct", excluded: [] }) });
  }
  const aging = runMetric(b.store, b.access, { metric: "aging", properties: [code], min_days_past_due: 91 });
  b.evidence(aging.evidence);
  const agingTotal = aging.rows.find((r) => r.key === "TOTAL")?.values;
  const ar91 = D(aging.value ?? "0");
  const ar91Claim = b.claim("computed", `Receivables 91+ days past due at ${name}: ${usd(ar91)}`, { value: usd(ar91), unit: "USD", evidenceIds: aging.rows.flatMap((r) => r.evidenceIds).slice(0, 20) });
  const arOwed = sum(["b0_30", "b31_60", "b61_90", "b91_plus"].map((k) => D(agingTotal?.[k] ?? "0")));
  const arClaim = b.claim("computed", `Receivables owed at ${name}: ${usd(arOwed)} (positive buckets, credits not netted)`, { value: usd(arOwed), unit: "USD" });

  const tiles: Tile[] = [];
  const dt = primary ? dscrTest(primary) : null;
  if (primary?.acc.balance) tiles.push({ label: `Debt outstanding (${primary.id})`, value: primary.acc.balance, unit: "USD", tone: "neutral", claimId: b.claim("fact", `${primary.id} balance ${primary.acc.balance} per accounting${primary.acc.balanceMonth ? ` (${primary.acc.balanceMonth})` : ""}`, { value: primary.acc.balance, unit: "USD", evidenceIds: primary.acc.evs }) });
  if (dt?.value) tiles.push({ label: "DSCR (contract)", value: dt.value, unit: "ratio", tone: toneOf(dt.status), claimId: b.claim("computed", `${primary!.id} DSCR ${dt.value}x (${dt.definition ?? "contract definition"})`, { value: dt.value, unit: "ratio", evidenceIds: dt.evs }) });
  if (dt?.threshold) tiles.push({ label: "Covenant minimum", value: dt.threshold, unit: "ratio" });
  if (primary?.maturity.date) tiles.push({ label: "Maturity (authoritative)", value: primary.maturity.date, unit: "date", tone: primary.maturity.date <= addMonths(asOf, 12) ? "watch" : "neutral", claimId: b.claim("fact", `${primary.id} matures ${primary.maturity.date} per ${primary.maturity.source}`, { value: primary.maturity.date, unit: "date", evidenceIds: primary.maturity.evs }) });
  const top = ranked[0];
  if (top && shareClaims.get(top[0])) tiles.push({ label: `Top tenant share (${top[1].name})`, value: shareClaims.get(top[0])!.pct, unit: "pct", tone: Number(shareClaims.get(top[0])!.pct) >= 25 ? "watch" : "neutral", claimId: shareClaims.get(top[0])!.claim });
  tiles.push({ label: "Receivables 91+ days", value: usd(ar91), unit: "USD", tone: ar91.compare(ZERO) > 0 ? "risk" : "good", claimId: ar91Claim });
  tiles.push({ label: "Receivables owed", value: usd(arOwed), unit: "USD", claimId: arClaim });
  if (!primary) tiles.unshift({ label: "Loans secured by this property", value: "0", unit: "count", tone: "good" });
  b.visual({ type: "kpis", id: b.vid(), title: `${name}: exposure at ${asOf}`, tiles });
  if (!totalBase.isZero()) b.visual({ type: "share", id: b.vid(), title: `In-place monthly base rent by tenant (${month} rent roll)`, unit: "USD", total: usd(totalBase), slices: [...ranked.slice(0, 6).map(([id, t]) => ({ label: t.name, value: usd(t.rent), ...(shareClaims.get(id) ? { claimId: shareClaims.get(id)!.claim } : {}) })), ...(ranked.length > 6 ? [{ label: "All other tenants", value: usd(sum(ranked.slice(6).map(([, t]) => t.rent))), tone: "neutral" as Tone }] : [])] });
  const nodes: Extract<Visual, { type: "network" }>["nodes"] = [{ id: code, label: name, kind: "property" }];
  const edges: Extract<Visual, { type: "network" }>["edges"] = [];
  for (const [id, t] of ranked.slice(0, 8)) (nodes.push({ id, label: t.name, kind: "tenant", value: usd(t.rent), unit: "USD" }), edges.push({ from: id, to: code, label: "leases" }));
  for (const l of loans) {
    nodes.push({ id: l.id, label: l.id, kind: "loan", ...(l.acc.balance ? { value: l.acc.balance, unit: "USD" as const } : {}) });
    edges.push({ from: code, to: l.id, label: "secures" });
    const lender = `lender:${l.lender}`;
    if (!nodes.some((n) => n.id === lender)) nodes.push({ id: lender, label: l.lender, kind: "lender" });
    edges.push({ from: l.id, to: lender, label: "owed to" });
  }
  b.visual({ type: "network", id: b.vid(), title: `${name}: tenants, debt and lenders`, nodes, edges, focusNodeId: code });
  const events: Extract<Visual, { type: "timeline" }>["events"] = [{ date: asOf, label: "As of", tone: "neutral" }];
  for (const l of loans) if (l.maturity.date) events.push({ date: l.maturity.date, label: `${l.id} matures`, tone: "risk", evidenceIds: l.maturity.evs });
  for (const [, t] of ranked.slice(0, 6)) if (t.end && t.end > asOf) events.push({ date: t.end, label: `${t.name} lease expires`, tone: "watch", evidenceIds: t.ev.slice(0, 1) });
  b.visual({ type: "timeline", id: b.vid(), title: `${name}: maturity and lease dates`, events: events.sort((a, c) => a.date.localeCompare(c.date)) });
  const compare = loans.flatMap((l) => l.conflicts);
  if (compare.length) b.visual({ type: "compare", id: b.vid(), title: "Accounting vs Tracker vs Documents", columns: ["accounting", "tracker", "documents"], rows: compare });
  for (const c of compare) b.issue("conflict", "watch", `${c.label}: accounting ${c.cells[0] ?? "n/a"}, tracker ${c.cells[1] ?? "n/a"}, documents ${c.cells[2] ?? "n/a"}.`, c.evidenceIds);
  if (dt?.status === "breach") b.issue("risk", "material", `${primary!.id} DSCR ${dt.value}x is below its ${dt.threshold}x covenant.`, dt.evs);
  const parts = [primary ? `${name} secures ${primary.id}${primary.acc.balance ? `, ${speakUsd(primary.acc.balance)}` : ""}${primary.maturity.date ? `, maturing ${primary.maturity.date}` : ""}.` : `${name} has no loan against it.`];
  if (dt?.value) parts.push(`DSCR is ${dt.value}x against a ${dt.threshold}x covenant.`);
  if (top && shareClaims.get(top[0])) parts.push(`${top[1].name} pays ${shareClaims.get(top[0])!.pct}% of the rent.`);
  return b.finish({
    question,
    entities: [{ id: code, label: name, kind: "property" }, ...loans.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" }))],
    period: `as of ${asOf}`,
    headline: `${name}: ${primary ? `${primary.id}${primary.acc.balance ? ` $${(Number(primary.acc.balance) / 1e6).toFixed(1)}M` : ""}${dt?.value ? `, DSCR ${dt.value}x vs ${dt.threshold}x` : ""}` : "no debt"}${ar91.compare(ZERO) > 0 ? `; ${usd(ar91)} 91+ days overdue` : ""}`,
    spoken: parts.join(" "),
    followUps: [...(primary ? [`Check ${primary.id} across accounting, tracker and documents`] : []), ...(top ? [`What happens if ${top[1].name} stops paying?`] : []), "What if rates rise 100 basis points?"],
  });
}

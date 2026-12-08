/** tenant_exposure on v2: a tenant family's leases, rent, receivables and the loans behind them, from the store. */
import type { InvestigationResult, Tone, Visual } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { runMetric } from "../../store/metrics.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { inSql, properties, s, sqlStr, strArg, V2Builder } from "./common.js";
import { v2Loans } from "./loans.js";
import { loanStress } from "./scenario.js";

const tone = (v: string, min: string | null): Tone => (!min ? "neutral" : D(v).compare(D(min)) < 0 ? "risk" : D(v).compare(D(min).add(D("0.10"))) <= 0 ? "watch" : "good");

export async function runTenantExposureV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("tenant_exposure", ctx);
  const query = strArg(args.tenant);
  const scenario = args.scenario === "none" ? "none" : "stops_paying";
  const question = scenario === "none" ? `What's our exposure to ${query}?` : `What happens if ${query} stops paying?`;
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  ctx.emitStep("Finding the tenant and its related records", "accounting");
  const like = words.map((w) => `(lower(COALESCE(legal_name,'')) LIKE ${sqlStr(`%${w}%`)} OR lower(COALESCE(dba,'')) LIKE ${sqlStr(`%${w}%`)} OR lower(COALESCE(parent_name,'')) LIKE ${sqlStr(`%${w}%`)} OR lower(tenant_id) = ${sqlStr(w)})`).join(" AND ");
  const hit = words.length ? b.sql(`SELECT _lid, tenant_id, legal_name, dba, parent_name, tax_id FROM tenants WHERE ${like} LIMIT 50`) : { rows: [], ev: [] };
  // the family: matches plus tenants recorded under the same parent (never merged, listed together)
  const parents = [...new Set(hit.rows.map((r) => s(r.parent_name)).filter(Boolean))];
  const fam = parents.length ? b.sql(`SELECT _lid, tenant_id, legal_name, dba, parent_name FROM tenants WHERE parent_name IN ${inSql(parents)}`) : { rows: [], ev: [] };
  const tenants = new Map<string, { name: string; ev: string[] }>();
  [hit, fam].forEach((src) => src.rows.forEach((r, i) => tenants.set(s(r.tenant_id), { name: s(r.legal_name) || s(r.dba), ev: src.ev[i] ?? [] })));
  if (!tenants.size) {
    const c = b.claim("fact", `No tenant matches “${query}”`, { value: "0", unit: "count" });
    b.visual({ type: "kpis", id: b.vid(), title: "Matching tenant records", tiles: [{ label: "Candidates", value: "0", unit: "count", tone: "watch", claimId: c }] });
    b.visual({ type: "table", id: b.vid(), title: `Which “${query}”?`, columns: [{ key: "id", label: "Tenant id" }, { key: "name", label: "Legal name" }], rows: [] });
    b.issue("missing", "watch", `Nothing in the tenant master matches “${query}”.`);
    return b.finish({ question, entities: [], period: b.asOf, headline: `No tenant matches “${query}”`, spoken: `I couldn't find a tenant called ${query || "that"}.`, followUps: [], coverage: { state: "unavailable", note: "The tenant could not be resolved." } });
  }
  const famName = parents[0] ?? [...tenants.values()][0]!.name;
  const ids = [...tenants.keys()];
  ctx.emitStep(`Reading ${ids.length} tenant records' leases and receivables`, "accounting");
  const occ = runMetric(b.store, b.access, { metric: "occupancy" });
  const month = occ.period.slice(0, 7);
  const rr = b.sql(`SELECT _lid, lease_id, tenant_id, property_code, area_sf, monthly_base_rent, monthly_recoveries, lease_to FROM rent_roll WHERE month = ${sqlStr(month)} AND tenant_id IN ${inSql(ids)} AND lower(status) = 'occupied'`);
  const leases = rr.rows.map((r, i) => ({ lease: s(r.lease_id), tenant: s(r.tenant_id), property: s(r.property_code), sf: s(r.area_sf), base: D(s(r.monthly_base_rent) || "0"), rec: D(s(r.monthly_recoveries) || "0"), end: s(r.lease_to).slice(0, 10), ev: rr.ev[i] ?? [] }));
  const monthlyRent = sum(leases.map((l) => l.base.add(l.rec)));
  const famCount = b.claim("fact", `${ids.length} tenant record(s) in the ${famName} family`, { value: String(ids.length), unit: "count", evidenceIds: [...tenants.values()].flatMap((t) => t.ev) });
  const rentClaim = b.computed(`${famName} monthly base rent + recoveries on the ${month} rent roll`, { label: "Monthly rent at stake", formula: "Σ monthly base rent + recoveries of the family's occupied leases", definition: "Latest rent roll at or before as-of.", period: month, inputs: leases.map((l) => ({ label: `${l.lease} (${l.property})`, value: usd(l.base.add(l.rec)), unit: "USD" as const, evidenceIds: l.ev })), result: usd(monthlyRent), unit: "USD", excluded: [] });
  const aging = runMetric(b.store, b.access, { metric: "aging" });
  b.evidence(aging.evidence);
  const ar = aging.rows.filter((r) => r.key !== "TOTAL" && ids.includes(s(r.values.tenant_id)));
  const owed = sum(ar.map((r) => ["b0_30", "b31_60", "b61_90", "b91_plus"].reduce((t, k) => (D(r.values[k] ?? "0").compare(ZERO) > 0 ? t.add(D(r.values[k]!)) : t), ZERO)));
  const b91 = sum(ar.map((r) => (D(r.values.b91_plus ?? "0").compare(ZERO) > 0 ? D(r.values.b91_plus!) : ZERO)));
  const arClaim = b.claim("computed", `${famName} owes ${usd(owed)} (positive buckets)`, { value: usd(owed), unit: "USD", evidenceIds: ar.flatMap((r) => r.evidenceIds) });
  const b91Claim = b.claim("computed", `${famName}: ${usd(b91)} over 90 days`, { value: usd(b91), unit: "USD", evidenceIds: ar.flatMap((r) => r.evidenceIds) });

  ctx.emitStep("Following the properties to their loans and covenants", "documents");
  const props = [...new Set(leases.map((l) => l.property))];
  const names = new Map(properties(b).map((p) => [p.code, p.name]));
  const loans = v2Loans(b).filter((l) => l.collateral.some((c) => props.includes(c)));
  const bars: Extract<Visual, { type: "bars" }>["bars"] = [];
  let breaches = 0;
  const caseRows: { loan: string; now: string; after: string | null; min: string | null }[] = [];
  for (const l of loans) {
    const st = loanStress(b, l.id);
    if (!st) continue;
    const lostAnnual = sum(leases.filter((x) => l.collateral.includes(x.property)).map((x) => x.base.add(x.rec))).multiply("12");
    const after = scenario === "stops_paying" ? D(st.noi).subtract(lostAnnual).divide(D(st.debtService), { scale: 12 }).toFixed(2, "half-up") : null;
    const nowId = b.claim("computed", `${l.id} DSCR now ${st.dscr}x`, { value: st.dscr, unit: "ratio", evidenceIds: st.evs });
    bars.push({ label: `${l.id} now`, value: st.dscr, tone: tone(st.dscr, st.threshold), claimId: nowId });
    if (after !== null) {
      const id = b.computed(`ESTIMATE: ${l.id} DSCR if ${famName} stops paying`, { label: `${l.id} DSCR without ${famName}`, formula: "(NOI − 12 × family monthly rent at the collateral) ÷ debt service", definition: "Family rent and recoveries removed, expenses unchanged, no re-leasing.", period: st.period, inputs: [{ label: "NOI", value: st.noi, unit: "USD", evidenceIds: st.evs }, { label: "Annual family rent lost", value: usd(lostAnnual), unit: "USD", evidenceIds: [] }, { label: "Debt service", value: st.debtService, unit: "USD", evidenceIds: [] }], result: after, unit: "ratio", excluded: [] }, "estimate");
      bars.push({ label: `${l.id} scenario`, value: after, tone: tone(after, st.threshold), claimId: id });
      if (st.threshold && D(after).compare(D(st.threshold)) < 0) breaches++;
    }
    if (st.threshold) bars.push({ label: `${l.id} covenant`, value: st.threshold, tone: "neutral" });
    caseRows.push({ loan: l.id, now: st.dscr, after, min: st.threshold });
  }
  const tiles: Extract<Visual, { type: "kpis" }>["tiles"] = [{ label: "Tenant records in family", value: String(ids.length), unit: "count", claimId: famCount }, { label: "Monthly rent at stake", value: usd(monthlyRent), unit: "USD", tone: "watch", claimId: rentClaim }, { label: "Receivables owed", value: usd(owed), unit: "USD", tone: owed.compare(ZERO) > 0 ? "watch" : "good", claimId: arClaim }, { label: "Over 90 days", value: usd(b91), unit: "USD", tone: b91.compare(ZERO) > 0 ? "risk" : "good", claimId: b91Claim }];
  if (scenario === "stops_paying") tiles.push({ label: "Loans breaching (estimate)", value: String(breaches), unit: "count", tone: breaches ? "risk" : "good", claimId: b.claim("estimate", `${breaches} of ${caseRows.length} affected loans would breach their DSCR covenant in this scenario`, { value: String(breaches), unit: "count" }) });
  b.visual({ type: "kpis", id: b.vid(), title: `${famName}: exposure at ${b.asOf}`, tiles });
  const nodes: Extract<Visual, { type: "network" }>["nodes"] = [{ id: "family", label: famName, kind: "entity" }];
  const edges: Extract<Visual, { type: "network" }>["edges"] = [];
  for (const [id, t] of tenants) (nodes.push({ id, label: t.name, kind: "tenant" }), edges.push({ from: "family", to: id, label: "family" }));
  for (const p of props) nodes.push({ id: p, label: names.get(p) ?? p, kind: "property" });
  for (const l of leases) edges.push({ from: l.tenant, to: l.property, label: `leases ${l.lease}`, value: usd(l.base.add(l.rec)), unit: "USD" });
  for (const l of loans) (nodes.push({ id: l.id, label: l.id, kind: "loan" }), l.collateral.filter((c) => props.includes(c)).forEach((c) => edges.push({ from: c, to: l.id, label: "secures" })));
  b.visual({ type: "network", id: b.vid(), title: `${famName}: family → leases → properties → loans`, nodes, edges, focusNodeId: "family" });
  if (bars.length) b.visual({ type: "bars", id: b.vid(), title: "DSCR per loan: now vs scenario vs covenant", unit: "ratio", bars });
  b.visual({ type: "table", id: b.vid(), title: `${famName}: leases`, columns: [{ key: "lease", label: "Lease" }, { key: "tenant", label: "Tenant record" }, { key: "property", label: "Property" }, { key: "area", label: "Area", unit: "sf" }, { key: "base", label: "Monthly base", unit: "USD" }, { key: "rec", label: "Monthly recoveries", unit: "USD" }, { key: "end", label: "Expires", unit: "date" }], rows: leases.map((l) => ({ lease: l.lease, tenant: tenants.get(l.tenant)?.name ?? l.tenant, property: names.get(l.property) ?? l.property, area: l.sf, base: usd(l.base), rec: usd(l.rec), end: l.end })) });
  const worst = caseRows.filter((c) => c.after).sort((a, c) => Number(a.after) - Number(c.after))[0];
  return b.finish({
    question,
    entities: [...ids.map((id) => ({ id, label: tenants.get(id)!.name, kind: "tenant" })), ...props.map((p) => ({ id: p, label: names.get(p) ?? p, kind: "property" }))],
    period: `rent roll ${month}; as of ${b.asOf}`,
    headline: `${famName}: ${usd(monthlyRent)}/mo at ${props.length} propert${props.length === 1 ? "y" : "ies"}, ${usd(owed)} owed${scenario === "stops_paying" ? `; ${breaches} loan(s) would breach` : ""}`,
    spoken: `${famName} pays ${speakUsd(usd(monthlyRent))} a month across ${props.length} propert${props.length === 1 ? "y" : "ies"} and owes ${speakUsd(usd(owed))}.${worst ? ` If it stops paying, ${worst.loan}'s DSCR would fall to about ${worst.after}x${worst.min ? ` against a ${worst.min}x covenant` : ""}; that's an estimate.` : ""}`,
    followUps: [...props.slice(0, 1).map((p) => `What's our exposure on ${names.get(p) ?? p}?`), "Who owes us money?"],
  });
}

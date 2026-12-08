/**
 * tenant_exposure: "What happens if this tenant stops paying?"
 * Resolves the tenant and its corporate family (linked only by evidence:
 * lease/guaranty recitals naming a parent, the tracker watchlist Parent
 * field), then traces leases → properties → loans → lenders, DSCR now and with
 * the family's revenue removed (an estimate), covenant breaches, cash sweeps
 * and cross-default clauses that connect loans.
 */
import type { InvestigationResult, Visual } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { type Dataset, activeDataset } from "../../engine/dataset.js";
import { resolveEntities } from "../../engine/entities.js";
import { D, ZERO, compactUsd, sum, usd } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { ToolContext, VeraTool } from "../registry.js";
import {
  type LoanFile,
  allLoans,
  arLines,
  excerptOf,
  familyOf,
  guarantiesFor,
  latestRoll,
  leasesOf,
  loanCoverage,
  mmId,
  mmLabel,
  parentLinks,
  propertyName,
  str,
  tenantRevenue,
  tenantRow,
  toneFor,
} from "./common.js";
import { dscrClaims, scenarioDscr } from "./dscr.js";

type NetNode = Extract<Visual, { type: "network" }>["nodes"][number];
type NetEdge = Extract<Visual, { type: "network" }>["edges"][number];

const normQ = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\b(inc|llc|lp|co|the|tenant|group|family)\b/g, " ").replace(/\s+/g, " ").trim();

type TenantRes = { state: "resolved"; seeds: string[]; how: string } | { state: "ambiguous"; candidates: { id: string; label: string }[] } | { state: "not_found" };

function resolveTenant(ds: Dataset, rb: ResultBuilder, query: string): TenantRes {
  const q = normQ(query);
  // A parent named in the records ("Corvane Holdings") selects every tenant linked to it.
  if (q.length > 3) {
    const byParent = parentLinks(ds, rb.rx).filter((l) => normQ(l.parent) === q || (normQ(l.parent).includes(q) && q.split(" ").length > 1));
    if (byParent.length) return { state: "resolved", seeds: [...new Set(byParent.map((l) => l.tenantId))], how: `parent “${byParent[0]!.parent}” named in the records` };
  }
  const hits = resolveEntities(ds, query, ["tenant"]);
  if (!hits.length) return { state: "not_found" };
  const top = hits.filter((h) => h.score === hits[0]!.score);
  if (top.length === 1) return { state: "resolved", seeds: [top[0]!.id], how: `tenant record ${top[0]!.id}` };
  // Several records match: only treat them as one family when evidence links them all.
  const fam = familyOf(ds, rb.rx, [top[0]!.id]);
  if (top.every((h) => fam.tenantIds.includes(h.id))) return { state: "resolved", seeds: top.map((h) => h.id), how: `${top.length} matching records, linked by evidence to one parent` };
  return { state: "ambiguous", candidates: top.map((h) => ({ id: h.id, label: h.label })) };
}

function boundedTenant(rb: ResultBuilder, question: string, query: string, res: Exclude<TenantRes, { state: "resolved" }>): InvestigationResult {
  const ds = rb.ds;
  const cands = res.state === "ambiguous" ? res.candidates : [];
  const ar = arLines(ds, rb.rx, (r) => cands.some((c) => c.id === r.tenant_id));
  const rows = cands.map((c) => {
    const t = tenantRow(ds, c.id);
    const ls = leasesOf(ds, rb.rx, c.id);
    return { id: c.id, name: c.label, dba: str(t?.dba) || null, properties: [...new Set(ls.map((l) => l.property))].join(", ") || null, owed: ar.lines.find((a) => a.tenantId === c.id)?.owed.toFixed(2) ?? null };
  });
  const n = rb.claim("fact", res.state === "ambiguous" ? `${cands.length} separate tenant records match “${query}” and no record links them` : `No tenant or parent matches “${query}”`, { value: String(cands.length), unit: "count" });
  if (res.state === "ambiguous") rb.issue("ambiguous", "watch", `“${query}” matches ${cands.length} tenant records that are different entities (no shared parent in the records): ${cands.map((c) => `${c.label} (${c.id})`).join("; ")}. Names alone never link tenants.`, [], [n]);
  else rb.issue("missing", "info", `No tenant named “${query}” was found in the tenant register, the watchlist or the documents.`, [], [n]);
  rb.visual({ type: "kpis", id: rb.vid(), title: "Matching tenant records", tiles: [{ label: "Candidates", value: String(cands.length), unit: "count", tone: "watch", claimId: n }] });
  rb.visual({ type: "table", id: rb.vid(), title: `Which “${query}”?`, columns: [{ key: "id", label: "Tenant id" }, { key: "name", label: "Legal name" }, { key: "dba", label: "DBA" }, { key: "properties", label: "Properties" }, { key: "owed", label: "AR owed", unit: "USD" }], rows });
  const bars = ar.lines.map((a) => ({ label: a.tenantName, value: usd(a.owed), claimId: rb.claim("fact", `${a.tenantName} owes ${usd(a.owed)} (aging)`, { value: usd(a.owed), unit: "USD", evidenceIds: [a.ev] }) }));
  if (bars.length) rb.visual({ type: "bars", id: rb.vid(), title: "Receivables owed by each candidate", unit: "USD", bars });
  return rb.finish({
    question,
    entities: cands.map((c) => ({ id: c.id, label: c.label, kind: "tenant" })),
    period: "n/a",
    headline: res.state === "ambiguous" ? `“${query}” matches ${cands.length} unrelated tenants: which one?` : `No tenant matches “${query}”`,
    spoken: res.state === "ambiguous" ? `“${query}” matches ${cands.length} different tenants: ${cands.map((c) => c.label.replace(/\.$/, "")).join(" and ")}. Which one do you mean?` : `I couldn't find a tenant called “${query}”. Which tenant do you mean?`,
    followUps: cands.map((c) => `What happens if ${c.label} stops paying?`),
    coverage: { state: res.state === "ambiguous" ? "partial" : "unavailable", note: res.state === "ambiguous" ? "Several unrelated records match; waiting for a choice." : "No matching tenant." },
  });
}

export async function runTenantExposure(query: string, scenario: "stops_paying" | "none", ctx: ToolContext, ds: Dataset = activeDataset()): Promise<InvestigationResult> {
  const rb = new ResultBuilder(ds, "tenant_exposure", ctx.investigationId);
  const rx = rb.rx;
  const asOf = ds.asOf;
  const question = scenario === "stops_paying" ? `What happens if ${query} stops paying?` : `What is our exposure to ${query}?`;
  ctx.emitStep(`Finding “${query}” in the tenant register`, "accounting");
  const res = resolveTenant(ds, rb, query);
  if (res.state !== "resolved") return boundedTenant(rb, question, query, res);

  // ---------------------------------------------------------------- family
  ctx.emitStep("Checking lease recitals, guaranties and the tenant watchlist for a common parent", "documents");
  const fam = familyOf(ds, rx, res.seeds);
  const ids = fam.tenantIds;
  const famName = fam.parent ?? str(tenantRow(ds, ids[0]!)?.legal_name);
  const nameOf = (id: string) => str(tenantRow(ds, id)?.legal_name ?? id);
  const tenantsTable = ds.tables.get("tenants");
  const linkClaims = new Map<string, string>();
  for (const id of ids) {
    const ls = fam.links.filter((l) => l.tenantId === id);
    const tr = tenantRow(ds, id);
    const evs = [...ls.map((l) => l.ev), ...(tr && tenantsTable ? [rx.row(tenantsTable, tr)] : [])];
    linkClaims.set(
      id,
      rb.claim("fact", ls.length ? `${nameOf(id)} (${id}) is linked to ${fam.parent} by: ${ls.map((l) => l.how).join("; ")}` : `${nameOf(id)} (${id}): no parent recorded in any source`, { evidenceIds: evs }),
    );
  }
  if (fam.parent && tenantsTable?.header.includes("parent_name") && ids.every((id) => !str(tenantRow(ds, id)?.parent_name)))
    rb.issue("unverified", "info", `The accounting tenant register has no parent for these ${ids.length} records; the family link comes only from documents and the tracker.`, ids.map((id) => rx.row(tenantsTable, tenantRow(ds, id)!)));
  const famCount = rb.claim("computed", `${ids.length} tenant record${ids.length === 1 ? "" : "s"} in the ${famName} family, linked by evidence (not by name)`, { value: String(ids.length), unit: "count", evidenceIds: fam.links.map((l) => l.ev) });

  // ---------------------------------------------------------------- leases, rent, AR
  ctx.emitStep(`Reading the lease register and latest rent rolls for ${ids.length} tenant records`, "accounting");
  const leases = ids.flatMap((id) => leasesOf(ds, rx, id).map((l) => ({ ...l, tenantId: id })));
  const props = [...new Set(leases.map((l) => l.property))];
  const rollBy = new Map<string, ReturnType<typeof latestRoll>>();
  for (const p of props) rollBy.set(p, latestRoll(ds, rx, p));
  ctx.emitStep("Reading the receivables aging for the family", "accounting");
  const ar = arLines(ds, rx, (r) => ids.includes(str(r.tenant_id)));
  const leaseRows: Record<string, string | null>[] = [];
  const monthly: { label: string; value: Decimal; evs: string[] }[] = [];
  for (const l of leases) {
    const rl = rollBy.get(l.property)?.lines.find((x) => x.leaseId === l.leaseId);
    if (rl) monthly.push({ label: `${l.leaseId} base + recoveries`, value: rl.monthlyBase.add(rl.monthlyRecoveries), evs: [rl.ev] });
    leaseRows.push({ lease: l.leaseId, tenant: nameOf(l.tenantId), property: propertyName(ds, l.property), area: l.area, base: rl ? usd(rl.monthlyBase) : null, recoveries: rl ? usd(rl.monthlyRecoveries) : null, expires: l.end, owed: ar.lines.find((a) => a.tenantId === l.tenantId && a.property === l.property)?.owed.toFixed(2) ?? null });
  }
  const monthlyRent = sum(monthly.map((m) => m.value));
  const rentClaim = rb.computed(`${famName} family in-place monthly rent (base + recoveries) across ${leases.length} leases`, {
    label: "Family monthly rent",
    formula: "sum(monthly base rent + monthly recoveries) over the family's leases, latest rent roll",
    definition: "Contract rent per the latest rent roll for each property.",
    period: "latest rent roll per property",
    inputs: monthly.map((m) => ({ label: m.label, value: usd(m.value), unit: "USD" as const, evidenceIds: m.evs })),
    result: usd(monthlyRent),
    unit: "USD",
    excluded: [],
  });
  const owedTotal = sum(ar.lines.map((a) => a.owed));
  const b91Total = sum(ar.lines.map((a) => (a.buckets.b91.compare(ZERO) > 0 ? a.buckets.b91 : ZERO)));
  const arClaim = rb.computed(`Receivables owed by the ${famName} family at ${asOf}`, {
    label: "Family AR owed",
    formula: "sum(positive aging buckets) per tenant record",
    definition: "Open receivables; credit balances never netted.",
    period: `as of ${asOf}`,
    inputs: ar.lines.map((a) => ({ label: `${a.tenantName} (${a.tenantId})`, value: usd(a.owed), unit: "USD" as const, evidenceIds: [a.ev] })),
    result: usd(owedTotal),
    unit: "USD",
    excluded: [],
  });
  const b91Claim = rb.computed(`Family receivables more than 90 days past due`, {
    label: "Family AR 91+",
    formula: "sum(91+ bucket) per tenant record",
    definition: "Receivables more than 90 days past due.",
    period: `as of ${asOf}`,
    inputs: ar.lines.map((a) => ({ label: a.tenantName, value: usd(a.buckets.b91), unit: "USD" as const, evidenceIds: [a.ev] })),
    result: usd(b91Total),
    unit: "USD",
    excluded: [],
  });
  const arClaims = new Map(ar.lines.map((a) => [a.tenantId, rb.claim("fact", `${a.tenantName} owes ${usd(a.owed)}, ${usd(a.buckets.b91)} over 90 days`, { value: usd(a.owed), unit: "USD", evidenceIds: [a.ev] })]));
  for (const id of ids) if (!ar.lines.some((a) => a.tenantId === id)) rb.claim("fact", `${nameOf(id)} has no open balance in the ${asOf} aging`, { evidenceIds: ar.table ? [] : [] });

  // ---------------------------------------------------------------- guaranties & lease terms
  ctx.emitStep("Reading guaranties and lease credit-support clauses", "documents");
  const guar = guarantiesFor(ds, rx, [...ids, ...leases.map((l) => l.leaseId)]).filter((g) => g.executed && g.cap);
  const guarClaims = guar.map((g) => {
    const tid = g.covers.find((c) => ids.includes(c)) ?? "";
    const owed = ar.lines.find((a) => a.tenantId === tid)?.owed ?? ZERO;
    const claim = rb.claim("fact", `${g.guarantor} guarantees only ${g.covers.filter((c) => /^L-/.test(c)).join(", ") || tid}, capped at ${g.cap}`, { value: g.cap!, unit: "USD", evidenceIds: [g.capEv, ...(g.scopeEv ? [g.scopeEv] : [])] });
    let gap: string | null = null;
    if (owed.compare(D(g.cap!)) > 0) {
      gap = rb.computed(`${nameOf(tid)}: receivables beyond the guaranty cap`, {
        label: "AR above guaranty cap",
        formula: "AR owed − guaranty cap",
        definition: "Already-owed amounts the guaranty cannot cover even if called in full.",
        period: `as of ${asOf}`,
        inputs: [
          { label: "AR owed", value: usd(owed), unit: "USD", evidenceIds: [ar.lines.find((a) => a.tenantId === tid)!.ev] },
          { label: "Guaranty cap", value: g.cap!, unit: "USD", evidenceIds: [g.capEv] },
        ],
        result: usd(owed.subtract(D(g.cap!))),
        unit: "USD",
        excluded: [],
      });
    }
    return { g, tid, claim, gap };
  });
  for (const l of leases) {
    if (guar.some((g) => g.covers.includes(l.leaseId) || g.covers.includes(l.tenantId))) continue;
    const ld = ds.documents.find((d) => d.executed && d.related.includes(l.leaseId) && d.docType === "lease");
    const s = ld?.sections.find((x) => /not guaranteed/i.test(x.text));
    if (ld && s) rb.claim("fact", `${l.leaseId} has no guaranty: ${excerptOf(s, 160)}`, { evidenceIds: [rx.clause(ld, s.ref, excerptOf(s))] });
    else rb.claim("fact", `No executed guaranty of ${l.leaseId} was found in the document library`, { evidenceIds: [] });
  }
  // Lease-level acceleration (e.g. abated rent due on default).
  const accel: { claim: string; leaseId: string }[] = [];
  for (const d of ds.documents.filter((x) => x.executed && x.docType === "lease_amendment" && x.related.some((r) => ids.includes(r)))) {
    const s = d.sections.find((x) => /Event of Default[^.]*immediately due/i.test(x.text));
    const amt = /aggregate abated amount is \**\$([\d,]+\.\d{2})/i.exec(d.body);
    if (!s) continue;
    const ev = rx.clause(d, s.ref, excerptOf(s));
    accel.push({ leaseId: d.related.find((r) => /^L-/.test(r)) ?? "", claim: rb.claim("fact", `On an Event of Default under the lease, the unrepaid abated rent${amt ? ` (${amt[1]!.replace(/,/g, "")})` : ""} becomes immediately due (${d.title}, ${s.ref})`, { ...(amt ? { value: amt[1]!.replace(/,/g, ""), unit: "USD" as const } : {}), evidenceIds: [ev] }) });
  }
  // Watchlist optimism vs documents.
  const wl = ds.boards.get("tenant_watchlist");
  const plans = ds.documents.filter((d) => /payment_plan/.test(d.docType) && d.related.some((r) => ids.includes(r)));
  for (const it of (wl?.items ?? []).filter((i) => ids.includes(str(i.values["Tenant ID"])))) {
    const note = str(it.values.Note);
    if (/promis|catch-up|plan|expect/i.test(note) && !plans.some((p) => p.executed))
      rb.issue("unverified", "watch", `Tracker watchlist note for ${it.name}: “${note}”. The document library holds ${plans.length ? `only an unsigned request (“${plans[0]!.title}”)` : "no payment plan"}; no signed payment plan exists.`, [rx.item(wl!, it, ["Tenant ID", "Status", "Note"]), ...plans.map((p) => rx.clause(p))]);
  }

  // ---------------------------------------------------------------- loans
  ctx.emitStep(`Reading the Loan Master and loan agreements for ${props.length} affected properties`, "documents");
  const loans = allLoans(ds, rx);
  const affected = loans.filter((l) => l.collateral.some((c) => props.includes(c)));
  ctx.emitStep("Reading the income statement and GL: trailing 12 months per loan", "accounting");
  type LoanCase = { l: LoanFile; before: ReturnType<typeof dscrClaims>; after: { dscr: string; claim: string } | null; removed: Decimal; breachAfter: boolean; sweepAfter: boolean };
  const cases: LoanCase[] = [];
  for (const l of affected) {
    const cov = loanCoverage(ds, rx, l);
    const before = dscrClaims(rb, l, cov);
    let after: LoanCase["after"] = null;
    let removed = ZERO;
    if (scenario === "stops_paying" && cov.dscr) {
      const rev = tenantRevenue(ds, rx, ids, l.collateral, cov.months);
      const parts = [...rev.entries()].filter(([, r]) => r.total.compare(ZERO) !== 0).map(([tid, r]) => ({ label: `${nameOf(tid)} T12 billed revenue (base ${usd(r.base)}, recoveries ${usd(r.recoveries)}, other ${usd(r.other)})`, value: r.total, evidenceIds: r.evs }));
      removed = sum(parts.map((p) => p.value));
      const s = scenarioDscr(rb, l, cov, parts, `ESTIMATE: ${l.id} DSCR if the ${famName} family stops paying (T12 revenue removed, expenses unchanged, no re-leasing)`);
      after = { dscr: s.dscr, claim: s.claim };
    }
    const breachAfter = Boolean(after && l.minDscr && D(after.dscr).compare(D(l.minDscr.value)) < 0);
    const sweepAfter = Boolean(after && l.sweep && D(after.dscr).compare(D(l.sweep.value)) < 0);
    if (breachAfter) rb.issue("risk", "material", `${l.id} would fall to ${after!.dscr}x (estimate), below its ${l.minDscr!.value}x covenant (${l.minDscr!.section.ref})${sweepAfter ? `; cash sweep under ${l.sweep!.section.ref}` : ""}${l.defaultDscr ? `; an Event of Default under ${l.defaultDscr.section.ref} if it stays below ${l.defaultDscr.value}x${l.defaultDscr.consecutive ? " on two consecutive test dates" : ""}` : ""}.`, [l.minDscr!.ev, ...(l.sweep ? [l.sweep.ev] : []), ...(l.defaultDscr ? [l.defaultDscr.ev] : [])], [after!.claim]);
    cases.push({ l, before, after, removed, breachAfter, sweepAfter });
  }
  if (scenario === "stops_paying") {
    rb.claim("assumption", "Scenario basis: the family's T12 billed revenue (base rent, recoveries, other) is removed from each loan's T12 NOI.", { evidenceIds: [] });
    rb.claim("assumption", "Operating expenses unchanged; no re-leasing, no guaranty or letter-of-credit recovery, no rate change.", { evidenceIds: [] });
    rb.claim("assumption", "Debt service is the actual T12 debt service per each agreement's definition.", { evidenceIds: [] });
  }

  // ---------------------------------------------------------------- cross-default
  ctx.emitStep("Checking loan agreements for cross-default clauses", "documents");
  const guarantorOf = (l: LoanFile) => l.agreement?.parties.find((p) => /\(Guarantor\)/.test(p))?.replace(/\s*\(.*\)\s*$/, "") ?? l.tracker.guarantor.replace(/\s*\(.*\)\s*$/, "");
  const paths: { from: LoanFile; to: LoanFile; claim: string; triggered: boolean }[] = [];
  for (const c of loans.filter((x) => x.crossDefault)) {
    for (const a of loans) {
      if (a.id === c.id || a.lender !== c.lender) continue;
      const bal = a.accounting.balance ?? D(a.tracker.balance || "0");
      if (bal.compare(D(c.crossDefault!.threshold)) <= 0) continue;
      const affiliated = guarantorOf(a) && guarantorOf(a) === guarantorOf(c);
      if (!affiliated) continue;
      if (!affected.some((x) => x.id === a.id) && !affected.some((x) => x.id === c.id)) continue;
      const triggered = cases.some((k) => k.l.id === a.id && k.breachAfter);
      const claim = rb.claim(
        "interpretation",
        `Contagion path: ${a.id} and ${c.id} are both ${c.lender} loans to affiliates (common guarantor ${guarantorOf(c)}); ${a.id}'s principal ${usd(bal)} exceeds the ${c.crossDefault!.threshold} threshold in ${c.id} ${c.crossDefault!.section.ref}, so a default under ${a.id} is an Event of Default under ${c.id}.`,
        { evidenceIds: [c.crossDefault!.ev, a.trackerEv, c.trackerEv, ...a.accounting.evs] },
      );
      paths.push({ from: a, to: c, claim, triggered });
    }
  }
  for (const p of paths) rb.issue(p.triggered ? "risk" : "unverified", p.triggered ? "material" : "watch", `${p.from.id} → ${p.to.id} cross-default (${p.to.crossDefault!.section.ref})${p.triggered ? `: in this scenario ${p.from.id} breaches its covenant, which could become a default that reaches ${p.to.id} and its ${p.to.collateral.length} properties.` : ": the path exists but the scenario does not breach " + p.from.id + "."}`, [p.to.crossDefault!.ev], [p.claim]);

  // ---------------------------------------------------------------- visuals
  const tiles: Extract<Visual, { type: "kpis" }>["tiles"] = [
    { label: "Tenant records in family", value: String(ids.length), unit: "count", claimId: famCount },
    { label: "Monthly rent at stake", value: usd(monthlyRent), unit: "USD", tone: "watch", claimId: rentClaim },
    { label: "Receivables owed", value: usd(owedTotal), unit: "USD", tone: owedTotal.compare(ZERO) > 0 ? "watch" : "good", claimId: arClaim },
    { label: "Over 90 days", value: usd(b91Total), unit: "USD", tone: b91Total.compare(ZERO) > 0 ? "risk" : "good", claimId: b91Claim },
  ];
  const breaches = cases.filter((k) => k.breachAfter);
  const breachClaim = scenario === "stops_paying" ? rb.claim("estimate", `${breaches.length} of ${cases.length} affected loans would breach their DSCR covenant in this scenario`, { value: String(breaches.length), unit: "count", evidenceIds: cases.flatMap((k) => (k.l.minDscr ? [k.l.minDscr.ev] : [])) }) : null;
  if (breachClaim) tiles.push({ label: "Loans breaching (estimate)", value: String(breaches.length), unit: "count", tone: breaches.length ? "risk" : "good", claimId: breachClaim });
  rb.visual({ type: "kpis", id: rb.vid(), title: `${famName}: exposure at ${asOf}`, tiles });

  const nodes: NetNode[] = [];
  const edges: NetEdge[] = [];
  const add = (n: NetNode) => void (nodes.some((x) => x.id === n.id) || nodes.push(n));
  const parentId = `parent:${famName}`;
  if (fam.parent) add({ id: parentId, label: fam.parent, kind: "entity", evidenceIds: fam.links.map((l) => l.ev) });
  for (const id of ids) {
    const a = ar.lines.find((x) => x.tenantId === id);
    add({ id, label: nameOf(id), kind: "tenant", ...(a ? { value: usd(a.owed), unit: "USD" as const, claimId: arClaims.get(id)! } : {}), tone: a && a.buckets.b91.compare(ZERO) > 0 ? "risk" : a && a.owed.compare(ZERO) > 0 ? "watch" : "good" });
    if (fam.parent) edges.push({ from: parentId, to: id, label: "parent of", claimId: linkClaims.get(id)!, evidenceIds: fam.links.filter((l) => l.tenantId === id).map((l) => l.ev) });
  }
  for (const g of guarClaims) {
    const gid = `guarantor:${g.g.guarantor}`;
    if (gid !== parentId) add({ id: gid, label: g.g.guarantor, kind: "guarantor" });
    edges.push({ from: fam.parent && normQ(g.g.guarantor) === normQ(fam.parent) ? parentId : gid, to: g.tid, label: `guarantees (cap ${compactUsd(g.g.cap!)})`, value: g.g.cap!, unit: "USD", tone: "good", claimId: g.claim });
  }
  for (const l of leases) {
    const row = leaseRows.find((r) => r.lease === l.leaseId)!;
    add({ id: l.property, label: propertyName(ds, l.property), kind: "property", evidenceIds: [l.ev] });
    edges.push({ from: l.tenantId, to: l.property, label: `${l.leaseId}${row.base ? ` · ${compactUsd(row.base)}/mo` : ""}`, ...(row.base ? { value: row.base, unit: "USD" as const } : {}), evidenceIds: [l.ev] });
  }
  for (const k of cases) {
    add({ id: k.l.id, label: k.l.id, kind: "loan", ...(k.l.accounting.balance ? { value: usd(k.l.accounting.balance), unit: "USD" as const } : {}), tone: k.breachAfter ? "risk" : toneFor(k.before.dscr, k.before.min), ...(k.after ? { claimId: k.after.claim } : k.before.dscrClaim ? { claimId: k.before.dscrClaim } : {}), evidenceIds: [k.l.trackerEv] });
    for (const p of k.l.collateral) {
      add({ id: p, label: propertyName(ds, p), kind: "property" });
      edges.push({ from: p, to: k.l.id, label: "secures" });
    }
    add({ id: `lender:${k.l.lender}`, label: k.l.lender, kind: "lender" });
    edges.push({ from: k.l.id, to: `lender:${k.l.lender}`, label: k.after ? `DSCR ${k.before.dscr}x → ${k.after.dscr}x` : `DSCR ${k.before.dscr ?? "n/a"}x`, tone: k.breachAfter ? "risk" : "neutral", ...(k.after ? { claimId: k.after.claim } : {}) });
  }
  for (const p of paths) {
    add({ id: p.to.id, label: p.to.id, kind: "loan" });
    edges.push({ from: p.from.id, to: p.to.id, label: `cross-default ${p.to.crossDefault!.section.ref}`, tone: "risk", claimId: p.claim, evidenceIds: [p.to.crossDefault!.ev] });
  }
  rb.visual({ type: "network", id: rb.vid(), title: `${famName}: family → leases → properties → loans → lenders`, nodes, edges, focusNodeId: fam.parent ? parentId : ids[0]! });

  // Mermaid contagion diagram
  const mm: string[] = ["flowchart LR"];
  const P = mmId(parentId);
  mm.push(`  ${P}["${mmLabel(famName)}"]`);
  for (const id of ids) {
    const a = ar.lines.find((x) => x.tenantId === id);
    mm.push(`  ${mmId(id)}["${mmLabel(nameOf(id))}${a ? `<br/>owes ${compactUsd(usd(a.owed))}` : ""}"]`);
    if (fam.parent) mm.push(`  ${P} --> ${mmId(id)}`);
  }
  for (const l of leases) mm.push(`  ${mmId(l.tenantId)} -->|${mmLabel(l.leaseId)}| ${mmId(l.property)}["${mmLabel(propertyName(ds, l.property))}"]`);
  for (const k of cases) {
    mm.push(`  ${mmId(k.l.id)}{{"${k.l.id}<br/>DSCR ${k.before.dscr ?? "n/a"}x${k.after ? ` → ${k.after.dscr}x est.` : ""}<br/>covenant ${k.before.min ?? "n/a"}x"}}`);
    for (const p of k.l.collateral) if (props.includes(p)) mm.push(`  ${mmId(p)} --> ${mmId(k.l.id)}`);
    mm.push(`  ${mmId(k.l.id)} --> ${mmId(`lender:${k.l.lender}`)}["${mmLabel(k.l.lender)}"]`);
    if (k.breachAfter) mm.push(`  class ${mmId(k.l.id)} risk`);
  }
  for (const p of paths) mm.push(`  ${mmId(p.from.id)} -. "default triggers ${p.to.crossDefault!.section.ref} cross-default" .-> ${mmId(p.to.id)}`);
  mm.push("  classDef risk stroke:#FF5C6C,stroke-width:3px");
  rb.visual({ type: "diagram", id: rb.vid(), title: "Contagion path", mermaid: mm.join("\n"), caption: scenario === "stops_paying" ? "DSCR after = estimate: family T12 revenue removed, expenses unchanged, no re-leasing." : "Current DSCR per loan; dashed edges are cross-default clauses." });

  const bars: Extract<Visual, { type: "bars" }>["bars"] = [];
  for (const k of cases) {
    if (k.before.dscr) bars.push({ label: `${k.l.id} now`, value: k.before.dscr, tone: toneFor(k.before.dscr, k.before.min), ...(k.before.dscrClaim ? { claimId: k.before.dscrClaim } : {}) });
    if (k.after) bars.push({ label: `${k.l.id} without ${famName} (est.)`, value: k.after.dscr, tone: k.breachAfter ? "risk" : "watch", claimId: k.after.claim });
    if (k.before.min) bars.push({ label: `${k.l.id} covenant`, value: k.before.min, tone: "neutral", ...(k.before.minClaim ? { claimId: k.before.minClaim } : {}) });
  }
  rb.visual({ type: "bars", id: rb.vid(), title: "DSCR per loan: now vs scenario vs covenant", unit: "ratio", bars });
  const worst = [...cases].filter((k) => k.after).sort((a, b) => D(a.after!.dscr).compare(D(b.after!.dscr)))[0];
  if (worst?.before.dscr) {
    rb.visual({ type: "gauge", id: rb.vid(), title: `${worst.l.id} DSCR vs covenant`, unit: "ratio", value: worst.before.dscr, min: "0", max: "2.00", thresholds: worst.before.min ? [{ value: worst.before.min, label: `Covenant ${worst.before.min}x`, tone: "risk" }] : [], ...(worst.before.dscrClaim ? { claimId: worst.before.dscrClaim } : {}), compareValue: { label: `If ${famName} stops paying (est.)`, value: worst.after!.dscr } });
    rb.visual({
      type: "explainer",
      id: rb.vid(),
      title: `How the ${worst.l.id} scenario DSCR is built`,
      steps: [
        { label: "T12 NOI (accrual)", value: usd(loanCoverage(ds, rx, worst.l).noi), unit: "USD", op: "start", claimId: worst.before.noiClaim },
        { label: `less ${famName} T12 billed revenue`, value: usd(worst.removed), unit: "USD", op: "subtract", claimId: worst.after!.claim },
        { label: "÷ T12 debt service", value: usd(loanCoverage(ds, rx, worst.l).debtService), unit: "USD", op: "divide", claimId: worst.before.dsClaim },
        { label: "Scenario DSCR (estimate)", value: worst.after!.dscr, unit: "ratio", op: "result", claimId: worst.after!.claim },
        ...(worst.before.min ? [{ label: "vs covenant", value: worst.before.min, unit: "ratio" as const, op: "compare" as const, note: worst.breachAfter ? "Breach" : "Holds", ...(worst.before.minClaim ? { claimId: worst.before.minClaim } : {}) }] : []),
      ],
    });
  }
  rb.visual({ type: "table", id: rb.vid(), title: `${famName}: leases`, columns: [{ key: "lease", label: "Lease" }, { key: "tenant", label: "Tenant record" }, { key: "property", label: "Property" }, { key: "area", label: "Area", unit: "sf" }, { key: "base", label: "Base rent / mo", unit: "USD" }, { key: "recoveries", label: "Recoveries / mo", unit: "USD" }, { key: "expires", label: "Expires", unit: "date" }, { key: "owed", label: "AR owed", unit: "USD" }], rows: leaseRows });
  const cd = paths[0];
  if (cd) rb.visual({ type: "document", id: rb.vid(), title: `${cd.to.id} agreement: cross-default`, evidenceId: cd.to.crossDefault!.ev, highlight: "shall constitute an Event of Default under this Agreement" });

  // ---------------------------------------------------------------- speech
  const who = ids.length === 1 ? nameOf(ids[0]!) : `the ${famName} family's ${ids.length} tenant records`;
  const parts: string[] = [];
  if (scenario === "stops_paying" && cases.some((k) => k.after)) {
    const desc = cases.filter((k) => k.after).map((k) => `${k.l.id} from ${k.before.dscr}x to ${k.after!.dscr}x`).join(" and ");
    parts.push(`If ${who} stop${ids.length === 1 ? "s" : ""} paying, DSCR falls ${desc}, an estimate with expenses unchanged and no re-leasing${breaches.length ? `; ${breaches.length === cases.length ? "all" : breaches.length} below covenant` : ""}.`);
  } else parts.push(`The ${famName} family is ${ids.length} tenant records across ${props.length} properties, owing ${speakMoney(usd(owedTotal))}.`);
  if (paths.length) parts.push(`${paths[0]!.from.id} and ${paths[0]!.to.id} are both ${paths[0]!.to.lender} loans, and ${paths[0]!.to.id}'s cross-default clause means a default on one reaches the other.`);
  if (guarClaims.length) parts.push(`Only ${guarClaims.map((g) => g.g.covers.find((c) => /^L-/.test(c)) ?? g.tid).join(", ")} is guaranteed, capped at ${speakMoney(guarClaims[0]!.g.cap!)}.`);
  const headline =
    scenario === "stops_paying"
      ? `${famName}: ${ids.length} tenant record${ids.length === 1 ? "" : "s"}, ${breaches.length} of ${cases.length} loans would breach covenant${paths.length ? `; cross-default links ${paths.map((p) => `${p.from.id}→${p.to.id}`).join(", ")}` : ""}`
      : `${famName}: ${ids.length} tenant records, ${compactUsd(usd(owedTotal))} owed`;
  return rb.finish({
    question,
    entities: [...ids.map((id) => ({ id, label: nameOf(id), kind: "tenant" })), ...cases.map((k) => ({ id: k.l.id, label: k.l.id, kind: "loan" }))],
    period: cases[0]?.before.period ?? `as of ${asOf}`,
    headline,
    spoken: parts.join(" "),
    followUps: [
      ...cases.slice(0, 2).map((k) => `What's our exposure on ${propertyName(ds, k.l.collateral[0]!)}?`),
      ...(paths.length ? [`Check ${paths[0]!.to.id} across accounting, tracker and documents`] : []),
      "Which loans mature in the next 12 months?",
    ],
  });
}

function speakMoney(v: string): string {
  const n = Number(v);
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")} million`;
  return `$${Math.round(n / 1e3)} thousand`;
}

export const tenantExposure: VeraTool = {
  name: "tenant_exposure",
  description:
    "Exposure to ONE tenant and its corporate family (related tenant records linked by documents or the tracker, never by name): every lease, receivables, guaranties, each affected loan's DSCR now and if the family stops paying (estimate), covenant breaches, cash sweeps and cross-default contagion between loans. Use for 'What happens if Corvane stops paying?'.",
  parameters: {
    type: "object",
    properties: {
      tenant: { type: "string", description: "The tenant or parent company as the executive said it (legal name, trade name, parent, or tenant id)." },
      scenario: { type: "string", enum: ["stops_paying", "none"], description: "'stops_paying' (default) models the family's rent and recoveries disappearing; 'none' reports current exposure only." },
    },
    required: ["tenant"],
    additionalProperties: false,
  },
  run: (args, ctx) => runTenantExposure(str(args.tenant).trim(), args.scenario === "none" ? "none" : "stops_paying", ctx),
};



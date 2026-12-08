/**
 * property_exposure: "What's our exposure on the Dallas property?"
 * Debt (balance, terms, maturity, covenants), coverage (T12 NOI / debt
 * service vs covenant), tenant concentration, receivables, guaranties and the
 * conflicts between accounting, tracker and documents, for one property.
 */
import type { InvestigationResult, Tone, Visual } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { type Dataset, type Doc, activeDataset } from "../../engine/dataset.js";
import { resolveOne } from "../../engine/entities.js";
import { D, ZERO, compactUsd, pct, sum, usd } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { ToolContext, VeraTool } from "../registry.js";
import {
  type LoanFile,
  addDays,
  addMonths,
  arLines,
  excerptOf,
  guarantiesFor,
  latestRoll,
  loanCoverage,
  loansForProperty,
  monthEnd,
  propertyName,
  propertyRow,
  str,
  tenantRevenue,
  toneFor,
} from "./common.js";
import { dscrClaims, scenarioDscr } from "./dscr.js";
import { reconcileLoan } from "./reconcile.js";
import { boundedPropertyAnswer, speakDate, speakUsd } from "./shared.js";

type Tile = Extract<Visual, { type: "kpis" }>["tiles"][number];
type NetNode = Extract<Visual, { type: "network" }>["nodes"][number];
type NetEdge = Extract<Visual, { type: "network" }>["edges"][number];
type TEvent = Extract<Visual, { type: "timeline" }>["events"][number];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** A signed amendment's monthly abated amount, when the month falls in its abatement period. */
function abatementFor(d: Doc, month: string): { amount: Decimal; ref: string; excerpt: string } | null {
  const amt = d.sections.find((x) => /per month is abated/i.test(x.text));
  if (!amt) return null;
  const m = /\$([\d,]+\.\d{2})\**\s*per month is abated/i.exec(amt.text);
  if (!m) return null;
  const period = d.sections.find((x) => /is abated for/i.test(x.text));
  if (period) {
    const listed = [...period.text.matchAll(/(January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})/gi)].map((x) => `${x[2]}-${String(MONTHS.indexOf(x[1]!.toLowerCase()) + 1).padStart(2, "0")}`);
    if (listed.length && !listed.includes(month)) return null;
  }
  return { amount: D(m[1]!.replace(/,/g, "")), ref: amt.ref, excerpt: excerptOf(amt) };
}

const nextTestDate = (asOf: string) => {
  const [y, m] = asOf.split("-").map(Number);
  const q = Math.ceil(m! / 3) * 3;
  const d = monthEnd(`${y}-${String(q).padStart(2, "0")}`);
  return d > asOf ? d : monthEnd(addMonths(`${y}-${String(q).padStart(2, "0")}-01`, 3).slice(0, 7));
};

export async function runPropertyExposure(query: string, ctx: ToolContext, ds: Dataset = activeDataset()): Promise<InvestigationResult> {
  const rb = new ResultBuilder(ds, "property_exposure", ctx.investigationId);
  const rx = rb.rx;
  const question = `What's our exposure on ${query}?`;
  ctx.emitStep(`Finding “${query}” in the property register`, "accounting");
  const res = resolveOne(ds, query, "property");
  if (res.state === "ambiguous") return boundedPropertyAnswer(rb, question, query, res.candidates, "ambiguous");
  if (res.state === "not_found") return boundedPropertyAnswer(rb, question, query, [], "not_found");
  const code = res.hit.id;
  const name = propertyName(ds, code);
  const pRow = propertyRow(ds, code)!;
  const propEv = rx.row(ds.tables.get("properties")!, pRow);
  const asOf = ds.asOf;

  // ---------------------------------------------------------------- debt
  ctx.emitStep(`Reading the Loan Master for loans secured by ${name}`, "tracker");
  const loans = loansForProperty(ds, rx, code);
  for (const l of loans) {
    ctx.emitStep(`Reading the loan agreement for ${l.id}${l.agreement ? "" : " (none executed on file)"}`, "documents");
    ctx.emitStep(`Reading the balance sheet: notes payable for ${l.id}`, "accounting");
  }
  loans.sort((a, b) => (b.accounting.balance ?? ZERO).compare(a.accounting.balance ?? ZERO));
  const recs = new Map<string, ReturnType<typeof reconcileLoan>>();
  ctx.emitStep("Comparing accounting, tracker and documents on maturity, balance, rate and extension", "documents");
  for (const l of loans) recs.set(l.id, reconcileLoan(rb, l));
  const primary: LoanFile | undefined = loans[0];

  // ---------------------------------------------------------------- coverage
  ctx.emitStep(`Reading the income statement: trailing 12 months at ${name}`, "accounting");
  const covs = new Map(loans.map((l) => [l.id, loanCoverage(ds, rx, l)]));
  const dscrs = new Map(loans.map((l) => [l.id, dscrClaims(rb, l, covs.get(l.id)!)]));

  // ---------------------------------------------------------------- rent roll
  const roll = latestRoll(ds, rx, code);
  const rollMonth = roll.table ? roll.table.name.slice(-7) : null;
  ctx.emitStep(`Reading the ${rollMonth ?? "latest"} rent roll: ${roll.lines.length} occupied leases`, "accounting");
  const gaps: string[] = [];
  for (const c of covs.values()) for (const m of c.missing) gaps.push(`${m.property} is missing ${m.months.join(", ")} in the income statement.`);
  if (rollMonth && rollMonth < asOf.slice(0, 7)) gaps.push(`Latest rent roll is ${rollMonth}.`);
  if (rollMonth && rollMonth < asOf.slice(0, 7)) rb.issue("stale", "watch", `The latest rent roll for ${name} is ${rollMonth}; the books are as of ${asOf}.`, []);
  const byTenant = new Map<string, { name: string; base: Decimal; rec: Decimal; area: Decimal; evs: string[]; leaseTo: string[]; leases: string[] }>();
  for (const ln of roll.lines) {
    const e = byTenant.get(ln.tenantId) ?? { name: ln.tenantName, base: ZERO, rec: ZERO, area: ZERO, evs: [], leaseTo: [], leases: [] };
    e.base = e.base.add(ln.monthlyBase);
    e.rec = e.rec.add(ln.monthlyRecoveries);
    e.area = e.area.add(ln.area);
    e.evs.push(ln.ev);
    e.leaseTo.push(ln.leaseTo);
    e.leases.push(ln.leaseId);
    byTenant.set(ln.tenantId, e);
  }
  const totalBase = sum([...byTenant.values()].map((t) => t.base));
  const ranked = [...byTenant.entries()].sort((a, b) => b[1].base.compare(a[1].base));
  const shareClaims = new Map<string, { claim: string; pct: string }>();
  for (const [tid, t] of ranked.slice(0, 5)) {
    const p = pct(t.base, totalBase, 1);
    const claim = rb.computed(`${t.name} is ${p}% of ${name}'s in-place monthly base rent (${rollMonth} rent roll)`, {
      label: `${t.name} share of base rent`,
      formula: "tenant monthly base rent ÷ sum(occupied monthly base rent) × 100",
      definition: "In-place base rent per the rent roll (contract rent; abatements recorded only in billing are not reflected).",
      period: rollMonth ?? "n/a",
      inputs: [
        { label: `${t.name} monthly base rent`, value: usd(t.base), unit: "USD", evidenceIds: t.evs },
        { label: "All occupied leases, monthly base rent", value: usd(totalBase), unit: "USD", evidenceIds: roll.lines.map((l) => l.ev) },
      ],
      result: p,
      unit: "pct",
      excluded: [{ label: "Vacant suites", value: usd(roll.vacantSf), reason: "No rent (area in SF shown)" }],
    });
    shareClaims.set(tid, { claim, pct: p });
  }
  const top = ranked[0];

  // ---------------------------------------------------------------- receivables
  ctx.emitStep(`Reading the receivables aging for ${name}'s tenants`, "accounting");
  const ar = arLines(ds, rx, (r) => r.property === code);
  if (!ar.table) gaps.push("No receivables aging export.");
  const arOwed = sum(ar.lines.map((a) => a.owed));
  const ar91 = sum(ar.lines.map((a) => (a.buckets.b91.compare(ZERO) > 0 ? a.buckets.b91 : ZERO)));
  const credits = ar.lines.filter((a) => a.credits.compare(ZERO) < 0);
  const arClaim = ar.table
    ? rb.computed(`Receivables owed by ${name}'s tenants at ${asOf}`, {
        label: `AR owed at ${name}`,
        formula: "sum(positive aging buckets) over the property's tenants",
        definition: "Open receivables owed to us; credit balances are never netted against amounts owed.",
        period: `as of ${asOf}`,
        inputs: ar.lines.filter((a) => a.owed.compare(ZERO) > 0).map((a) => ({ label: a.tenantName, value: usd(a.owed), unit: "USD" as const, evidenceIds: [a.ev] })),
        result: usd(arOwed),
        unit: "USD",
        excluded: credits.map((c) => ({ label: `${c.tenantName} credit balance`, value: usd(c.credits), reason: "Credit owed to the tenant; not netted" })),
      })
    : null;
  if (!ar.table) rb.issue("missing", "watch", "No receivables aging export was found.", []);
  const ar91Claim = ar.table
    ? rb.computed(`Receivables over 90 days at ${name}`, {
        label: `AR 91+ at ${name}`,
        formula: "sum(91+ bucket) over the property's tenants",
        definition: "Receivables more than 90 days past due.",
        period: `as of ${asOf}`,
        inputs: ar.lines.filter((a) => a.buckets.b91.compare(ZERO) > 0).map((a) => ({ label: a.tenantName, value: usd(a.buckets.b91), unit: "USD" as const, evidenceIds: [a.ev] })),
        result: usd(ar91),
        unit: "USD",
        excluded: [],
      })
    : null;
  const tenantAr = new Map(ar.lines.map((a) => [a.tenantId, a]));
  const arrears = ar.lines.filter((a) => a.buckets.b91.compare(ZERO) > 0).sort((a, b) => b.owed.compare(a.owed));
  const atRisk = arrears[0] ?? (top ? tenantAr.get(top[0]) : undefined);
  const atRiskClaims = new Map<string, { owed: string; b91: string }>();
  for (const a of arrears) {
    const o = rb.claim("fact", `${a.tenantName} owes ${usd(a.owed)} at ${asOf} (aging)`, { value: usd(a.owed), unit: "USD", evidenceIds: [a.ev] });
    const b = rb.claim("fact", `${a.tenantName}: ${usd(a.buckets.b91)} is more than 90 days past due`, { value: usd(a.buckets.b91), unit: "USD", evidenceIds: [a.ev] });
    atRiskClaims.set(a.tenantId, { owed: o, b91: b });
  }
  // Forward rent from tenants already 91+ behind (contract, from the rent roll): a different measure from AR.
  let rentAtRiskClaim: string | null = null;
  let rentAtRiskValue: string | null = null;
  const riskTenants = arrears.filter((a) => byTenant.has(a.tenantId));
  if (riskTenants.length) {
    const inputs = riskTenants.map((a) => {
      const t = byTenant.get(a.tenantId)!;
      return { label: `${t.name}: (base ${usd(t.base)} + recoveries ${usd(t.rec)}) × 12`, value: usd(t.base.add(t.rec).multiply("12")), unit: "USD" as const, evidenceIds: t.evs };
    });
    rentAtRiskClaim = rb.computed(`Annual in-place rent from tenants already more than 90 days behind`, {
      label: "Rent at risk (next 12 months, in-place)",
      formula: "sum((monthly base rent + monthly recoveries) × 12) for tenants with a 91+ balance",
      definition: "Forward contract rent still due from tenants already in serious arrears. It is NOT added to receivables: AR is past months, this is future months.",
      period: `12 months from ${rollMonth ?? asOf}`,
      inputs,
      result: (rentAtRiskValue = usd(sum(inputs.map((i) => D(i.value))))),
      unit: "USD",
      excluded: [{ label: "Receivables already owed", value: usd(arOwed), reason: "Past-due months are counted in AR, never added to forward rent" }],
    });
  }

  // ---------------------------------------------------------------- billing vs rent roll
  if (rollMonth && roll.lines.length) {
    const billed = tenantRevenue(ds, rx, [...byTenant.keys()], [code], [rollMonth]);
    for (const [tid, t] of byTenant) {
      const b = billed.get(tid);
      const gl = b?.byMonthBase.get(rollMonth);
      if (!b || !gl) continue;
      const diff = t.base.subtract(gl);
      if (diff.abs().compare("1") <= 0) continue;
      const amend = ds.documents.filter((d) => d.docType === "lease_amendment" && d.executed && (d.related.includes(tid) || t.leases.some((l) => d.related.includes(l))));
      const dc = rb.computed(`${t.name}: rent roll base rent minus base rent billed in ${rollMonth}`, {
        label: `${t.name} rent roll vs billing`,
        formula: "rent roll monthly base rent − GL base rent billed for the month",
        definition: "Difference between the contract rent the rent roll carries and what accounting billed.",
        period: rollMonth,
        inputs: [
          { label: "Rent roll monthly base rent", value: usd(t.base), unit: "USD", evidenceIds: t.evs },
          { label: "GL base rent billed", value: usd(gl), unit: "USD", evidenceIds: b.evs },
        ],
        result: usd(diff),
        unit: "USD",
        excluded: [],
      });
      const abated = amend.map((d) => ({ d, a: abatementFor(d, rollMonth) })).find((x) => x.a && x.a.amount.equals(diff));
      if (abated) {
        rb.claim("fact", `${t.name}: the difference ${usd(diff)} equals the monthly abated amount in the signed “${abated.d.title}” (${abated.a!.ref}) for ${rollMonth}; billing is correct, the rent roll carries contract rent`, {
          value: usd(diff),
          unit: "USD",
          evidenceIds: [...t.evs, ...b.evs, rx.clause(abated.d, abated.a!.ref, abated.a!.excerpt)],
          calcId: rb.calc({ label: "Abatement check", formula: "(rent roll base rent − GL base rent billed) = monthly abated amount", definition: "A signed rent abatement explains the gap between the rent roll and billing.", period: rollMonth, inputs: [{ label: "Rent roll − billed", value: usd(diff), unit: "USD", evidenceIds: [...t.evs, ...b.evs] }, { label: "Monthly abated amount", value: usd(abated.a!.amount), unit: "USD", evidenceIds: [rx.clause(abated.d, abated.a!.ref, abated.a!.excerpt)] }], result: usd(diff), unit: "USD", excluded: [] }),
        });
        continue;
      }
      rb.issue(
        "conflict",
        "watch",
        `${t.name}: the ${rollMonth} rent roll shows ${usd(t.base)}/month base rent but accounting billed ${usd(gl)} (difference ${usd(diff)}); no signed amendment's abatement matches it.`,
        [...t.evs, ...b.evs.slice(0, 2), ...amend.map((d) => rx.clause(d))],
        [dc],
      );
    }
  }

  // ---------------------------------------------------------------- guaranties
  ctx.emitStep(`Checking the document library for guaranties of ${name}'s leases`, "documents");
  const leaseIds = roll.lines.map((l) => l.leaseId);
  const guaranties = guarantiesFor(ds, rx, [...leaseIds, ...byTenant.keys()]).filter((g) => g.executed);
  const guarantyInfo: { guarantor: string; tenantId: string; cap: string; capClaim: string; uncovered: string | null; uncoveredClaim: string | null; evs: string[] }[] = [];
  for (const g of guaranties) {
    if (!g.cap) continue;
    const tid = g.covers.find((c) => byTenant.has(c)) ?? g.covers.find((c) => /^T-/.test(c)) ?? "";
    const capClaim = rb.claim("fact", `${g.guarantor} guarantees ${byTenant.get(tid)?.name ?? tid}'s lease, capped at ${g.cap}`, { value: g.cap, unit: "USD", evidenceIds: [g.capEv, ...(g.scopeEv ? [g.scopeEv] : [])] });
    const owed = tenantAr.get(tid)?.owed;
    let uncovered: string | null = null;
    let uncoveredClaim: string | null = null;
    if (owed && owed.compare(D(g.cap)) > 0) {
      uncovered = usd(owed.subtract(D(g.cap)));
      uncoveredClaim = rb.computed(`${byTenant.get(tid)?.name ?? tid}: receivables above the guaranty cap`, {
        label: "AR above guaranty cap",
        formula: "tenant AR owed − guaranty cap",
        definition: "Amount already owed that the guaranty could not cover even if called in full.",
        period: `as of ${asOf}`,
        inputs: [
          { label: "AR owed", value: usd(owed), unit: "USD", evidenceIds: [tenantAr.get(tid)!.ev] },
          { label: "Guaranty cap", value: g.cap, unit: "USD", evidenceIds: [g.capEv] },
        ],
        result: uncovered,
        unit: "USD",
        excluded: [{ label: "Security deposit / letter of credit", reason: "Not netted; reported separately if in the lease" }],
      });
    }
    guarantyInfo.push({ guarantor: g.guarantor, tenantId: tid, cap: g.cap, capClaim, uncovered, uncoveredClaim, evs: [g.capEv] });
  }

  // ---------------------------------------------------------------- top-tenant ghost DSCR
  let ghost: { dscr: string; claim: string; tenant: string; material: boolean } | null = null;
  if (primary && top) {
    const cov = covs.get(primary.id)!;
    const rev = tenantRevenue(ds, rx, [top[0]], primary.collateral, cov.months).get(top[0])!;
    if (cov.dscr && rev.total.compare(ZERO) > 0) {
      const revClaim = rb.computed(`${top[1].name}: T12 revenue billed at ${name} (base rent + recoveries + other)`, {
        label: `${top[1].name} T12 billed revenue`,
        formula: "sum(GL revenue credits for the tenant), 12 months",
        definition: "Accrual revenue billed to the tenant (the same basis as NOI), whether or not collected.",
        period: `${cov.months[0]} to ${cov.months.at(-1)}`,
        inputs: [
          { label: "Base rent billed", value: usd(rev.base), unit: "USD", evidenceIds: rev.evs },
          { label: "Recoveries billed", value: usd(rev.recoveries), unit: "USD", evidenceIds: rev.evs },
          { label: "Other income billed", value: usd(rev.other), unit: "USD", evidenceIds: rev.evs },
        ],
        result: usd(rev.total),
        unit: "USD",
        excluded: [],
      });
      const s = scenarioDscr(rb, primary, cov, [{ label: `${top[1].name} T12 billed revenue`, value: rev.total, evidenceIds: rev.evs }], `ESTIMATE: ${primary.id} DSCR without ${top[1].name} (T12 basis, expenses unchanged, no re-leasing)`);
      rb.claim("assumption", "Without-tenant DSCR assumes the tenant's T12 billed revenue disappears, operating expenses stay the same and the space is not re-let.", { evidenceIds: [] });
      const material = Boolean(dscrs.get(primary.id)!.min && D(s.dscr).compare(D(dscrs.get(primary.id)!.min!)) < 0) || D(cov.dscr).subtract(s.dscr).compare("0.10") >= 0;
      ghost = { dscr: s.dscr, claim: s.claim, tenant: top[1].name, material };
      void revClaim;
    }
  }

  // ---------------------------------------------------------------- exposure definition
  rb.claim(
    "interpretation",
    "Exposure is shown as separate measures that are never summed: debt outstanding (what we owe the lender), receivables owed by this property's tenants (past months billed, unpaid) and forward in-place rent from tenants already in 91+ arrears (future months). Guaranty caps limit recovery; they are not netted.",
    { evidenceIds: [propEv] },
  );

  // ---------------------------------------------------------------- extension test & sweep
  const extInfo: { met: boolean; text: string; claim: string } | null = (() => {
    if (!primary || !primary.extension.available || !primary.extension.dscrTest) return null;
    if (primary.extensionDocs.some((e) => e.executed)) return null;
    const d = dscrs.get(primary.id)!.dscr;
    if (!d) return null;
    const met = D(d).compare(D(primary.extension.dscrTest.value)) >= 0;
    const text = `${primary.id} extension test: DSCR ${d}x is ${met ? "at or above" : "below"} the ${primary.extension.dscrTest.value}x required by ${primary.extension.dscrTest.section.ref}`;
    return { met, text, claim: rb.claim("interpretation", text, { evidenceIds: [primary.extension.dscrTest.ev, ...(dscrs.get(primary.id)!.dscrClaim ? [] : [])] }) };
  })();
  if (extInfo && !extInfo.met) rb.issue("risk", "watch", `${extInfo.text}: on today's numbers the extension option could not be exercised.`, [primary!.extension.dscrTest!.ev]);
  for (const l of loans) {
    const dc = dscrs.get(l.id)!;
    if (dc.breach) rb.issue("risk", "material", `${l.id} DSCR ${dc.dscr}x is below the ${dc.min}x covenant${l.sweep ? `; the cash sweep (${l.sweep.section.ref}) applies below ${l.sweep.value}x` : ""}.`, [l.minDscr!.ev, ...(l.sweep ? [l.sweep.ev] : [])]);
  }

  // ---------------------------------------------------------------- visuals
  const pd = primary ? dscrs.get(primary.id)! : null;
  const pRec = primary ? recs.get(primary.id)! : null;
  const tiles: Tile[] = [];
  if (primary && pRec?.balance) tiles.push({ label: `Debt outstanding (${primary.id})`, value: pRec.balance, unit: "USD", tone: "neutral", ...(pRec.balanceClaim ? { claimId: pRec.balanceClaim } : {}) });
  if (pd?.dscr) tiles.push({ label: "DSCR (T12)", value: pd.dscr, unit: "ratio", tone: toneFor(pd.dscr, pd.min), ...(pd.dscrClaim ? { claimId: pd.dscrClaim } : {}) });
  if (pd?.min) tiles.push({ label: "Covenant minimum", value: pd.min, unit: "ratio", ...(pd.minClaim ? { claimId: pd.minClaim } : {}) });
  if (primary?.maturity.date) tiles.push({ label: "Maturity (authoritative)", value: primary.maturity.date, unit: "date", tone: primary.maturity.date <= addMonths(asOf, 12) ? "watch" : "neutral", ...(pRec?.maturityClaim ? { claimId: pRec.maturityClaim } : {}) });
  if (top) tiles.push({ label: `Top tenant share (${top[1].name})`, value: shareClaims.get(top[0])!.pct, unit: "pct", tone: D(shareClaims.get(top[0])!.pct).compare("25") >= 0 ? "watch" : "neutral", claimId: shareClaims.get(top[0])!.claim });
  if (ar91Claim) tiles.push({ label: "Receivables 91+ days", value: usd(ar91), unit: "USD", tone: ar91.compare(ZERO) > 0 ? "risk" : "good", claimId: ar91Claim });
  if (rentAtRiskClaim) tiles.push({ label: "Forward rent from 91+ tenants (12 mo, not added to AR)", value: rentAtRiskValue!, unit: "USD", tone: "watch", claimId: rentAtRiskClaim });
  if (arClaim) tiles.push({ label: "Receivables owed", value: usd(arOwed), unit: "USD", claimId: arClaim });
  if (!primary) tiles.unshift({ label: "Loans secured by this property", value: "0", unit: "count", tone: "good" });
  rb.visual({ type: "kpis", id: rb.vid(), title: `${name}: exposure at ${asOf}`, tiles });

  if (primary && pd?.dscr) {
    const thresholds: Extract<Visual, { type: "gauge" }>["thresholds"] = [];
    if (pd.min) thresholds.push({ value: pd.min, label: `Covenant ${pd.min}x`, tone: "risk" });
    if (primary.sweep && primary.sweep.value !== pd.min) thresholds.push({ value: primary.sweep.value, label: `Cash sweep ${primary.sweep.value}x`, tone: "watch" });
    if (primary.extension.dscrTest) thresholds.push({ value: primary.extension.dscrTest.value, label: `Extension test ${primary.extension.dscrTest.value}x`, tone: "watch" });
    const maxV = Math.max(2, Math.ceil((Number(pd.dscr) + 0.5) * 2) / 2);
    rb.visual({
      type: "gauge",
      id: rb.vid(),
      title: `${primary.id} DSCR vs covenant (${pd.period})`,
      unit: "ratio",
      value: pd.dscr,
      min: "0",
      max: maxV.toFixed(2),
      thresholds,
      ...(pd.dscrClaim ? { claimId: pd.dscrClaim } : {}),
      ...(ghost?.material ? { compareValue: { label: `Without ${ghost.tenant} (estimate)`, value: ghost.dscr } } : {}),
    });
  }

  if (ranked.length) {
    const slices = ranked.slice(0, 5).map(([tid, t]) => ({ label: t.name, value: usd(t.base), tone: (tenantAr.get(tid)?.buckets.b91.compare(ZERO) ?? 0) > 0 ? ("risk" as Tone) : ("neutral" as Tone), claimId: shareClaims.get(tid)!.claim }));
    const rest = sum(ranked.slice(5).map(([, t]) => t.base));
    if (ranked.length > 5) slices.push({ label: `${ranked.length - 5} other tenants`, value: usd(rest), tone: "neutral", claimId: shareClaims.get(top![0])!.claim });
    rb.visual({ type: "share", id: rb.vid(), title: `In-place monthly base rent by tenant (${rollMonth} rent roll)`, unit: "USD", total: usd(totalBase), slices });
  }

  // network
  const nodes: NetNode[] = [{ id: code, label: name, kind: "property", evidenceIds: [propEv] }];
  const edges: NetEdge[] = [];
  const netTenants = new Set([...ranked.slice(0, 5).map(([t]) => t), ...arrears.filter((a) => byTenant.has(a.tenantId)).map((a) => a.tenantId)]);
  for (const tid of netTenants) {
    const t = byTenant.get(tid)!;
    const a = tenantAr.get(tid);
    const risky = (a?.buckets.b91.compare(ZERO) ?? 0) > 0;
    nodes.push({ id: tid, label: t.name, kind: "tenant", value: usd(t.base), unit: "USD", tone: risky ? "risk" : "neutral", ...(shareClaims.get(tid) ? { claimId: shareClaims.get(tid)!.claim } : {}), evidenceIds: t.evs });
    edges.push({ from: tid, to: code, label: risky ? `leases · owes ${compactUsd(usd(a!.owed))}` : "leases", value: usd(t.base), unit: "USD", tone: risky ? "risk" : "neutral", ...(atRiskClaims.get(tid) ? { claimId: atRiskClaims.get(tid)!.owed } : {}) });
  }
  for (const l of loans) {
    const r = recs.get(l.id)!;
    nodes.push({ id: l.id, label: `${l.id}${l.collateral.length > 1 ? ` (pool of ${l.collateral.length})` : ""}`, kind: "loan", ...(r.balance ? { value: r.balance, unit: "USD" as const } : {}), tone: dscrs.get(l.id)!.breach ? "risk" : r.maturityConflict ? "watch" : "neutral", ...(r.balanceClaim ? { claimId: r.balanceClaim } : {}), evidenceIds: [l.trackerEv] });
    edges.push({ from: code, to: l.id, label: "secures", evidenceIds: [l.trackerEv, ...(l.agreementEv ? [l.agreementEv] : [])] });
    if (!nodes.some((n) => n.id === `lender:${l.lender}`)) nodes.push({ id: `lender:${l.lender}`, label: l.lender, kind: "lender", evidenceIds: [l.trackerEv] });
    edges.push({ from: l.id, to: `lender:${l.lender}`, label: "owed to", ...(r.balance ? { value: r.balance, unit: "USD" as const } : {}), ...(r.balanceClaim ? { claimId: r.balanceClaim } : {}) });
    for (const other of l.collateral.filter((c) => c !== code)) {
      if (!nodes.some((n) => n.id === other)) nodes.push({ id: other, label: propertyName(ds, other), kind: "property", tone: "neutral" });
      edges.push({ from: other, to: l.id, label: "also secures" });
    }
  }
  for (const g of guarantyInfo) {
    const gid = `guarantor:${g.guarantor}`;
    if (!nodes.some((n) => n.id === gid)) nodes.push({ id: gid, label: g.guarantor, kind: "guarantor", value: g.cap, unit: "USD", claimId: g.capClaim, evidenceIds: g.evs });
    if (nodes.some((n) => n.id === g.tenantId)) edges.push({ from: gid, to: g.tenantId, label: `guarantees (cap ${compactUsd(g.cap)})`, value: g.cap, unit: "USD", claimId: g.capClaim });
  }
  rb.visual({ type: "network", id: rb.vid(), title: `${name}: tenants, debt, lender and guarantors`, nodes, edges, focusNodeId: code });

  // timeline
  const events: TEvent[] = [];
  for (const l of loans) {
    const r = recs.get(l.id)!;
    if (l.maturity.date) events.push({ date: l.maturity.date, label: `${l.id} maturity (${l.maturity.source})`, tone: l.maturity.date <= addMonths(asOf, 12) ? "risk" : "watch", evidenceIds: l.maturity.evs });
    if (r.maturityConflict && l.tracker.maturity && l.tracker.maturity !== l.maturity.date) events.push({ date: l.tracker.maturity, label: `${l.id} maturity per tracker (not supported by a signed document)`, tone: "watch", evidenceIds: [l.trackerEv] });
    const exec = l.extensionDocs.some((e) => e.executed);
    if (l.extension.available && !exec && l.maturity.date) {
      if (l.extension.noticeMaxDays !== null) events.push({ date: addDays(l.maturity.date, -l.extension.noticeMaxDays), label: `${l.id} extension notice window opens`, tone: "neutral", evidenceIds: [l.extension.dscrTest?.ev ?? l.extension.clause!.ev] });
      if (l.extension.noticeMinDays !== null) events.push({ date: addDays(l.maturity.date, -l.extension.noticeMinDays), label: `${l.id} extension notice deadline${l.extension.dscrTest ? ` (needs DSCR ≥ ${l.extension.dscrTest.value}x)` : ""}`, tone: extInfo && !extInfo.met ? "risk" : "watch", evidenceIds: [l.extension.dscrTest?.ev ?? l.extension.clause!.ev] });
      if (l.extension.extendedTo) events.push({ date: l.extension.extendedTo, label: `${l.id} maturity if the option is exercised`, tone: "neutral", evidenceIds: [l.extension.clause!.ev] });
    }
    for (const c of l.rateCaps) if (c.termination) events.push({ date: c.termination, label: `${l.id} rate cap expires`, tone: l.maturity.date && c.termination < l.maturity.date ? "risk" : "neutral", evidenceIds: [c.ev] });
    if (l.minDscr) events.push({ date: nextTestDate(asOf), label: `Next ${l.id} covenant test date`, tone: "neutral", evidenceIds: [l.minDscr.ev] });
  }
  const leaseEvents = ranked
    .flatMap(([tid, t]) => t.leaseTo.map((d) => ({ d, tid, t })))
    .filter((x) => x.d)
    .sort((a, b) => a.d.localeCompare(b.d))
    .filter((x, i) => i < 4 || netTenants.has(x.tid))
    .slice(0, 8);
  for (const x of leaseEvents) events.push({ date: x.d, label: `${x.t.name} lease expires`, tone: netTenants.has(x.tid) && (tenantAr.get(x.tid)?.buckets.b91.compare(ZERO) ?? 0) > 0 ? "risk" : "neutral", evidenceIds: x.t.evs });
  events.push({ date: asOf, label: "Books closed (as of)", tone: "neutral" });
  events.sort((a, b) => a.date.localeCompare(b.date));
  rb.visual({ type: "timeline", id: rb.vid(), title: `${name}: maturity, extension and lease dates`, events });

  if (loans.length) {
    const rows = loans.flatMap((l) => recs.get(l.id)!.rows.map((r) => ({ ...r, label: loans.length > 1 ? `${l.id} ${r.label}` : r.label })));
    if (pd?.dscr && primary) {
      const cert = primary.compliance.find((c) => c.reportedDscr);
      rows.push({ label: "DSCR", cells: [`${pd.dscr}x computed (${pd.period})`, null, cert ? `${cert.reportedDscr}x reported (${cert.period ?? "?"})` : null], agree: !cert || D(cert.reportedDscr!).subtract(pd.dscr).abs().compare("0.05") <= 0, evidenceIds: cert ? [cert.ev] : [], ...(pd.dscrClaim ? { claimId: pd.dscrClaim } : {}) });
      if (cert) rb.claim("fact", `${primary.id} compliance certificate reports DSCR ${cert.reportedDscr}x for ${cert.period ?? "its period"} (borrower-reported, not recalculated)`, { value: cert.reportedDscr!, unit: "ratio", evidenceIds: [cert.ev] });
    }
    rb.visual({ type: "compare", id: rb.vid(), title: "Accounting vs Tracker vs Documents", columns: ["accounting", "tracker", "documents"], rows });
  }

  if (primary && pd?.dscr) {
    const cov = covs.get(primary.id)!;
    const steps: Extract<Visual, { type: "explainer" }>["steps"] = [
      { label: "T12 revenue (accrual, billed)", value: usd(cov.revenue), unit: "USD", op: "start", claimId: pd.noiClaim },
      { label: "less operating expenses", value: usd(cov.opex), unit: "USD", op: "subtract", claimId: pd.noiClaim },
      { label: "T12 NOI", value: usd(cov.noi), unit: "USD", op: "result", claimId: pd.noiClaim },
      { label: `÷ T12 debt service${cov.includesPrincipal ? " (interest + principal)" : " (interest)"}`, value: usd(cov.debtService), unit: "USD", op: "divide", claimId: pd.dsClaim },
      { label: "DSCR", value: pd.dscr, unit: "ratio", op: "result", ...(pd.dscrClaim ? { claimId: pd.dscrClaim } : {}) },
    ];
    if (pd.min) steps.push({ label: `vs covenant minimum (${primary.minDscr!.section.ref})`, value: pd.min, unit: "ratio", op: "compare", ...(pd.minClaim ? { claimId: pd.minClaim } : {}), note: pd.breach ? "Below covenant" : "Above covenant" });
    if (primary.extension.dscrTest && extInfo) steps.push({ label: `vs extension test (${primary.extension.dscrTest.section.ref})`, value: primary.extension.dscrTest.value, unit: "ratio", op: "compare", claimId: extInfo.claim, note: extInfo.met ? "Test met" : "Test not met" });
    if (ghost) steps.push({ label: `Without ${ghost.tenant} (estimate)`, value: ghost.dscr, unit: "ratio", op: "note", claimId: ghost.claim, note: "T12 billed revenue removed; expenses unchanged; no re-leasing" });
    rb.visual({ type: "explainer", id: rb.vid(), title: `How ${primary.id} DSCR is built`, steps });
    if (primary.dscrDef) rb.visual({ type: "document", id: rb.vid(), title: `${primary.id} agreement: DSCR definition`, evidenceId: primary.dscrDef.ev, highlight: "DSCR = T12 NOI (accrual basis) / T12 Debt Service" });
    if (pRec?.maturityConflict || pRec?.trackerSaysExecutedButUnsigned) {
      const ec = primary.extension.dscrTest ?? primary.maturityClause;
      if (primary.maturityClause) rb.visual({ type: "document", id: rb.vid(), title: `${primary.id} agreement: maturity date`, evidenceId: primary.maturityClause.ev, highlight: primary.maturityClause.date });
      if (ec && ec !== primary.maturityClause) rb.visual({ type: "document", id: rb.vid(), title: `${primary.id} agreement: extension conditions`, evidenceId: ec.ev, highlight: excerptOf(ec.section, 80) });
    }
  }

  if (ar.lines.length) {
    const rowsH = ar.lines.filter((a) => a.owed.compare(ZERO) > 0 || a.credits.compare(ZERO) < 0).sort((a, b) => b.owed.compare(a.owed));
    const cols = ["0-30", "31-60", "61-90", "91+"];
    rb.visual({
      type: "heatmap",
      id: rb.vid(),
      title: `Receivables aging at ${name} (${asOf})`,
      unit: "USD",
      rows: rowsH.map((a) => a.tenantName),
      columns: cols,
      cells: rowsH.map((a) => [a.buckets.b0, a.buckets.b31, a.buckets.b61, a.buckets.b91].map((x) => usd(x))),
      tones: rowsH.map((a) => [a.buckets.b0, a.buckets.b31, a.buckets.b61, a.buckets.b91].map((x, i) => (x.compare(ZERO) < 0 ? "good" : x.isZero() ? null : i === 3 ? "risk" : i === 2 ? "watch" : "neutral"))),
    });
  }

  // ---------------------------------------------------------------- speech
  const parts: string[] = [];
  if (primary && pRec?.balance) {
    parts.push(
      `${name}'s debt exposure is the ${speakUsd(pRec.balance)} ${primary.lender} loan ${primary.id}${primary.maturity.date ? `, maturing ${speakDate(primary.maturity.date)}` : ""}${pd?.dscr ? `, with DSCR at ${pd.dscr}x${pd.min ? ` against a ${pd.min}x covenant` : ""}` : ""}.`,
    );
  } else parts.push(`${name} has no loan secured by it in the Loan Master.`);
  if (atRisk && atRisk.buckets.b91.compare(ZERO) > 0) {
    const sh = shareClaims.get(atRisk.tenantId);
    parts.push(`${atRisk.tenantName}${sh ? `, ${sh.pct}% of base rent,` : ""} owes ${speakUsd(usd(atRisk.owed))}, ${speakUsd(usd(atRisk.buckets.b91))} of it over 90 days.`);
  } else if (top) parts.push(`The largest tenant, ${top[1].name}, is ${shareClaims.get(top[0])!.pct}% of base rent.`);
  if (pRec?.trackerSaysExecutedButUnsigned) parts.push("The tracker shows the loan extended, but only an unsigned draft exists.");
  else if (pRec?.maturityConflict) parts.push("The sources disagree on the maturity date.");
  const atRiskName = atRisk?.tenantName ?? top?.[1].name;
  const followUps = [
    ...(atRiskName ? [`What happens if ${atRiskName} stops paying?`] : []),
    ...(primary ? [`Check ${primary.id} across accounting, tracker and documents`] : []),
    "Which loans mature in the next 12 months?",
    `What if occupancy at ${name} drops 10% and rates rise 100 basis points?`,
  ];
  const headline = primary && pRec?.balance
    ? `${name}: ${compactUsd(pRec.balance)} ${primary.lender} debt, DSCR ${pd?.dscr ?? "n/a"}x vs ${pd?.min ?? "n/a"}x covenant${pRec.trackerSaysExecutedButUnsigned || pRec.maturityConflict ? "; maturity in dispute" : ""}`
    : `${name}: no secured debt; ${compactUsd(usd(arOwed))} receivables owed`;
  return rb.finish({
    question,
    entities: [{ id: code, label: name, kind: "property" }, ...loans.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" }))],
    period: pd?.period ?? `as of ${asOf}`,
    headline,
    spoken: parts.join(" "),
    followUps,
    coverage: gaps.length ? { state: "partial", note: gaps.join(" ") } : { state: "complete", note: "Loan master, executed agreements, balance sheet, 12 closed months of income statement, the latest rent roll, the receivables aging and guaranties were all read." },
  });
}

export const propertyExposure: VeraTool = {
  name: "property_exposure",
  description:
    "Full exposure on ONE property: its loan(s) (balance, rate, maturity, covenants, extension), DSCR vs covenant with the agreement's definition, tenant concentration, receivables owed by its tenants, guaranties, and conflicts between accounting, tracker and signed documents. Use for 'What's our exposure on the Dallas property?' or 'How exposed are we at Trinity Crossing?'.",
  parameters: {
    type: "object",
    properties: {
      property: { type: "string", description: "The property as the executive said it: a name, a city, or a property code (e.g. 'Dallas', 'Trinity Crossing', 'DAL-TCO')." },
    },
    required: ["property"],
    additionalProperties: false,
  },
  run: (args, ctx) => runPropertyExposure(str(args.property).trim(), ctx),
};

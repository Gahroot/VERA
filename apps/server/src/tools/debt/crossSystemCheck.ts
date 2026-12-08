/**
 * cross_system_check: what accounting, the tracker and signed documents each
 * say about a loan, property or tenant, field by field: agreements,
 * contradictions, which source is authoritative and why. Unsigned documents
 * are shown and flagged, never used as the authority.
 */
import type { InvestigationResult, Visual } from "@vera/investigation";
import { type Dataset, type Doc, activeDataset } from "../../engine/dataset.js";
import { resolveEntities } from "../../engine/entities.js";
import { D, usd } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { type LoanFile, allLoans, excerptOf, latestRoll, leasesOf, loanCoverage, plain, propertyName, str, tenantRevenue, tenantRow } from "./common.js";
import { dscrClaims } from "./dscr.js";
import { reconcileLoan } from "./reconcile.js";

type CompareRow = Extract<Visual, { type: "compare" }>["rows"][number];
type TEvent = Extract<Visual, { type: "timeline" }>["events"][number];

/** Monthly base rent in force on a date, from an executed lease's rent schedule table. */
function docRent(doc: Doc, date: string): string | null {
  for (const line of doc.body.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const t = plain(line);
    const p = /(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(t);
    const amts = [...t.matchAll(/\$([\d,]+\.\d{2})/g)];
    if (p && amts.length && p[1]! <= date && date <= p[2]!) return amts.at(-1)![1]!.replace(/,/g, "");
  }
  return null;
}

export async function runCrossSystemCheck(subject: string, ctx: ToolContext, ds: Dataset = activeDataset()): Promise<InvestigationResult> {
  const rb = new ResultBuilder(ds, "cross_system_check", ctx.investigationId);
  const rx = rb.rx;
  const asOf = ds.asOf;
  const question = `What do accounting, the tracker and the documents say about ${subject}?`;
  ctx.emitStep(`Finding “${subject}” among loans, properties and tenants`);
  const exactLoan = ds.boards.get("loan_master")?.items.find((i) => i.name.toLowerCase() === subject.toLowerCase().replace(/\s+/g, ""));
  const hits = exactLoan ? [{ kind: "loan" as const, id: exactLoan.name, label: exactLoan.name, score: 1, detail: "" }] : resolveEntities(ds, subject, ["loan", "property", "tenant"]);
  const top = hits.filter((h) => h.score === hits[0]?.score);
  if (!top.length || top.length > 1) {
    const n = rb.claim("fact", top.length ? `${top.length} records match “${subject}”` : `Nothing matches “${subject}”`, { value: String(top.length), unit: "count" });
    rb.issue(top.length ? "ambiguous" : "missing", top.length ? "watch" : "info", top.length ? `“${subject}” matches ${top.map((h) => `${h.label} (${h.kind} ${h.id})`).join("; ")}.` : `No loan, property or tenant named “${subject}”.`, [], [n]);
    rb.visual({ type: "kpis", id: rb.vid(), title: "Matches", tiles: [{ label: "Candidates", value: String(top.length), unit: "count", claimId: n }] });
    rb.visual({ type: "table", id: rb.vid(), title: `Which “${subject}”?`, columns: [{ key: "kind", label: "Kind" }, { key: "id", label: "Id" }, { key: "label", label: "Name" }, { key: "detail", label: "Detail" }], rows: top.map((h) => ({ kind: h.kind, id: h.id, label: h.label, detail: h.detail })) });
    return rb.finish({ question, entities: top.map((h) => ({ id: h.id, label: h.label, kind: h.kind })), period: "n/a", headline: top.length ? `“${subject}” is ambiguous: ${top.length} matches` : `Nothing matches “${subject}”`, spoken: top.length ? `“${subject}” matches ${top.length} records: ${top.map((h) => h.label).join(" and ")}. Which one?` : `I couldn't find a loan, property or tenant called “${subject}”.`, followUps: top.map((h) => `Check ${h.label} across systems`), coverage: { state: top.length ? "partial" : "unavailable", note: "Subject not resolved." } });
  }
  const hit = top[0]!;
  const rows: CompareRow[] = [];
  const events: TEvent[] = [{ date: asOf, label: "Books closed (as of)", tone: "neutral" }];
  const docs: { ev: string; highlight: string; title: string }[] = [];
  let loans: LoanFile[] = [];
  const all = allLoans(ds, rx);
  let label = hit.label;

  if (hit.kind === "loan") loans = all.filter((l) => l.id === hit.id);
  if (hit.kind === "property") loans = all.filter((l) => l.collateral.includes(hit.id));
  ctx.emitStep("Reading the Loan Master, balance sheet, notes payable and executed loan documents", "documents");
  for (const l of loans) {
    const rec = reconcileLoan(rb, l);
    rows.push(...rec.rows.map((r) => ({ ...r, label: loans.length > 1 || hit.kind !== "loan" ? `${l.id} ${r.label}` : r.label })));
    const cov = loanCoverage(ds, rx, l);
    const dc = dscrClaims(rb, l, cov);
    const cert = l.compliance.find((c) => c.reportedDscr);
    if (dc.dscr) rows.push({ label: `${l.id} DSCR (latest T12)`, cells: [`${dc.dscr}x computed (${dc.period})`, null, null], agree: true, evidenceIds: [], ...(dc.dscrClaim ? { claimId: dc.dscrClaim } : {}) });
    // The borrower's certificate, recomputed from the books on the certificate's own T12 period.
    const certEnd = cert?.period ? /to (\d{4}-\d{2})/.exec(cert.period)?.[1] : undefined;
    if (cert && certEnd) {
      const cc = loanCoverage(ds, rx, l, certEnd);
      if (cc.dscr) {
        const booksClaim = rb.computed(`${l.id} DSCR recomputed from the books for the certificate period ${cert.period}`, {
          label: `${l.id} DSCR, certificate period`,
          formula: "T12 NOI ÷ T12 Debt Service",
          definition: "Same definition as the agreement, on the compliance certificate's T12 window.",
          period: cert.period!,
          inputs: [
            { label: "T12 NOI", value: usd(cc.noi), unit: "USD", evidenceIds: cc.noiEvs },
            { label: "T12 Debt Service", value: usd(cc.debtService), unit: "USD", evidenceIds: [...cc.interestEvs, ...cc.principalEvs] },
          ],
          result: cc.dscr,
          unit: "ratio",
          excluded: [],
        });
        const agree = cc.dscr === cert.reportedDscr;
        rows.push({ label: `${l.id} DSCR (certificate period)`, cells: [`${cc.dscr}x from the books`, null, `${cert.reportedDscr}x reported`], agree, evidenceIds: [cert.ev, ...cc.interestEvs.slice(0, 1)], claimId: booksClaim });
        if (!agree) rb.issue("conflict", "material", `${l.id}: the compliance certificate reports DSCR ${cert.reportedDscr}x for ${cert.period}, but the books give ${cc.dscr}x for the same period. The certificate is borrower-reported; the books are the record.`, [cert.ev], [booksClaim]);
      }
    }
    if (l.maturityClause) {
      events.push({ date: l.maturityClause.date, label: `${l.id} maturity per executed agreement`, tone: "risk", evidenceIds: [l.maturityClause.ev] });
      docs.push({ ev: l.maturityClause.ev, highlight: l.maturityClause.date, title: `${l.id}: ${l.maturityClause.section.ref} maturity` });
    }
    if (l.tracker.maturity && l.tracker.maturity !== l.maturityClause?.date) events.push({ date: l.tracker.maturity, label: `${l.id} maturity per tracker`, tone: "watch", evidenceIds: [l.trackerEv] });
    if (l.accounting.npMaturity && l.accounting.npMaturity !== l.maturityClause?.date) events.push({ date: l.accounting.npMaturity, label: `${l.id} maturity per accounting`, tone: "watch", evidenceIds: [l.accounting.npEv!] });
    for (const e of l.extensionDocs) events.push({ date: e.doc.signedDate ?? e.doc.modified, label: `${e.doc.title}${e.executed ? " signed" : " (unsigned draft, dated)"}`, tone: e.executed ? "good" : "watch", evidenceIds: [e.ev] });
    if (l.tracker.lastUpdated) events.push({ date: l.tracker.lastUpdated, label: `${l.id} tracker row last updated`, tone: "neutral", evidenceIds: [l.trackerEv] });
    for (const c of l.compliance) events.push({ date: c.doc.signedDate ?? c.doc.modified, label: `${l.id} compliance certificate`, tone: "neutral", evidenceIds: [c.ev] });
    if (l.extension.clause && l.extension.available) docs.push({ ev: (l.extension.dscrTest ?? l.extension.clause).ev, highlight: "DSCR", title: `${l.id}: extension conditions` });
  }

  // Leases: tenant subject → its leases; property subject → the largest leases.
  let tenantIds: string[] = [];
  if (hit.kind === "tenant") tenantIds = [hit.id];
  if (hit.kind === "property") {
    const roll = latestRoll(ds, rx, hit.id);
    tenantIds = [...roll.lines].sort((a, b) => b.monthlyBase.compare(a.monthlyBase)).slice(0, 3).map((l) => l.tenantId);
    label = propertyName(ds, hit.id);
    const pl = ds.boards.get("property_list")?.items.find((i) => i.values["Property Code"] === hit.id);
    const pr = ds.tables.get("properties")!.rows.find((p) => p.code === hit.id)!;
    if (pl) {
      const acc = rx.row(ds.tables.get("properties")!, pr);
      const trk = rx.item(ds.boards.get("property_list")!, pl);
      rows.push({ label: "Rentable SF", cells: [str(pr.rsf), str(pl.values.RSF), null], agree: str(pr.rsf) === str(pl.values.RSF), evidenceIds: [acc, trk] });
      const loanIds = loans.map((l) => l.id).join(", ");
      rows.push({ label: "Loan", cells: [loans.map((l) => l.accounting.balance ? l.id : null).filter(Boolean).join(", ") || null, str(pl.values.Loan) || null, loans.filter((l) => l.agreement).map((l) => l.id).join(", ") || null], agree: !str(pl.values.Loan) || str(pl.values.Loan) === loanIds, evidenceIds: [trk, ...loans.flatMap((l) => l.accounting.evs)] });
    }
  }
  ctx.emitStep("Comparing lease terms and rent: lease register, rent roll, billing and signed leases", "accounting");
  const curMonth = asOf.slice(0, 7);
  for (const tid of tenantIds) {
    const tname = str(tenantRow(ds, tid)?.legal_name);
    for (const l of leasesOf(ds, rx, tid)) {
      const roll = latestRoll(ds, rx, l.property);
      const rl = roll.lines.find((x) => x.leaseId === l.leaseId);
      const ldocs = ds.documents.filter((d) => d.related.includes(l.leaseId));
      const lease = ldocs.find((d) => d.executed && d.docType === "lease");
      const termS = lease?.sections.find((s) => /^Term\b/.test(s.text));
      const termDates = termS ? [...termS.text.matchAll(/\*\*(\d{4}-\d{2}-\d{2})\*\*/g)].map((m) => m[1]!) : [];
      const docEnd = termDates.at(-1) ?? null;
      const termEv = lease && termS ? rx.clause(lease, termS.ref, excerptOf(termS)) : null;
      const cells = [l.end || null, null, docEnd];
      const endVals = [l.end, rl?.leaseTo, docEnd].filter(Boolean);
      rows.push({ label: `${l.leaseId} expiry`, cells: [`${l.end} (lease register)${rl ? `; ${rl.leaseTo} (rent roll)` : ""}`, cells[1]!, docEnd], agree: new Set(endVals).size <= 1, evidenceIds: [l.ev, ...(rl ? [rl.ev] : []), ...(termEv ? [termEv] : [])] });
      if (docEnd) events.push({ date: docEnd, label: `${l.leaseId} (${tname}) expires per signed lease`, tone: "neutral", ...(termEv ? { evidenceIds: [termEv] } : {}) });
      if (termEv && termS) docs.push({ ev: termEv, highlight: docEnd ?? "", title: `${l.leaseId}: term` });
      if (new Set(endVals).size > 1) rb.issue("conflict", "watch", `${l.leaseId} expiry disagrees: register ${l.end}, rent roll ${rl?.leaseTo ?? "n/a"}, signed lease ${docEnd ?? "n/a"}. The signed lease wins.`, [l.ev, ...(rl ? [rl.ev] : []), ...(termEv ? [termEv] : [])]);
      // rent: rent roll vs GL billed (current month) vs documents (lease schedule, then executed amendments)
      const billed = tenantRevenue(ds, rx, [tid], [l.property], [curMonth]).get(tid)!;
      const gl = billed.byMonthBase.get(curMonth);
      const schedule = lease ? docRent(lease, `${curMonth}-01`) : null;
      const amend = ldocs.filter((d) => d.executed && d.docType === "lease_amendment");
      const abSec = amend.flatMap((d) => d.sections.filter((s) => /shall pay monthly Base Rent of/i.test(s.text)).map((s) => ({ d, s })))[0];
      const abRent = abSec ? /monthly Base Rent of \**\$([\d,]+\.\d{2})/i.exec(abSec.s.text)?.[1]?.replace(/,/g, "") : null;
      const docVal = abRent ? `${abRent} payable (${abSec!.d.title}); contract ${schedule ?? "?"}` : schedule;
      const docEvs = [...(lease ? [rx.clause(lease, "§2.1", schedule ? `Rent schedule: monthly Base Rent ${schedule} for ${curMonth}` : undefined)] : []), ...(abSec ? [rx.clause(abSec.d, abSec.s.ref, excerptOf(abSec.s))] : [])];
      const vals = [rl ? usd(rl.monthlyBase) : null, gl ? usd(gl) : null, schedule].filter((x): x is string => Boolean(x));
      // Billing within 1 cent of contract minus the documented abatement is agreement.
      const glMatchesDocs = gl && abRent && schedule ? D(schedule).subtract(gl).subtract(D(schedule).subtract(abRent)).abs().compare("0.01") <= 0 : false;
      const agree = new Set(vals).size <= 1 || Boolean(glMatchesDocs && rl && usd(rl.monthlyBase) === D(schedule!).toFixed(2));
      rows.push({ label: `${l.leaseId} monthly base rent (${curMonth})`, cells: [`${rl ? `${usd(rl.monthlyBase)} rent roll` : "n/a"}; ${gl ? `${usd(gl)} billed` : "not billed"}`, null, docVal], agree, evidenceIds: [...(rl ? [rl.ev] : []), ...billed.evs, ...docEvs] });
      if (!agree) rb.issue("conflict", "watch", `${l.leaseId} rent for ${curMonth}: rent roll ${rl ? usd(rl.monthlyBase) : "n/a"}, billed ${gl ? usd(gl) : "n/a"}, signed documents ${docVal ?? "n/a"}.`, [...(rl ? [rl.ev] : []), ...billed.evs.slice(0, 2), ...docEvs]);
      for (const d of ldocs.filter((x) => !x.executed)) rb.issue("unverified", "info", `“${d.title}” is not executed; not authoritative.`, [rx.clause(d)]);
    }
    // parent per source
    const wl = ds.boards.get("tenant_watchlist")?.items.find((i) => i.values["Tenant ID"] === tid);
    const recital = ds.documents.filter((d) => d.executed && d.related.includes(tid)).map((d) => ({ d, m: /subsidiary of ([A-Z][A-Za-z0-9&.,' -]+?), an?\s/i.exec(plain(d.body)) })).find((x) => x.m && !/^Guarantor$/i.test(x.m[1]!));
    if (wl || recital) {
      const tt = ds.tables.get("tenants")!;
      const pv = [str(tenantRow(ds, tid)?.parent_name), str(wl?.values.Parent), recital ? recital.m![1]! : ""].filter(Boolean).map((x) => x.toLowerCase());
      rows.push({ label: `${tname} parent`, cells: [str(tenantRow(ds, tid)?.parent_name) || "(blank)", str(wl?.values.Parent) || null, recital ? recital.m![1]! : null], agree: new Set(pv).size <= 1, evidenceIds: [rx.row(tt, tenantRow(ds, tid)!), ...(wl ? [rx.item(ds.boards.get("tenant_watchlist")!, wl)] : []), ...(recital ? [rx.clause(recital.d)] : [])] });
    }
  }

  const disagree = rows.filter((r) => !r.agree);
  const nAgree = rb.claim("computed", `${rows.length - disagree.length} of ${rows.length} compared fields agree across sources`, { value: String(rows.length - disagree.length), unit: "count", evidenceIds: [...new Set(rows.flatMap((r) => r.evidenceIds))].slice(0, 20) });
  const nDis = rb.claim("computed", `${disagree.length} fields disagree`, { value: String(disagree.length), unit: "count", evidenceIds: [...new Set(disagree.flatMap((r) => r.evidenceIds))] });
  rb.claim("interpretation", "Authority: executed documents for contract terms (maturity, rate, covenants, lease term, contract rent); accounting for balances and billed amounts; the tracker is a working record and never overrides either. Unsigned drafts are not authoritative.", { evidenceIds: [] });
  rb.visual({ type: "kpis", id: rb.vid(), title: `${label}: source agreement`, tiles: [{ label: "Fields compared", value: String(rows.length), unit: "count" }, { label: "Agree", value: String(rows.length - disagree.length), unit: "count", tone: "good", claimId: nAgree }, { label: "Disagree", value: String(disagree.length), unit: "count", tone: disagree.length ? "risk" : "good", claimId: nDis }] });
  rb.visual({ type: "compare", id: rb.vid(), title: `${label}: Accounting vs Tracker vs Documents`, columns: ["accounting", "tracker", "documents"], rows });
  for (const d of docs.slice(0, 2)) rb.visual({ type: "document", id: rb.vid(), title: d.title, evidenceId: d.ev, highlight: d.highlight });
  events.sort((a, b) => a.date.localeCompare(b.date));
  rb.visual({ type: "timeline", id: rb.vid(), title: "What each source says, when", events });
  const firstDis = disagree[0];
  return rb.finish({
    question,
    entities: [{ id: hit.id, label, kind: hit.kind }, ...loans.filter((l) => l.id !== hit.id).map((l) => ({ id: l.id, label: l.id, kind: "loan" }))],
    period: `as of ${asOf}`,
    headline: disagree.length ? `${label}: ${disagree.length} of ${rows.length} fields disagree across systems` : `${label}: all ${rows.length} compared fields agree`,
    spoken: disagree.length ? `${disagree.length} of ${rows.length} fields disagree for ${label}${firstDis ? `, starting with ${firstDis.label}` : ""}. Signed documents win on terms and accounting on balances; each conflict is on screen.` : `All ${rows.length} fields I compared for ${label} agree across accounting, the tracker and the signed documents.`,
    followUps: [...loans.slice(0, 1).map((l) => `What's our exposure on ${propertyName(ds, l.collateral[0]!)}?`), "Which loans mature in the next 12 months?"],
    coverage: { state: rows.length ? "complete" : "partial", note: rows.length ? "Every comparable field found in the three systems was compared." : "No comparable fields found." },
  });
}

export const crossSystemCheck: VeraTool = {
  name: "cross_system_check",
  description:
    "Compare what accounting, the project tracker and signed documents each say about a loan, property or tenant (maturity, balance, rate, extension status, lease term, rent, parent): agreements, contradictions, which source is authoritative and why; unsigned drafts flagged. Use for 'Do our systems agree on LN-01?'.",
  parameters: {
    type: "object",
    properties: { subject: { type: "string", description: "A loan id (e.g. 'LN-01'), a property (name, city or code) or a tenant name." } },
    required: ["subject"],
    additionalProperties: false,
  },
  run: (args, ctx) => runCrossSystemCheck(str(args.subject).trim(), ctx),
};


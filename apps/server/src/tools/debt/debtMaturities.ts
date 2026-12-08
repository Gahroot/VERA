/**
 * debt_maturities: loans maturing within N months of the as-of date, on the
 * authoritative maturity (executed documents > accounting > tracker), with
 * every disagreement flagged and each loan's vulnerabilities: floating vs
 * fixed, rate caps expiring, DSCR vs covenant and extension test, stale
 * tracker balances.
 */
import type { InvestigationResult, Visual } from "@vera/investigation";
import { type Dataset, activeDataset } from "../../engine/dataset.js";
import { D, compactUsd, sum, usd } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { addDays, addMonths, allLoans, daysBetween, documentRate, isFloating, loanCoverage, propertyName, str, toneFor } from "./common.js";
import { dscrClaims } from "./dscr.js";
import { reconcileLoan } from "./reconcile.js";
import { speakDate, speakUsd } from "./shared.js";

type CompareRow = Extract<Visual, { type: "compare" }>["rows"][number];

export async function runDebtMaturities(monthsArg: number, ctx: ToolContext, ds: Dataset = activeDataset()): Promise<InvestigationResult> {
  const months = Number.isFinite(monthsArg) && monthsArg > 0 ? Math.min(120, Math.round(monthsArg)) : 12;
  const rb = new ResultBuilder(ds, "debt_maturities", ctx.investigationId);
  const rx = rb.rx;
  const asOf = ds.asOf;
  const end = addMonths(asOf, months);
  const question = `Which loans mature in the next ${months} months?`;
  ctx.emitStep("Reading the Loan Master", "tracker");
  const loans = allLoans(ds, rx);
  ctx.emitStep(`Reading ${loans.filter((l) => l.agreement).length} executed loan agreements and extension documents`, "documents");
  ctx.emitStep("Reading the balance sheet and notes payable schedule", "accounting");
  const inWin = (d: string | null) => Boolean(d && d <= end);
  const due = loans.filter((l) => inWin(l.maturity.date));
  const disputed = loans.filter((l) => !inWin(l.maturity.date) && (inWin(l.tracker.maturity || null) || inWin(l.accounting.npMaturity)));
  due.sort((a, b) => str(a.maturity.date).localeCompare(str(b.maturity.date)));

  const compareRows: CompareRow[] = [];
  const tableRows: Record<string, string | null>[] = [];
  const bars: Extract<Visual, { type: "bars" }>["bars"] = [];
  const events: Extract<Visual, { type: "timeline" }>["events"] = [{ date: asOf, label: "As of", tone: "neutral" }, { date: end, label: `End of ${months}-month window`, tone: "neutral" }];
  const balClaims: string[] = [];
  const balances: { v: ReturnType<typeof D>; evs: string[]; id: string }[] = [];
  const vulnText: string[] = [];
  ctx.emitStep("Reading the income statement: T12 NOI and debt service per loan", "accounting");
  for (const l of [...due, ...disputed]) {
    const rec = reconcileLoan(rb, l);
    for (const r of rec.rows) if (!r.agree) compareRows.push({ ...r, label: `${l.id} ${r.label}` });
    if (!due.includes(l)) {
      rb.issue("conflict", "watch", `${l.id} is NOT in the window on its authoritative maturity (${l.maturity.date}, ${l.maturity.source}), but another source puts it inside: tracker ${l.tracker.maturity || "n/a"}, accounting ${l.accounting.npMaturity ?? "n/a"}.`, [l.trackerEv, ...l.maturity.evs]);
      continue;
    }
    const cov = loanCoverage(ds, rx, l);
    const dc = dscrClaims(rb, l, cov);
    const floating = isFloating(l);
    const rate = documentRate(l);
    const vulns: string[] = [];
    const days = daysBetween(asOf, l.maturity.date!);
    rb.computed(`${l.id}: days from ${asOf} to maturity`, { label: `${l.id} days to maturity`, formula: "maturity − as-of date", definition: "Calendar days to the authoritative maturity date.", period: asOf, inputs: [{ label: "Maturity", value: l.maturity.date!, unit: "date", evidenceIds: l.maturity.evs }], result: String(days), unit: "days", excluded: [] });
    if (floating) vulns.push("floating rate");
    else vulns.push("fixed rate must refinance at today's rates");
    for (const c of l.rateCaps) {
      if (c.termination && c.termination < l.maturity.date!) {
        const cc = rb.claim("fact", `${l.id} rate cap (strike ${c.strike ?? "?"}%) expires ${c.termination}, before the ${l.maturity.date} maturity`, { value: c.termination, unit: "date", evidenceIds: [c.ev] });
        rb.issue("partial", "watch", `${l.id} is unhedged from ${addDays(c.termination, 1)} to maturity ${l.maturity.date}: the rate cap expires first.`, [c.ev], [cc]);
        vulns.push(`rate cap expires ${c.termination}`);
        events.push({ date: c.termination, label: `${l.id} rate cap expires`, tone: "risk", evidenceIds: [c.ev] });
      }
    }
    if (floating && !l.rateCaps.length) vulns.push("no rate cap on file");
    if (dc.breach) vulns.push(`DSCR ${dc.dscr}x below ${dc.min}x covenant`);
    else if (dc.dscr && dc.min && toneFor(dc.dscr, dc.min) === "watch") vulns.push(`DSCR ${dc.dscr}x within 0.10x of covenant`);
    let ext = "none";
    if (l.extension.available && !l.extensionDocs.some((e) => e.executed)) {
      if (l.extension.dscrTest && dc.dscr) {
        const met = D(dc.dscr).compare(D(l.extension.dscrTest.value)) >= 0;
        rb.claim("interpretation", `${l.id} extension DSCR test (${l.extension.dscrTest.section.ref}): ${dc.dscr}x vs ${l.extension.dscrTest.value}x required: ${met ? "met" : "NOT met"}`, { evidenceIds: [l.extension.dscrTest.ev] });
        ext = `option to ${l.extension.extendedTo ?? "?"}: DSCR test ${met ? "met" : "not met"} (${dc.dscr}x vs ${l.extension.dscrTest.value}x)`;
        if (!met) vulns.push("extension DSCR test not met");
      } else ext = `option to ${l.extension.extendedTo ?? "?"}`;
      if (l.extension.noticeMinDays !== null) events.push({ date: addDays(l.maturity.date!, -l.extension.noticeMinDays), label: `${l.id} extension notice deadline`, tone: "watch", evidenceIds: [l.extension.clause!.ev] });
    } else if (l.extensionDocs.some((e) => e.executed)) ext = "executed";
    if (rec.trackerSaysExecutedButUnsigned) vulns.push("tracker says extended; only an unsigned draft");
    if (rec.notes.some((n) => /balance/.test(n))) vulns.push("tracker balance stale");
    vulnText.push(`${l.id}: ${vulns.join("; ")}`);
    if (rec.balance) {
      balances.push({ v: D(rec.balance), evs: l.accounting.evs, id: l.id });
      if (rec.balanceClaim) balClaims.push(rec.balanceClaim);
    }
    events.push({ date: l.maturity.date!, label: `${l.id} matures (${compactUsd(rec.balance ?? l.tracker.balance ?? "0")}, ${l.lender})`, tone: "risk", evidenceIds: l.maturity.evs });
    tableRows.push({ loan: l.id, lender: l.lender, collateral: l.collateral.map((c) => propertyName(ds, c)).join(", "), balance: rec.balance, maturity: l.maturity.date, days: String(days), source: l.maturity.source, rate: rate?.text ?? (floating ? `${l.tracker.index} + ${l.tracker.spread}` : l.tracker.fixedRate), dscr: dc.dscr, covenant: dc.min, extension: ext, vulnerabilities: vulns.join("; ") });
    if (dc.dscr) bars.push({ label: `${l.id} DSCR (covenant ${dc.min ?? "n/a"}x)`, value: dc.dscr, tone: toneFor(dc.dscr, dc.min), ...(dc.dscrClaim ? { claimId: dc.dscrClaim } : {}) });
  }
  rb.claim("interpretation", "Maturity authority: an executed extension or loan agreement wins, then the accounting notes payable schedule, then the tracker. Unsigned drafts never change a date.", { evidenceIds: [] });
  const countClaim = rb.claim("computed", `${due.length} loans mature on or before ${end} (authoritative maturity)`, { value: String(due.length), unit: "count", evidenceIds: due.flatMap((l) => l.maturity.evs) });
  const total = sum(balances.map((b) => b.v));
  const totalClaim = due.length
    ? rb.computed(`Balance of loans maturing within ${months} months`, { label: "Maturing balance", formula: "sum(balance-sheet notes payable) over maturing loans", definition: "Accounting balance at the latest close.", period: `as of ${asOf}`, inputs: balances.map((b) => ({ label: b.id, value: usd(b.v), unit: "USD" as const, evidenceIds: b.evs })), result: usd(total), unit: "USD", excluded: [] })
    : null;
  const floatingDue = due.filter(isFloating);
  const floatClaim = rb.claim("computed", `${floatingDue.length} of the ${due.length} maturing loans float`, { value: String(floatingDue.length), unit: "count", evidenceIds: floatingDue.map((l) => l.rateClause?.ev ?? l.trackerEv) });

  rb.visual({ type: "kpis", id: rb.vid(), title: `Debt maturing by ${end}`, tiles: [{ label: "Loans maturing", value: String(due.length), unit: "count", tone: due.length ? "watch" : "good", claimId: countClaim }, ...(totalClaim ? [{ label: "Balance maturing", value: usd(total), unit: "USD" as const, tone: "watch" as const, claimId: totalClaim }] : []), { label: "Floating", value: String(floatingDue.length), unit: "count", claimId: floatClaim }, { label: "Source conflicts", value: String(compareRows.length), unit: "count", tone: compareRows.length ? "risk" : "good" }] });
  events.sort((a, b) => a.date.localeCompare(b.date));
  rb.visual({ type: "timeline", id: rb.vid(), title: `Maturities and deadlines through ${end}`, events });
  rb.visual({ type: "table", id: rb.vid(), title: "Maturing loans and their vulnerabilities", columns: [{ key: "loan", label: "Loan" }, { key: "lender", label: "Lender" }, { key: "collateral", label: "Collateral" }, { key: "balance", label: "Balance", unit: "USD" }, { key: "maturity", label: "Maturity", unit: "date" }, { key: "days", label: "Days", unit: "days" }, { key: "source", label: "Per" }, { key: "rate", label: "Rate" }, { key: "dscr", label: "DSCR", unit: "ratio" }, { key: "covenant", label: "Covenant", unit: "ratio" }, { key: "extension", label: "Extension" }, { key: "vulnerabilities", label: "Vulnerabilities" }], rows: tableRows });
  if (bars.length) rb.visual({ type: "bars", id: rb.vid(), title: "DSCR of maturing loans", unit: "ratio", bars });
  if (compareRows.length) rb.visual({ type: "compare", id: rb.vid(), title: "Where the sources disagree", columns: ["accounting", "tracker", "documents"], rows: compareRows });

  const listing = due.map((l) => `${l.id} on ${speakDate(l.maturity.date!)}`).join(", ");
  const spoken = due.length
    ? `${due.length} loans, ${speakUsd(usd(total))} in total, mature within ${months} months: ${listing}.${compareRows.length ? " The sources disagree on some of them; I've flagged each conflict." : ""}`
    : `No loan matures within ${months} months on its authoritative date.${disputed.length ? " But the tracker or accounting puts some inside the window; see the conflicts." : ""}`;
  return rb.finish({
    question,
    entities: due.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" })),
    period: `${asOf} to ${end}`,
    headline: due.length ? `${due.length} loans (${compactUsd(usd(total))}) mature by ${end}${compareRows.length ? `; ${compareRows.length} source conflicts` : ""}` : `No maturities by ${end}`,
    spoken,
    coverage: rb.ds.tables.has("income_statement_monthly") && loans.every((l) => l.agreement) ? { state: "complete", note: `All ${loans.length} Loan Master loans read with their executed agreements, balance sheet and T12 income statement.` } : { state: "partial", note: "Some loans lack an executed agreement or the income statement is missing; see the issues." },
    followUps: [...due.slice(0, 2).map((l) => `What's our exposure on ${propertyName(ds, l.collateral[0]!)}?`), ...due.slice(0, 1).map((l) => `Check ${l.id} across accounting, tracker and documents`), "What if rates rise 100 basis points?"],
  });
}

export const debtMaturities: VeraTool = {
  name: "debt_maturities",
  description:
    "Loans maturing within a window (default 12 months) on the authoritative maturity (signed documents > accounting > tracker), with conflicts flagged and each loan's vulnerabilities: floating vs fixed, rate caps expiring, DSCR vs covenant and extension test, stale tracker balances. Use for 'What debt is coming due?'.",
  parameters: {
    type: "object",
    properties: { months: { type: "number", description: "Window in months from the as-of date. Default 12." } },
    additionalProperties: false,
  },
  run: (args, ctx) => runDebtMaturities(Number(args.months ?? 12), ctx),
};

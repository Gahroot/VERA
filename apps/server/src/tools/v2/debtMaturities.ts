/** debt_maturities on v2: loans maturing within N months on the authoritative maturity, from the store. */
import type { InvestigationResult, Visual } from "@vera/investigation";
import { compactUsd, D, sum, usd } from "../../engine/money.js";
import { speakDate, speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { addMonths, daysBetween, properties, V2Builder } from "./common.js";
import { dscrTest, toneOf, v2Loans, worstStatus } from "./loans.js";

export async function runDebtMaturitiesV2(monthsArg: number, ctx: ToolContext): Promise<InvestigationResult> {
  const months = Number.isFinite(monthsArg) && monthsArg > 0 ? Math.min(120, Math.round(monthsArg)) : 12;
  const b = new V2Builder("debt_maturities", ctx);
  const asOf = b.asOf;
  const end = addMonths(asOf, months);
  ctx.emitStep("Reading the Loan Master", "tracker");
  ctx.emitStep("Reading the executed loan documents", "documents");
  ctx.emitStep("Reading the loan register and notes payable", "accounting");
  const loans = v2Loans(b);
  const names = new Map(properties(b).map((p) => [p.code, p.name]));
  const inWin = (d: string | null) => Boolean(d && d <= end);
  const due = loans.filter((l) => inWin(l.maturity.date)).sort((a, b2) => (a.maturity.date ?? "").localeCompare(b2.maturity.date ?? ""));
  const disputed = loans.filter((l) => !inWin(l.maturity.date) && (inWin(l.trk.maturity) || inWin(l.acc.maturity)));
  ctx.emitStep("Testing covenants on each loan's own definitions", "accounting");

  type Ev = Extract<Visual, { type: "timeline" }>["events"][number];
  const events: Ev[] = [{ date: asOf, label: "As of", tone: "neutral" }, { date: end, label: `End of ${months}-month window`, tone: "neutral" }];
  const compareRows = [...due, ...disputed].flatMap((l) => l.conflicts);
  const tableRows: Record<string, string | null>[] = [];
  const bars: Extract<Visual, { type: "bars" }>["bars"] = [];
  for (const l of disputed) b.issue("conflict", "watch", `${l.id} is NOT in the window on its authoritative maturity (${l.maturity.date ?? "none"}, ${l.maturity.source}), but another source puts it inside: tracker ${l.trk.maturity ?? "n/a"}, accounting ${l.acc.maturity ?? "n/a"}.`, [...l.trk.evs, ...l.maturity.evs]);
  for (const l of due) {
    const days = daysBetween(asOf, l.maturity.date!);
    b.computed(`${l.id}: days from ${asOf} to maturity`, { label: `${l.id} days to maturity`, formula: "maturity − as-of date", definition: "Calendar days to the authoritative maturity date.", period: asOf, inputs: [{ label: "Maturity", value: l.maturity.date!, unit: "date", evidenceIds: l.maturity.evs }], result: String(days), unit: "days", excluded: [] });
    const vulns: string[] = [l.floating ? "floating rate" : "fixed rate must refinance at today's rates"];
    if (days < 0) vulns.push(`past maturity by ${-days} days`);
    if (l.trk.rateCapExpiry && l.trk.rateCapExpiry < l.maturity.date!) {
      const cc = b.claim("fact", `${l.id} rate cap expires ${l.trk.rateCapExpiry}, before the ${l.maturity.date} maturity`, { value: l.trk.rateCapExpiry, unit: "date", evidenceIds: l.trk.evs });
      b.issue("partial", "watch", `${l.id} is unhedged from ${l.trk.rateCapExpiry} to maturity ${l.maturity.date}: the rate cap expires first.`, l.trk.evs, [cc]);
      vulns.push(`rate cap expires ${l.trk.rateCapExpiry}`);
      events.push({ date: l.trk.rateCapExpiry, label: `${l.id} rate cap expires`, tone: "risk", evidenceIds: l.trk.evs });
    }
    const dt = dscrTest(l);
    let dscrClaim: string | undefined;
    if (dt?.value) {
      dscrClaim = b.claim("computed", `${l.id} DSCR ${dt.value}x vs ${dt.threshold ?? "n/a"}x covenant (${dt.definition ?? "contract definition"})`, { value: dt.value, unit: "ratio", evidenceIds: dt.evs });
      if (dt.status === "breach") vulns.push(`DSCR ${dt.value}x below ${dt.threshold}x covenant`);
      else if (dt.status === "near") vulns.push(`DSCR ${dt.value}x near the ${dt.threshold}x covenant`);
      bars.push({ label: `${l.id} DSCR (covenant ${dt.threshold ?? "n/a"}x)`, value: dt.value, tone: toneOf(dt.status), claimId: dscrClaim });
    }
    for (const c of l.covenants.filter((c) => c.covenant !== "dscr" && c.status === "breach")) vulns.push(`${c.covenant.replace("_", " ")} ${c.value} vs ${c.threshold} covenant`);
    if (l.conflicts.length) vulns.push("sources disagree");
    for (const c of l.conflicts) b.issue("conflict", "watch", `${c.label}: accounting ${c.cells[0] ?? "n/a"}, tracker ${c.cells[1] ?? "n/a"}, documents ${c.cells[2] ?? "n/a"}.`, c.evidenceIds);
    events.push({ date: l.maturity.date!, label: `${l.id} matures (${compactUsd(l.acc.balance ?? l.trk.balance ?? "0")}, ${l.lender})`, tone: "risk", evidenceIds: l.maturity.evs });
    tableRows.push({ loan: l.id, lender: l.lender, collateral: l.collateral.map((c) => names.get(c) ?? c).join(", "), balance: l.acc.balance, maturity: l.maturity.date, days: String(days), source: l.maturity.source, rate: l.rateText, dscr: dt?.value ?? null, covenant: dt?.threshold ?? null, extension: l.trk.extension, vulnerabilities: vulns.join("; ") });
    void worstStatus;
  }
  b.claim("interpretation", "Maturity authority: an executed loan document wins, then the accounting register and notes payable, then the tracker. Unsigned drafts never change a date.");
  const countClaim = b.claim("computed", `${due.length} loans mature on or before ${end} (authoritative maturity)`, { value: String(due.length), unit: "count", evidenceIds: due.flatMap((l) => l.maturity.evs) });
  const withBal = due.filter((l) => l.acc.balance);
  const total = sum(withBal.map((l) => D(l.acc.balance!)));
  const totalClaim = due.length ? b.computed(`Balance of loans maturing within ${months} months`, { label: "Maturing balance", formula: "sum(balance-sheet notes payable) over maturing loans", definition: "Accounting balance at the latest close (loan register when no notes payable line).", period: `as of ${asOf}`, inputs: withBal.map((l) => ({ label: l.id, value: l.acc.balance!, unit: "USD" as const, evidenceIds: l.acc.evs })), result: usd(total), unit: "USD", excluded: due.filter((l) => !l.acc.balance).map((l) => ({ label: l.id, reason: "no accounting balance" })) }) : null;
  const floatingDue = due.filter((l) => l.floating);
  const floatClaim = b.claim("computed", `${floatingDue.length} of the ${due.length} maturing loans float`, { value: String(floatingDue.length), unit: "count", evidenceIds: floatingDue.flatMap((l) => l.acc.evs.slice(0, 1)) });

  b.visual({ type: "kpis", id: b.vid(), title: `Debt maturing by ${end}`, tiles: [{ label: "Loans maturing", value: String(due.length), unit: "count", tone: due.length ? "watch" : "good", claimId: countClaim }, ...(totalClaim ? [{ label: "Balance maturing", value: usd(total), unit: "USD" as const, tone: "watch" as const, claimId: totalClaim }] : []), { label: "Floating", value: String(floatingDue.length), unit: "count", claimId: floatClaim }, { label: "Source conflicts", value: String(compareRows.length), unit: "count", tone: compareRows.length ? "risk" : "good" }] });
  events.sort((a, c) => a.date.localeCompare(c.date));
  b.visual({ type: "timeline", id: b.vid(), title: `Maturities and deadlines through ${end}`, events });
  b.visual({ type: "table", id: b.vid(), title: "Maturing loans and their vulnerabilities", columns: [{ key: "loan", label: "Loan" }, { key: "lender", label: "Lender" }, { key: "collateral", label: "Collateral" }, { key: "balance", label: "Balance", unit: "USD" }, { key: "maturity", label: "Maturity", unit: "date" }, { key: "days", label: "Days", unit: "days" }, { key: "source", label: "Per" }, { key: "rate", label: "Rate" }, { key: "dscr", label: "DSCR", unit: "ratio" }, { key: "covenant", label: "Covenant", unit: "ratio" }, { key: "extension", label: "Extension" }, { key: "vulnerabilities", label: "Vulnerabilities" }], rows: tableRows });
  if (bars.length) b.visual({ type: "bars", id: b.vid(), title: "DSCR of maturing loans", unit: "ratio", bars });
  if (compareRows.length) b.visual({ type: "compare", id: b.vid(), title: "Where the sources disagree", columns: ["accounting", "tracker", "documents"], rows: compareRows });

  const listing = due.slice(0, 6).map((l) => `${l.id} on ${speakDate(l.maturity.date!)}`).join(", ");
  return b.finish({
    question: `Which loans mature in the next ${months} months?`,
    entities: due.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" })),
    period: `${asOf} to ${end}`,
    headline: due.length ? `${due.length} loans (${compactUsd(usd(total))}) mature by ${end}${compareRows.length ? `; ${compareRows.length} source conflicts` : ""}` : `No maturities by ${end}`,
    spoken: due.length ? `${due.length} loans, ${speakUsd(usd(total))} in total, mature within ${months} months${due.length > 6 ? ", the first being" : ":"} ${listing}.${compareRows.length ? " The sources disagree on some of them; I've flagged each conflict." : ""}` : `No loan matures within ${months} months on its authoritative date.${disputed.length ? " But the tracker or accounting puts some inside the window; see the conflicts." : ""}`,
    coverage: due.every((l) => l.maturity.source === "documents") ? { state: "complete", note: `All ${loans.length} outstanding loans read from the store with their executed documents, register, notes payable and covenant tests.` } : { state: "partial", note: "Some maturing loans have no executed document maturity; the accounting or tracker date is used and flagged." },
    followUps: [...due.slice(0, 2).map((l) => `What's our exposure on ${names.get(l.collateral[0] ?? "") ?? l.collateral[0] ?? l.id}?`), ...due.slice(0, 1).map((l) => `Check ${l.id} across accounting, tracker and documents`), "What if rates rise 100 basis points?"],
  });
}

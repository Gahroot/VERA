/** cross_system_check on v2: what accounting, the tracker and executed documents say about a loan (or a property's loans). */
import type { InvestigationResult, Visual } from "@vera/investigation";
import type { ToolContext } from "../registry.js";
import { matchProperties, properties, strArg, V2Builder } from "./common.js";
import { type V2Loan, v2Loans } from "./loans.js";

type CompareRow = Extract<Visual, { type: "compare" }>["rows"][number];
const same = (xs: (string | null)[]) => new Set(xs.filter((x): x is string => x !== null).map((x) => (Number.isFinite(Number(x)) ? Number(x).toFixed(2) : x.toLowerCase()))).size <= 1;

function loanRows(l: V2Loan): CompareRow[] {
  const ev = [...l.acc.evs, ...l.trk.evs, ...l.doc.evs];
  const row = (label: string, cells: (string | null)[]): CompareRow => ({ label: `${l.id} ${label}`, cells, agree: same(cells), evidenceIds: ev });
  return [row("maturity", [l.acc.maturity, l.trk.maturity, l.doc.maturity]), row("balance", [l.acc.balance, l.trk.balance, null]), row("original principal", [null, null, l.doc.principal]), row("extension status", [null, l.trk.extension, null])].filter((r) => r.cells.some((c) => c !== null));
}

export async function runCrossSystemCheckV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("cross_system_check", ctx);
  const subject = strArg(args.subject);
  const question = `What do accounting, the tracker and the documents say about ${subject}?`;
  ctx.emitStep("Reading the loan register, Loan Master and executed loan documents", "documents");
  const all = v2Loans(b, { all: true });
  let loans = all.filter((l) => l.id.toLowerCase() === subject.toLowerCase());
  let label = loans[0]?.id ?? subject;
  if (!loans.length) {
    const ps = matchProperties(properties(b), subject);
    if (ps.length === 1) {
      loans = all.filter((l) => l.collateral.includes(ps[0]!.code));
      label = ps[0]!.name;
    }
  }
  if (!loans.length) {
    const c = b.claim("fact", `Nothing matches “${subject}”`, { value: "0", unit: "count" });
    b.visual({ type: "kpis", id: b.vid(), title: "Matches", tiles: [{ label: "Candidates", value: "0", unit: "count", claimId: c }] });
    b.visual({ type: "table", id: b.vid(), title: `Which “${subject}”?`, columns: [{ key: "kind", label: "Kind" }, { key: "id", label: "Id" }], rows: [] });
    b.issue("missing", "watch", `No loan or single property matches “${subject}”. Name a loan id or a property.`);
    return b.finish({ question, entities: [], period: b.asOf, headline: `Nothing matches “${subject}”`, spoken: `I couldn't find a loan or property called ${subject || "that"}.`, followUps: [], coverage: { state: "unavailable", note: "The subject could not be resolved." } });
  }
  const rows = loans.flatMap(loanRows);
  const disagree = rows.filter((r) => !r.agree);
  for (const r of disagree) b.issue("conflict", "watch", `${r.label}: accounting ${r.cells[0] ?? "n/a"}, tracker ${r.cells[1] ?? "n/a"}, documents ${r.cells[2] ?? "n/a"}.`, r.evidenceIds);
  const nAgree = b.claim("computed", `${rows.length - disagree.length} of ${rows.length} compared fields agree across sources`, { value: String(rows.length - disagree.length), unit: "count", evidenceIds: [...new Set(rows.flatMap((r) => r.evidenceIds))].slice(0, 20) });
  const nDis = b.claim("computed", `${disagree.length} fields disagree`, { value: String(disagree.length), unit: "count", evidenceIds: [...new Set(disagree.flatMap((r) => r.evidenceIds))] });
  b.claim("interpretation", "Authority: executed documents for contract terms; accounting for balances; the tracker is a working record and never overrides either. Unsigned drafts are not authoritative.");
  b.visual({ type: "kpis", id: b.vid(), title: `${label}: source agreement`, tiles: [{ label: "Fields compared", value: String(rows.length), unit: "count" }, { label: "Agree", value: String(rows.length - disagree.length), unit: "count", tone: "good", claimId: nAgree }, { label: "Disagree", value: String(disagree.length), unit: "count", tone: disagree.length ? "risk" : "good", claimId: nDis }] });
  b.visual({ type: "compare", id: b.vid(), title: `${label}: Accounting vs Tracker vs Documents`, columns: ["accounting", "tracker", "documents"], rows });
  const events: Extract<Visual, { type: "timeline" }>["events"] = [];
  for (const l of loans) {
    if (l.acc.maturity) events.push({ date: l.acc.maturity, label: `${l.id} maturity per accounting`, tone: "neutral", evidenceIds: l.acc.evs });
    if (l.trk.maturity) events.push({ date: l.trk.maturity, label: `${l.id} maturity per tracker`, tone: l.trk.maturity === l.maturity.date ? "neutral" : "watch", evidenceIds: l.trk.evs });
    if (l.doc.maturity) events.push({ date: l.doc.maturity, label: `${l.id} maturity per executed documents`, tone: "good", evidenceIds: l.doc.evs });
  }
  b.visual({ type: "timeline", id: b.vid(), title: "What each source says, when", events: events.sort((a, c) => a.date.localeCompare(c.date)) });
  return b.finish({
    question,
    entities: loans.map((l) => ({ id: l.id, label: `${l.id} (${l.lender})`, kind: "loan" })),
    period: `as of ${b.asOf}`,
    headline: disagree.length ? `${label}: ${disagree.length} of ${rows.length} fields disagree across systems` : `${label}: all ${rows.length} fields agree across systems`,
    spoken: disagree.length ? `For ${label}, ${disagree.length} of ${rows.length} fields disagree: ${disagree.slice(0, 2).map((r) => r.label).join(" and ")}. The executed documents govern contract terms; accounting governs balances.` : `For ${label}, accounting, the tracker and the documents agree on all ${rows.length} fields I compared.`,
    followUps: loans.slice(0, 1).map((l) => `What's our exposure on ${l.collateral[0] ?? l.id}?`),
  });
}

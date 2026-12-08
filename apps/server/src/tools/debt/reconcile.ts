/**
 * Accounting vs tracker vs documents for one loan: the comparable fields, which
 * source wins and why, and every disagreement as an issue. Executed documents
 * outrank accounting, which outranks the tracker; unsigned documents never count.
 */
import type { Visual } from "@vera/investigation";
import { D } from "../../engine/money.js";
import type { ResultBuilder } from "../../engine/result.js";
import { type LoanFile, addMonths, documentRate } from "./common.js";

type CompareRow = Extract<Visual, { type: "compare" }>["rows"][number];

export interface LoanReconciliation {
  rows: CompareRow[];
  issueIds: string[];
  maturityClaim: string | null;
  balanceClaim: string | null;
  balance: string | null;
  trackerSaysExecutedButUnsigned: boolean;
  maturityConflict: boolean;
  /** Short plain-words conflicts, for headlines and speech. */
  notes: string[];
}

const num = (s: string) => s.replace(/[%,$x\s]/g, "");

export function reconcileLoan(rb: ResultBuilder, l: LoanFile): LoanReconciliation {
  const asOf = rb.ds.asOf;
  const out: LoanReconciliation = { rows: [], issueIds: [], maturityClaim: null, balanceClaim: null, balance: null, trackerSaysExecutedButUnsigned: false, maturityConflict: false, notes: [] };

  // ---- maturity
  const executedExt = l.extensionDocs.find((e) => e.executed);
  const draftExt = l.extensionDocs.filter((e) => !e.executed);
  const docMat = l.maturity.source === "documents" ? l.maturity.date : null;
  const accMat = l.accounting.npMaturity;
  const trkMat = l.tracker.maturity || null;
  if (l.maturity.date) {
    out.maturityClaim = rb.claim("fact", `${l.id} matures ${l.maturity.date} per the ${l.maturity.why}`, { value: l.maturity.date, unit: "date", evidenceIds: l.maturity.evs });
  }
  const matVals = [accMat, trkMat, docMat].filter((x): x is string => Boolean(x));
  const matAgree = new Set(matVals).size <= 1;
  out.rows.push({ label: "Maturity", cells: [accMat, trkMat, docMat ? `${docMat}${executedExt ? " (executed extension)" : ""}` : null], agree: matAgree, evidenceIds: [l.accounting.npEv, l.trackerEv, ...l.maturity.evs].filter((x): x is string => Boolean(x)), ...(out.maturityClaim ? { claimId: out.maturityClaim } : {}) });
  if (!matAgree && l.maturity.date) {
    out.maturityConflict = true;
    const others = [
      accMat && accMat !== l.maturity.date ? `accounting ${accMat}` : null,
      trkMat && trkMat !== l.maturity.date ? `tracker Loan Master ${trkMat}` : null,
    ].filter(Boolean);
    const tClaim = trkMat && trkMat !== l.maturity.date ? rb.claim("fact", `The tracker Loan Master shows ${l.id} maturing ${trkMat}`, { value: trkMat, unit: "date", evidenceIds: [l.trackerEv] }) : null;
    out.issueIds.push(
      rb.issue(
        "conflict",
        "material",
        `${l.id} maturity disagrees: ${l.maturity.date} per the ${l.maturity.why} vs ${others.join(" and ")}. The ${l.maturity.source === "documents" ? "signed document" : l.maturity.source} wins; a draft or a tracker cell does not change a maturity date.`,
        [...l.maturity.evs, l.trackerEv, ...(l.accounting.npEv ? [l.accounting.npEv] : []), ...draftExt.map((d) => d.ev)],
        [out.maturityClaim!, ...(tClaim ? [tClaim] : [])],
      ),
    );
    out.notes.push(`maturity ${l.maturity.date} per ${l.maturity.source} vs ${others.join(" / ")}`);
  }

  // ---- extension status
  const trkStatus = l.tracker.extensionStatus;
  const docStatus = executedExt
    ? `Executed ${executedExt.doc.signedDate ?? ""} (to ${executedExt.extendedTo ?? "?"})`
    : draftExt.length
      ? `Unsigned draft only (${draftExt.map((d) => d.doc.modified).join(", ")})`
      : l.extension.available
        ? `Option available, not exercised${l.extension.extendedTo ? ` (to ${l.extension.extendedTo})` : ""}`
        : l.extension.clause
          ? "No extension option"
          : null;
  const accStatus = l.accounting.classification ? `Note classified ${l.accounting.classification}` : null;
  const saysExecuted = /executed|extended/i.test(trkStatus) || /extended/i.test(l.tracker.notes);
  let extAgree = true;
  if (saysExecuted && !executedExt) {
    extAgree = false;
    out.trackerSaysExecutedButUnsigned = true;
    out.issueIds.push(
      rb.issue(
        "conflict",
        "material",
        `The tracker Loan Master says the ${l.id} extension is “${trkStatus}”${l.tracker.notes ? ` (“${l.tracker.notes}”)` : ""}, but the document library holds ${draftExt.length ? "only an unsigned draft extension agreement" : "no extension agreement"}. Until it is executed, the maturity stays ${l.maturityClause?.date ?? l.maturity.date ?? "as in the agreement"}.`,
        [l.trackerEv, ...draftExt.map((d) => d.ev), ...(l.extension.clause ? [l.extension.clause.ev] : [])],
      ),
    );
    out.notes.push(`tracker says the extension is executed but only an unsigned draft exists`);
  }
  if (l.maturity.date && l.accounting.classification) {
    const within12 = l.maturity.date <= addMonths(asOf, 12);
    if ((l.accounting.classification === "current") !== within12 && l.accounting.classification !== "split") {
      extAgree = false;
      out.issueIds.push(rb.issue("conflict", "watch", `Accounting classifies the ${l.id} note as ${l.accounting.classification}, which does not fit a ${l.maturity.date} maturity.`, l.accounting.evs));
    }
  }
  out.rows.push({ label: "Extension status", cells: [accStatus, trkStatus || null, docStatus], agree: extAgree, evidenceIds: [l.trackerEv, ...l.accounting.evs, ...l.extensionDocs.map((e) => e.ev)] });
  for (const d of draftExt) out.issueIds.push(rb.issue("unverified", "info", `“${d.doc.title}” is not executed (no signatures); it is not authoritative for any term.`, [d.ev]));
  for (const d of l.unsignedAgreements) out.issueIds.push(rb.issue("unverified", "info", `“${d.title}” is not executed; terms are read only from the executed agreement.`, [rb.rx.clause(d)]));
  if (!l.agreement) out.issueIds.push(rb.issue("missing", "watch", `No executed loan agreement for ${l.id} was found in the document library; covenant and maturity terms fall back to accounting and the tracker.`, [l.trackerEv]));

  // ---- balance
  const acc = l.accounting.balance?.toFixed(2) ?? null;
  out.balance = acc;
  if (acc) out.balanceClaim = rb.claim("fact", `${l.id} balance per the balance sheet at ${l.accounting.asOf}: ${acc}`, { value: acc, unit: "USD", evidenceIds: l.accounting.evs });
  const trk = l.tracker.balance ? D(num(l.tracker.balance)).toFixed(2) : null;
  const balAgree = !acc || !trk || D(acc).subtract(trk).abs().compare("1") <= 0;
  out.rows.push({ label: "Balance", cells: [acc ? `${acc} (${l.accounting.asOf})` : null, trk ? `${trk} (as of ${l.tracker.balanceAsOf || "?"})` : null, null], agree: balAgree, evidenceIds: [...l.accounting.evs, l.trackerEv], ...(out.balanceClaim ? { claimId: out.balanceClaim } : {}) });
  if (!balAgree) {
    const stale = l.tracker.balanceAsOf && l.accounting.asOf && l.tracker.balanceAsOf < l.accounting.asOf;
    const diff = D(trk!).subtract(acc!).toFixed(2);
    const dc = rb.computed(`Tracker balance minus balance-sheet balance for ${l.id}`, {
      label: `${l.id} balance difference`,
      formula: "tracker Current Balance − balance-sheet notes payable",
      definition: "Difference between the tracker's recorded balance and the accounting balance; accounting is authoritative for balances.",
      period: `${l.tracker.balanceAsOf || "?"} vs ${l.accounting.asOf}`,
      inputs: [
        { label: "Tracker Current Balance", value: trk!, unit: "USD", evidenceIds: [l.trackerEv] },
        { label: "Balance sheet notes payable", value: acc!, unit: "USD", evidenceIds: l.accounting.evs },
      ],
      result: diff,
      unit: "USD",
      excluded: [],
    });
    out.issueIds.push(rb.issue(stale ? "stale" : "conflict", "watch", `${l.id} balance: tracker ${trk} (as of ${l.tracker.balanceAsOf || "?"}) vs balance sheet ${acc} (${l.accounting.asOf})${stale ? `; the tracker cell was last updated ${l.tracker.lastUpdated || l.tracker.balanceAsOf} and is stale` : ""}. Accounting wins.`, [l.trackerEv, ...l.accounting.evs], [dc]));
    out.notes.push(`tracker balance ${stale ? "stale" : "differs"}`);
  }

  // ---- rate
  const dr = documentRate(l);
  const trkRate = l.tracker.rateType ? (/float/i.test(l.tracker.rateType) ? `${l.tracker.index || "SOFR"} + ${l.tracker.spread}` : `${l.tracker.fixedRate} fixed`) + (l.tracker.allIn ? ` (all-in ${l.tracker.allIn})` : "") : null;
  let rateAgree = true;
  if (dr) {
    if (dr.fixedPct && l.tracker.fixedRate) rateAgree = D(num(l.tracker.fixedRate)).equals(D(dr.fixedPct));
    if (dr.spreadPct && l.tracker.spread) rateAgree = D(num(l.tracker.spread)).equals(D(dr.spreadPct));
  }
  out.rows.push({ label: "Rate", cells: [null, trkRate, dr?.text ?? null], agree: rateAgree, evidenceIds: [l.trackerEv, ...(dr?.evs ?? [])] });
  if (!rateAgree) out.issueIds.push(rb.issue("conflict", "watch", `${l.id} rate: tracker ${trkRate} vs documents ${dr!.text}. The executed documents win.`, [l.trackerEv, ...dr!.evs]));

  // ---- covenant
  const trkMin = /([\d.]+)x/.exec(l.tracker.covenants)?.[1] ?? null;
  const covAgree = !trkMin || !l.minDscr || D(trkMin).equals(D(l.minDscr.value));
  out.rows.push({ label: "Minimum DSCR", cells: [null, trkMin ? `${trkMin}x` : null, l.minDscr ? `${l.minDscr.value}x (${l.minDscr.section.ref})` : null], agree: covAgree, evidenceIds: [l.trackerEv, ...(l.minDscr ? [l.minDscr.ev] : [])] });
  if (!covAgree) out.issueIds.push(rb.issue("conflict", "watch", `${l.id} minimum DSCR: tracker ${trkMin}x vs agreement ${l.minDscr!.value}x. The agreement wins.`, [l.trackerEv, l.minDscr!.ev]));
  return out;
}

/** Generic event documents and facts rendered from model fields: extension elections, missed or closing notice windows,
 * matured loans without payoff/extension evidence, exercised lease options, upcoming lease notice deadlines, seed links. */
import { addDays, daysBetween } from "../lib.ts";
import { BANNER, DocWriter, safe, uploadAfter } from "./util.ts";

export function writeEvents(w: DocWriter): void {
  const m = w.m;
  const lenders = new Map(m.lenders.map((l) => [l.id, l.name]));
  const ents = new Map(m.entities.map((e) => [e.id, e.name]));
  const props = new Map(m.properties.map((p) => [p.code, p]));
  const tenants = new Map(m.tenants.map((t) => [t.id, t]));
  for (const l of m.loans) {
    const codes = l.collateral.map((c) => c.property);
    const base = { related: [...codes, l.id], property_codes: codes, loan_id: l.id };
    for (const e of l.extensions) {
      const id = `DOC-EXN-${l.id}-${e.seq}`;
      if (e.status === "exercised" && e.election_date) {
        const late = e.election_date > e.notice_window_close, early = e.election_date < e.notice_window_open;
        if (late || early) w.fact(id, "extension election outside notice window", `${l.id} option ${e.seq} elected ${e.election_date}; window ${e.notice_window_open}..${e.notice_window_close}`);
        w.write(`Debt/${l.id}/${l.id} Extension Election Notice ${e.seq}.md`, { id, title: `${l.id} Notice of Election to Extend (option ${e.seq})`, doc_type: "extension_notice", executed: true, signed_date: e.election_date, effective_date: e.election_date, uploaded_at: uploadAfter(m, id, e.election_date, 0, 5), parties: [`${ents.get(l.borrower_entity_id)} (Borrower)`, `${lenders.get(l.lender_id)} (Lender)`], ...base }, [
          "# NOTICE OF ELECTION TO EXTEND MATURITY DATE", "", BANNER, "",
          `§1 Election. Borrower elects to exercise extension option ${e.seq} under the Loan Agreement for Loan ${l.id}, extending the maturity by ${e.months} months, subject to the conditions in the Loan Agreement.`, "",
          `§2 Notice Window. The notice window for this option runs from ${e.notice_window_open} to ${e.notice_window_close}; this notice is delivered on ${e.election_date}.`, "",
          `§3 Extension Agreement. The extension is effective only upon execution of an extension agreement by Lender.`].join("\n"));
      } else if (e.status === "expired unexercised") w.fact(`(none) ${l.id}`, "extension notice window missed", `${l.id} option ${e.seq} window ${e.notice_window_open}..${e.notice_window_close} closed with no election document`);
      else if (e.status === "available" && e.notice_window_close >= m.today && daysBetween(m.today, e.notice_window_close) <= 120) w.fact(`DOC-LNA-${l.id}`, "extension notice window closing within 120 days", `${l.id} option ${e.seq} window ${e.notice_window_open}..${e.notice_window_close}`);
    }
    if (l.status === "matured - unresolved") w.fact(`(none) ${l.id}`, "maturity passed without payoff or executed extension", `${l.id} matured ${l.maturity_current}; no payoff letter or executed extension in the library`);
    if (l.payoff && !l.payoff.letter_date) w.fact(`DOC-PAY-${l.id}`, "payoff letter undated (date of payoff used)", `${l.id} repaid ${l.payoff.date}`);
  }
  for (const l of m.leases) for (const [k, o] of l.options.entries()) {
    const p = props.get(l.property)!; const t = tenants.get(l.tenant_id)!;
    if (o.exercised) {
      const id = `DOC-OPT-${l.id}-${k + 1}`;
      if (o.exercised > o.notice_deadline) w.fact(id, "lease option exercised after notice deadline", `${l.id} ${o.kind} option exercised ${o.exercised}, deadline ${o.notice_deadline}`);
      w.write(`Properties/${p.code}/Leases/Correspondence/${o.exercised} ${l.id} ${safe(t.legal_name)} - ${o.kind} option notice.md`, { id, title: `Notice of Exercise of ${o.kind} option - ${l.id} ${t.legal_name}`, doc_type: "lease_option_notice", executed: true, signed_date: o.exercised, effective_date: o.exercised, uploaded_at: uploadAfter(m, id, o.exercised, 0, 6), related: [p.code, t.id, l.id], property_codes: [p.code], tenant_id: t.id }, [
        "# NOTICE OF EXERCISE OF OPTION", "", BANNER, "",
        `§1 Exercise. ${t.legal_name} exercises its ${o.kind} option under Lease ${l.id} (${o.term_months} months, ${o.rent_basis}).`, "",
        `§2 Timing. The Notice Deadline is ${o.notice_deadline}; this notice is dated ${o.exercised}.`].join("\n"));
    } else if (l.status === "active" && o.notice_deadline >= m.today && o.notice_deadline <= addDays(m.today, 120)) w.fact(`DOC-LSE-${l.id}`, "lease option notice deadline within 120 days", `${l.id} ${o.kind} deadline ${o.notice_deadline}`);
  }
  // seed links: which library documents mention each planted record (for the answer key)
  const byEntity = new Map<string, string[]>();
  for (const r of w.rows) for (const e of String(r.entity_ids).split(";")) (byEntity.get(e) ?? byEntity.set(e, []).get(e)!).push(String(r.doc_id));
  for (const s of m.seeds.items) {
    const docs = [...new Set(s.records.flatMap((r) => byEntity.get(r) ?? []))];
    if (docs.length) w.fact(docs.slice(0, 20).join(";"), `seed link ${s.id}`, `${s.kind}${s.control ? " (control)" : ""}: ${s.records.join(", ")}`);
  }
}

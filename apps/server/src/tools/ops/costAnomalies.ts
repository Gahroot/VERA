/**
 * cost_anomalies: operating expenses by property and account against the
 * same months of the prior year and the budget; material deviations are
 * classified from evidence (capital work booked to opex, duplicate postings,
 * unexplained one-offs). A misclassified invoice's effect on tenants' CAM
 * bills is computed from the CAM document's leased areas, never estimated by
 * the model.
 */
import type { Tone } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import type { CsvRow } from "../../engine/csv.js";
import { activeDataset, type Doc, periodTables, rowsOf, type Table } from "../../engine/dataset.js";
import { incomeLines } from "../../engine/financials.js";
import { D, pct, sum, usd, ZERO } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { VeraTool } from "../registry.js";
import { fmtInt, fmtUsd, isPos, monthLabel, num, pickProperty, propertyName, str, unresolvedProperty } from "./common.js";

/** A deviation is material when both hold. */
const MIN_PCT = 25;
const MIN_USD = "25000";

interface Cell {
  property: string;
  account: string;
  name: string;
  months: string[];
  current: Decimal;
  prior: Decimal | null;
  budget: Decimal | null;
  devPrior: Decimal | null;
  devBudget: Decimal | null;
  pctPrior: string | null;
  pctBudget: string | null;
  material: boolean;
}

interface GlLine {
  table: Table;
  row: CsvRow;
  property: string;
  account: string;
  vendor: string;
  reference: string;
  journal: string;
  amount: Decimal;
}

interface Suspect {
  kind: "capital_in_opex" | "duplicate" | "one_off";
  property: string;
  account: string;
  vendor: string;
  reference: string;
  amount: Decimal;
  date: string;
  journals: string[];
  evidence: string[];
  claimId: string;
  note: string;
}

export const costAnomalies: VeraTool = {
  name: "cost_anomalies",
  description:
    "Find unusual operating expenses and CAM discrepancies. Compares each property's opex by account with the same months of the prior year and with budget, flags material deviations (at least 25% and $25,000), and classifies likely causes from evidence: capital work (per vendor documents or the invoice) booked to operating expense, with the over-billing to tenants through CAM computed from the CAM reconciliation document's leased areas; duplicate postings (same vendor and invoice reference posted in two journal entries); and unexplained one-offs. Use for 'Which properties have unusual expenses or CAM discrepancies?'.",
  parameters: {
    type: "object",
    properties: {
      property: { type: "string", description: "Optional property name, city or code. Omit for the whole portfolio." },
      year: { type: "integer", description: "Calendar year to examine, year to date through each property's latest closed month. Default: the latest year in the books." },
      question: { type: "string", description: "The executive's question, in their words." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const ds = activeDataset();
    const b = new ResultBuilder(ds, "cost_anomalies", ctx.investigationId);
    const question = str(args.question) ?? "Which properties have unusual expenses or CAM discrepancies?";
    const pick = pickProperty(ds, str(args.property));
    if (pick.state === "unresolved") return unresolvedProperty(b, question, pick);

    const lines = incomeLines(ds);
    const latest = lines.reduce((m, l) => (l.month > m ? l.month : m), "");
    const year = String(Math.round(num(args.year) ?? Number(latest.slice(0, 4))));
    const prevYear = String(Number(year) - 1);
    const opexAccts = new Map(rowsOf(ds, "chart_of_accounts").filter((a) => a.category === "Operating Expense" && a.in_noi === "Y").map((a) => [String(a.account), String(a.account_name)]));
    const capitalAcct = rowsOf(ds, "chart_of_accounts").find((a) => /capital improvement/i.test(String(a.account_name)));
    const props = rowsOf(ds, "properties").map((p) => String(p.code)).filter((c) => pick.state === "all" || c === pick.code);
    ctx.emitStep(`Reading operating expenses for ${props.length} ${props.length === 1 ? "property" : "properties"}, ${year} vs ${prevYear} and budget`, "accounting");

    const isTable = ds.tables.get("income_statement_monthly")!;
    const budgetTable = periodTables(ds, "budget").find((t) => t.name.endsWith(year)) ?? ds.tables.get(`budget_${year}`);
    const budgetRows = budgetTable?.rows ?? [];
    if (!budgetTable) b.issue("missing", "watch", `No ${year} budget export; budget comparisons are unavailable (not zero).`);

    const cells: Cell[] = [];
    const cellEv = new Map<string, string[]>();
    for (const code of props) {
      const mine = lines.filter((l) => l.property === code);
      const months = [...new Set(mine.filter((l) => l.month.startsWith(year)).map((l) => l.month))].sort();
      if (!months.length) {
        b.issue("missing", "material", `${propertyName(ds, code)} (${code}) has no ${year} income statement.`);
        continue;
      }
      const priorMonths = months.map((m) => `${prevYear}${m.slice(4)}`);
      const priorPresent = new Set(mine.filter((l) => priorMonths.includes(l.month)).map((l) => l.month));
      const missingPrior = priorMonths.filter((m) => !priorPresent.has(m));
      if (missingPrior.length) b.issue("partial", "watch", `${code}: no prior-year figures for ${missingPrior.map(monthLabel).join(", ")}; prior-year comparison is partial.`);
      for (const [acct, name] of opexAccts) {
        const cur = mine.filter((l) => l.account === acct && months.includes(l.month));
        const pri = mine.filter((l) => l.account === acct && priorMonths.includes(l.month));
        const bud = budgetRows.filter((r) => r.property === code && String(r.account) === acct && months.includes(String(r.month)));
        if (!cur.length && !pri.length) continue;
        const current = sum(cur.map((l) => l.amount));
        const prior = pri.length && !missingPrior.length ? sum(pri.map((l) => l.amount)) : null;
        const budget = bud.length ? sum(bud.map((r) => String(r.amount))) : null;
        const devPrior = prior ? current.subtract(prior) : null;
        const devBudget = budget ? current.subtract(budget) : null;
        const pctPrior = prior && !prior.isZero() ? pct(devPrior!, prior) : null;
        const pctBudget = budget && !budget.isZero() ? pct(devBudget!, budget) : null;
        const big = (d: Decimal | null, p: string | null) => !!d && !!p && d.abs().compare(MIN_USD) >= 0 && Math.abs(Number(p)) >= MIN_PCT;
        const material = big(devPrior, pctPrior) || big(devBudget, pctBudget);
        cells.push({ property: code, account: acct, name, months, current, prior, budget, devPrior, devBudget, pctPrior, pctBudget, material });
        if (material) cellEv.set(`${code}|${acct}`, [...cur.map((l) => b.rx.row(isTable, l.row, ["property", "month", "account", "account_name", "amount"])), ...(budgetTable ? bud.map((r) => b.rx.row(budgetTable, r, ["property", "month", "account", "amount"])) : [])]);
      }
    }
    const flagged = cells.filter((c) => c.material).sort((a, c) => (c.devPrior ?? c.devBudget ?? ZERO).abs().compare((a.devPrior ?? a.devBudget ?? ZERO).abs()));
    b.claim("assumption", `A deviation is material when it is at least ${MIN_PCT}% and at least ${fmtUsd(MIN_USD)} against the same months of ${prevYear} or the ${year} budget.`, { value: String(MIN_PCT), unit: "pct" });
    const devClaims = new Map<string, string>();
    for (const c of flagged) {
      devClaims.set(
        `${c.property}|${c.account}`,
        b.computed(`${propertyName(ds, c.property)} ${c.name}: ${fmtUsd(c.current)} for ${monthLabel(c.months[0]!)}–${monthLabel(c.months.at(-1)!)}, ${c.pctPrior !== null ? `${c.pctPrior}% vs ${prevYear}` : `no ${prevYear} comparison`}${c.pctBudget !== null ? `, ${c.pctBudget}% vs budget` : ""}.`, {
          label: `${c.property} ${c.account} deviation vs ${prevYear}`,
          formula: `(${year} YTD − same months ${prevYear}) ÷ same months ${prevYear} × 100`,
          definition: `Year to date through the property's latest closed month; material at ≥ ${MIN_PCT}% and ≥ ${fmtUsd(MIN_USD)} vs prior year or budget.`,
          period: `${c.months[0]} to ${c.months.at(-1)}`,
          inputs: [
            { label: `${year} actual`, value: usd(c.current), unit: "USD", evidenceIds: cellEv.get(`${c.property}|${c.account}`) ?? [] },
            ...(c.prior ? [{ label: `${prevYear} same months`, value: usd(c.prior), unit: "USD" as const, evidenceIds: [] }] : []),
            ...(c.budget ? [{ label: `${year} budget same months`, value: usd(c.budget), unit: "USD" as const, evidenceIds: [] }] : []),
          ],
          result: c.pctPrior ?? c.pctBudget ?? "0",
          unit: "pct",
          excluded: [],
        }),
      );
    }

    // GL detail for the year: suspects.
    ctx.emitStep(`Reading ${year} general-ledger detail for duplicate postings and capital work in opex`, "accounting");
    const gl: GlLine[] = [];
    for (const t of periodTables(ds, "gl_detail").filter((t) => t.name.slice(-7).startsWith(year))) {
      for (const r of t.rows) {
        const acct = String(r.account);
        if (!opexAccts.has(acct) || !props.includes(String(r.property))) continue;
        gl.push({ table: t, row: r, property: String(r.property), account: acct, vendor: String(r.vendor_tenant ?? ""), reference: String(r.reference ?? ""), journal: String(r.journal_id), amount: D(String(r.debit ?? "")).subtract(D(String(r.credit ?? ""))) });
      }
    }
    const glEv = (l: GlLine) => b.rx.row(l.table, l.row, ["journal_id", "date", "property", "account", "account_name", "description", "vendor_tenant", "reference", "debit", "credit"]);
    const payTable = periodTables(ds, "payables_open").at(-1);
    const payEv = (vendor: string, ref: string) => {
      const out: string[] = [];
      for (const r of payTable?.rows ?? []) if (String(r.invoice_no) === ref && String(r.vendor) === vendor) out.push(b.rx.row(payTable!, r, ["property", "vendor", "invoice_no", "invoice_date", "account", "description", "amount", "status", "paid_date", "journal_id"]));
      return out;
    };
    const suspects: Suspect[] = [];

    // Duplicates: same vendor + reference in two or more journals.
    const groups = new Map<string, GlLine[]>();
    for (const l of gl) if (l.reference && l.vendor && isPos(l.amount)) groups.set(`${l.property}|${l.vendor}|${l.reference}`, [...(groups.get(`${l.property}|${l.vendor}|${l.reference}`) ?? []), l]);
    for (const [, ls] of groups) {
      const journals = [...new Set(ls.map((l) => l.journal))];
      if (journals.length < 2) continue;
      const first = ls[0]!;
      const reversed = gl.some((x) => x.reference === first.reference && x.vendor === first.vendor && x.amount.compare("0") < 0);
      if (reversed) continue;
      const extra = sum(ls.filter((l) => l.journal !== first.journal).map((l) => l.amount));
      const ev = [...ls.map(glEv), ...payEv(first.vendor, first.reference)];
      const claimId = b.computed(`${first.vendor} invoice ${first.reference} at ${propertyName(ds, first.property)} was posted ${journals.length} times (${journals.join(", ")}): ${fmtUsd(extra)} of ${opexAccts.get(first.account)} is a likely duplicate.`, {
        label: `Duplicate posting ${first.reference}`,
        formula: "sum of postings after the first for the same vendor + invoice reference",
        definition: "Same vendor and invoice reference posted in more than one journal entry with no reversal. Reported as a possible duplicate; nothing is removed.",
        period: year,
        inputs: ls.map((l) => ({ label: `${l.journal} · ${String(l.row.date)}`, value: usd(l.amount), unit: "USD" as const, evidenceIds: [glEv(l)] })),
        result: usd(extra),
        unit: "USD",
        excluded: [{ label: `First posting ${first.journal}`, value: usd(first.amount), reason: "Treated as the genuine posting." }],
      });
      b.issue("anomaly", "material", `Possible duplicate: ${first.vendor} ${first.reference} posted in ${journals.length} journals at ${first.property}; ${fmtUsd(extra)} overstated in ${opexAccts.get(first.account)} until reversed.`, ev, [claimId]);
      suspects.push({ kind: "duplicate", property: first.property, account: first.account, vendor: first.vendor, reference: first.reference, amount: extra, date: String(ls.at(-1)!.row.date), journals, evidence: ev, claimId, note: `Posted ${journals.length}× (${journals.join(", ")})` });
    }

    // Capital work in opex: the invoice says capital, or a document for that invoice/contract says to capitalise.
    ctx.emitStep("Checking vendor contracts and invoices for capital work booked to operating expense", "documents");
    const capitalDocs: Doc[] = [];
    for (const l of gl) {
      if (!isPos(l.amount) || !l.reference) continue;
      const desc = String(l.row.description ?? "");
      const docs = ds.documents.filter((d) => d.body.includes(l.reference) && d.related.includes(l.property));
      // The vendor's own contract outranks memos and reports that merely mention the invoice.
      const rank = (d: Doc) => (d.docType === "vendor_contract" ? 0 : /capitali[sz]e/i.test(d.body) ? 1 : 2);
      const vendorDoc = docs.filter((d) => d.executed && /capitali[sz]e|capital replacement|capital improvement/i.test(d.body)).sort((x, y) => rank(x) - rank(y))[0];
      if (!/\bcapital\b/i.test(desc) && !vendorDoc) continue;
      const ev = [glEv(l), ...payEv(l.vendor, l.reference)];
      let docNote = "";
      if (vendorDoc) {
        const s = vendorDoc.sections.find((x) => /capitali[sz]e/i.test(x.text)) ?? vendorDoc.sections.find((x) => /capital/i.test(x.text));
        ev.push(b.rx.clause(vendorDoc, s?.ref));
        if (!capitalDocs.includes(vendorDoc)) capitalDocs.push(vendorDoc);
        docNote = `; ${vendorDoc.title}${s ? ` ${s.ref}` : ""} says it is capital work`;
      }
      const claimId = b.claim("fact", `${l.vendor} invoice ${l.reference} (${fmtUsd(l.amount)}, “${desc}”) was booked on ${String(l.row.date)} to ${opexAccts.get(l.account)} (operating expense) at ${propertyName(ds, l.property)}${docNote}.`, { value: usd(l.amount), unit: "USD", evidenceIds: ev });
      b.issue("anomaly", "material", `Likely misclassification: ${l.vendor} ${l.reference} (${fmtUsd(l.amount)}) is capital work booked to ${opexAccts.get(l.account)}${capitalAcct ? ` instead of ${capitalAcct.account} ${capitalAcct.account_name}` : ""}.`, ev, [claimId]);
      suspects.push({ kind: "capital_in_opex", property: l.property, account: l.account, vendor: l.vendor, reference: l.reference, amount: l.amount, date: String(l.row.date), journals: [l.journal], evidence: ev, claimId, note: `Invoice/contract says capital${docNote}` });
    }

    // CAM impact of each capital item from the property's CAM reconciliation document.
    interface Cam { suspect: Suspect; doc: Doc; docEv: string; tenants: { name: string; sf: Decimal; share: Decimal }[]; leasedSf: Decimal; gla: Decimal; claimId: string; tenantShare: Decimal; amortYears: number | null; amortClaimId?: string }
    const cams: Cam[] = [];
    for (const s of suspects.filter((x) => x.kind === "capital_in_opex")) {
      const doc = ds.documents.find((d) => d.docType === "cam_reconciliation" && d.related.includes(s.property) && d.body.includes(s.reference)) ?? ds.documents.find((d) => d.docType === "cam_reconciliation" && d.related.includes(s.property));
      if (!doc) {
        b.issue("missing", "watch", `No CAM reconciliation document for ${s.property}; the tenant CAM impact of ${s.reference} can't be computed.`, s.evidence);
        continue;
      }
      const parsed = parseShares(doc);
      const prow = rowsOf(ds, "properties").find((p) => p.code === s.property);
      const gla = parsed.gla ?? (prow ? D(String(prow.rsf)) : null);
      if (!parsed.tenants.length || !gla) {
        b.issue("partial", "watch", `${doc.title}: tenant areas could not be read; CAM impact not computed.`, [b.rx.clause(doc)]);
        continue;
      }
      const shareSection = doc.sections.find((x) => /pro-rata|share/i.test(x.text));
      const docEv = b.rx.clause(doc, shareSection?.ref);
      const propsTable = ds.tables.get("properties");
      const leasedSf = sum(parsed.tenants.map((t) => t.sf));
      const tenantShare = s.amount.multiply(leasedSf).divide(gla, { scale: 12 });
      const tenants = parsed.tenants.map((t) => ({ ...t, share: s.amount.multiply(t.sf).divide(gla, { scale: 12 }) }));
      const claimId = b.computed(`Passing ${s.reference} through CAM in full charges tenants ${fmtUsd(tenantShare)} (${fmtInt(leasedSf.toFixed(0))} of ${fmtInt(gla.toFixed(0))} SF leased); the landlord bears the vacant share.`, {
        label: `CAM over-billing from ${s.reference}`,
        formula: "invoice amount × Σ tenant leased SF ÷ gross leasable area",
        definition: "Each tenant's CAM share = its leased SF ÷ the centre's gross leasable area, per the CAM reconciliation document. The amount is what tenants would be billed for capital work that belongs in capital improvements.",
        period: year,
        inputs: [
          { label: "Invoice booked to opex", value: usd(s.amount), unit: "USD", evidenceIds: s.evidence },
          { label: "Tenant leased SF (CAM document)", value: leasedSf.toFixed(0), unit: "sf", evidenceIds: [docEv] },
          { label: "Gross leasable area", value: gla.toFixed(0), unit: "sf", evidenceIds: parsed.gla ? [docEv] : propsTable && prow ? [b.rx.row(propsTable, prow, ["code", "rsf"])] : [] },
        ],
        result: usd(tenantShare),
        unit: "USD",
        excluded: [{ label: "Vacant space", value: usd(s.amount.subtract(tenantShare)), reason: "Borne by the landlord per the CAM document." }],
      });
      // An estimate: the amortised charge if capitalised over the life a document states.
      const yrs = capitalDocs.filter((d) => d.body.includes(s.reference)).concat([doc]).map((d) => /(?:depreciate|amortiz\w*)\s+over\s+(\d{1,2})\s+years/i.exec(d.body)?.[1]).find(Boolean);
      const amortYears = yrs ? Number(yrs) : null;
      let amortClaimId: string | undefined;
      if (amortYears) {
        const annual = s.amount.divide(String(amortYears), { scale: 12 });
        const over = s.amount.subtract(annual).multiply(leasedSf).divide(gla, { scale: 12 });
        amortClaimId = b.computed(`If capitalised and amortised over ${amortYears} years, the year's CAM charge would be ${fmtUsd(annual)}, so tenants are over-billed about ${fmtUsd(over)} this year.`, {
          label: `${s.reference} amortised alternative`,
          formula: "(amount − amount ÷ years) × leased SF ÷ GLA",
          definition: "Estimate: straight-line amortisation over the life stated in the documents, one year's charge passed through.",
          period: year,
          inputs: [
            { label: "Invoice", value: usd(s.amount), unit: "USD", evidenceIds: s.evidence },
            { label: "Years", value: String(amortYears), unit: "count", evidenceIds: s.evidence.filter((e) => e.startsWith("doc:")) },
            { label: "Leased share of GLA", value: pct(leasedSf, gla, 2), unit: "pct", evidenceIds: [docEv] },
          ],
          result: usd(over),
          unit: "USD",
          excluded: [],
        }, "estimate");
      }
      if (!doc.executed) b.issue("unverified", "info", `${doc.title} is a draft (unsigned); its shares are used as the best available record and the statement hasn't gone to tenants yet.`, [docEv]);
      cams.push({ suspect: s, doc, docEv, tenants, leasedSf, gla, claimId, tenantShare, amortYears, ...(amortClaimId ? { amortClaimId } : {}) });
    }

    // Flagged accounts not explained by a suspect: largest one-off line.
    for (const c of flagged) {
      const explainedBy = suspects.filter((s) => s.property === c.property && s.account === c.account);
      if (explainedBy.length) continue;
      const ls = gl.filter((l) => l.property === c.property && l.account === c.account).sort((a, x) => x.amount.compare(a.amount));
      const top = ls[0];
      const dev = c.devPrior ?? c.devBudget;
      if (!top || !dev || !isPos(dev) || top.amount.multiply("2").compare(dev) < 0) {
        b.issue("unverified", "watch", `${propertyName(ds, c.property)} ${c.name} deviates ${c.pctPrior ?? c.pctBudget}% with no single entry or document explaining it.`, cellEv.get(`${c.property}|${c.account}`)?.slice(0, 3) ?? [], [devClaims.get(`${c.property}|${c.account}`)!]);
        continue;
      }
      const ev = [glEv(top)];
      const claimId = b.claim("fact", `${top.vendor || "Unnamed vendor"} ${top.reference} (${fmtUsd(top.amount)}) on ${String(top.row.date)} is the largest ${c.name} entry at ${c.property}; it is a one-off with no supporting document found.`, { value: usd(top.amount), unit: "USD", evidenceIds: ev });
      b.issue("unverified", "watch", `One-off: ${top.vendor} ${top.reference} ${fmtUsd(top.amount)} at ${c.property} drives the ${c.name} deviation; no document explains it.`, ev, [claimId]);
      suspects.push({ kind: "one_off", property: c.property, account: c.account, vendor: top.vendor, reference: top.reference, amount: top.amount, date: String(top.row.date), journals: [top.journal], evidence: ev, claimId, note: "Largest entry; unexplained" });
    }

    // Visuals.
    const heatProps = [...new Set(cells.map((c) => c.property))];
    const heatAccts = [...opexAccts.keys()].filter((a) => cells.some((c) => c.account === a));
    b.visual({
      type: "heatmap",
      id: b.vid(),
      title: `Opex deviation vs same months of ${prevYear} (%)`,
      unit: "pct",
      rows: heatProps,
      columns: heatAccts.map((a) => opexAccts.get(a)!),
      cells: heatProps.map((p) => heatAccts.map((a) => cells.find((c) => c.property === p && c.account === a)?.pctPrior ?? null)),
      tones: heatProps.map((p) => heatAccts.map((a) => {
        const c = cells.find((x) => x.property === p && x.account === a);
        if (!c?.pctPrior) return null;
        return (c.material ? "risk" : Math.abs(Number(c.pctPrior)) >= 10 ? "watch" : "neutral") as Tone;
      })),
    });
    const kpiSuspects = (k: Suspect["kind"]) => suspects.filter((s) => s.kind === k);
    const cap = kpiSuspects("capital_in_opex");
    const dup = kpiSuspects("duplicate");
    b.visual({
      type: "kpis",
      id: b.vid(),
      title: `Cost anomalies · ${year} year to date`,
      tiles: [
        { label: "Material deviations", value: String(flagged.length), unit: "count", tone: flagged.length ? "risk" : "good" },
        ...cap.slice(0, 1).map((s) => ({ label: "Capital booked to opex", value: usd(s.amount), unit: "USD" as const, tone: "risk" as Tone, claimId: s.claimId })),
        ...cams.slice(0, 1).map((c) => ({ label: "Tenant CAM over-billing", value: usd(c.tenantShare), unit: "USD" as const, tone: "risk" as Tone, claimId: c.claimId })),
        ...dup.slice(0, 1).map((s) => ({ label: "Duplicate posting", value: usd(s.amount), unit: "USD" as const, tone: "risk" as Tone, claimId: s.claimId })),
      ],
    });
    b.visual({
      type: "bars",
      id: b.vid(),
      title: `Material deviations vs ${prevYear} ($)`,
      unit: "USD",
      bars: flagged.map((c) => ({ label: `${c.property} · ${c.name}`, value: usd(c.devPrior ?? c.devBudget ?? ZERO), tone: "risk" as Tone, claimId: devClaims.get(`${c.property}|${c.account}`)! })),
    });
    const lead = flagged[0];
    if (lead) {
      const mine = lines.filter((l) => l.property === lead.property && l.account === lead.account);
      const series = (y: string) => lead.months.map((m) => `${y}${m.slice(4)}`).map((m) => ({ period: m.slice(5), value: usd(sum(mine.filter((l) => l.month === m).map((l) => l.amount))) }));
      const budgetSeries = lead.months.map((m) => ({ period: m.slice(5), value: usd(sum(budgetRows.filter((r) => r.property === lead.property && String(r.account) === lead.account && r.month === m).map((r) => String(r.amount)))) }));
      const ann = suspects.filter((s) => s.property === lead.property && s.account === lead.account).map((s) => ({ period: s.date.slice(5, 7), text: `${s.vendor} ${s.reference} ${fmtUsd(s.amount)}` }));
      b.visual({ type: "trend", id: b.vid(), title: `${propertyName(ds, lead.property)} · ${lead.name} by month (month number)`, unit: "USD", series: [{ label: year, points: series(year) }, { label: prevYear, points: series(prevYear) }, ...(budgetRows.length ? [{ label: `${year} budget`, points: budgetSeries }] : [])], annotations: ann });
    }
    b.visual({
      type: "table",
      id: b.vid(),
      title: "Suspect entries",
      columns: [
        { key: "kind", label: "Finding" },
        { key: "property", label: "Property" },
        { key: "account", label: "Account" },
        { key: "vendor", label: "Vendor" },
        { key: "ref", label: "Invoice / reference" },
        { key: "date", label: "Date", unit: "date" },
        { key: "amount", label: "Amount", unit: "USD" },
        { key: "note", label: "Evidence" },
      ],
      rows: suspects.map((s) => ({ kind: s.kind === "capital_in_opex" ? "Capital work booked to opex" : s.kind === "duplicate" ? "Duplicate posting" : "One-off (unexplained)", property: s.property, account: `${s.account} ${opexAccts.get(s.account)}`, vendor: s.vendor, ref: s.reference, date: s.date, amount: usd(s.amount), note: s.note })),
    });
    const cam = cams[0];
    if (cam) {
      const s = cam.suspect;
      const q = (t: string) => t.replace(/"/g, "'");
      b.visual({
        type: "diagram",
        id: b.vid(),
        title: `How ${s.reference} reaches tenants' CAM bills`,
        mermaid: [
          "flowchart LR",
          `  A["${q(s.vendor)} invoice ${q(s.reference)}<br/>${fmtUsd(s.amount)}"] -->|booked| B["${s.account} ${q(opexAccts.get(s.account)!)}<br/>(operating expense)"]`,
          `  A -. should be .-> C["${capitalAcct ? `${capitalAcct.account} ${q(String(capitalAcct.account_name))}` : "Capital improvements"}<br/>(capitalised)"]`,
          `  B --> D["${year} CAM pool<br/>${q(propertyName(ds, s.property))}"]`,
          `  D -->|"${fmtInt(cam.leasedSf.toFixed(0))} of ${fmtInt(cam.gla.toFixed(0))} SF leased"| E["Tenants billed<br/>${fmtUsd(cam.tenantShare)}"]`,
          `  D -->|vacant share| F["Landlord<br/>${fmtUsd(s.amount.subtract(cam.tenantShare))}"]`,
        ].join("\n"),
        caption: `Figures from the GL, the vendor contract and ${cam.doc.title}.`,
      });
      b.visual({
        type: "explainer",
        id: b.vid(),
        title: `Tenant CAM over-billing from ${s.reference}`,
        steps: [
          { label: `${s.reference} booked to ${opexAccts.get(s.account)}`, value: usd(s.amount), unit: "USD", op: "start", claimId: s.claimId, evidenceIds: s.evidence },
          { label: "× leased SF ÷ gross leasable area", value: pct(cam.leasedSf, cam.gla, 2), unit: "pct", op: "multiply", evidenceIds: [cam.docEv] },
          ...cam.tenants.slice(0, 4).map((t) => ({ label: `${t.name}: ${fmtInt(t.sf.toFixed(0))} SF`, value: usd(t.share), unit: "USD" as const, op: "note" as const })),
          { label: "Billed to tenants through CAM", value: usd(cam.tenantShare), unit: "USD", op: "result", claimId: cam.claimId },
          ...(cam.amortClaimId ? [{ label: `Estimate if amortised over ${cam.amortYears} years`, op: "note" as const, claimId: cam.amortClaimId }] : []),
        ],
      });
      b.visual({ type: "document", id: b.vid(), title: cam.doc.title, evidenceId: cam.docEv, highlight: cam.doc.sections.find((x) => x.text.includes(s.reference))?.text.replace(/\*\*/g, "") ?? "" });
    }

    // Words.
    const parts: string[] = [];
    if (cap[0]) parts.push(`${propertyName(ds, cap[0].property)} booked a ${fmtUsd(cap[0].amount)} capital invoice from ${cap[0].vendor} to CAM operating expense${cams[0] ? `, which would bill tenants ${fmtUsd(cams[0].tenantShare)} through CAM` : ""}.`);
    if (dup[0]) parts.push(`${propertyName(ds, dup[0].property)} posted ${dup[0].vendor} invoice ${dup[0].reference} twice, overstating ${opexAccts.get(dup[0].account)} by ${fmtUsd(dup[0].amount)}.`);
    if (!parts.length) parts.push(flagged.length ? `${flagged.length} material deviations, none explained by a specific entry yet.` : "No material operating-expense deviations so far this year, against last year or budget.");
    if (!cap.length && !dup.length && flagged.length) b.claim("computed", `${flagged.length} material deviations.`, { value: String(flagged.length), unit: "count", evidenceIds: [], calcId: b.calc({ label: "Material deviations", formula: "count", definition: `≥ ${MIN_PCT}% and ≥ ${fmtUsd(MIN_USD)}`, period: year, inputs: [], result: String(flagged.length), unit: "count", excluded: [] }) });
    return b.finish({
      question,
      entities: [...new Set(suspects.map((s) => s.property))].map((p) => ({ id: p, label: propertyName(ds, p), kind: "property" })),
      period: `${year} year to date vs same months ${prevYear} and budget`,
      headline: suspects.length ? `${suspects.length} suspect entr${suspects.length === 1 ? "y" : "ies"} behind ${flagged.length} material expense deviation(s)${cams[0] ? `; tenants over-billed ${fmtUsd(cams[0].tenantShare)} in CAM` : ""}` : `${flagged.length} material expense deviation(s) in ${year}`,
      spoken: parts.slice(0, 3).join(" "),
      followUps: [...(cams[0] ? ["Draft a note to the property manager to hold the CAM statement"] : []), ...(dup[0] ? ["Show both journal entries for the duplicate"] : []), "Show every property's expenses vs budget"],
    });
  },
};

/** Tenant rows of a CAM document's share table: tenant name + leased SF; and the GLA if stated. */
function parseShares(doc: Doc): { tenants: { name: string; sf: Decimal }[]; gla: Decimal | null } {
  const glaM = /gross leasable area[^0-9]{0,20}([\d,]+)\s*SF/i.exec(doc.body);
  const lines = doc.body.split(/\r?\n/);
  const tenants: { name: string; sf: Decimal }[] = [];
  let sfCol = -1;
  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      sfCol = -1;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const idx = cells.findIndex((c) => /leased\s*sf/i.test(c));
    if (idx >= 0) {
      sfCol = idx;
      continue;
    }
    if (sfCol < 0 || /^-+:?$|^:?-+:?$/.test(cells[0] ?? "") || /total/i.test(cells[0] ?? "")) continue;
    const sf = (cells[sfCol] ?? "").replace(/[*,]/g, "");
    if (/^\d+$/.test(sf)) tenants.push({ name: cells[0]!.replace(/\*/g, ""), sf: D(sf) });
  }
  return { tenants, gla: glaM ? D(glaM[1]!.replace(/,/g, "")) : null };
}

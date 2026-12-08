/**
 * reconcile_rent_roll_to_gl: per lease, the rent roll's monthly base rent vs
 * the base rent the general ledger billed for that lease in the period. Each
 * difference is explained only from evidence (a signed document, the rent
 * roll's own history); what can't be explained is listed as unresolved.
 */
import type { Decimal } from "@vera/metric-engine";
import { activeDataset, type Doc, rowsOf } from "../../engine/dataset.js";
import { sum, usd, ZERO } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { VeraTool } from "../registry.js";
import { amountsIn, docsRelated, fmtUsd, isPos, monthLabel, monthsBetweenInclusive, pickProperty, propertyName, str, tenantName, unresolvedProperty } from "./common.js";
import { glBaseRent, glMonths, rentRoll, rentRollMonths } from "./rentData.js";

const FULL_MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longMonth = (ym: string) => `${FULL_MONTH[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const shortMonth = (ym: string) => FULL_MONTH[Number(ym.slice(5, 7)) - 1]!;

type Kind = "explained" | "unbilled_escalation" | "unresolved";
interface Diff {
  lease: string;
  property: string;
  tenantId: string;
  rr: Decimal | null;
  gl: Decimal | null;
  diff: Decimal;
  kind: Kind;
  why: string;
  evidence: string[];
  claimId: string;
  doc?: { evidenceId: string; highlight: string; title: string };
  escalation?: { from: string; oldRent: Decimal; monthly: Decimal; cumulative: Decimal; months: string[]; claimId: string; cumClaimId: string };
}

export const reconcileRentRollToGl: VeraTool = {
  name: "reconcile_rent_roll_to_gl",
  description:
    "Reconcile the rent roll to the general ledger, lease by lease, for one month: rent-roll monthly base rent vs base rent actually billed in the GL. Quantifies each difference and explains it from evidence (signed amendments such as rent abatements, escalations in the lease/rent roll that were never billed, with monthly and cumulative amounts), lists unresolved items, and flags properties with no close or no rent roll for the month as missing coverage. Use for 'Why doesn't our rent roll agree with our general ledger?'.",
  parameters: {
    type: "object",
    properties: {
      period: { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "Month to reconcile, YYYY-MM. Default: the latest closed month in the data." },
      property: { type: "string", description: "Optional property name, city or code. Omit for the whole portfolio." },
      question: { type: "string", description: "The executive's question, in their words." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const ds = activeDataset();
    const b = new ResultBuilder(ds, "reconcile_rent_roll_to_gl", ctx.investigationId);
    const question = str(args.question) ?? "Why doesn't our rent roll agree with our general ledger?";
    const pick = pickProperty(ds, str(args.property));
    if (pick.state === "unresolved") return unresolvedProperty(b, question, pick);
    const rrMonths = rentRollMonths(ds);
    const gMonths = glMonths(ds);
    const asked = str(args.period);
    const period = asked && /^\d{4}-\d{2}$/.test(asked) ? asked : ds.asOf.slice(0, 7);

    const rr = rentRoll(ds, period);
    const gl = glBaseRent(ds, period);
    ctx.emitStep(`Reading the ${monthLabel(period)} rent roll: ${rr.byLease.size} leases`, "accounting");
    ctx.emitStep(`Reading base rent billed in the ${monthLabel(period)} general ledger: ${gl.byLease.size} leases`, "accounting");

    const props = rowsOf(ds, "properties").map((p) => String(p.code)).filter((c) => pick.state === "all" || c === pick.code);
    const covered: string[] = [];
    const propsTable = ds.tables.get("properties");
    for (const code of props) {
      const hasRR = rr.properties.has(code);
      const hasGL = gl.properties.has(code);
      const prow = rowsOf(ds, "properties").find((p) => p.code === code)!;
      const pev = propsTable ? b.rx.row(propsTable, prow, ["code", "name", "city"]) : undefined;
      if (hasRR && hasGL) {
        covered.push(code);
        continue;
      }
      const lastRR = [...rrMonths].reverse().find((m) => rentRoll(ds, m).properties.has(code));
      const lastGL = [...gMonths].reverse().find((m) => glBaseRent(ds, m).properties.has(code));
      const what = [!hasGL ? `no ${monthLabel(period)} close in the general ledger (latest: ${lastGL ? monthLabel(lastGL) : "none"})` : "", !hasRR ? `no ${monthLabel(period)} rent roll (latest: ${lastRR ? monthLabel(lastRR) : "none"})` : ""].filter(Boolean).join(" and ");
      if (hasGL && !hasRR) b.issue("stale", "watch", `${propertyName(ds, code)} (${code}): the rent roll export is stale (${what}); the GL kept billing. Not reconciled for ${monthLabel(period)}.`, pev ? [pev] : []);
      else b.issue("missing", "material", `${propertyName(ds, code)} (${code}): ${what}. Not reconciled; missing, not zero.`, pev ? [pev] : []);
    }
    if (!rr.table || !gl.table) {
      b.issue("missing", "material", `No ${!rr.table ? "rent roll" : "general ledger"} exists for ${monthLabel(period)}. Latest rent roll: ${rrMonths.at(-1) ?? "none"}; latest GL: ${gMonths.at(-1) ?? "none"}.`);
    }

    // Per-lease comparison on covered properties.
    const leases = new Set<string>();
    for (const [id, v] of rr.byLease) if (covered.includes(v.property) && v.rent) leases.add(id);
    for (const [id, v] of gl.byLease) if (covered.includes(v.property)) leases.add(id);
    let rrTotal = ZERO;
    let glTotal = ZERO;
    const rrIn: { label: string; value: string; unit: "USD"; evidenceIds: string[] }[] = [];
    const glIn: typeof rrIn = [];
    const diffs: Diff[] = [];
    let matched = 0;
    for (const lease of [...leases].sort()) {
      const r = rr.byLease.get(lease);
      const g = gl.byLease.get(lease);
      const property = r?.property ?? g!.property;
      const rrEv = r && rr.table ? b.rx.row(rr.table, r.row, ["property", "unit", "lease_id", "tenant_id", "tenant_name", "status", "monthly_base_rent", "lease_from", "lease_to"]) : undefined;
      const glEv = g && gl.table ? g.rows.map((row) => b.rx.row(gl.table!, row, ["journal_id", "date", "property", "account", "description", "vendor_tenant", "reference", "debit", "credit"])) : [];
      const rrV = r?.rent ?? null;
      const glV = g?.amount ?? null;
      if (rrV) {
        rrTotal = rrTotal.add(rrV);
        rrIn.push({ label: lease, value: usd(rrV), unit: "USD", evidenceIds: rrEv ? [rrEv] : [] });
      }
      if (glV) {
        glTotal = glTotal.add(glV);
        glIn.push({ label: lease, value: usd(glV), unit: "USD", evidenceIds: glEv });
      }
      const diff = (glV ?? ZERO).subtract(rrV ?? ZERO);
      if (diff.isZero()) {
        matched++;
        continue;
      }
      const tenantId = String(r?.row.tenant_id ?? g?.rows[0]?.vendor_tenant ?? "");
      diffs.push({ lease, property, tenantId, rr: rrV, gl: glV, diff, kind: "unresolved", why: "", evidence: [...(rrEv ? [rrEv] : []), ...glEv], claimId: "" });
    }
    // GL base rent with no lease id on the line.
    const unattributed = gl.unattributed.filter((u) => covered.includes(u.property));
    for (const u of unattributed) {
      glTotal = glTotal.add(u.amount);
      const ev = b.rx.row(gl.table!, u.row);
      glIn.push({ label: `unattributed line ${u.row.journal_id}`, value: usd(u.amount), unit: "USD", evidenceIds: [ev] });
      b.issue("unverified", "watch", `A ${u.property} base-rent GL line of ${fmtUsd(u.amount)} names no lease; it can't be matched to the rent roll.`, [ev]);
    }

    ctx.emitStep(`Explaining ${diffs.length} difference(s) from signed documents and rent-roll history`, "documents");
    for (const d of diffs) explain(ds, b, d, period, rrMonths);

    const rrTotalId = b.computed(`Rent roll monthly base rent for ${monthLabel(period)} on ${covered.length} reconciled properties: ${fmtUsd(rrTotal)}.`, {
      label: "Rent roll base rent",
      formula: "sum(monthly_base_rent) over leases on the rent roll",
      definition: "Monthly base rent of leased rows on the month-end rent roll; recoveries excluded; vacant rows carry no rent.",
      period,
      inputs: rrIn,
      result: usd(rrTotal),
      unit: "USD",
      excluded: props.filter((p) => !covered.includes(p)).map((p) => ({ label: p, reason: "No close or no rent roll for the period: missing coverage." })),
    });
    const glTotalId = b.computed(`General ledger base rent billed in ${monthLabel(period)} on the same properties: ${fmtUsd(glTotal)}.`, {
      label: "GL base rent billed",
      formula: "sum(credit − debit) on base-rent accounts",
      definition: "Base-rent revenue lines in the GL detail for the period, by the lease id on each line.",
      period,
      inputs: glIn,
      result: usd(glTotal),
      unit: "USD",
      excluded: props.filter((p) => !covered.includes(p)).map((p) => ({ label: p, reason: "No close or no rent roll for the period: missing coverage." })),
    });
    const gap = glTotal.subtract(rrTotal);
    const gapId = b.computed(`The GL billed ${fmtUsd(gap.abs())} ${isPos(gap) ? "more" : "less"} base rent than the rent roll shows for ${monthLabel(period)}.`, {
      label: "Rent roll vs GL difference",
      formula: "GL base rent − rent roll base rent",
      definition: "Negative means the ledger billed less than the rent roll says is due.",
      period,
      inputs: [
        { label: "GL base rent", value: usd(glTotal), unit: "USD", evidenceIds: [] },
        { label: "Rent roll base rent", value: usd(rrTotal), unit: "USD", evidenceIds: [] },
      ],
      result: usd(gap.abs()),
      unit: "USD",
      excluded: [],
    });
    const explained = diffs.filter((d) => d.kind === "explained");
    const escal = diffs.filter((d) => d.kind === "unbilled_escalation");
    const unresolved = diffs.filter((d) => d.kind === "unresolved");
    const matchedId = b.claim("computed", `${matched} of ${leases.size} leases agree exactly; ${diffs.length} differ.`, {
      value: String(matched),
      unit: "count",
      evidenceIds: [],
      calcId: b.calc({ label: "Leases that agree", formula: "count(lease where GL billed = rent roll)", definition: "Exact cent match per lease id.", period, inputs: diffs.map((d) => ({ label: `${d.lease} differs`, value: usd(d.diff), unit: "USD" as const, evidenceIds: d.evidence })), result: String(matched), unit: "count", excluded: [] }),
    });

    // Visuals.
    b.visual({
      type: "kpis",
      id: b.vid(),
      title: `Rent roll vs general ledger · ${monthLabel(period)}`,
      tiles: [
        { label: "Rent roll base rent", value: usd(rrTotal), unit: "USD", claimId: rrTotalId },
        { label: "GL billed", value: usd(glTotal), unit: "USD", claimId: glTotalId },
        { label: "Difference", value: usd(gap), unit: "USD", tone: gap.isZero() ? "good" : "watch", claimId: gapId },
        { label: "Leases agreeing", value: String(matched), unit: "count", tone: "good", claimId: matchedId },
        { label: "Unresolved", value: String(unresolved.length + escal.length), unit: "count", tone: unresolved.length + escal.length ? "risk" : "good" },
        { label: "Properties not covered", value: String(props.length - covered.length), unit: "count", tone: props.length - covered.length ? "watch" : "good" },
      ],
    });
    b.visual({
      type: "waterfall",
      id: b.vid(),
      title: `From rent roll to GL · ${monthLabel(period)}`,
      unit: "USD",
      steps: [
        { label: "Rent roll base rent", value: usd(rrTotal), kind: "start", claimId: rrTotalId },
        ...diffs.map((d) => ({ label: `${d.lease} · ${d.kind === "explained" ? "explained" : d.kind === "unbilled_escalation" ? "unbilled escalation" : "unresolved"}`, value: usd(d.diff), kind: "delta" as const, claimId: d.claimId })),
        ...(unattributed.length ? [{ label: "GL lines with no lease id", value: usd(sum(unattributed.map((u) => u.amount))), kind: "delta" as const }] : []),
        { label: "GL base rent billed", value: usd(glTotal), kind: "total", claimId: glTotalId },
      ],
    });
    if (diffs.length)
      b.visual({
        type: "compare",
        id: b.vid(),
        title: "Each difference: the ledger vs the documents",
        columns: ["accounting", "documents"],
        rows: diffs.map((d) => ({ label: `${d.lease} (${propertyName(ds, d.property)})`, cells: [`rent roll ${d.rr ? fmtUsd(d.rr) : "none"} · GL ${d.gl ? fmtUsd(d.gl) : "none"}`, d.doc ? d.doc.highlight : null], agree: d.kind === "explained", evidenceIds: d.evidence, claimId: d.claimId })),
      });
    b.visual({
      type: "table",
      id: b.vid(),
      title: "Differences and coverage",
      columns: [
        { key: "lease", label: "Lease" },
        { key: "property", label: "Property" },
        { key: "tenant", label: "Tenant" },
        { key: "rr", label: "Rent roll", unit: "USD" },
        { key: "gl", label: "GL billed", unit: "USD" },
        { key: "diff", label: "Difference", unit: "USD" },
        { key: "status", label: "Status" },
        { key: "why", label: "Explanation" },
      ],
      rows: [
        ...diffs.map((d) => ({ lease: d.lease, property: d.property, tenant: d.tenantId ? tenantName(ds, d.tenantId) : null, rr: d.rr ? usd(d.rr) : null, gl: d.gl ? usd(d.gl) : null, diff: usd(d.diff), status: d.kind === "explained" ? "explained" : d.kind === "unbilled_escalation" ? "UNRESOLVED: billing gap" : "UNRESOLVED", why: d.why })),
        ...props.filter((p) => !covered.includes(p)).map((p) => ({ lease: "—", property: p, tenant: null, rr: null, gl: null, diff: null, status: "missing coverage", why: "No close or no rent roll for the period" })),
      ],
    });
    const e0 = escal[0];
    if (e0?.escalation) {
      const x = e0.escalation;
      b.visual({
        type: "explainer",
        id: b.vid(),
        title: `The unbilled escalation on ${e0.lease}`,
        steps: [
          { label: `Rent before ${x.from}`, value: usd(x.oldRent), unit: "USD", op: "start", evidenceIds: e0.evidence },
          { label: "Rent roll rent from the escalation date", value: usd(e0.rr!), unit: "USD", op: "compare" },
          { label: "GL still bills", value: usd(e0.gl ?? ZERO), unit: "USD", op: "subtract" },
          { label: "Gap per month", value: usd(x.monthly), unit: "USD", op: "result", claimId: x.claimId },
          { label: `× ${x.months.length} months (${monthLabel(x.months[0]!)}–${monthLabel(x.months.at(-1)!)})`, op: "multiply", note: "summed month by month from the rent rolls and the GL" },
          { label: "Unbilled since the escalation", value: usd(x.cumulative), unit: "USD", op: "result", claimId: x.cumClaimId },
        ],
      });
    } else {
      b.visual({ type: "explainer", id: b.vid(), title: "How the difference is built", steps: [{ label: "Rent roll base rent", value: usd(rrTotal), unit: "USD", op: "start", claimId: rrTotalId }, ...diffs.map((d) => ({ label: d.lease, value: usd(d.diff), unit: "USD" as const, op: "add" as const, claimId: d.claimId })), { label: "GL base rent", value: usd(glTotal), unit: "USD", op: "result", claimId: glTotalId }] });
    }
    for (const d of explained.filter((x) => x.doc).slice(0, 2)) b.visual({ type: "document", id: b.vid(), title: d.doc!.title, evidenceId: d.doc!.evidenceId, highlight: d.doc!.highlight });

    // Words.
    const parts: string[] = [];
    if (diffs.length === 0) parts.push(`For ${shortMonth(period)}, every reconciled lease agrees: the rent roll and the GL both show ${fmtUsd(rrTotal)} of base rent.`);
    else parts.push(`For ${shortMonth(period)}, the GL billed ${fmtUsd(gap.abs())} ${isPos(gap) ? "more" : "less"} base rent than the rent roll shows.`);
    if (explained[0]) parts.push(`${fmtUsd(explained[0].diff.abs())} at ${propertyName(ds, explained[0].property)} is explained by a signed amendment the rent roll didn't pick up.`);
    if (e0?.escalation) parts.push(`${propertyName(ds, e0.property)} never billed an escalation: ${fmtUsd(e0.escalation.monthly)} a month, ${fmtUsd(e0.escalation.cumulative)} since ${shortMonth(e0.escalation.months[0]!)}.`);
    else if (unresolved.length) parts.push(`${unresolved.length} difference(s) remain unresolved.`);
    if (unresolved.length) b.claim("computed", `${unresolved.length} difference(s) remain unresolved.`, { value: String(unresolved.length), unit: "count", evidenceIds: unresolved.flatMap((u) => u.evidence), calcId: b.calc({ label: "Unresolved differences", formula: "count(differences with no supporting evidence)", definition: "No executed document or rent-roll history explains them.", period, inputs: unresolved.map((u) => ({ label: u.lease, value: usd(u.diff), unit: "USD" as const, evidenceIds: u.evidence })), result: String(unresolved.length), unit: "count", excluded: [] }) });

    const notCovered = props.length - covered.length;
    return b.finish({
      question,
      entities: [...(pick.state === "one" ? [{ id: pick.code, label: pick.label, kind: "property" }] : []), ...diffs.map((d) => ({ id: d.lease, label: `${d.lease} · ${d.tenantId ? tenantName(ds, d.tenantId) : ""}`, kind: "lease" }))],
      period,
      asOf: period < ds.asOf.slice(0, 7) ? `${period}-28` : ds.asOf,
      headline: diffs.length
        ? `${fmtUsd(gap.abs())} rent roll vs GL gap in ${monthLabel(period)}: ${explained.length} explained, ${escal.length + unresolved.length} unresolved`
        : `Rent roll and GL agree for ${monthLabel(period)}`,
      spoken: parts.slice(0, 3).join(" "),
      followUps: [
        ...(e0 ? [`Draft a catch-up invoice for ${tenantName(ds, e0.tenantId)}`] : []),
        ...(explained[0] ? ["Show the amendment's rent schedule"] : []),
        "Reconcile the prior month",
        ...(notCovered ? ["Which properties haven't closed this month?"] : []),
      ],
      coverage: notCovered
        ? { state: "partial", note: `${covered.length} of ${props.length} properties reconciled; ${notCovered} lack a close or a rent roll for ${monthLabel(period)}.` }
        : { state: "complete", note: `All ${props.length} properties reconciled for ${monthLabel(period)}.` },
    });
  },
};

/** Explain one difference from evidence only. */
function explain(ds: ReturnType<typeof activeDataset>, b: ResultBuilder, d: Diff, period: string, rrMonths: string[]) {
  const name = d.tenantId ? tenantName(ds, d.tenantId) : d.lease;
  const absDiff = d.diff.abs();
  const monthTokens = [period, longMonth(period)];
  // 1. A signed document for this lease that names the period and the difference (or the billed amount).
  const docs = docsRelated(ds, [d.lease]).filter((doc) => doc.executed && (doc.signedDate ?? "") <= `${period}-31`);
  for (const doc of docs) {
    const hit = matchDoc(doc, monthTokens, [absDiff]);
    if (!hit) continue;
    const ev = b.rx.clause(doc, hit.ref);
    d.kind = "explained";
    d.why = `${doc.title}, signed ${doc.signedDate}: ${hit.ref ?? ""} states ${fmtUsd(hit.amount)} for ${longMonth(period)}; rent roll − GL = ${fmtUsd(absDiff)} matches it exactly.`;
    d.evidence.push(ev);
    d.doc = { evidenceId: ev, highlight: hit.text, title: doc.title };
    d.claimId = b.computed(`${d.lease} (${name}): the GL billed ${fmtUsd(absDiff)} ${isPos(d.diff) ? "more" : "less"} than the rent roll; explained by ${doc.title} (signed ${doc.signedDate}), which the rent roll did not pick up.`, {
      label: `${d.lease} difference`,
      formula: "GL base rent − rent roll base rent",
      definition: "Explained when the difference (rent roll − GL) equals an amount an executed document for this lease states for this period.",
      period,
      inputs: [
        { label: "GL billed", value: usd(d.gl ?? ZERO), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("gl_detail")) },
        { label: "Rent roll", value: usd(d.rr ?? ZERO), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("rent_roll")) },
        { label: "Amount stated in the signed document (e.g. abated rent)", value: usd(hit.amount), unit: "USD", evidenceIds: [ev] },
      ],
      result: usd(absDiff),
      unit: "USD",
      excluded: [],
    });
    return;
  }
  // 2. An escalation on the rent roll the GL never billed: the rent roll changed, the GL still bills the old rent.
  if (d.rr && d.gl && isPos(d.rr.subtract(d.gl))) {
    const hist = rrMonths.filter((m) => m <= period);
    let from: string | undefined;
    let oldRent: Decimal | undefined;
    for (let i = hist.length - 1; i >= 0; i--) {
      const v = rentRoll(ds, hist[i]!).byLease.get(d.lease)?.rent;
      if (!v) break;
      if (!v.equals(d.rr)) {
        oldRent = v;
        break;
      }
      from = hist[i];
    }
    if (from && oldRent && oldRent.equals(d.gl)) {
      const months = monthsBetweenInclusive(from, period);
      const inputs: { label: string; value: string; unit: "USD"; evidenceIds: string[] }[] = [];
      let cumulative = ZERO;
      let complete = true;
      for (const m of months) {
        const r = rentRoll(ds, m).byLease.get(d.lease);
        const g = glBaseRent(ds, m).byLease.get(d.lease);
        if (!r?.rent || !g) {
          complete = false;
          continue;
        }
        const t = rentRoll(ds, m).table!;
        const gt = glBaseRent(ds, m).table!;
        const gap = r.rent.subtract(g.amount);
        cumulative = cumulative.add(gap);
        inputs.push({ label: `${monthLabel(m)}: rent roll ${fmtUsd(r.rent)} − GL ${fmtUsd(g.amount)}`, value: usd(gap), unit: "USD", evidenceIds: [b.rx.row(t, r.row, ["lease_id", "monthly_base_rent"]), ...g.rows.map((row) => b.rx.row(gt, row, ["journal_id", "date", "description", "credit"]))] });
      }
      // The lease clause stating the new rent, when the library has one.
      let clauseEv: string | undefined;
      const newRent = usd(d.rr);
      for (const doc of docsRelated(ds, [d.lease]).filter((x) => x.executed)) {
        const s = doc.sections.find((sec) => amountsIn(sec.text).includes(newRent) && /escalat|increase/i.test(sec.text));
        if (s) {
          clauseEv = b.rx.clause(doc, s.ref);
          d.doc = { evidenceId: clauseEv, highlight: s.text.replace(/\*\*/g, ""), title: doc.title };
          break;
        }
      }
      const monthly = d.rr.subtract(d.gl);
      d.kind = "unbilled_escalation";
      d.why = `Rent roll shows ${fmtUsd(d.rr)} from ${monthLabel(from)} (was ${fmtUsd(oldRent)}); the GL still bills ${fmtUsd(d.gl)}.${clauseEv ? " The lease's escalation clause confirms the new rent." : ""}`;
      if (clauseEv) d.evidence.push(clauseEv);
      const claimId = b.computed(`${d.lease} (${name}): an escalation to ${fmtUsd(d.rr)} from ${monthLabel(from)} was never billed; the GL bills ${fmtUsd(monthly)} a month too little.`, {
        label: `${d.lease} unbilled escalation per month`,
        formula: "rent roll monthly base rent − GL billed",
        definition: "Billing gap: the rent roll (and lease) carry the escalated rent; the ledger bills the prior rent.",
        period,
        inputs: [
          { label: "Rent roll (escalated)", value: usd(d.rr), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("rent_roll")) },
          { label: "GL billed", value: usd(d.gl), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("gl_detail")) },
          ...(clauseEv ? [{ label: "Lease escalation clause", value: usd(d.rr), unit: "USD" as const, evidenceIds: [clauseEv] }] : []),
        ],
        result: usd(monthly),
        unit: "USD",
        excluded: [],
      });
      const cumClaimId = b.computed(`${d.lease}: ${fmtUsd(cumulative)} of escalated rent unbilled from ${monthLabel(from)} through ${monthLabel(period)} (${inputs.length} months).`, {
        label: `${d.lease} cumulative unbilled escalation`,
        formula: "Σ over months (rent roll base rent − GL billed)",
        definition: "Month-by-month gap since the escalation took effect on the rent roll.",
        period: `${from} to ${period}`,
        inputs,
        result: usd(cumulative),
        unit: "USD",
        excluded: complete ? [] : [{ label: "Months missing a rent roll or GL line", reason: "Not summed; the cumulative figure is partial." }],
      });
      d.claimId = claimId;
      d.escalation = { from: `${from}-01`, oldRent, monthly, cumulative, months, claimId, cumClaimId };
      b.issue("anomaly", "material", `Unbilled escalation on ${d.lease} (${name}, ${d.property}): ${fmtUsd(monthly)} a month since ${monthLabel(from)}, ${fmtUsd(cumulative)} in total. Unresolved until billed.`, d.evidence, [claimId, cumClaimId]);
      return;
    }
  }
  // 3. Nothing explains it.
  d.kind = "unresolved";
  d.why = "No signed document or rent-roll change explains it.";
  d.claimId = b.computed(`${d.lease} (${name}): the GL billed ${fmtUsd(absDiff)} ${isPos(d.diff) ? "more" : "less"} than the rent roll; no evidence explains it.`, {
    label: `${d.lease} difference`,
    formula: "GL base rent − rent roll base rent",
    definition: "Unresolved: no executed document or rent-roll history explains the difference.",
    period,
    inputs: [
      { label: "GL billed", value: usd(d.gl ?? ZERO), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("gl_detail")) },
      { label: "Rent roll", value: usd(d.rr ?? ZERO), unit: "USD", evidenceIds: d.evidence.filter((e) => e.includes("rent_roll")) },
    ],
    result: usd(absDiff),
    unit: "USD",
    excluded: [],
  });
  b.issue("conflict", "material", `Unresolved: ${d.lease} (${name}, ${d.property}) rent roll ${d.rr ? fmtUsd(d.rr) : "none"} vs GL ${d.gl ? fmtUsd(d.gl) : "none"}.`, d.evidence, [d.claimId]);
}

/** A section (or table line) of the document that names the period and one of the amounts. */
function matchDoc(doc: Doc, monthTokens: string[], amounts: Decimal[]): { ref?: string; text: string; amount: Decimal } | undefined {
  const lines = doc.body.split(/\r?\n/);
  const mentionsPeriod = monthTokens.some((t) => doc.body.includes(t));
  if (!mentionsPeriod) return undefined;
  for (const amt of amounts) {
    const target = usd(amt);
    const s = doc.sections.find((sec) => amountsIn(sec.text).includes(target));
    if (s) return { ref: s.ref, text: s.text.replace(/\*\*/g, ""), amount: amt };
    const l = lines.find((ln) => amountsIn(ln).includes(target) && monthTokens.some((t) => ln.includes(t)));
    if (l) return { text: l.trim(), amount: amt };
  }
  return undefined;
}

/**
 * receivables_aging: who owes us money, and how old it is. Reads the latest
 * AR aging, splits every bucket into owed (positive) and credit (negative)
 * before any sum, reconciles each tenant to its ledger, and notes related
 * tenant families without merging them.
 */
import type { Tone } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import type { CsvRow } from "../../engine/csv.js";
import { periodTables, rowsOf } from "../../engine/dataset.js";
import { D, pct, sum, usd, ZERO } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { VeraTool } from "../registry.js";
import { activeDataset } from "../../engine/dataset.js";
import { dateLabel, fmtUsd, isNeg, isPos, num, pickProperty, propertyName, str, tenantName, unresolvedProperty } from "./common.js";

const BUCKETS = [
  { min: 0, label: "0–30 days", re: /0_30|current/ },
  { min: 31, label: "31–60 days", re: /31_60/ },
  { min: 61, label: "61–90 days", re: /61_90/ },
  { min: 91, label: "91+ days", re: /91/ },
] as const;

interface TenantAging {
  row: CsvRow;
  evidence: string;
  tenantId: string;
  name: string;
  property: string;
  owed: Decimal[];
  credit: Decimal;
  exposure: Decimal;
  total: Decimal;
}

export const receivablesAging: VeraTool = {
  name: "receivables_aging",
  description:
    "Who owes us money and how overdue it is. Reads the latest receivables aging report, ranks tenants by the amount at or beyond a days-past-due threshold (default 91+), shows totals per aging bucket, concentration, credit balances (reported separately, never netted), reconciliation to each tenant's ledger, related-tenant families and a by-property view. Use for questions like 'Who owes us money?', 'What's more than 90 days overdue?', 'Which tenants are delinquent at Bayou Ridge?'.",
  parameters: {
    type: "object",
    properties: {
      minDaysOverdue: { type: "integer", enum: [0, 31, 61, 91], description: "Aging threshold in days past due. Only bucket boundaries: 0 (everything owed), 31, 61 or 91 (default 91, i.e. more than 90 days overdue)." },
      property: { type: "string", description: "Optional property name, city or code to limit the answer to one property. Omit for the whole portfolio." },
      question: { type: "string", description: "The executive's question, in their words." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const ds = activeDataset();
    const b = new ResultBuilder(ds, "receivables_aging", ctx.investigationId);
    const question = str(args.question) ?? "Who owes us money, and what's more than 90 days overdue?";
    const t = num(args.minDaysOverdue);
    const threshold = t === 0 || t === 31 || t === 61 || t === 91 ? t : 91;
    const pick = pickProperty(ds, str(args.property));
    if (pick.state === "unresolved") return unresolvedProperty(b, question, pick);

    const aging = periodTables(ds, "ar_aging").at(-1);
    if (!aging) {
      b.issue("missing", "material", "No receivables aging report exists in the accounting exports.");
      return noData(b, question);
    }
    const reportDate = aging.name.slice("ar_aging_".length);
    const cols = BUCKETS.map((bk) => aging.header.find((h) => bk.re.test(h) && h !== "total"));
    ctx.emitStep(`Reading the receivables aging at ${dateLabel(reportDate)}: ${aging.rows.length} tenant balances`, "accounting");

    b.claim("assumption", `Overdue means aging buckets at or beyond ${threshold} days past due.`, { value: String(threshold), unit: "days" });
    const asOfStale = reportDate < ds.asOf;
    if (asOfStale) b.issue("stale", "watch", `The newest aging report is dated ${reportDate}, before the data set's as-of ${ds.asOf}.`);
    if (cols.some((c) => !c)) b.issue("partial", "material", `The aging report lacks some buckets (${BUCKETS.filter((_, i) => !cols[i]).map((x) => x.label).join(", ")}); those are not aged.`);

    const rows: TenantAging[] = [];
    for (const r of aging.rows) {
      const property = String(r.property ?? r.property_code ?? "");
      if (pick.state === "one" && property !== pick.code) continue;
      const tenantId = String(r.tenant_id);
      const vals = cols.map((c) => (c ? D(String(r[c])) : ZERO));
      const owed = vals.map((v) => (isPos(v) ? v : ZERO));
      const credit = sum(vals.filter(isNeg));
      const exposure = sum(owed.filter((_, i) => BUCKETS[i]!.min >= threshold));
      const name = String(r.tenant_name || tenantName(ds, tenantId));
      rows.push({ row: r, evidence: b.rx.row(aging, r, ["tenant_id", "tenant_name", "property", ...cols.filter((c): c is string => !!c), "total"]), tenantId, name, property, owed, credit, exposure, total: D(String(r.total)) });
    }

    // Header-vs-lines check: each row's total must equal its buckets.
    for (const r of rows) {
      const lines = sum(r.owed).add(r.credit);
      if (!lines.equals(r.total)) b.issue("conflict", "watch", `${r.name}: the aging total ${fmtUsd(r.total)} does not equal its buckets (${fmtUsd(lines)}).`, [r.evidence]);
    }

    // Totals per bucket (owed only) and credits.
    const bucketTotals = BUCKETS.map((bk, i) => {
      const parts = rows.filter((r) => isPos(r.owed[i]!));
      const total = sum(parts.map((r) => r.owed[i]!));
      const id = b.computed(`Owed in the ${bk.label} bucket at ${reportDate}: ${fmtUsd(total)}.`, {
        label: `${bk.label} owed`,
        formula: `sum(max(${bk.label} bucket, 0)) over tenants`,
        definition: "Positive balances in the bucket; credits are reported separately and never netted.",
        period: `aging at ${reportDate}`,
        inputs: parts.map((r) => ({ label: `${r.name} (${r.tenantId})`, value: usd(r.owed[i]!), unit: "USD" as const, evidenceIds: [r.evidence] })),
        result: usd(total),
        unit: "USD",
        excluded: rows.filter((r) => isNeg(r.credit)).map((r) => ({ label: `${r.name} credit`, value: usd(r.credit), reason: "Credit balance: reported separately, never netted against amounts owed." })),
      });
      return { total, id };
    });
    const totalOwed = sum(bucketTotals.map((x) => x.total));
    const totalOwedId = b.computed(`Total owed by tenants at ${reportDate}: ${fmtUsd(totalOwed)}.`, {
      label: "Total owed",
      formula: "sum of owed bucket totals",
      definition: "Every positive aging bucket; credits excluded (never netted).",
      period: `aging at ${reportDate}`,
      inputs: BUCKETS.map((bk, i) => ({ label: bk.label, value: usd(bucketTotals[i]!.total), unit: "USD" as const, evidenceIds: [] })),
      result: usd(totalOwed),
      unit: "USD",
      excluded: [],
    });

    const creditRows = rows.filter((r) => isNeg(r.credit));
    const totalCredit = sum(creditRows.map((r) => r.credit));
    const creditId = b.computed(`Tenant credit balances at ${reportDate}: ${fmtUsd(totalCredit)} across ${creditRows.length} tenant(s), not netted.`, {
      label: "Credit balances",
      formula: "sum(min(bucket, 0)) over tenants",
      definition: "Unapplied cash or overpayments. Reported beside receivables; never subtracted from anyone's amount owed.",
      period: `aging at ${reportDate}`,
      inputs: creditRows.map((r) => ({ label: `${r.name} (${r.tenantId})`, value: usd(r.credit), unit: "USD" as const, evidenceIds: [r.evidence] })),
      result: usd(totalCredit),
      unit: "USD",
      excluded: [],
    });

    for (const r of creditRows) b.claim("fact", `${r.name} (${r.tenantId}, ${r.property}) holds a credit balance of ${fmtUsd(r.credit.abs())}; it is not netted against anyone's balance.`, { value: usd(r.credit.abs()), unit: "USD", evidenceIds: [r.evidence] });
    if (creditRows.length > 1)
      b.computed(`Credits total ${fmtUsd(totalCredit.abs())} (absolute amount).`, { label: "Credits (absolute)", formula: "|sum(min(bucket, 0))|", definition: "Credit balances as a positive amount, for speech.", period: `aging at ${reportDate}`, inputs: creditRows.map((r) => ({ label: r.name, value: usd(r.credit.abs()), unit: "USD" as const, evidenceIds: [r.evidence] })), result: usd(totalCredit.abs()), unit: "USD", excluded: [] });
    const ranked = rows.filter((r) => isPos(r.exposure)).sort((a, c) => c.exposure.compare(a.exposure) || a.tenantId.localeCompare(c.tenantId));
    const overdue = sum(ranked.map((r) => r.exposure));
    const bucketNames = BUCKETS.filter((bk) => bk.min >= threshold).map((bk) => bk.label).join(" + ");
    const overdueId = b.computed(`Owed ${threshold === 0 ? "in total" : `${threshold}+ days past due`} at ${reportDate}: ${fmtUsd(overdue)} from ${ranked.length} tenant(s).`, {
      label: threshold === 0 ? "Total owed" : `Overdue ${threshold}+ days`,
      formula: `sum over tenants of max(bucket, 0) for buckets ${bucketNames}`,
      definition: `A tenant's overdue exposure is the sum of its positive buckets at or beyond ${threshold} days past due.`,
      period: `aging at ${reportDate}`,
      inputs: ranked.map((r) => ({ label: `${r.name} (${r.tenantId})`, value: usd(r.exposure), unit: "USD" as const, evidenceIds: [r.evidence] })),
      result: usd(overdue),
      unit: "USD",
      excluded: [
        ...creditRows.map((r) => ({ label: `${r.name} credit`, value: usd(r.credit), reason: "Credits are never netted." })),
        ...(threshold > 0 ? [{ label: "Balances younger than the threshold", value: usd(totalOwed.subtract(overdue)), reason: `Under ${threshold} days past due.` }] : []),
      ],
    });
    const tenantClaims = new Map<string, string>();
    for (const r of ranked) tenantClaims.set(r.tenantId + r.property, b.claim("fact", `${r.name} (${r.tenantId}, ${r.property}) owes ${fmtUsd(r.exposure)} ${threshold === 0 ? "in total" : `${threshold}+ days past due`}.`, { value: usd(r.exposure), unit: "USD", evidenceIds: [r.evidence] }));

    // Concentration: top tenant's share of the overdue amount.
    const top = ranked[0];
    let topShareId: string | undefined;
    let topShare = "0";
    if (top && isPos(overdue)) {
      topShare = pct(top.exposure, overdue);
      topShareId = b.computed(`${top.name} is ${topShare}% of the amount ${threshold === 0 ? "owed" : `${threshold}+ days overdue`}.`, {
        label: "Top tenant concentration",
        formula: "top tenant exposure ÷ total exposure × 100",
        definition: "Share of overdue receivables owed by the single largest debtor.",
        period: `aging at ${reportDate}`,
        inputs: [
          { label: top.name, value: usd(top.exposure), unit: "USD", evidenceIds: [top.evidence] },
          { label: "All tenants", value: usd(overdue), unit: "USD", evidenceIds: [] },
        ],
        result: topShare,
        unit: "pct",
        excluded: [],
      });
    }

    // Seriously overdue concentration (rules: concentration flag at 25%; 10% is worth watching).
    if (threshold >= 91 && isPos(overdue)) {
      for (const r of ranked) {
        const share = pct(r.exposure, overdue);
        const level = Number(share) >= 25 ? "material" : Number(share) >= 10 ? "watch" : null;
        if (!level) continue;
        const cid = tenantClaims.get(r.tenantId + r.property);
        b.issue("risk", level, `${r.name} (${r.property}) owes ${fmtUsd(r.exposure)} more than ${threshold - 1} days past due: ${share}% of all seriously overdue receivables.`, [r.evidence], cid ? [cid] : undefined);
      }
    }

    // Reconcile each aging row to the tenant ledger.
    const ledgerTable = ds.tables.get("tenant_ledger");
    const ledger = rowsOf(ds, "tenant_ledger").filter((r) => String(r.date) <= reportDate);
    ctx.emitStep(`Reconciling each tenant to the tenant ledger: ${ledger.length} entries`, "accounting");
    const ledgerBy = new Map<string, { total: Decimal; last: CsvRow }>();
    for (const r of ledger) {
      if (pick.state === "one" && r.property !== pick.code) continue;
      const k = `${r.tenant_id}|${r.property}`;
      const cur = ledgerBy.get(k);
      ledgerBy.set(k, { total: (cur?.total ?? ZERO).add(D(String(r.amount))), last: r });
    }
    let reconciled = 0;
    const mismatches: string[] = [];
    const reconRows: Record<string, string | null>[] = [];
    for (const r of rows) {
      const l = ledgerBy.get(`${r.tenantId}|${r.property}`);
      if (!l || !ledgerTable) {
        mismatches.push(r.tenantId);
        b.issue("missing", "watch", `${r.name}: no tenant ledger entries to reconcile the aging balance ${fmtUsd(r.total)}.`, [r.evidence]);
        continue;
      }
      const ev = b.rx.row(ledgerTable, l.last, ["tenant_id", "property", "lease_id", "date", "description", "amount", "balance"], `Tenant ledger: ${r.name} (last entry)`);
      if (l.total.equals(r.total)) reconciled++;
      else {
        mismatches.push(r.tenantId);
        b.issue("conflict", "material", `${r.name}: the aging shows ${fmtUsd(r.total)} but the tenant ledger sums to ${fmtUsd(l.total)} (difference ${fmtUsd(r.total.subtract(l.total))}).`, [r.evidence, ev]);
      }
      reconRows.push({ tenant: r.name, aging: usd(r.total), ledger: usd(l.total), status: l.total.equals(r.total) ? "agrees" : "differs" });
    }
    // Ledger balances that the aging omits.
    for (const [k, l] of ledgerBy) {
      if (l.total.isZero() || rows.some((r) => `${r.tenantId}|${r.property}` === k)) continue;
      if (!ledgerTable) break;
      const ev = b.rx.row(ledgerTable, l.last, ["tenant_id", "property", "date", "amount", "balance"]);
      mismatches.push(k);
      b.issue("conflict", "material", `${tenantName(ds, k.split("|")[0]!)} has a ledger balance of ${fmtUsd(l.total)} that the aging report does not show.`, [ev]);
    }
    const reconId = b.computed(`${reconciled} of ${rows.length} aging balances agree exactly with the tenant ledger.`, {
      label: "Aging balances reconciled to the ledger",
      formula: "count(tenants where aging total = sum(tenant ledger amounts to the report date))",
      definition: "Each aging row is compared with the sum of that tenant's ledger entries at the same property, dated on or before the report date.",
      period: `aging at ${reportDate}`,
      inputs: reconRows.map((r, i) => ({ label: `${r.tenant}: aging ${r.aging} vs ledger ${r.ledger}`, value: r.status === "agrees" ? "1" : "0", unit: "count" as const, evidenceIds: [rows[i]!.evidence] })),
      result: String(reconciled),
      unit: "count",
      excluded: [],
    });

    // Related-tenant families: a common parent in the watchlist or a guaranty. Shown as a note, never merged.
    ctx.emitStep("Checking the tenant watchlist and guaranties for related tenants", "tracker");
    const families = new Map<string, { tenants: Set<string>; evidence: string[] }>();
    const addFam = (parent: string, tenantId: string, ev: string) => {
      const key = parent.trim();
      if (!key || !tenantId) return;
      const f = families.get(key) ?? { tenants: new Set(), evidence: [] };
      f.tenants.add(tenantId);
      if (!f.evidence.includes(ev)) f.evidence.push(ev);
      families.set(key, f);
    };
    for (const board of ds.boards.values()) {
      for (const it of board.items) {
        const parent = it.values.Parent ?? it.byId.parent;
        const tid = it.values["Tenant ID"] ?? it.byId.tenant_id;
        if (parent && tid) addFam(parent, tid, b.rx.item(board, it, ["Tenant ID", "Parent", "Status", "Note"]));
      }
    }
    for (const doc of ds.documents) {
      if (!doc.executed) continue;
      const guarantor = doc.parties.find((p) => /\(guarantor/i.test(p));
      if (!guarantor) continue;
      const parent = guarantor.replace(/\s*\(.*$/, "");
      for (const rel of doc.related) if (/^T-/.test(rel)) addFam(parent, rel, b.rx.clause(doc));
    }
    const familyNotes: { parent: string; members: TenantAging[]; claimId: string }[] = [];
    for (const [parent, f] of families) {
      const members = rows.filter((r) => f.tenants.has(r.tenantId));
      if (members.length < 2 && !(members.length === 1 && f.tenants.size > 1)) continue;
      if (!members.some((m) => isPos(m.exposure) || isPos(sum(m.owed)))) continue;
      const fam = sum(members.map((m) => m.exposure));
      const claimId = b.computed(`${parent} family (not merged): ${members.length} related tenant record(s) on the aging owe ${fmtUsd(fam)} ${threshold === 0 ? "in total" : `${threshold}+ days past due`}; ${f.tenants.size} related tenant ids in all.`, {
        label: `${parent} related tenants`,
        formula: "sum of each related tenant's own exposure",
        definition: "Separate tenant records linked by a common parent named in the tracker watchlist or an executed guaranty. Shown as a group note; each tenant stays its own debtor.",
        period: `aging at ${reportDate}`,
        inputs: members.map((m) => ({ label: `${m.name} (${m.tenantId})`, value: usd(m.exposure), unit: "USD" as const, evidenceIds: [m.evidence] })),
        result: usd(fam),
        unit: "USD",
        excluded: [...f.tenants].filter((id) => !members.some((m) => m.tenantId === id)).map((id) => ({ label: `${tenantName(ds, id)} (${id})`, reason: "Related, but no balance on this aging report." })),
      }, "interpretation");
      familyNotes.push({ parent, members, claimId });
      b.issue("unverified", "watch", `${members.map((m) => m.name).join(", ")} share a parent (${parent}) per the tracker or a guaranty. Shown as a group, not merged: each is a separate tenant record.`, f.evidence, [claimId]);
    }

    // By property.
    const byProp = new Map<string, Decimal>();
    for (const r of ranked) byProp.set(r.property, (byProp.get(r.property) ?? ZERO).add(r.exposure));
    const propBars = [...byProp].sort((a, c) => c[1].compare(a[1])).map(([code, v]) => ({ label: `${propertyName(ds, code)} (${code})`, value: usd(v), claimId: b.computed(`${code} tenants owe ${fmtUsd(v)} ${threshold === 0 ? "in total" : `${threshold}+ days past due`}.`, {
      label: `${code} exposure`,
      formula: "sum of tenant exposures at the property",
      definition: `Tenants' positive buckets at or beyond ${threshold} days, grouped by property code.`,
      period: `aging at ${reportDate}`,
      inputs: ranked.filter((r) => r.property === code).map((r) => ({ label: r.name, value: usd(r.exposure), unit: "USD" as const, evidenceIds: [r.evidence] })),
      result: usd(v),
      unit: "USD",
      excluded: [],
    }) }));

    // Visuals.
    const label = threshold === 0 ? "Total owed" : `${threshold}+ days overdue`;
    const b91 = bucketTotals[3]!;
    b.visual({
      type: "kpis",
      id: b.vid(),
      title: `Receivables at ${dateLabel(reportDate)}`,
      tiles: [
        { label: "Total owed", value: usd(totalOwed), unit: "USD", claimId: totalOwedId },
        ...(threshold !== 91 ? [{ label, value: usd(overdue), unit: "USD" as const, tone: "watch" as Tone, claimId: overdueId }] : []),
        { label: "91+ days", value: usd(b91.total), unit: "USD", tone: "risk", claimId: b91.id },
        { label: "Credits (not netted)", value: usd(totalCredit), unit: "USD", tone: "neutral", claimId: creditId },
        { label: "Tenants overdue", value: String(ranked.length), unit: "count", claimId: overdueId },
        { label: "Reconciled to ledger", value: `${reconciled}`, unit: "count", tone: mismatches.length ? "watch" : "good", claimId: reconId },
      ],
    });
    b.visual({ type: "bars", id: b.vid(), title: `Tenants ranked by ${label.toLowerCase()}`, unit: "USD", bars: ranked.slice(0, 12).map((r, i) => ({ label: `${r.name} · ${r.property}`, value: usd(r.exposure), tone: i === 0 ? "risk" : "watch", claimId: tenantClaims.get(r.tenantId + r.property)! })) });
    const heat = [...rows].sort((a, c) => sum(c.owed).compare(sum(a.owed)) || a.tenantId.localeCompare(c.tenantId)).filter((r) => isPos(sum(r.owed)) || isNeg(r.credit)).slice(0, 14);
    b.visual({
      type: "heatmap",
      id: b.vid(),
      title: "Tenants × aging buckets (credits shown in their own column)",
      unit: "USD",
      rows: heat.map((r) => `${r.name} · ${r.property}`),
      columns: [...BUCKETS.map((bk) => bk.label), "Credit"],
      cells: heat.map((r) => [...r.owed.map((v) => (v.isZero() ? null : usd(v))), isNeg(r.credit) ? usd(r.credit) : null]),
      tones: heat.map((r) => [...r.owed.map((v, i) => (v.isZero() ? null : i === 3 ? "risk" : i >= 1 ? "watch" : "neutral")), isNeg(r.credit) ? "good" : null] as (Tone | null)[]),
    });
    if (top && topShareId) {
      b.visual({
        type: "share",
        id: b.vid(),
        title: `Concentration of ${label.toLowerCase()}`,
        unit: "USD",
        total: usd(overdue),
        slices: [
          { label: top.name, value: usd(top.exposure), tone: "risk", claimId: topShareId },
          ...ranked.slice(1, 5).map((r) => ({ label: r.name, value: usd(r.exposure), tone: "watch" as Tone, claimId: tenantClaims.get(r.tenantId + r.property)! })),
          ...(ranked.length > 5 ? [{ label: "All other tenants", value: usd(sum(ranked.slice(5).map((r) => r.exposure))), tone: "neutral" as Tone }] : []),
        ],
      });
    }
    b.visual({
      type: "table",
      id: b.vid(),
      title: "Receivables roster (aging vs tenant ledger)",
      columns: [
        { key: "tenant", label: "Tenant" },
        { key: "id", label: "Tenant id" },
        { key: "property", label: "Property" },
        ...BUCKETS.map((bk, i) => ({ key: `b${i}`, label: bk.label, unit: "USD" as const })),
        { key: "credit", label: "Credit", unit: "USD" },
        { key: "exposure", label: label, unit: "USD" },
        { key: "ledger", label: "Ledger balance", unit: "USD" },
        { key: "recon", label: "Ledger check" },
      ],
      rows: [...rows]
        .sort((a, c) => c.exposure.compare(a.exposure) || sum(c.owed).compare(sum(a.owed)))
        .map((r) => {
          const l = ledgerBy.get(`${r.tenantId}|${r.property}`);
          const o: Record<string, string | null> = { tenant: r.name, id: r.tenantId, property: r.property, credit: isNeg(r.credit) ? usd(r.credit) : null, exposure: usd(r.exposure), ledger: l ? usd(l.total) : null, recon: !l ? "no ledger" : l.total.equals(r.total) ? "agrees" : "differs" };
          r.owed.forEach((v, i) => (o[`b${i}`] = usd(v)));
          return o;
        }),
    });
    const r91 = rows.filter((r) => isPos(r.owed[3]!)).sort((a, c) => c.owed[3]!.compare(a.owed[3]!));
    b.visual({
      type: "explainer",
      id: b.vid(),
      title: "How the 91+ total is built",
      steps: [
        { label: `Aging report dated ${reportDate}`, op: "start", note: `${rows.length} tenant rows read` },
        ...r91.map((r) => ({ label: `${r.name} (${r.property})`, value: usd(r.owed[3]!), unit: "USD" as const, op: "add" as const, evidenceIds: [r.evidence] })),
        ...(creditRows.length ? [{ label: `Credits of ${fmtUsd(totalCredit)} left out (never netted)`, value: usd(totalCredit), unit: "USD" as const, op: "note" as const, claimId: creditId }] : []),
        { label: "91+ days owed", value: usd(b91.total), unit: "USD", op: "result", claimId: b91.id },
      ],
    });
    if (pick.state === "all" && propBars.length > 1) b.visual({ type: "bars", id: b.vid(), title: `${label} by property`, unit: "USD", bars: propBars });
    if (familyNotes.length) {
      const f = familyNotes[0]!;
      b.visual({
        type: "network",
        id: b.vid(),
        title: `Related tenants: ${f.parent} (not merged)`,
        nodes: [{ id: "parent", label: f.parent, kind: "entity", claimId: f.claimId }, ...f.members.map((m) => ({ id: m.tenantId, label: `${m.name}`, kind: "tenant" as const, value: usd(m.exposure), unit: "USD" as const, tone: (isPos(m.exposure) ? "risk" : "good") as Tone, evidenceIds: [m.evidence] }))],
        edges: f.members.map((m) => ({ from: "parent", to: m.tenantId, label: `parent of · ${m.property}` })),
        focusNodeId: "parent",
      });
    }

    // Words.
    const spokenParts: string[] = [];
    if (top && topShareId) {
      spokenParts.push(`Tenants owe ${fmtUsd(overdue)} ${threshold === 0 ? "in total" : `${threshold} or more days past due`}, and ${top.name} alone is ${fmtUsd(top.exposure)} of it, ${topShare}%.`);
    } else spokenParts.push(threshold === 0 ? "No tenant owes anything on the latest aging report." : `No tenant has a balance ${threshold} or more days past due on the latest aging report.`);
    if (familyNotes[0]) spokenParts.push(`Related tenants under ${familyNotes[0].parent} are noted as a group, not merged.`);
    if (creditRows.length === 1) spokenParts.push(`${creditRows[0]!.name} holds a credit of ${fmtUsd(creditRows[0]!.credit.abs())}, shown separately and not netted.`);
    else if (creditRows.length > 1) spokenParts.push(`Credits of ${fmtUsd(totalCredit.abs())} are shown separately, not netted.`);
    const where = pick.state === "one" ? ` at ${pick.label}` : "";
    return b.finish({
      question,
      entities: [...(pick.state === "one" ? [{ id: pick.code, label: pick.label, kind: "property" }] : []), ...ranked.slice(0, 5).map((r) => ({ id: r.tenantId, label: r.name, kind: "tenant" }))],
      period: `aging at ${reportDate}`,
      asOf: reportDate,
      headline: top ? `${fmtUsd(overdue)} is ${threshold === 0 ? "owed" : `${threshold}+ days overdue`}${where}; ${top.name} is ${topShare}% of it` : `Nothing ${threshold === 0 ? "owed" : `${threshold}+ days overdue`}${where} at ${reportDate}`,
      spoken: spokenParts.slice(0, 3).join(" "),
      followUps: [
        ...(top ? [`Show ${top.name}'s ledger and lease`] : []),
        ...(threshold !== 0 ? ["Show everything tenants owe, including current"] : []),
        "Which tenant balances have credits?",
        "How does this affect our loan covenants?",
      ],
      ...(mismatches.length ? { coverage: { state: "partial" as const, note: `${mismatches.length} balance(s) did not reconcile to the tenant ledger; see the issues.` } } : {}),
    });
  },
};

function noData(b: ResultBuilder, question: string) {
  const c = b.claim("fact", "No receivables aging report is in the accounting exports.", { value: "0", unit: "count" });
  b.visual({ type: "kpis", id: b.vid(), title: "Receivables aging", tiles: [{ label: "Aging reports found", value: "0", unit: "count", tone: "watch", claimId: c }] });
  b.visual({ type: "table", id: b.vid(), title: "Accounting exports read", columns: [{ key: "file", label: "File" }], rows: [...b.ds.tables.values()].map((t) => ({ file: t.file })) });
  b.visual({ type: "explainer", id: b.vid(), title: "Why there is no figure", steps: [{ label: "Looked for an AR aging export", op: "start" }, { label: "None found: missing, not zero", op: "result" }] });
  return b.finish({ question, entities: [], period: "n/a", headline: "No receivables aging report in the data", spoken: "I couldn't find a receivables aging report, so I can't say who's overdue. That's missing, not zero.", followUps: ["Show the tenant ledger instead"], coverage: { state: "unavailable", note: "No aging report." } });
}

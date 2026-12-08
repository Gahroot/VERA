/**
 * leasing_occupancy: occupancy trend from the monthly rent rolls, the change
 * explained by records (move-outs and new leases in the lease register),
 * claims that records don't support (tracker renewals with no signed paper,
 * notice deadlines that passed), and lease rollover windows.
 */
import type { Tone } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import type { CsvRow } from "../../engine/csv.js";
import { activeDataset, rowsOf } from "../../engine/dataset.js";
import { D, pct, sum, usd, ZERO } from "../../engine/money.js";
import { ResultBuilder } from "../../engine/result.js";
import type { VeraTool } from "../registry.js";
import { daysBetween, docsRelated, fmtInt, fmtUsd, monthEnd, monthLabel, num, pickProperty, propertyName, str, tenantName, unresolvedProperty } from "./common.js";
import { rentRoll, rentRollMonths } from "./rentData.js";

const WINDOWS = [30, 90, 180, 365];
const CONCENTRATION = 25;

interface Occ {
  month: string;
  leased: Decimal;
  rsf: Decimal;
  pct: string;
}

export const leasingOccupancy: VeraTool = {
  name: "leasing_occupancy",
  description:
    "Occupancy and lease rollover. Shows each property's occupancy trend from the monthly rent rolls (leased SF ÷ rentable SF), explains changes from records (move-outs and new leases in the lease register, with dates and SF), flags claims records don't support (tracker says renewing but no signed renewal or LOI in the document library; renewal-notice deadlines that passed), stale rent rolls, and lease expiries in cumulative 30/90/180/365-day windows with annual rent at risk and a 25% concentration flag. Use for 'Why is occupancy declining?', 'What leases are about to roll?'.",
  parameters: {
    type: "object",
    properties: {
      property: { type: "string", description: "Optional property name, city or code. Omit to scan the portfolio and focus on the biggest decline." },
      horizonDays: { type: "integer", minimum: 1, maximum: 1095, description: "Rollover horizon in days from the as-of date (default 365)." },
      question: { type: "string", description: "The executive's question, in their words." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const ds = activeDataset();
    const b = new ResultBuilder(ds, "leasing_occupancy", ctx.investigationId);
    const question = str(args.question) ?? "Why is occupancy declining, and what leases are about to roll?";
    const pick = pickProperty(ds, str(args.property));
    if (pick.state === "unresolved") return unresolvedProperty(b, question, pick);
    const horizon = Math.min(1095, Math.max(1, Math.round(num(args.horizonDays) ?? 365)));
    const asOf = ds.asOf;
    const propsTable = ds.tables.get("properties")!;
    const props = rowsOf(ds, "properties").filter((p) => pick.state === "all" || p.code === pick.code);
    const months = rentRollMonths(ds);
    ctx.emitStep(`Reading ${months.length} monthly rent rolls for ${props.length} ${props.length === 1 ? "property" : "properties"}`, "accounting");

    // Occupancy per property per month.
    const occ = new Map<string, Occ[]>();
    for (const p of props) {
      const code = String(p.code);
      const rsf = D(String(p.rsf));
      const series: Occ[] = [];
      for (const m of months) {
        const t = rentRoll(ds, m).table;
        const rows = (t?.rows ?? []).filter((r) => r.property === code);
        if (!rows.length) continue;
        const leased = sum(rows.filter((r) => /occupied|leased/i.test(String(r.status))).map((r) => String(r.area_sf)));
        const area = sum(rows.map((r) => String(r.area_sf)));
        if (!area.equals(rsf) && m === months.at(-1)) b.issue("conflict", "info", `${code}: the ${monthLabel(m)} rent roll covers ${fmtInt(usd(area).replace(/\.00$/, ""))} SF; the property register says ${fmtInt(String(p.rsf))} SF rentable.`, [b.rx.row(propsTable, p, ["code", "name", "rsf"])]);
        series.push({ month: m, leased, rsf, pct: pct(leased, rsf) });
      }
      occ.set(code, series);
    }
    const latestAll = months.at(-1) ?? "";
    for (const p of props) {
      const s = occ.get(String(p.code))!;
      const last = s.at(-1)?.month;
      if (!last) b.issue("missing", "material", `${p.code}: no rent roll at all.`, [b.rx.row(propsTable, p, ["code", "name"])]);
      else if (last < latestAll) {
        const t = rentRoll(ds, last).table!;
        const row = t.rows.find((r) => r.property === p.code)!;
        b.issue("stale", "watch", `${propertyName(ds, String(p.code))} (${p.code}): latest rent roll is ${monthLabel(last)}; the others are at ${monthLabel(latestAll)}. Its figures are as of ${monthLabel(last)}.`, [b.rx.row(t, row, ["property", "unit", "status", "area_sf"], `Rent roll (${last}), ${p.code}`)]);
      }
    }

    // Focus: the named property, or the biggest decline.
    const change = (code: string) => {
      const s = occ.get(code)!;
      return s.length >= 2 ? Number(s.at(-1)!.pct) - Number(s[0]!.pct) : 0;
    };
    const ranked = props.map((p) => String(p.code)).filter((c) => occ.get(c)!.length).sort((a, c) => change(a) - change(c) || a.localeCompare(c));
    const focus = pick.state === "one" ? pick.code : ranked[0];
    if (!focus || !occ.get(focus)?.length) {
      b.issue("missing", "material", "No rent roll covers the property.");
    }
    const fs = focus ? occ.get(focus)! : [];
    const start = fs[0];
    const end = fs.at(-1);
    const occClaim = new Map<string, string>();
    const occEvidence = (code: string, m: string) => {
      const t = rentRoll(ds, m).table!;
      return t.rows.filter((r) => r.property === code).map((r) => b.rx.row(t, r, ["property", "unit", "lease_id", "tenant_name", "status", "area_sf"], `Rent roll (${m}), ${code}`));
    };
    const occupancyClaim = (code: string, o: Occ) => {
      const key = `${code}|${o.month}`;
      if (!occClaim.has(key))
        occClaim.set(
          key,
          b.computed(`${propertyName(ds, code)} occupancy at ${monthLabel(o.month)}: ${o.pct}% (${fmtInt(o.leased.toFixed(0))} of ${fmtInt(o.rsf.toFixed(0))} SF leased).`, {
            label: `${code} occupancy ${o.month}`,
            formula: "leased SF ÷ rentable SF × 100",
            definition: "Leased (occupied) area on the month-end rent roll over the property's rentable area in the property register.",
            period: monthEnd(o.month),
            inputs: [
              { label: "Leased SF", value: o.leased.toFixed(0), unit: "sf", evidenceIds: occEvidence(code, o.month) },
              { label: "Rentable SF", value: o.rsf.toFixed(0), unit: "sf", evidenceIds: [b.rx.row(propsTable, rowsOf(ds, "properties").find((p) => p.code === code)!, ["code", "name", "rsf"])] },
            ],
            result: o.pct,
            unit: "pct",
            excluded: [],
          }),
        );
      return occClaim.get(key)!;
    };

    // Bridge: start -> move-outs -> new leases -> end, from the lease register.
    ctx.emitStep(`Reading the lease register for move-outs and new leases${focus ? ` at ${propertyName(ds, focus)}` : ""}`, "accounting");
    const leasesTable = ds.tables.get("leases");
    const leases = rowsOf(ds, "leases");
    const moveOuts: { row: CsvRow; ev: string; date: string; sf: Decimal; docs: string[] }[] = [];
    const newLeases: { row: CsvRow; ev: string; date: string; sf: Decimal }[] = [];
    if (focus && start && end && leasesTable) {
      const from = monthEnd(start.month);
      const to = monthEnd(end.month);
      for (const l of leases.filter((x) => x.property === focus)) {
        const mo = String(l.move_out ?? "");
        if (mo && mo > from && mo <= to) {
          const docs = docsRelated(ds, [String(l.lease_id)]).filter((d) => /surrender|termination|move/i.test(`${d.docType} ${d.title}`));
          const tdocs = ds.documents.filter((d) => !docs.includes(d) && /surrender|termination/i.test(d.docType) && d.parties.some((p) => p.toLowerCase().includes(tenantName(ds, String(l.tenant_id)).toLowerCase().replace(/,? (inc|llc|llp|pllc)\.?$/, ""))));
          moveOuts.push({ row: l, ev: b.rx.row(leasesTable, l), date: mo, sf: D(String(l.area_sf)), docs: [...docs, ...tdocs].map((d) => b.rx.clause(d)) });
        }
        const st = String(l.start ?? "");
        if (st > from && st <= to) newLeases.push({ row: l, ev: b.rx.row(leasesTable, l), date: st, sf: D(String(l.area_sf)) });
      }
    }
    moveOuts.sort((a, c) => a.date.localeCompare(c.date));
    const outSf = sum(moveOuts.map((m) => m.sf));
    const inSf = sum(newLeases.map((m) => m.sf));
    const startId = focus && start ? occupancyClaim(focus, start) : undefined;
    const endId = focus && end ? occupancyClaim(focus, end) : undefined;
    let outId: string | undefined;
    let deltaId: string | undefined;
    if (focus && start && end) {
      outId = b.computed(`${moveOuts.length} lease(s) moved out of ${propertyName(ds, focus)} between ${monthLabel(start.month)} and ${monthLabel(end.month)}: ${fmtInt(outSf.toFixed(0))} SF.`, {
        label: "Move-outs",
        formula: "sum(area_sf) of leases with a move-out date in the window",
        definition: "From the lease register's move_out dates, not from the tracker.",
        period: `${monthEnd(start.month)} to ${monthEnd(end.month)}`,
        inputs: moveOuts.map((m) => ({ label: `${tenantName(ds, String(m.row.tenant_id))} (${m.row.lease_id}) moved out ${m.date}`, value: m.sf.toFixed(0), unit: "sf" as const, evidenceIds: [m.ev, ...m.docs] })),
        result: outSf.toFixed(0),
        unit: "sf",
        excluded: [],
      });
      const delta = (D(end.pct).subtract(D(start.pct)));
      deltaId = b.computed(`${propertyName(ds, focus)} occupancy changed ${delta.toFixed(1)} points, from ${start.pct}% to ${end.pct}%.`, {
        label: "Occupancy change",
        formula: "end occupancy − start occupancy",
        definition: "Percentage points between the first and latest rent roll.",
        period: `${start.month} to ${end.month}`,
        inputs: [
          { label: monthLabel(start.month), value: start.pct, unit: "pct", evidenceIds: [] },
          { label: monthLabel(end.month), value: end.pct, unit: "pct", evidenceIds: [] },
        ],
        result: delta.toFixed(1),
        unit: "pct",
        excluded: [],
      });
      const explained = start.leased.subtract(outSf).add(inSf);
      const residual = end.leased.subtract(explained);
      if (!residual.isZero()) b.issue("unverified", "watch", `${fmtInt(residual.toFixed(0))} SF of the change at ${focus} isn't explained by move-outs or new leases in the lease register.`);
      for (const m of moveOuts) b.claim("fact", `${tenantName(ds, String(m.row.tenant_id))} (${m.row.lease_id}, ${fmtInt(m.sf.toFixed(0))} SF) moved out on ${m.date}.`, { value: m.sf.toFixed(0), unit: "sf", evidenceIds: [m.ev, ...m.docs] });
    }

    // Unsubstantiated claims: tracker renewals with no signed renewal/LOI; notice deadlines passed.
    ctx.emitStep("Checking the leasing pipeline against signed documents", "tracker");
    const unverified: { tenant: string; lease: string; stage: string; deadline?: string; claimId: string }[] = [];
    const pipeline = [...ds.boards.values()].filter((bd) => bd.items.some((it) => it.values["Deal Type"] !== undefined || it.byId.deal_type !== undefined));
    for (const board of pipeline) {
      for (const it of board.items) {
        const dealType = it.values["Deal Type"] ?? it.byId.deal_type ?? "";
        const stage = it.values.Stage ?? it.byId.stage ?? "";
        const prop = it.values.Property ?? it.byId.property_code ?? "";
        const tid = it.values["Tenant ID"] ?? it.byId.tenant_id ?? "";
        if (!/renew|extension/i.test(`${dealType} ${stage}`) || !tid) continue;
        if (pick.state === "one" && prop !== pick.code) continue;
        const lease = leases.find((l) => l.tenant_id === tid && l.property === prop && !l.move_out);
        const ids = [tid, ...(lease ? [String(lease.lease_id)] : [])];
        const itemEv = b.rx.item(board, it, ["Property", "Tenant ID", "Deal Type", "Stage", "Notes", "Target Start"]);
        const signed = docsRelated(ds, ids).filter((d) => d.executed && /amend|renew|loi|letter.of.intent|extension/i.test(`${d.docType} ${d.title}`) && (d.signedDate ?? "") >= String(lease?.start ?? ""));
        if (signed.length) continue;
        // The lease's own notice clause.
        let deadline: string | undefined;
        let clauseEv: string | undefined;
        for (const d of docsRelated(ds, ids).filter((x) => x.executed && x.docType === "lease")) {
          const s = d.sections.find((sec) => /notice/i.test(sec.text) && /(renew|option|extend)/i.test(`${sec.text}`) && /no later than\s*\**\s*\d{4}-\d{2}-\d{2}/i.test(sec.text));
          if (s) {
            deadline = /no later than\s*\**\s*(\d{4}-\d{2}-\d{2})/i.exec(s.text)![1];
            clauseEv = b.rx.clause(d, s.ref);
            break;
          }
        }
        const name = tenantName(ds, tid);
        const claimId = b.claim("interpretation", `The tracker says ${name} is “${stage}”, but the document library holds no signed renewal or LOI for ${lease?.lease_id ?? tid}.`, { evidenceIds: [itemEv, ...(clauseEv ? [clauseEv] : [])] });
        b.issue("unverified", "material", `${name}: tracker stage “${stage}” is not backed by any signed renewal or LOI in the document library.`, [itemEv], [claimId]);
        if (deadline && clauseEv && deadline <= asOf) b.issue("risk", "material", `${name}: the lease's renewal-notice deadline was ${deadline} (on or before the as-of date ${asOf}) and no signed exercise is on file; under the clause the option may have lapsed.`, [clauseEv, itemEv], [claimId]);
        unverified.push({ tenant: name, lease: String(lease?.lease_id ?? tid), stage, ...(deadline ? { deadline } : {}), claimId });
      }
    }

    // Rollover from the as-of date.
    ctx.emitStep(`Measuring lease rollover over the next ${horizon} days`, "accounting");
    const windows = [...WINDOWS.filter((w) => w <= horizon), ...(WINDOWS.includes(horizon) ? [] : [horizon])].sort((a, c) => a - c);
    interface Roll { row: CsvRow; ev: string; lease: string; property: string; tenant: string; end: string; days: number; sf: Decimal; annual: Decimal | null; rrEv?: string }
    const rolls: Roll[] = [];
    const inPlace = new Map<string, { annual: Decimal; ev: string[] }>();
    const asOfMonth = asOf.slice(0, 7);
    for (const p of props) {
      const code = String(p.code);
      const rrMonth = [...months].reverse().find((m) => m <= asOfMonth && rentRoll(ds, m).properties.has(code));
      if (!rrMonth) continue;
      const rr = rentRoll(ds, rrMonth);
      const ev: string[] = [];
      let annual = ZERO;
      for (const v of rr.byLease.values()) {
        if (v.property !== code || !v.rent) continue;
        annual = annual.add(v.rent.multiply("12"));
        ev.push(b.rx.row(rr.table!, v.row, ["property", "lease_id", "tenant_name", "monthly_base_rent", "lease_to"]));
      }
      inPlace.set(code, { annual, ev });
      for (const l of leases.filter((x) => x.property === code && !x.move_out && /active/i.test(String(x.status)))) {
        const endDate = String(l.end ?? "");
        if (!endDate) continue;
        const days = daysBetween(asOf, endDate);
        if (days < 0) {
          b.issue("unverified", "watch", `${l.lease_id} ended ${endDate} but the lease register still marks it active (possible holdover; derived).`, [b.rx.row(leasesTable!, l)]);
          continue;
        }
        if (days > horizon) continue;
        const r = rr.byLease.get(String(l.lease_id));
        const rrEv = r ? b.rx.row(rr.table!, r.row, ["property", "lease_id", "tenant_name", "monthly_base_rent", "lease_to"]) : undefined;
        if (r && String(r.row.lease_to) && String(r.row.lease_to) !== endDate) b.issue("conflict", "watch", `${l.lease_id}: lease register expiry ${endDate} vs rent roll ${r.row.lease_to}.`, [b.rx.row(leasesTable!, l), rrEv!]);
        if (!r?.rent) b.issue("missing", "watch", `${l.lease_id}: no rent on the ${monthLabel(rrMonth)} rent roll; annual rent unknown (not zero).`, [b.rx.row(leasesTable!, l)]);
        rolls.push({ row: l, ev: b.rx.row(leasesTable!, l), lease: String(l.lease_id), property: code, tenant: tenantName(ds, String(l.tenant_id)), end: endDate, days, sf: D(String(l.area_sf)), annual: r?.rent ? r.rent.multiply("12") : null, ...(rrEv ? { rrEv } : {}) });
      }
    }
    rolls.sort((a, c) => a.days - c.days || a.lease.localeCompare(c.lease));
    const windowClaims = windows.map((w) => {
      const inW = rolls.filter((r) => r.days <= w);
      const known = inW.filter((r) => r.annual);
      const total = sum(known.map((r) => r.annual!));
      const id = b.computed(`${inW.length} lease(s) expire within ${w} days of ${asOf}: ${fmtUsd(total)} of annual base rent${known.length < inW.length ? ` (${inW.length - known.length} without rent, left out)` : ""}, ${fmtInt(sum(inW.map((r) => r.sf)).toFixed(0))} SF.`, {
        label: `Rollover within ${w} days`,
        formula: "Σ 12 × monthly base rent of leases expiring in the window (cumulative)",
        definition: "Cumulative window from the as-of date; a lease expiring on the as-of day counts. Already-expired leases are reported separately. Recoveries excluded.",
        period: `${asOf} to +${w} days`,
        inputs: known.map((r) => ({ label: `${r.lease} · ${r.tenant} · ends ${r.end}`, value: usd(r.annual!), unit: "USD" as const, evidenceIds: [r.ev, ...(r.rrEv ? [r.rrEv] : [])] })),
        result: usd(total),
        unit: "USD",
        excluded: inW.filter((r) => !r.annual).map((r) => ({ label: r.lease, reason: "No rent on the rent roll: unknown, not zero." })),
      });
      return { w, count: inW.length, total, id };
    });
    b.claim("assumption", `Rollover horizon: ${horizon} days from ${asOf}.`, { value: String(horizon), unit: "days" });

    // Concentration within the horizon.
    const conc: { code: string; share: string; id: string; high: boolean }[] = [];
    for (const [code, ip] of inPlace) {
      const exp = rolls.filter((r) => r.property === code && r.annual);
      if (!exp.length || ip.annual.isZero()) continue;
      const e = sum(exp.map((r) => r.annual!));
      const share = pct(e, ip.annual);
      const high = Number(share) >= CONCENTRATION;
      const id = b.computed(`${propertyName(ds, code)}: ${share}% of in-place annual base rent expires within ${horizon} days${high ? ` (at or above the ${CONCENTRATION}% concentration threshold)` : ""}.`, {
        label: `${code} rollover concentration`,
        formula: "expiring annual rent ÷ in-place annual rent × 100",
        definition: `In-place = 12 × monthly base rent of every lease on the property's latest rent roll. Threshold ${CONCENTRATION}%.`,
        period: `${asOf} to +${horizon} days`,
        inputs: [
          { label: "Expiring annual rent", value: usd(e), unit: "USD", evidenceIds: exp.map((r) => r.ev) },
          { label: "In-place annual rent", value: usd(ip.annual), unit: "USD", evidenceIds: ip.ev },
        ],
        result: share,
        unit: "pct",
        excluded: [],
      });
      if (high) b.issue("risk", "material", `Rollover concentration at ${propertyName(ds, code)}: ${share}% of in-place rent expires within ${horizon} days.`, [], [id]);
      conc.push({ code, share, id, high });
    }
    conc.sort((a, c) => Number(c.share) - Number(a.share));

    // Visuals.
    const trendCodes = pick.state === "one" ? [pick.code] : ranked.slice(0, 4);
    const portfolioPoints = months
      .filter((m) => props.every((p) => occ.get(String(p.code))!.some((o) => o.month === m)))
      .map((m) => {
        const os = props.map((p) => occ.get(String(p.code))!.find((o) => o.month === m)!);
        return { period: m, value: pct(sum(os.map((o) => o.leased)), sum(os.map((o) => o.rsf))) };
      });
    b.visual({
      type: "trend",
      id: b.vid(),
      title: "Occupancy by month (rent rolls)",
      unit: "pct",
      series: [
        ...trendCodes.map((c) => ({ label: `${propertyName(ds, c)} (${c})`, points: occ.get(c)!.map((o) => ({ period: o.month, value: o.pct, ...(c === focus && (o === start || o === end) ? { claimId: occupancyClaim(c, o) } : {}) })) })),
        ...(pick.state === "all" && portfolioPoints.length ? [{ label: "Portfolio (months every property reports)", points: portfolioPoints }] : []),
      ],
      annotations: moveOuts.map((m) => ({ period: m.date.slice(0, 7), text: `${tenantName(ds, String(m.row.tenant_id))} moved out (${fmtInt(m.sf.toFixed(0))} SF)` })),
    });
    if (focus && start && end) {
      b.visual({
        type: "waterfall",
        id: b.vid(),
        title: `${propertyName(ds, focus)}: leased SF bridge, ${monthLabel(start.month)} → ${monthLabel(end.month)}`,
        unit: "sf",
        steps: [
          { label: `Leased ${monthLabel(start.month)} (${start.pct}%)`, value: start.leased.toFixed(0), kind: "start", ...(startId ? { claimId: startId } : {}) },
          ...moveOuts.map((m) => ({ label: `${tenantName(ds, String(m.row.tenant_id))} moved out ${m.date}`, value: m.sf.negate().toFixed(0), kind: "delta" as const, ...(outId ? { claimId: outId } : {}) })),
          ...newLeases.map((m) => ({ label: `${tenantName(ds, String(m.row.tenant_id))} new lease ${m.date}`, value: m.sf.toFixed(0), kind: "delta" as const })),
          ...(end.leased.subtract(start.leased.subtract(outSf).add(inSf)).isZero() ? [] : [{ label: "Not explained by the lease register", value: end.leased.subtract(start.leased.subtract(outSf).add(inSf)).toFixed(0), kind: "delta" as const }]),
          { label: `Leased ${monthLabel(end.month)} (${end.pct}%)`, value: end.leased.toFixed(0), kind: "total", ...(endId ? { claimId: endId } : {}) },
        ],
      });
    }
    b.visual({
      type: "timeline",
      id: b.vid(),
      title: `Lease events: move-outs, deadlines and expiries in the next ${horizon} days`,
      events: [
        ...moveOuts.map((m) => ({ date: m.date, label: `${tenantName(ds, String(m.row.tenant_id))} moved out · ${fmtInt(m.sf.toFixed(0))} SF`, tone: "risk" as Tone, evidenceIds: [m.ev, ...m.docs] })),
        ...unverified.filter((u) => u.deadline).map((u) => ({ date: u.deadline!, label: `${u.tenant}: renewal-notice deadline (no signed exercise on file)`, tone: "risk" as Tone })),
        ...rolls.slice(0, 20).map((r) => ({ date: r.end, label: `${r.tenant} (${r.property}) expires · ${fmtInt(r.sf.toFixed(0))} SF${r.annual ? ` · ${fmtUsd(r.annual)}/yr` : ""}`, tone: (r.days <= 90 ? "risk" : r.days <= 180 ? "watch" : "neutral") as Tone, evidenceIds: [r.ev] })),
      ].sort((a, c) => a.date.localeCompare(c.date)),
    });
    b.visual({
      type: "bars",
      id: b.vid(),
      title: "Annual base rent expiring (cumulative windows)",
      unit: "USD",
      bars: windowClaims.map((w) => ({ label: `≤ ${w.w} days (${w.count} leases)`, value: usd(w.total), tone: (w.w <= 90 ? "risk" : "watch") as Tone, claimId: w.id })),
    });
    b.visual({
      type: "table",
      id: b.vid(),
      title: `Leases expiring within ${horizon} days`,
      columns: [
        { key: "lease", label: "Lease" },
        { key: "tenant", label: "Tenant" },
        { key: "property", label: "Property" },
        { key: "end", label: "Expires", unit: "date" },
        { key: "days", label: "Days", unit: "days" },
        { key: "sf", label: "Area", unit: "sf" },
        { key: "annual", label: "Annual rent (12 × monthly)", unit: "USD" },
        { key: "status", label: "Renewal evidence" },
      ],
      rows: rolls.map((r) => {
        const u = unverified.find((x) => x.lease === r.lease);
        return { lease: r.lease, tenant: r.tenant, property: r.property, end: r.end, days: String(r.days), sf: r.sf.toFixed(0), annual: r.annual ? usd(r.annual) : null, status: u ? `tracker: “${u.stage}”; nothing signed${u.deadline ? `; notice deadline ${u.deadline} passed` : ""}` : "no renewal claimed" };
      }),
    });
    if (conc.length) b.visual({ type: "bars", id: b.vid(), title: `Rollover concentration (share of in-place rent expiring within ${horizon} days)`, unit: "pct", bars: conc.slice(0, 8).map((c) => ({ label: `${propertyName(ds, c.code)} (${c.code})`, value: c.share, tone: (c.high ? "risk" : "neutral") as Tone, claimId: c.id })) });
    if (focus && start && end && startId && endId) {
      b.visual({ type: "kpis", id: b.vid(), title: `${propertyName(ds, focus)} at a glance`, tiles: [
        { label: `Occupancy ${monthLabel(start.month)}`, value: start.pct, unit: "pct", claimId: startId },
        { label: `Occupancy ${monthLabel(end.month)}`, value: end.pct, unit: "pct", tone: Number(end.pct) < Number(start.pct) ? "risk" : "good", claimId: endId },
        ...(deltaId ? [{ label: "Change (points)", value: D(end.pct).subtract(D(start.pct)).toFixed(1), unit: "pct" as const, tone: "risk" as Tone, claimId: deltaId }] : []),
        { label: "Moved out", value: outSf.toFixed(0), unit: "sf", tone: "risk", ...(outId ? { claimId: outId } : {}) },
        { label: "Unverified renewals", value: String(unverified.length), unit: "count", tone: unverified.length ? "watch" : "good" },
      ] });
    }

    // Words.
    const w365 = windowClaims.find((w) => w.w === horizon) ?? windowClaims.at(-1);
    const parts: string[] = [];
    if (focus && start && end) {
      const fell = Number(end.pct) < Number(start.pct);
      parts.push(`${propertyName(ds, focus)} went from ${start.pct}% to ${end.pct}% occupied${moveOuts.length ? `, because ${moveOuts.map((m) => tenantName(ds, String(m.row.tenant_id))).join(" and ")} moved out, ${fmtInt(outSf.toFixed(0))} square feet in all` : fell ? ", and the lease register doesn't explain why" : ""}.`);
    }
    if (unverified[0]) parts.push(`The tracker shows ${unverified[0].tenant} as renewing, but there's no signed renewal or LOI${unverified[0].deadline && unverified[0].deadline <= asOf ? ", and no signed notice was on file by its renewal-notice deadline" : ""}.`);
    if (w365) parts.push(`${fmtUsd(w365.total)} of annual rent expires in the next ${w365.w} days.`);
    return b.finish({
      question,
      entities: [...(focus ? [{ id: focus, label: propertyName(ds, focus), kind: "property" }] : []), ...unverified.map((u) => ({ id: u.lease, label: u.tenant, kind: "lease" }))],
      period: start && end ? `${start.month} to ${end.month}; rollover ${asOf} +${horizon} days` : `rollover ${asOf} +${horizon} days`,
      headline: focus && start && end ? `${propertyName(ds, focus)} occupancy ${start.pct}% → ${end.pct}%${moveOuts.length ? `: ${moveOuts.length} move-out(s), ${fmtInt(outSf.toFixed(0))} SF` : ""}${unverified.length ? `; ${unverified.length} renewal claim(s) unverified` : ""}` : "Occupancy and rollover",
      spoken: parts.slice(0, 3).join(" "),
      followUps: [...(unverified[0] ? [`What's the rent at risk if ${unverified[0].tenant} leaves?`] : []), "Show the leasing pipeline for the vacant space", "Which properties have the most rollover next year?"],
    });
  },
};

/** cost_anomalies on v2: operating expense lines year-to-date vs the same months last year, from the GL. */
import type { InvestigationResult, Tone } from "@vera/investigation";
import { D, sum, usd, ZERO } from "../../engine/money.js";
import { speakUsd } from "../debt/shared.js";
import type { ToolContext } from "../registry.js";
import { inSql, pickProperty, properties, propertyNotPinned, s, sqlStr, strArg, V2Builder } from "./common.js";

/** A line is flagged when it is up at least this much year on year, in percent and in dollars. */
const MIN_PCT = 25;
const MIN_USD = 25_000;

export async function runCostAnomaliesV2(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult> {
  const b = new V2Builder("cost_anomalies", ctx);
  const question = strArg(args.question) || "Which costs are running unusually high this year?";
  const pick = pickProperty(b, strArg(args.property));
  if (pick.state === "many" || pick.state === "not_found") return propertyNotPinned(b, question, pick);
  const scope = pick.state === "one" ? ` AND g.property_code = ${sqlStr(pick.p.code)}` : "";
  ctx.emitStep("Finding the latest closed month", "accounting");
  const closed = b.sql("SELECT max(period) AS p FROM close_status WHERE status_at_as_of = 'closed'").rows[0]?.p;
  const last = s(closed) || s(b.sql("SELECT max(period) AS p FROM gl").rows[0]?.p);
  const y = Number(args.year) || Number(last.slice(0, 4));
  const endMonth = y === Number(last.slice(0, 4)) ? Number(last.slice(5, 7)) : 12;
  const months = (yy: number) => Array.from({ length: endMonth }, (_, i) => `${yy}-${String(i + 1).padStart(2, "0")}`);
  const accts = b.sql("SELECT CAST(account AS TEXT) AS a, account_name AS name FROM chart_of_accounts WHERE category = 'Operating Expense' AND in_noi = 'Y'").rows;
  const names = new Map(accts.map((a) => [s(a.a), s(a.name)]));
  const pNames = new Map(properties(b).map((p) => [p.code, p.name]));
  ctx.emitStep(`Comparing ${y} year-to-date operating expenses with ${y - 1}`, "accounting");
  const agg = (yy: number) => b.sql(`SELECT min(g._lid) AS _lid, g.property_code AS p, CAST(g.account AS TEXT) AS a, sum(COALESCE(g.debit,0)) - sum(COALESCE(g.credit,0)) AS amt, count(*) AS n FROM gl g WHERE g.period IN ${inSql(months(yy))} AND CAST(g.account AS TEXT) IN ${inSql([...names.keys()])}${scope} GROUP BY g.property_code, g.account`, 50_000);
  const cur = agg(y);
  const prev = agg(y - 1);
  const prevBy = new Map(prev.rows.map((r, i) => [`${s(r.p)}|${s(r.a)}`, { amt: D(Number(r.amt).toFixed(2)), ev: prev.ev[i] ?? [] }]));
  const lines = cur.rows.map((r, i) => {
    const p = prevBy.get(`${s(r.p)}|${s(r.a)}`);
    const now = D(Number(r.amt).toFixed(2));
    const before = p?.amt ?? ZERO;
    const delta = now.subtract(before);
    const pct = before.compare(ZERO) > 0 ? delta.multiply("100").divide(before, { scale: 12 }).toFixed(1, "half-up") : null;
    return { property: s(r.p), account: s(r.a), name: names.get(s(r.a)) ?? s(r.a), now, before, delta, pct, ev: [...(cur.ev[i] ?? []), ...(p?.ev ?? [])] };
  });
  const flagged = lines.filter((l) => l.pct !== null && Number(l.pct) >= MIN_PCT && l.delta.compare(D(String(MIN_USD))) >= 0).sort((a, c) => c.delta.compare(a.delta));
  const totalNow = sum(lines.map((l) => l.now));
  const totalBefore = sum(lines.map((l) => l.before));
  const excess = sum(flagged.map((l) => l.delta));
  const label = `${y} Jan–${months(y).at(-1)!.slice(5)} vs ${y - 1}`;
  const totId = b.computed(`Operating expenses ${label}: ${usd(totalNow)} vs ${usd(totalBefore)}`, { label: "Operating expenses YTD", formula: "Σ (debit − credit) on in-NOI operating expense accounts", definition: "GL lines, same months both years.", period: label, inputs: [{ label: `${y} YTD`, value: usd(totalNow), unit: "USD", evidenceIds: [] }, { label: `${y - 1} same months`, value: usd(totalBefore), unit: "USD", evidenceIds: [] }], result: usd(totalNow), unit: "USD", excluded: [] });
  const claimOf = new Map<string, string>();
  for (const l of flagged.slice(0, 15)) claimOf.set(l.property + l.account, b.computed(`${l.property} ${l.name}: ${usd(l.now)} vs ${usd(l.before)} (+${l.pct}%)`, { label: `${l.property} ${l.name}`, formula: `${y} YTD − ${y - 1} same months`, definition: "GL debits less credits.", period: label, inputs: [{ label: `${y}`, value: usd(l.now), unit: "USD", evidenceIds: l.ev.slice(0, 1) }, { label: `${y - 1}`, value: usd(l.before), unit: "USD", evidenceIds: l.ev.slice(1) }], result: usd(l.delta), unit: "USD", excluded: [] }));
  for (const l of flagged.slice(0, 5)) b.issue("anomaly", "watch", `${pNames.get(l.property) ?? l.property}: ${l.name} is up ${l.pct}% (${usd(l.delta)}) on last year; the cause is not established from the GL alone.`, l.ev, [claimOf.get(l.property + l.account)!]);
  const excessId = b.claim("computed", `${flagged.length} expense lines up ≥${MIN_PCT}% and ≥$${MIN_USD.toLocaleString("en-US")} year on year, ${usd(excess)} in all`, { value: usd(excess), unit: "USD" });
  b.visual({ type: "kpis", id: b.vid(), title: `Operating expenses ${label}`, tiles: [{ label: `${y} YTD`, value: usd(totalNow), unit: "USD", claimId: totId }, { label: `${y - 1} same months`, value: usd(totalBefore), unit: "USD" }, { label: "Lines flagged", value: String(flagged.length), unit: "count", tone: flagged.length ? "watch" : "good", claimId: excessId }, { label: "Increase on flagged lines", value: usd(excess), unit: "USD", tone: flagged.length ? "risk" : "good", claimId: excessId }] });
  b.visual({ type: "bars", id: b.vid(), title: "Largest year-on-year increases", unit: "USD", bars: flagged.slice(0, 12).map((l, i) => ({ label: `${l.name} · ${l.property}`, value: usd(l.delta), tone: (i === 0 ? "risk" : "watch") as Tone, ...(claimOf.get(l.property + l.account) ? { claimId: claimOf.get(l.property + l.account)! } : {}) })) });
  b.visual({ type: "table", id: b.vid(), title: "Flagged expense lines", columns: [{ key: "property", label: "Property" }, { key: "account", label: "Account" }, { key: "now", label: `${y} YTD`, unit: "USD" }, { key: "before", label: `${y - 1}`, unit: "USD" }, { key: "delta", label: "Change", unit: "USD" }, { key: "pct", label: "Change %", unit: "pct" }], rows: flagged.slice(0, 40).map((l) => ({ property: pNames.get(l.property) ?? l.property, account: `${l.account} ${l.name}`, now: usd(l.now), before: usd(l.before), delta: usd(l.delta), pct: l.pct })) });
  const top = flagged[0];
  return b.finish({
    question,
    entities: [...(pick.state === "one" ? [{ id: pick.p.code, label: pick.p.name, kind: "property" }] : []), ...flagged.slice(0, 3).map((l) => ({ id: l.property, label: pNames.get(l.property) ?? l.property, kind: "property" }))],
    period: label,
    headline: top ? `${flagged.length} expense lines up sharply (${usd(excess)}); largest ${top.name} at ${top.property} +${top.pct}%` : `No expense line up ≥${MIN_PCT}% year on year`,
    spoken: top ? `${flagged.length} expense lines are running well above last year, ${speakUsd(usd(excess))} in all. The biggest is ${top.name} at ${pNames.get(top.property) ?? top.property}, up ${Math.round(Number(top.pct))}%.` : `Nothing stands out: no expense line is up ${MIN_PCT}% or more on last year.`,
    followUps: top ? [`Show the ${top.name} entries at ${pNames.get(top.property) ?? top.property}`] : [],
  });
}

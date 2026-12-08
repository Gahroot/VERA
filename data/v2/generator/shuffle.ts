/**
 * negative-shuffle: (1) amounts shifted per property (applied in the model, before seeds/schedules),
 * (2) ids and names renamed consistently in every exported file (text rewrite with a token map).
 */
import { type Rng, rngFor } from "./lib.ts";
import type { Model } from "./model/types.ts";
import { TYPE_NOUN } from "./model/names.ts";

/** Scale money by a per-property factor in [0.93, 1.07]. */
export function shiftAmounts(m: Model): void {
  const r = rngFor(m.seed, "shuffle:amounts");
  const f = new Map(m.properties.map((p) => [p.code, Math.round(r.range(0.93, 1.07) * 10000) / 10000] as const));
  const k = (code: string): number => f.get(code) ?? 1;
  const sc = (x: number, code: string): number => Math.round(x * k(code));
  for (const p of m.properties) {
    const a = p.acquisition;
    for (const key of ["price_c", "closing_costs_c", "land_c", "building_c", "site_improvements_c", "intangibles_c"] as const) a[key] = sc(a[key], p.code);
    for (const key of ["price_c", "closing_costs_c", "noi_y1_c", "noi_y2_c", "noi_y3_c", "noi_y4_c", "noi_y5_c", "capex_budget_c"] as const) a.ic[key] = sc(a.ic[key], p.code);
    if (p.disposition) { p.disposition.price_c = sc(p.disposition.price_c, p.code); p.disposition.costs_c = sc(p.disposition.costs_c, p.code); }
    for (const acct of Object.keys(p.opex.psf)) p.opex.psf[acct] = p.opex.psf[acct]! * k(p.code);
  }
  for (const l of m.leases) {
    for (const s of l.rent_steps) { s.monthly_c = sc(s.monthly_c, l.property); s.annual_psf = Math.round(((s.monthly_c * 12) / 100 / l.rsf) * 100) / 100; }
    for (const e of l.recovery.estimates) e.monthly_c = sc(e.monthly_c, l.property);
    l.security_deposit_c = sc(l.security_deposit_c, l.property); l.ti_allowance_c = sc(l.ti_allowance_c, l.property); l.leasing_commission_c = sc(l.leasing_commission_c, l.property); l.parking_monthly_c = sc(l.parking_monthly_c, l.property);
  }
  for (const a of m.appraisals) a.value_c = Math.round(a.value_c * k(a.property) / 100000) * 100000;
  for (const l of m.loans) {
    const c0 = l.collateral[0]?.property ?? "";
    l.original_c = sc(l.original_c, c0); l.commitment_c = sc(l.commitment_c, c0);
    for (const c of l.collateral) c.allocated_c = sc(c.allocated_c, c0);
    if (l.payoff) l.payoff.amount_c = sc(l.payoff.amount_c, c0);
    if (l.rate_cap) l.rate_cap.notional_c = sc(l.rate_cap.notional_c, c0);
  }
  for (const pr of m.projects) {
    for (const x of pr.lines) { x.original_c = sc(x.original_c, pr.property); x.revised_c = sc(x.revised_c, pr.property); }
    pr.approved_budget_c = pr.lines.reduce((s, x) => s + x.original_c, 0);
    for (const x of pr.commitments) x.amount_c = sc(x.amount_c, pr.property);
    for (const x of pr.invoices) { x.amount_c = sc(x.amount_c, pr.property); x.retainage_c = sc(x.retainage_c, pr.property); }
  }
  for (const d of m.draws) { const l = m.loans.find((x) => x.id === d.loan_id)!; const c0 = l.collateral[0]?.property ?? ""; for (const key of ["requested_c", "approved_c", "funded_c", "eligible_costs_to_date_c"] as const) d[key] = sc(d[key], c0); }
}

const SYL = ["bra", "cel", "dor", "fen", "gal", "hol", "ister", "jor", "kel", "lun", "mor", "nev", "ost", "pra", "quil", "ros", "sel", "tav", "ul", "ver", "wyn", "yar", "zel", "an", "bel", "cor", "dra", "el", "fal", "gor"];
function word(r: Rng, used: Set<string>): string {
  for (;;) {
    let w = "";
    const n = r.int(2, 3);
    for (let i = 0; i < n; i++) w += r.pick(SYL);
    w = w[0]!.toUpperCase() + w.slice(1);
    if (w.length >= 5 && !used.has(w)) { used.add(w); return w; }
  }
}
const STOP = new Set(["The", "Old", "Twin", "Union", "Valley", "South", "North", "West", "East", "Silver", "Delta", "Mesa", "Canyon", "Signal", "Crossing", "Exchange", "Commons", "Plaza", "Tower", "Center", "Park", "Place", "Square", "Village", "Quarter", "District", "Yards", "Labs", "Fund", "Bank", "Trust", "Partners", "Group", "Holdings", "Logistics", "Distribution", "Industrial", "Office", "Offices", "Shops", "Retail", "Gateway"]);
for (const ns of Object.values(TYPE_NOUN)) for (const n of ns) for (const w of n.split(" ")) STOP.add(w);

/** Token map: property codes, tenant/loan ids, and distinctive name words. */
export function buildIdMap(m: Model): Map<string, string> {
  const r = rngFor(m.seed, "shuffle:ids");
  const map = new Map<string, string>();
  const used = new Set<string>(m.properties.map((p) => p.code));
  const L = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  for (const p of m.properties) {
    let c = "";
    do c = `${p.market}-${L[r.int(0, 23)]}${L[r.int(0, 23)]}${L[r.int(0, 23)]}`; while (used.has(c));
    used.add(c);
    map.set(p.code, c);
  }
  const tids = m.tenants.map((t) => t.id);
  const nums = r.shuffle(tids.map((_, i) => 70000 + i * 3 + r.int(0, 2)));
  tids.forEach((t, i) => map.set(t, `T-${nums[i]}`));
  const lids = m.loans.map((l) => l.id);
  const ln = r.shuffle(lids.map((_, i) => 300 + i * 2 + r.int(0, 1)));
  lids.forEach((l, i) => map.set(l, l.startsWith("LN-H") ? `LN-R${ln[i]}` : `LN-${ln[i]}`));
  const words = new Set<string>();
  for (const p of m.properties) for (const w of p.name.split(/[\s&,.]+/)) if (/^[A-Z][a-z]{2,}$/.test(w) && !STOP.has(w)) words.add(w);
  for (const t of m.tenants) { const w = t.legal_name.split(/[\s&,.]+/)[0]!; if (/^[A-Z][A-Za-z]{2,}$/.test(w) && !STOP.has(w)) words.add(w); }
  const wu = new Set<string>();
  for (const w of [...words].sort()) map.set(w, word(r, wu));
  return map;
}

const TOKEN = /\b(?:T-\d{4}|LN-H?\d{2}|[A-Z][A-Za-z]{2,})\b/g;
const codeRe = new WeakMap<Map<string, string>, RegExp>();
/** Two passes: property codes first (they can sit inside other hyphenated ids), then ids and name words. */
export function rewrite(text: string, map: Map<string, string>): string {
  let re = codeRe.get(map);
  if (!re) { re = new RegExp(`(?<![A-Za-z0-9])(?:${[...map.keys()].filter((k) => /^[A-Z]{3}-[A-Z0-9]{3}$/.test(k)).join("|")})(?![A-Za-z0-9])`, "g"); codeRe.set(map, re); }
  return text.replace(re, (t) => map.get(t) ?? t).replace(TOKEN, (t) => map.get(t) ?? t);
}

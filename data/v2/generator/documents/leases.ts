/** Leases (active + future), lease amendments, lease guaranties and a sample of estoppels. */
import { addDays, addMonths } from "../lib.ts";
import type { Lease, Model, Property, Tenant } from "../model.ts";
import { BANNER, DocWriter, pct, safe, uploadAfter, usd } from "./util.ts";

export function leaseFolder(p: Property): string { return `Properties/${p.code}/Leases`; }

export function writeLeases(w: DocWriter): void {
  const m = w.m;
  const props = new Map(m.properties.map((p) => [p.code, p]));
  const tenants = new Map(m.tenants.map((t) => [t.id, t]));
  const ents = new Map(m.entities.map((e) => [e.id, e]));
  const cfo = m.people.find((p) => p.role === "CFO")!;
  // family evidence: which tenants recite their parent in the lease / estoppel
  const recital = new Map<string, string>(); const estoppelParent = new Map<string, string>();
  for (const f of m.families) for (const c of f.confirmed) {
    if (c.evidence.includes("lease recital")) recital.set(c.tenant_id, f.parent_name);
    if (c.evidence.includes("estoppel")) estoppelParent.set(c.tenant_id, f.parent_name);
  }
  const docs = m.leases.filter((l) => l.status === "active" || l.status === "future");
  // seeded late uploads: a handful of non-story active leases filed long after signing
  const rng = m.rng("docs:late-lease-uploads");
  const late = new Set(rng.shuffle(docs.filter((l) => !l.story && l.status === "active" && l.executed_date < "2025-06-01").map((l) => l.id)).slice(0, 10));
  for (const l of docs) {
    const p = props.get(l.property)!; const t = tenants.get(l.tenant_id)!;
    let up = uploadAfter(m, l.id, l.executed_date, 0, 12);
    if (late.has(l.id)) {
      up = addDays(l.executed_date, m.rng(`docs:late:${l.id}`).int(150, 520));
      if (up > m.today) up = m.today;
      w.fact(`DOC-LSE-${l.id}`, "lease uploaded late", `${l.id} executed ${l.executed_date}, uploaded ${up}`);
    }
    const id = `DOC-LSE-${l.id}`;
    w.write(`${leaseFolder(p)}/${l.id} ${safe(t.legal_name)} - Lease.md`, {
      id, title: `${l.renewal_of ? "Lease Renewal" : "Lease"} - ${l.id} ${t.legal_name} (${p.code})`, doc_type: "lease",
      executed: true, signed_date: l.executed_date, effective_date: l.start, uploaded_at: up, supersedes: l.renewal_of ? `DOC-LSE-${l.renewal_of}` : null,
      parties: [`${ents.get(p.owner_entity_id)?.name ?? p.owner_entity_id} (Landlord)`, `${t.legal_name} (Tenant)`],
      related: [p.code, t.id, l.id, ...(l.renewal_of ? [l.renewal_of] : [])], property_codes: [p.code], tenant_id: t.id,
    }, leaseBody(m, l, p, t, ents.get(p.owner_entity_id)?.name ?? p.owner_entity_id, recital.get(t.id) ?? null, cfo.name));
    for (const a of l.amendments) {
      const aid = `DOC-LSA-${a.id}`;
      const up2 = a.recorded_date;
      if (a.recorded_date > addDays(a.signed_date, 30)) w.fact(aid, "lease amendment recorded late", `${a.id} signed ${a.signed_date}, recorded/uploaded ${a.recorded_date}`);
      if (!a.executed) w.fact(aid, "lease amendment unsigned", `${a.id} not executed`);
      w.write(`${leaseFolder(p)}/${l.id} ${safe(t.legal_name)} - Amendment No. ${a.seq}.md`, {
        id: aid, title: `${a.title} - ${l.id} ${t.legal_name}`, doc_type: "lease_amendment", executed: a.executed, signed_date: a.executed ? a.signed_date : null,
        effective_date: a.effective_date, uploaded_at: up2, supersedes: null,
        parties: [`${ents.get(p.owner_entity_id)?.name} (Landlord)`, `${t.legal_name} (Tenant)`], related: [p.code, t.id, l.id, a.id], property_codes: [p.code], tenant_id: t.id,
      }, [
        `# ${a.title.toUpperCase()}`, "", BANNER, "",
        `Lease **${l.id}** | Premises: ${l.suite_label}, ${p.name} | Amendment dated as of **${a.signed_date}** | Effective **${a.effective_date}**`, "",
        "## Agreement", "",
        `§1 Recitals. Landlord and ${t.legal_name} ("Tenant") are parties to the lease identified above (the "Lease"), executed ${l.executed_date}. Capitalized terms have the meanings given in the Lease.`, "",
        ...a.changes.map((c, i) => `§${i + 2} Modification of ${c.field.replace(/_/g, " ")}. Effective ${a.effective_date}, ${c.field.replace(/_/g, " ")} is changed from **${c.old}** to **${c.new}**.`), "",
        `§${a.changes.length + 2} Ratification. Except as modified by this Amendment, the Lease remains unmodified and in full force and effect.`, "",
        "## Signatures", "", a.executed ? `Landlord: /s/ ${cfo.name}, authorized signatory, ${a.signed_date}  \nTenant: /s/ authorized officer, ${a.signed_date}` : "Unsigned.",
      ].join("\n"));
    }
    if (l.guarantor_entity_id) {
      const g = ents.get(l.guarantor_entity_id)!;
      const gid = `DOC-LGU-${l.id}`;
      w.write(`Tenants/${safe(t.dba || t.legal_name)}/${safe(g.name)} - Guaranty of Lease (${l.id}).md`, {
        id: gid, title: `Guaranty of Lease - ${g.name} for ${l.id}`, doc_type: "guaranty", executed: true, signed_date: l.executed_date, effective_date: l.executed_date,
        uploaded_at: uploadAfter(m, gid, l.executed_date), parties: [`${g.name} (Guarantor)`, `${t.legal_name} (Tenant)`, `${ents.get(p.owner_entity_id)?.name} (Landlord)`],
        related: [p.code, t.id, l.id, g.id], property_codes: [p.code], tenant_id: t.id,
      }, [
        "# GUARANTY OF LEASE", "", BANNER, "",
        `§1 Guaranty. ${g.name}, ${g.state === "DE" ? "a Delaware" : `a ${g.state}`} entity ("Guarantor"), the parent of ${t.legal_name} ("Tenant"), guarantees the payment of rent and performance of Tenant's obligations under Lease ${l.id} at ${p.name}.`, "",
        `§2 Guaranty Cap. Guarantor's aggregate liability shall not exceed ${l.guaranty_cap_c ? usd(l.guaranty_cap_c) : "the obligations under the Lease"}.`, "",
        `§3 Scope. This Guaranty applies solely to Lease ${l.id} and does not extend to any other lease of Tenant or any affiliate.`, "",
        `§4 Term. This Guaranty continues until the expiration of the Lease on ${l.end}.`, "",
        "## Signatures", "", `Guarantor: /s/ authorized officer, ${l.executed_date}`,
      ].join("\n"));
    }
  }
  // estoppels: family members with estoppel evidence + every story lease + a 4% sample of active leases (lender requests)
  const er = m.rng("docs:estoppel-sample");
  const active = m.leases.filter((l) => l.status === "active");
  const sample = active.filter((l) => l.story || estoppelParent.has(l.tenant_id) || er.chance(0.04));
  for (const l of sample) {
    const p = props.get(l.property)!; const t = tenants.get(l.tenant_id)!;
    const date = addDays("2026-06-01", m.rng(`docs:estoppel:${l.id}`).int(0, 150));
    const eid = `DOC-EST-${l.id}`;
    const rent = [...l.rent_steps].reverse().find((s) => s.from <= date) ?? l.rent_steps[0]!;
    const parent = estoppelParent.get(t.id);
    const conc = l.concessions.filter((c) => c.to >= date);
    w.write(`${leaseFolder(p)}/Estoppels/${l.id} ${safe(t.legal_name)} - Tenant Estoppel ${date}.md`, {
      id: eid, title: `Tenant Estoppel Certificate - ${l.id} ${t.legal_name} (${date})`, doc_type: "estoppel", executed: true, signed_date: date, effective_date: date,
      uploaded_at: uploadAfter(m, eid, date, 1, 7), parties: [`${t.legal_name} (Tenant)`], related: [p.code, t.id, l.id], property_codes: [p.code], tenant_id: t.id,
    }, [
      "# TENANT ESTOPPEL CERTIFICATE", "", BANNER, "",
      `The undersigned, ${t.legal_name} ("Tenant")${parent ? `, a wholly owned subsidiary of ${parent}, a Delaware limited liability company,` : ""} certifies as of ${date} with respect to Lease ${l.id} at ${p.name}:`, "",
      `§1 Lease. The Lease dated ${l.executed_date}${l.amendments.length ? ` as amended by ${l.amendments.map((a) => a.title).join("; ")}` : ""} is in full force and effect and is the entire agreement.`, "",
      `§2 Premises and Term. ${l.suite_label} (${l.rsf.toLocaleString("en-US")} RSF); term ${l.start} to ${l.end}.`, "",
      `§3 Rent. Current monthly base rent is ${usd(rent.monthly_c)}. Rent is paid through ${date.slice(0, 7)}${l.payment.kind === "prompt" ? "" : ", subject to amounts shown in Landlord's records"}.`, "",
      `§4 Concessions. ${conc.length ? conc.map((c) => `${c.kind} of ${pct(c.pct, 0)} from ${c.from} to ${c.to}${c.repayable ? " (repayable)" : ""}`).join("; ") : "No free rent, abatement or other concession remains outstanding."}`, "",
      `§5 Security Deposit. ${usd(l.security_deposit_c)}.`, "",
      `§6 Defaults. To Tenant's knowledge, no default by Landlord exists.`, "",
      "## Signature", "", `Tenant: /s/ authorized officer, ${date}`,
    ].join("\n"));
  }
}

function leaseBody(m: Model, l: Lease, p: Property, t: Tenant, landlord: string, parent: string | null, cfo: string): string {
  const r = l.recovery;
  const out: string[] = [
    `# ${l.type.toUpperCase()} LEASE${l.renewal_of ? " (RENEWAL)" : ""}`, "", BANNER, "",
    `**Lease ${l.id}** | ${p.name}, ${p.city}, ${p.state} | Dated as of **${l.executed_date}**`, "",
    `THIS LEASE is made between ${landlord} ("Landlord") and ${t.legal_name}${t.dba && t.dba !== t.legal_name ? ` d/b/a ${t.dba}` : ""}, ${t.state_of_inc === "DE" ? "a Delaware" : `a ${t.state_of_inc}`} entity ("Tenant")${parent ? `, a wholly owned subsidiary of ${parent}, a Delaware limited liability company` : ""}.${l.renewal_of ? ` This Lease renews and replaces Lease ${l.renewal_of} for the same premises.` : ""}`, "",
    "## Article 1. Basic Terms", "",
    `§1.1 Premises. ${l.suite_label} (suites ${l.suite_ids.join(", ")}), containing **${l.rsf.toLocaleString("en-US")}** rentable square feet.`, "",
    `§1.2 Term. Commencement Date **${l.start}**; Expiration Date **${l.end}**.`, "",
    `§1.3 Lease Type. ${l.type}.`, "",
    "## Article 2. Base Rent", "",
    `§2.1 Base Rent. Tenant shall pay monthly base rent in advance on the first day of each month as follows:`, "",
    "| From | Monthly base rent | Annual $/RSF |", "|---|---:|---:|",
    ...l.rent_steps.map((s) => `| ${s.from} | ${usd(s.monthly_c)} | $${s.annual_psf.toFixed(2)} |`), "",
    `§2.2 Escalation. ${l.escalation.kind === "flat" ? "Base rent is flat for the term except as stated in §2.1." : l.escalation.kind === "fixed pct" ? `Base rent increases by ${pct(l.escalation.pct)} on each anniversary in month ${l.escalation.anniversary_month}.` : `Base rent increases in fixed steps as shown in §2.1.`}`, "",
    `§2.3 Concessions. ${l.concessions.length ? l.concessions.map((c) => `${c.kind === "free rent" ? "Free rent" : "Abatement"} of ${pct(c.pct, 0)} of base rent from ${c.from} through ${c.to}${c.repayable ? ", repayable upon default" : ""}`).join("; ") + "." : "None."}`, "",
    "## Article 3. Operating Expenses and Recoveries", "",
    `§3.1 Method. ${r.method === "none" ? "Gross: no operating expense recoveries." : `${r.method}; pools: ${r.pools.join(", ")}.`}`, "",
    `§3.2 Tenant's Share. ${pct(r.pro_rata_share, 4)} (${l.rsf.toLocaleString("en-US")} / ${r.share_denominator_rsf.toLocaleString("en-US")} RSF).`, "",
  ];
  if (r.base_year) out.push(`§3.3 Base Year. Calendar year ${r.base_year}.`, "");
  if (r.expense_stop_psf) out.push(`§3.3 Expense Stop. $${r.expense_stop_psf.toFixed(2)} per RSF per year.`, "");
  out.push(`§3.4 CAM Cap. ${r.cam_cap ? `Controllable CAM shall not increase by more than ${pct(r.cam_cap.pct, 1)} per year (${r.cam_cap.kind}) over ${r.cam_cap.base_year}.` : "None."}`, "",
    `§3.5 Exclusions. ${r.exclusions.length ? `Operating expenses exclude: ${r.exclusions.join("; ")}.` : "No exclusions beyond GAAP capital items."}`, "",
    `§3.6 Gross-Up. ${r.gross_up_pct ? `Variable expenses are grossed up to ${pct(r.gross_up_pct, 0)} occupancy.` : "None."}`, "",
    `§3.7 Administrative Fee. ${r.admin_fee_pct ? `${pct(r.admin_fee_pct, 1)} of recoverable CAM.` : "None."}`, "",
    "## Article 4. Options", "");
  if (!l.options.length) out.push("§4.1 Options. Tenant has no renewal, termination or expansion option.", "");
  l.options.forEach((o, i) => out.push(`§4.${i + 1} ${o.kind[0]!.toUpperCase() + o.kind.slice(1)} Option. Tenant may ${o.kind === "renewal" ? `renew for ${o.term_months} months at ${o.rent_basis}` : o.kind === "termination" ? `terminate effective ${addMonths(o.window_open, o.notice_months)} upon payment of a termination fee of ${usd(o.fee_c ?? 0)}` : "expand into adjacent space on the terms then offered"} by written notice delivered no earlier than **${o.window_open}** and **no later than ${o.notice_deadline}** (the "Notice Deadline"; ${o.notice_months} months' notice). Time is of the essence.`, ""));
  out.push("## Article 5. Other Terms", "",
    `§5.1 Security Deposit. ${usd(l.security_deposit_c)}.`, "",
    `§5.2 Tenant Improvement Allowance. ${usd(l.ti_allowance_c)}.`, "",
    `§5.3 Parking. ${l.parking_monthly_c ? `${usd(l.parking_monthly_c)} per month.` : "Included."}`, "",
    `§5.4 Guaranty. ${l.guarantor_entity_id ? `Tenant's obligations are guaranteed by its parent under a separate Guaranty of Lease capped at ${usd(l.guaranty_cap_c ?? 0)}.` : "None."}`, "",
    `§5.5 Governing Law. The laws of the State of ${p.state}.`, "",
    "## Signatures", "", `Landlord: ${landlord}, by /s/ ${cfo}, authorized signatory, ${l.executed_date}  `, `Tenant: ${t.legal_name}, by /s/ authorized officer, ${l.executed_date}`);
  void m;
  return out.join("\n");
}

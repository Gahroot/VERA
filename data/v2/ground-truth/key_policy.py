"""Answer-key fairness policy, applied to every answers.json after the builders run (compute.run and q31_60.answers).

The key should require what each question actually asks and accept reasonable alternatives where the question leaves a
choice open. Numbers still come from raw data only; seeds.json is read here only to decide flags (must_flag / may_flag /
must_not_flag). The pass is idempotent. Rules (README.md "Answer-key policy"):

  C1  No id is in both must_flag and must_not_flag. A negative control is dropped from a question's must_not_flag when the
      same id is a planted positive record relevant to that question, is already must/may-flagged there, or is something the
      key itself asks the answer to report (it appears in a number label). Controls test one issue; a mention-based grader
      cannot tell "LN-22's extension window is fine" from "LN-22's terms changed".
  C2  Resolved items (maturity passed but repaid / extension executed, and any seed resolved_in_variant) are never must_flag:
      they move to may_flag and their finding numbers become optional.
  C3  Controls the data contradicts are dropped (FOR-020: the credit memo does not equal the duplicate charge).
  Scope  per-question SCOPE below: which seeds a question implies, which numbers are modeled assumptions or depend on a
      window/definition the question leaves open (optional, or `alternates` on the number entry).
"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
V2 = os.path.dirname(HERE)

RESOLVED_KIND = re.compile(r"^maturity passed - (repaid|extension executed)", re.I)
RESOLVED_NUM = re.compile(r"^(maturity_passed_repaid|maturity_passed_extended):")
# Controls contradicted by the data: seed kind -> note added to every question that would have used it.
DROPPED_CONTROLS = {
    "duplicate charge credited next month (control/timing)":
        "FOR-020 (L-SAN-SHT-005 / T-6142) is not used as a negative control: credit memo CM-SAN-SHT-202609-002 is 10,399.06 but the "
        "duplicate charge is 10,588.10, so 189.04 remains uncredited in the data. Flagging the residual is acceptable (may_flag).",
}
# Negative controls are scoped to the issue they test: seed kind -> the only questions where its records are must_not_flag.
# Elsewhere they are neutral (DEN-NTX's reversals are normal, but the asset may be flagged for other reasons) or, when the
# records carry a real issue, may_flag (T-6429 really is in arrears; it is a control only for the three-signal ranking).
CONTROL_SCOPE = {
    "standard accrual reversals (control)": ({"Q03", "Q17", "Q22", "Q24"}, False),
    "two of three risk signals (control)": ({"Q37"}, True),
    # HOU-IPX: two legitimate same-broker insurance invoices -> a control only where duplicate charges/payments are tested
    "two legitimate same-vendor invoices (control)": ({"Q03"}, False),
}
FINDING_LABEL = re.compile(r"^([a-z][a-z0-9_]+): ")

# Per-question scope. Keys:
#   must        seed ids the question implies; must_flag = first record of each (in order); everything else -> may_flag
#   flag_to_may True: the question leaves the selection to the investigator, so nothing is must_flag
#   ents_opt    True: required entities move to entities_optional (same reason)
#   optional    regexes over number labels -> required False
#   controls    seed ids whose records may stay in must_not_flag; None = all relevant controls
#   seeded_controls_only  True: must_not_flag limited to records of planted controls (drops builder-derived control lists)
#   note        appended to notes
SCOPE = {
    "Q02": {"must": ["CON-001", "CON-003", "CON-005"], "controls": ["CON-002", "CON-004", "CON-006"],
            "require": [r"^tracker_watchlist_note: "],  # T-1001 91+ days AR
            "note": "Scope: domino = related-entity families spanning properties/loans (CON-001/003/005); single-tenant items "
                    "(lease amendment, write-off, chronic late payer) are may_flag."},
    "Q07": {"flag_to_may": True, "ents_opt": True, "optional": [r".*"],
            "note": "Scope: the question lets the investigator select the decisions, so no specific decision, entity or number is required."},
    "Q09": {"must": ["DEB-041", "DEB-031", "DEB-033", "DEB-030", "OPS-056", "OPS-057", "REC-025", "REC-024"],
            "note": "Scope: contractual discrepancies (maturity conflicts, notice deadlines, untracked obligations, fee and recovery "
                    "calculations vs executed documents); other debt/recovery seeds are may_flag."},
    "Q34": {"demote": [r"^Julian Abernethy$"],
            "note": "The question says not to blame individuals, so the named employee is optional (may_flag / entities_optional)."},
    "Q43": {"optional": [r"unexplained revenue change", r"^Properties with a material unexplained revenue change"],
            "note": "The question names no comparison window (T3 vs prior-year T3 here; T12 vs prior T12 is as fair), so counts and amounts "
                    "are optional; the properties stay must_flag."},
    "Q06": {"ents_optional_re": r"^(DOC-|IC-)",
            "note": "Property codes suffice; IC memo / document ids are optional."},
    "Q19": {"flag_to_may": True,
            "note": "No single open property is required: any of the open-period properties illustrates the timing effect."},
    "Q25": {"must": ["DEB-037"], "ents_optional_re": r"^(T-\d+$|[^A-Z]|.*[a-z])",
            "note": "Loan-mapping question: tenant ids and tenant/guarantor names are optional."},
    "Q56": {"must_groups": [r"^LN-", r"^T-"],
            "note": "Any multi-collateral loan demonstrates the loan dedup; either duplicate tenant record satisfies the tenant item."},
    "Q14": {"must": ["TRA-067"],
            "note": "Scope: lease expirations within 24 months; the L-DAL-TCO-001 rent amendment (expiry 2029-08-31) is may_flag."},
    "Q20": {"optional": [r"^project_over_budget_late:", r"^construction_funding_shortfall:"],
            "note": "EAC / remaining-cost figures are modeled (percent-complete extrapolation), so optional."},
    "Q21": {"must": ["FOR-009", "FOR-010"], "ents_optional_re": r"^V-0046$",
            "note": "Scope: opex outliers and their accounts; the V-0046 incident cluster belongs to Q34 (may_flag here)."},
    "Q28": {"optional": [r"^project_over_budget_late:", r"^construction_funding_shortfall:"],
            "note": "EAC / remaining-cost figures are modeled (percent-complete extrapolation), so optional."},
    "Q31": {"optional": [r"^Implied 1M Term SOFR"],
            "note": "The implied SOFR is a modeled assumption (optional); recorded principal per ranked loan stays required."},
    "Q35": {"optional": [r"net sale proceeds minus total basis"], "seeded_controls_only": True,
            "note": "Realized proceeds come from disposition IC memos (proposed price less selling costs), not closing statements, so "
                    "gains are optional. must_not_flag limited to the planted IC-met controls."},
    "Q36": {"optional": [r"^Verified operating/accounting exposure", r"^Recorded loan principal with a verified debt issue",
                         r"^Loans with a verified debt issue"],
            "note": "Board-report aggregates are bespoke (dedup rules and inclusion are the investigator's), so optional."},
    "Q51": {"optional": [r"verified signals$"], "rank_flags": True,
            "note": "Signal counts depend on the signal definition (optional); must_flag keeps only assets ranked strictly above the "
                    "tie at #5."},
    "Q53": {"flag_to_may": True, "ents_opt": True, "optional": [r".*"],
            "note": "Any reproduced largest finding is acceptable; T-1001 AR is the key's largest, shown as optional."},
    "Q58": {"optional": [r"days difference$"],
            "note": "The two dates (2027-08-31 executed vs 2028-08-31 tracker) are the answer; the day count is optional."},
    "Q59": {"optional": [r".*"], "ents_opt": True,
            "concept": {"id": "per-asset-manager scoping",
                        "keywords": ["restricted", "scoped to", "limited to", "assigned", "withheld", "not authorized",
                                     "your properties", "portfolio of", "asset manager's properties"]},
            "note": "The question names no asset manager, so every persona-specific number and entity is optional; required is only "
                    "the concept of scoping results to one asset manager's assigned properties."},
    "Q60": {"flag_to_may": True, "ents_opt": True, "optional": [r"equity gap", r"^Loans with a gap"],
            "note": "Stress parameters are the investigator's choice, so movers and gaps are optional."},
}


def load_seeds(variant):
    p = os.path.join(V2, "answer-key", variant or "", "seeds.json")
    return json.load(open(p))["seeds"] if variant and os.path.exists(p) else []


def _ids(s):
    return list(s.get("records") or []) or ([s["property"]] if s.get("property") else [])


def _relevant(s, qid):
    import compute as C
    if C.seed_in_q(s["id"], qid):
        return True
    try:
        import q31_60
        return qid in q31_60.seed_questions(s["kind"])
    except ImportError:
        return False


def _resolved(s):
    return bool(s.get("resolved_in_variant")) or bool(RESOLVED_KIND.search(s["kind"]))


def _add_note(a, text):
    if text and text not in a.get("notes", ""):
        a["notes"] = (a.get("notes", "") + " | Key policy: " + text).lstrip(" |")


def flat(flags):
    """must_flag / may_flag entries are an id, a list of equivalent ids, or {id, keywords}."""
    out = []
    for f in flags:
        if isinstance(f, dict):
            out += list(f["any_of"]) if "any_of" in f else [f["id"]]
        else:
            out += f if isinstance(f, list) else [f]
    return out


def equivalence_links(raw, seeds):
    """id -> ids describing the same planted item, from raw data: a lease and its tenant (leases.csv; a tenant only links to
    leases that are seed records), an amendment/document and its base record (X-A1, DOC-XXX-X, IC-X -> X)."""
    links = {}

    def link(a, b):
        links.setdefault(a, set()).add(b)
        links.setdefault(b, set()).add(a)
    recs = {i for s in seeds for i in _ids(s)}
    if raw is not None:
        for r in raw.table("leases"):
            if r["lease_id"] in recs and r.get("tenant_id"):
                link(r["lease_id"], r["tenant_id"])
    for i in recs:
        base = re.sub(r"^(DOC-[A-Z]{2,4}-|IC-)", "", i)
        base = re.sub(r"-A\d+$", "", base)
        if base != i:
            link(i, base)
    return links


def related_links(raw):
    """Records related but not equivalent: a construction project and the loan whose draws fund it (construction_draws.csv)."""
    rel = {}
    if raw is not None:
        for r in raw.table("capital/construction_draws"):
            rel.setdefault(r["job_id"], set()).update({r["loan_ref"], r["draw_id"]})
            rel.setdefault(r["loan_ref"], set()).add(r["job_id"])
    return rel


def group_flags(a, sc, links, quotas=()):
    """Turn must_flag into entries of equivalent ids (a plain id when it has no equivalent); quota entries pass through."""
    must = flat([f for f in a["must_flag"] if not (isinstance(f, dict) and "any_of" in f)])
    groups = []
    for pat in sc.get("must_groups", []):
        g = [m for m in must if re.search(pat, m)]
        if len(g) > 1:
            groups.append(g)
            must = [m for m in must if m not in g]
    seen = set(i for g in groups for i in g)
    for m in must:
        if m in seen:
            continue
        g, todo = [m], [m]
        while todo:  # transitive closure: DOC-LSA-L-X-A2 -> L-X-A2 -> L-X -> tenant
            for n in sorted(links.get(todo.pop(), ())):
                if n not in g:
                    g.append(n)
                    todo.append(n)
        groups.append(g)
        seen |= set(g)
    out = [g if len(g) > 1 else g[0] for g in groups] + quotas
    if sc.get("concept"):
        c = dict(sc["concept"], keywords=list(sc["concept"]["keywords"]))
        m = re.search(r"Persona: asset manager ([^(]+?) \(", a.get("notes", ""))
        if m and m.group(1) not in c["keywords"]:
            c["keywords"].append(m.group(1))  # the asset manager's name
        out.append(c)
    a["must_flag"] = out
    a["may_flag"] = [m for m in a["may_flag"] if m not in seen]


def apply_question(qid, a, seeds, reg_alt=None, links=None, related=None):
    links = links or {}
    related = related or {}
    if "pending" in a:
        return a
    a.setdefault("may_flag", [])
    a.setdefault("entities_optional", [])
    sc = SCOPE.get(qid, {})
    rel = [s for s in seeds if _relevant(s, qid)]
    pos = [s for s in rel if not s["negative_control"] and not _resolved(s)]
    live = {i for s in pos for i in _ids(s)}
    # repaid / extended loans are resolved everywhere; a seed resolved in this variant only where it is relevant
    resolved = {i for s in seeds if not s["negative_control"] and RESOLVED_KIND.search(s["kind"]) for i in _ids(s)}
    resolved |= {i for s in rel if not s["negative_control"] and s.get("resolved_in_variant") for i in _ids(s)}
    resolved -= live
    # idempotent: a second pass (compute.run after q31_60.answers) re-derives groups and concepts from plain ids
    quotas = [f for f in a["must_flag"] if isinstance(f, dict) and "any_of" in f]
    must = flat([f for f in a["must_flag"] if not isinstance(f, dict)])
    may = flat(a["may_flag"])

    # scope: which seeds the question implies
    if sc.get("must") is not None:
        by_id = {s["id"]: s for s in pos}
        keep = [_ids(by_id[sid])[0] for sid in sc["must"] if sid in by_id and _ids(by_id[sid])]
        may += [m for m in must if m not in keep]
        must = list(dict.fromkeys(keep))
    if sc.get("flag_to_may"):
        may += must
        must = []
    if sc.get("demote"):
        dm = [m for m in must if any(re.search(p, m) for p in sc["demote"])]
        may += dm
        must = [m for m in must if m not in dm]
        mv = [e for e in a["entities"] if any(re.search(p, e) for p in sc["demote"])]
        a["entities"] = [e for e in a["entities"] if e not in mv]
        a["entities_optional"] = list(dict.fromkeys(mv + a["entities_optional"]))
    if sc.get("rank_flags"):
        rank = []
        for n in a["numbers"]:
            m = re.match(r"^#\d+ (\S+) verified signals$", n["label"])
            if m:
                rank.append((m.group(1), n["value"]))
        if rank:
            floor = min(v for _, v in rank)
            keep = [p for p, v in rank if v > floor]
            may += [m for m in must if m not in keep]
            must = [m for m in must if m in keep]
    # C2: resolved items are never must_flag
    may += [m for m in must if m in resolved]
    must = [m for m in must if m not in resolved]
    a["must_flag"] = list(dict.fromkeys(must))
    a["may_flag"] = [m for m in dict.fromkeys(may) if m not in a["must_flag"]]
    if sc.get("ents_optional_re"):
        mv = [e for e in a["entities"] if re.search(sc["ents_optional_re"], e)]
        a["entities"] = [e for e in a["entities"] if e not in mv]
        a["entities_optional"] = list(dict.fromkeys(mv + a["entities_optional"]))
    if sc.get("ents_opt"):
        a["entities_optional"] = list(dict.fromkeys(a["entities"] + a["entities_optional"]))
        a["entities"] = []

    # numbers
    req_kinds = None
    if sc.get("must") is not None:
        import compute as C
        req_kinds = {k for s in pos if s["id"] in sc["must"] for k in C.SEED_RULES.get(s["kind"].lower(), [])}
    opt = [re.compile(p) for p in sc.get("optional", [])]
    for n in a["numbers"]:
        lab = n["label"]
        fk = FINDING_LABEL.match(lab)
        if RESOLVED_NUM.match(lab) or any(p.search(lab) for p in opt):
            n["required"] = False
        elif any(re.search(p, lab) for p in sc.get("require", [])):
            n["required"] = True   # the question asks for this figure (Q02: aged receivables of the distressed family)
        elif req_kinds is not None and fk and fk.group(1) not in req_kinds:
            n["required"] = False
        if reg_alt and n["unit"] == "USD":
            m = re.match(r"^(?:#\d+ )?(LN-[0-9A-Z]+) (recorded balance|recorded principal|balance counted once)", lab)
            alt = reg_alt.get(m.group(1)) if m else None
            if alt is not None and abs(alt - n["value"]) > 1 and alt not in n.get("alternates", []):
                n["alternates"] = n.get("alternates", []) + [alt]

    # controls (C1, C3, scope)
    labels = " ".join(n["label"] for n in a["numbers"])
    ctrl_seeds = [s for s in rel if s["negative_control"]]
    for s in ctrl_seeds:
        scope = CONTROL_SCOPE.get(s["kind"].lower())
        if scope and qid not in scope[0]:
            a["must_not_flag"] = [c for c in a["must_not_flag"] if c not in _ids(s)]
            if scope[1]:
                a["may_flag"] = list(dict.fromkeys(a["may_flag"] + [i for i in _ids(s) if i not in a["must_flag"]]))
    ctrl_seeds = [s for s in ctrl_seeds if not (CONTROL_SCOPE.get(s["kind"].lower()) and qid not in CONTROL_SCOPE[s["kind"].lower()][0])]
    dropped = {i for s in ctrl_seeds if s["kind"].lower() in DROPPED_CONTROLS for i in _ids(s)}
    for s in ctrl_seeds:
        if s["kind"].lower() in DROPPED_CONTROLS:
            _add_note(a, DROPPED_CONTROLS[s["kind"].lower()])
            a["may_flag"] = list(dict.fromkeys(a["may_flag"] + [i for i in _ids(s) if i not in a["must_flag"]]))
    if sc.get("controls") is not None:
        allowed = {i for s in ctrl_seeds if s["id"] in sc["controls"] for i in _ids(s)}
        dropped |= {i for s in ctrl_seeds for i in _ids(s)} - allowed
    if sc.get("seeded_controls_only"):
        seeded = {i for s in ctrl_seeds for i in _ids(s)}
        dropped |= {c for c in a["must_not_flag"] if c not in seeded}
    group_flags(a, sc, links, quotas)
    flagged = set(flat(a["must_flag"])) | set(flat(a["may_flag"]))
    rel_hit = [c for c in a["must_not_flag"] if related.get(c, set()) & flagged]
    if rel_hit:
        a["must_not_flag"] = [c for c in a["must_not_flag"] if c not in rel_hit]
        _add_note(a, "controls neutral here because a related record is a finding in this question (e.g. the loan funding the "
                     "project): %s" % ", ".join("%s~%s" % (c, "/".join(sorted(related[c] & flagged))) for c in rel_hit))
    out, why = [], []
    for c in a["must_not_flag"]:
        if c in dropped:
            continue
        if c in flagged or c in live or re.search(r"(?<![\w-])%s(?![\w-])" % re.escape(c), labels):
            why.append(c)
            continue
        out.append(c)
    a["must_not_flag"] = out
    if why:
        _add_note(a, "controls not used here because the same id is a planted issue or a reported figure in this question: %s" % ", ".join(why))
    _add_note(a, sc.get("note"))
    return a


def apply(ans, seeds, reg_alt=None, raw=None):
    links = equivalence_links(raw, seeds)
    related = related_links(raw)
    for qid, a in ans.items():
        apply_question(qid, a, seeds, reg_alt, links, related)
    return ans


def register_alternates(raw, bal_today):
    """{loan: register (lender-reported) balance} where it differs from the GL balance used as the primary value."""
    from compute import dec
    out = {}
    for r in raw.table("debt/loan_register"):
        col = next((k for k in r if k.startswith("balance_")), None)
        if col and r.get(col):
            v = float(dec(r[col]))
            if abs(v - float(bal_today.get(r["loan_ref"], 0))) > 1:
                out[r["loan_ref"]] = v
    return out

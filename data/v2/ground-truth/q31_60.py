#!/usr/bin/env python3
"""Independent ground truth for Q31-Q60 (standard library, Decimal).

Reads only the raw exports of a variant (accounting CSVs, documents/*.md + index.csv, tracker boards)
through compute.py's shared library. Never reads the generator or the server. The answer key
(answer-key/<variant>/seeds.json) is read ONLY to fill must_flag / must_not_flag and to report which
seeds this module detected on its own.

    python3 data/v2/ground-truth/q31_60.py --selftest            # every variant, seeds table
    python3 data/v2/ground-truth/q31_60.py --variant base --write  # also writes <variant>/q31_60.json

compute.py calls answers(ctx, variant) -> {qid: answer}.
"""
import argparse, datetime as dt, json, os, re, sys, time
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import compute as C  # noqa: E402
from compute import D, ZERO, q2, q4, dec, date, num, add_months, window, period_add, month_end  # noqa: E402

TOL = 1.0
QIDS = ["Q%02d" % i for i in range(31, 61)]


# ----------------------------------------------------------------------------------------------
# Helpers (things compute.py lacks)
# ----------------------------------------------------------------------------------------------
def pct(x):
    return q4(D(x) * 100)


def board(raw, name):
    """Tracker board -> (items as {column_id: text, _name, _group, _id}, activity_log)."""
    p = os.path.join(raw.root, "tracker", name + ".json")
    if not os.path.exists(p):
        return [], []
    d = json.load(open(p))
    items = []
    for it in d.get("items", []):
        cv = {c["id"]: c.get("text") or "" for c in it["column_values"]}
        cv.update({"_name": it["name"], "_group": it["group"], "_id": it["id"], "_updated": it.get("updated_at", "")})
        items.append(cv)
    return items, d.get("activity_log", [])


def tracker_json(raw, name):
    p = os.path.join(raw.root, "tracker", name + ".json")
    return json.load(open(p)) if os.path.exists(p) else None


class X:
    """Per-variant cache of derived views used by several questions."""

    def __init__(self, ctx):
        self.ctx = ctx
        raw = self.raw = ctx.raw
        self.today = ctx.today
        self.docs = C.documents(raw)
        self.register = {r["loan_ref"]: r for r in raw.table("debt/loan_register")}
        self.props = raw.properties
        self.active = sorted(p for p, r in self.props.items() if r["status"] == "Active")
        self.pl, self.pl_log = board(raw, "property_list")
        self.pl_by = {i["property_code"]: i for i in self.pl}
        self.lm, self.lm_log = board(raw, "loan_master")
        self.lm_by = {i["_name"]: i for i in self.lm}
        self.cp = ctx.closed_through
        self._pm = None

    # ---------------- property metrics
    def appraisal(self, prop, on=None):
        on = (on or self.today).isoformat()
        best = None
        for r in self.raw.table("valuations/appraisals"):
            if r["property"] == prop and r["valuation_date"] <= on and r["recorded_date"] <= on:
                if best is None or r["valuation_date"] > best["valuation_date"]:
                    best = r
        return best

    def fund_of(self, prop):
        return (self.pl_by.get(prop) or {}).get("fund") or ""

    def am_of(self, prop):
        return (self.pl_by.get(prop) or {}).get("asset_manager") or ""

    def pm(self):
        """{prop: metrics} for active properties as of today / latest closed period."""
        if self._pm is not None:
            return self._pm
        ctx, raw = self.ctx, self.raw
        cp = self.cp
        py = period_add(cp, -12)
        rr = C.rent_roll(raw, ctx.latest_rr)
        end12 = add_months(self.today, 12)
        roll = defaultdict(lambda: {"rent": ZERO, "exp12": ZERO, "exp_leases": []})
        for r in rr:
            if not r["status"].lower().startswith("occupied"):
                continue
            a = roll[r["property"]]
            a["rent"] += dec(r["monthly_base_rent"]) * 12
            if r["lease_to"] and self.today < date(r["lease_to"]) <= end12:
                a["exp12"] += dec(r["monthly_base_rent"]) * 12
                a["exp_leases"].append(r["lease_id"])
        ar_now = defaultdict(lambda: defaultdict(lambda: ZERO))
        for (t, p), v in ctx.aging.items():
            for b in C.BUCKETS + ["total"]:
                ar_now[p][b] += v[b]
        prev_d = month_end(*(lambda d: (d.year, d.month))(add_months(ctx.aging_date.replace(day=1), -3)))
        ar_prev = defaultdict(lambda: defaultdict(lambda: ZERO))
        for (t, p), v in C.ar_aging(raw, prev_d).items():
            for b in C.BUCKETS + ["total"]:
                ar_prev[p][b] += v[b]
        out = {}
        for p in self.active:
            t3 = C.noi_total(ctx.nbm, p, window(cp, 3))
            t3py = C.noi_total(ctx.nbm, p, window(py, 3))
            t12 = C.noi_total(ctx.nbm, p, window(cp, 12))
            t12p = C.noi_total(ctx.nbm, p, window(py, 12))
            a = self.appraisal(p)
            r = roll[p]
            m = {"t3": t3, "t3_py": t3py, "t12": t12, "t12_prior": t12p,
                 "t3_chg": (t3 - t3py) / abs(t3py) if t3py else None,
                 "ar_total": ar_now[p]["total"], "ar_61": ar_now[p]["days_61_90"] + ar_now[p]["days_91_plus"],
                 "ar_91": ar_now[p]["days_91_plus"],
                 "ar_61_prev": ar_prev[p]["days_61_90"] + ar_prev[p]["days_91_plus"], "ar_prev_date": prev_d,
                 "rent": r["rent"], "exp12": r["exp12"], "exp_leases": r["exp_leases"],
                 "exp12_share": (r["exp12"] / r["rent"]) if r["rent"] else ZERO,
                 "value": dec(a["value"]) if a else None, "value_date": a["valuation_date"] if a else None,
                 "loans": ctx.loans_on(p)}
            m["declining"] = m["t3_chg"] is not None and m["t3_chg"] < D("-0.05")
            m["arrears"] = m["ar_61"] >= D("100000")
            m["rising_delinq"] = m["ar_61"] > m["ar_61_prev"] and m["ar_61"] >= D("25000")
            m["rollover"] = m["exp12_share"] >= D("0.10")
            out[p] = m
        self._pm = out
        return out

    # ---------------- debt
    def doc_maturity(self, lid):
        l = self.ctx.loans.get(lid)
        return l["maturity"] if l else None

    def rate_caps(self):
        out = {}
        for d in self.docs:
            if d["type"] != "rate_cap_confirmation" or not d["executed"]:
                continue
            m = re.search(r"\*\*Termination Date\*\* \| \*\*(\d{4}-\d\d-\d\d)\*\*", d["body"])
            s = re.search(r"\*\*Strike Rate\*\* \| \*\*([0-9.]+)%\*\*", d["body"])
            lid = d["fm"].get("loan_id")
            if m and lid:
                out[lid] = {"expiry": m.group(1), "strike": s.group(1) if s else None, "doc_id": d["doc_id"]}
        return out

    def x(self):
        return self


def get_x(ctx):
    if not hasattr(ctx, "_q3160"):
        ctx._q3160 = X(ctx)
    return ctx._q3160


def A(numbers, entities, flag, notes, not_flag=None, **extra):
    d = {"numbers": numbers, "entities": list(dict.fromkeys(e for e in entities if e)),
         "must_flag": [e for i, e in enumerate(flag) if e and (isinstance(e, dict) or e not in flag[:i])], "must_not_flag": list(dict.fromkeys(e for e in (not_flag or []) if e)),
         "notes": notes}
    d.update(extra)
    return d


# ----------------------------------------------------------------------------------------------
# Debt: Q38, Q39, Q47, Q48, Q58
# ----------------------------------------------------------------------------------------------
def extension_state(x, lid):
    """Extension option status from the executed agreement vs today and executed extensions."""
    l = x.ctx.loans[lid]
    e = l.get("extension")
    if not e:
        return None
    exercised = any(a.get("maturity") for a in l["amendments"])
    if exercised:
        return "exercised"
    if date(e["notice_close"]) < x.today:
        return "lapsed"
    if date(e["notice_open"]) <= x.today:
        return "open (closes %s, %d days)" % (e["notice_close"], (date(e["notice_close"]) - x.today).days)
    return "future (opens %s)" % e["notice_open"]


def q38(ctx):
    x = get_x(ctx)
    pm = x.pm()
    mats = C.maturities_within(ctx.loans, x.today, 12, ctx.bal_today)
    caps = x.rate_caps()
    nums = [num("Loans maturing within 12 months of %s (executed documents)" % x.today, len(mats), "count")]
    flags, ents, lines = [], [], []
    tot_bal = tot_val = ZERO
    for l in mats:
        lid = l["loan_id"]
        bal = ctx.bal_today[lid]
        tot_bal += bal
        sig = []
        val = ZERO
        for p in l["properties"]:
            m = pm.get(p)
            if not m:
                continue
            val += m["value"] or ZERO
            if m["declining"]:
                sig.append("%s T3 NOI %s vs %s a year earlier (%s%%)" % (p, q2(m["t3"]), q2(m["t3_py"]), pct(m["t3_chg"])))
            if m["arrears"]:
                sig.append("%s AR 61+ %s" % (p, q2(m["ar_61"])))
            if m["rollover"]:
                sig.append("%s %s%% of base rent expires within 12 months" % (p, pct(m["exp12_share"])))
        tot_val += val
        ext = extension_state(x, lid)
        if ext == "lapsed" or (ext and ext.startswith("open")):
            sig.append("extension option " + ext)
        cap = caps.get(lid)
        if cap and date(cap["expiry"]) < date(l["maturity"]):
            sig.append("rate cap (strike %s%%) expires %s before maturity" % (cap["strike"], cap["expiry"]))
        nums.append(num("%s recorded balance (matures %s)" % (lid, l["maturity"]), q2(bal), "USD", bool(sig), TOL))
        if val:
            nums.append(num("%s collateral appraised value (latest appraisal)" % lid, q2(val), "USD", False, TOL))
        ents += [lid] + l["properties"]
        if sig:
            flags.append(lid)
        lines.append("%s %s: %s" % (lid, l["maturity"], "; ".join(sig) or "no collateral weakness signal"))
    nums.insert(1, num("Recorded principal maturing within 12 months", q2(tot_bal), "USD", True, TOL))
    nums.insert(2, num("Collateral appraised value behind those loans (separate from balance)", q2(tot_val), "USD", False, TOL))
    nums.insert(3, num("Maturing loans with a collateral or option/cap weakness signal", len(flags), "count"))
    return A(nums, ents, flags,
             "Maturity per executed loan agreements/extensions (drafts ignored); balances GL 2500/2510/2520 at %s. Signals: "
             "T3 NOI (to %s) down >5%% vs same T3 a year earlier; AR 61+ >= $100k at %s; >=15%% of in-place base rent expiring "
             "in 12 months (rent roll %s); extension window lapsed/open; rate cap expiring before maturity. %s"
             % (x.today, x.cp, ctx.aging_date, ctx.latest_rr, " | ".join(lines)))


def q39(ctx):
    x = get_x(ctx)
    nums, flags, ents, lines, resolved = [], [], [], [], []
    int_by = defaultdict(lambda: ZERO)
    for r in x.raw.gl():
        if r["account"] == "7000" and r["reference"]:
            int_by[(r["reference"], r["period"])] += dec(r["debit"]) - dec(r["credit"])
    cnt = 0
    for lid, l in sorted(ctx.loans.items()):
        im = l["initial_maturity"]
        if not im or date(im) >= x.today:
            continue
        cnt += 1
        bal = ctx.bal_today.get(lid, ZERO)
        if l.get("payoff") and bal <= 0:
            st = "repaid: payoff letter %s (%s), GL balance zero" % (l["payoff"]["doc_id"], l["payoff"]["date"])
            resolved.append(lid)
        elif l["maturity"] != im and date(l["maturity"]) >= x.today:
            a = [a for a in l["amendments"] if a.get("maturity")][-1]
            st = "extended to %s by executed %s (effective %s, recorded %s); balance %s" % (l["maturity"], a["doc_id"], a["effective"], a["uploaded"], q2(bal))
            resolved.append(lid)
            nums.append(num("%s balance outstanding under extended maturity %s" % (lid, l["maturity"]), q2(bal), "USD", False, TOL))
        elif bal > 0:
            after = [p for (ref, p), v in int_by.items() if ref == lid and p > im[:7] and v > 0]
            st = "NO payoff, extension or forbearance document; GL balance %s still recorded; interest posted in %d periods after maturity" % (q2(bal), len(after))
            flags.append(lid)
            nums.append(num("%s recorded balance past maturity %s (no evidence of repayment/extension)" % (lid, im), q2(bal), "USD", True, TOL))
        else:
            st = "balance zero, no payoff letter"
            flags.append(lid)
        recent = date(im) >= add_months(x.today, -12)
        if recent or lid in flags:
            ents.append(lid)
            ents += l["properties"]
        lines.append("%s matured %s: %s" % (lid, im, st))
    nums.insert(0, num("Loans whose original recorded maturity has passed (incl. historical)", cnt, "count", False))
    nums.insert(1, num("Passed maturities with no repayment/extension evidence", len(flags), "count"))
    return A(nums, ents, flags, "; ".join(lines))


def q47(ctx):
    x = get_x(ctx)
    gl_props = defaultdict(set)
    for r in x.raw.gl():
        if r["account"] in ("2500", "2510", "2520", "7000") and r["reference"]:
            gl_props[r["reference"]].add(r["property"])
    nums, flags, ents, lines = [], [], [], []
    for lid, reg in sorted(x.register.items()):
        rec = set(reg["collateral_codes"].split())
        l = ctx.loans.get(lid)
        if not l:
            continue
        docp = set(l["properties"])
        trk = set((x.lm_by.get(lid) or {}).get("collateral", "").replace(",", " ").split())
        glp = gl_props.get(lid, set())
        if not docp and not rec:
            continue
        if rec != docp:
            bal = ctx.bal_today.get(lid, ZERO)
            flags.append(lid)
            ents += [lid] + sorted(rec) + sorted(docp)
            lines.append("%s: loan register collateral %s; executed loan agreement %s; GL postings %s; tracker %s. Debt-by-property "
                         "reports built from the register attribute %s to %s and show zero debt on %s."
                         % (lid, " ".join(sorted(rec)), " ".join(sorted(docp)), " ".join(sorted(glp)), " ".join(sorted(trk)),
                            q2(bal), " ".join(sorted(rec - docp)), " ".join(sorted(docp - rec))))
            nums.append(num("%s recorded balance mis-attributed by the register collateral code" % lid, q2(bal), "USD", True, TOL))
            for p in sorted(rec - docp):
                if p not in x.props:
                    lines.append("%s is not a property code" % p)
    nums.insert(0, num("Loan records whose collateral code disagrees with the executed loan agreement", len(flags), "count"))
    return A(nums, ents, flags, " ".join(lines) or "All loan register collateral codes agree with executed loan agreements.")


def lease_amend_changes(d):
    out = []
    for m in re.finditer(r"Effective (\d{4}-\d\d-\d\d), ([^.]*?) is changed from \*\*([0-9.,]+)\*\* to \*\*([0-9.,]+)\*\*", d["body"]):
        out.append({"field": m.group(2), "previous": m.group(3), "current": m.group(4), "effective": m.group(1)})
    return out


def q48(ctx):
    x = get_x(ctx)
    since = x.today - dt.timedelta(days=90)
    nums, flags, ents, lines, notflag = [], [], [], [], []
    for d in sorted(x.docs, key=lambda d: d["effective_date"]):
        if d["type"] not in ("loan_modification", "loan_extension", "lease_amendment", "transfer_amendment", "jv_interest_assignment"):
            continue
        eff, up = d["effective_date"], d["uploaded_date"]
        if not (date(eff) >= since or date(up) >= since):
            continue
        signed = d["fm"].get("signed_date")
        ids = d["entity_ids"].split(";")
        if not d["executed"]:
            notflag += [i for i in ids if i.startswith("LN-") and "-A" in i]
            lines.append("%s is an UNSIGNED draft (uploaded %s) - not a term change" % (d["doc_id"], up))
            continue
        b = d["body"]
        changes = []
        m = re.search(r"extended from (\d{4}-\d\d-\d\d) to \*\*(\d{4}-\d\d-\d\d)\*\*", b)
        if m:
            changes.append(("maturity", m.group(1), m.group(2)))
        m = re.search(r"fixed rate of ([0-9.]+)% per annum \(previously ([0-9.]+)%\)", b)
        if m:
            changes.append(("fixed rate %", m.group(2), m.group(1)))
        m = re.search(r"SOFR plus ([0-9.]+)% per annum \(previously plus ([0-9.]+)%\)", b)
        if m:
            changes.append(("SOFR spread %", m.group(2), m.group(1)))
            nums.append(num("%s spread change (bps)" % d["fm"].get("loan_id"), int((D(m.group(1)) - D(m.group(2))) * 100), "count", True))
        for c in lease_amend_changes(d):
            changes.append((c["field"], c["previous"], c["current"]))
            if c["previous"] and c["current"]:
                nums.append(num("%s monthly base rent change (%s)" % (ids[2] if len(ids) > 2 else d["doc_id"], c["field"]),
                                q2(_money(c["current"]) - _money(c["previous"])), "USD", True, TOL))
        m = re.search(r"Effective \*\*(\d{4}-\d\d-\d\d)\*\*, (.*?) holds \*\*([0-9.]+%)\*\* of the membership interests in (.*?), transferred from (.*?)\.", b)
        if m:
            changes.append(("owner of %s" % m.group(4), m.group(5), "%s (%s)" % (m.group(2), m.group(3))))
        for f, a, bb in changes:
            lines.append("%s %s: %s -> %s; effective %s, signed %s, recorded %s" % (d["doc_id"], f, a, bb, eff, signed, up))
        key = [i for i in ids if re.match(r"^(LN-|L-)", i)]
        flags += key[:1] + [i for i in ids if re.search(r"-A\d+$", i)]
        ents += ids
    # tracker-only changes within the window with no executed document
    for a in x.lm_log:
        if a["column"] in ("maturity", "extension_status") and date(a["changed_at"]) >= since:
            l = ctx.loans.get(a["item_name"])
            if l and a["column"] == "maturity" and l["maturity"] != a["new"]:
                lines.append("Tracker changed %s maturity %s -> %s on %s with no executed document (documents: %s)" % (a["item_name"], a["old"], a["new"], a["changed_at"][:10], l["maturity"]))
                notflag.append(a["item_name"] + "-A1") if any(dd["doc_id"].endswith(a["item_name"] + "-A1") for dd in x.docs) else None
    nums.insert(0, num("Executed material term changes (effective or recorded) since %s" % since, len(set(flags) & set(i for i in flags if re.search(r"-A\d+$", i))), "count"))
    return A(nums, ents, flags, " | ".join(lines), notflag)


def _money(s):
    return D(s.replace(",", ""))


def q58(ctx):
    x = get_x(ctx)
    nums, flags, ents, lines = [], [], [], []
    for lid in sorted(set(x.lm_by) & set(ctx.loans)):
        t = x.lm_by[lid].get("maturity")
        l = ctx.loans[lid]
        regm = (x.register.get(lid) or {}).get("maturity_date")
        if not t or (t == l["maturity"] and (not regm or regm == l["maturity"])):
            continue
        drafts = l.get("unexecuted_drafts", [])
        ddraft = [d for d in x.docs if d["doc_id"] in drafts]
        dm = None
        for d in ddraft:
            m = re.search(r"extended from (\d{4}-\d\d-\d\d) to \*\*(\d{4}-\d\d-\d\d)\*\*", d["body"])
            if m:
                dm = m.group(2)
        flags.append(lid)
        ents += [lid] + l["properties"] + drafts
        bal = ctx.bal_today.get(lid, ZERO)
        within = date(l["maturity"]) <= add_months(x.today, 12)
        lines.append("%s: tracker %s (%s) vs executed loan documents %s and loan register %s. Selected %s: only executed documents "
                     "govern; %s. If the amendment were signed and authoritative the maturity would be %s (+%d days) and %s would %s the "
                     "12-month maturity list." % (lid, t, x.lm_by[lid].get("extension_status"), l["maturity"], regm, l["maturity"],
                                                  ("the only extension document %s is an unsigned draft" % ", ".join(drafts)) if drafts else "no executed amendment supports the tracker",
                                                  dm or t, (date(dm or t) - date(l["maturity"])).days, q2(bal), "leave" if within else "stay off"))
        nums.append(num("%s selected maturity (executed docs) vs tracker: days difference" % lid, (date(t) - date(l["maturity"])).days, "days"))
        nums.append(num("%s recorded balance affected" % lid, q2(bal), "USD", True, TOL))
        if l.get("extension"):
            nums.append(num("%s extension DSCR condition (x)" % lid, float(D(re.search(r"not less than ([0-9.]+)x", l["extension"]["conditions"]).group(1))) if re.search(r"not less than ([0-9.]+)x", l["extension"]["conditions"]) else 0, "x", False))
    return A(nums, ents, flags, " ".join(lines) or "Tracker, register and executed documents agree on every maturity.")


# ----------------------------------------------------------------------------------------------
# Tenants: Q40, Q41, Q50, Q56
# ----------------------------------------------------------------------------------------------
def _norm_name(s):
    s = s.lower().replace("l.l.c.", "llc").replace("p.l.l.c.", "pllc")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    s = re.sub(r"\b(llc|inc|pllc|pa|p a|co|corp|lp|llp|pc|the)\b", " ", s)
    return " ".join(s.split())


def tenant_identity(x):
    """Confirmed families (parent named in executed lease recital / estoppel / guaranty), confirmed duplicates (same tax id
    or same normalized legal name), and look-alikes (shared name stem, no documentary link, different tax id)."""
    if hasattr(x, "_tid"):
        return x._tid
    ten = x.raw.tenants
    fam = defaultdict(lambda: defaultdict(set))  # parent -> tenant -> evidence
    for d in x.docs:
        if not d["executed"] or d["type"] not in ("lease", "estoppel", "guaranty", "lease_amendment"):
            continue
        tids = [i for i in d["entity_ids"].split(";") if i in ten]
        if not tids:
            continue
        b = d["body"]
        m = re.search(r'\("Tenant"\), a wholly owned subsidiary of ([^,]+, (?:LLC|Inc\.|L\.P\.|LP|Corp\.))', b)
        if m:
            ev = {"lease": "lease recital", "estoppel": "estoppel", "lease_amendment": "lease recital"}.get(d["type"], d["type"])
            fam[m.group(1).rstrip(".")][tids[0]].add(ev)
        m = re.search(r'([A-Z][^.()]*?, (?:LLC|Inc\.|Corp\.)), a \w+ entity \("Guarantor"\), the parent of', b)
        if m:
            fam[m.group(1).rstrip(".")][tids[0]].add("guaranty")
    by_tax = defaultdict(set)
    by_name = defaultdict(set)
    for t, r in ten.items():
        if r["tax_id"]:
            by_tax[r["tax_id"]].add(t)
        by_name[_norm_name(r["legal_name"])].add(t)
    dups = []
    seen = set()
    for k, ts in list(by_tax.items()) + list(by_name.items()):
        if len(ts) > 1:
            key = tuple(sorted(ts))
            if key in seen:
                continue
            seen.add(key)
            taxes = {ten[t]["tax_id"] for t in ts}
            if len(taxes - {""}) <= 1:
                dups.append(key)
    members = {t for f in fam.values() for t in f}
    look = defaultdict(set)
    for parent, tm in fam.items():
        stem = parent.split()[0].lower()
        for t, r in ten.items():
            if t in members or t in look:
                continue
            if r["legal_name"].lower().startswith(stem + " "):
                look[parent].add(t)
    # same DBA, different tax ids, no documentary link -> distinct entities
    by_dba = defaultdict(set)
    for t, r in ten.items():
        by_dba[r["dba"].strip().lower()].add(t)
    same_dba = [tuple(sorted(ts)) for d, ts in by_dba.items() if d and len(ts) > 1 and len({ten[t]["tax_id"] for t in ts}) == len(ts)
                and not (set(ts) & members) and not any(set(ts) <= set(dd) for dd in dups)]
    x._tid = {"families": {p: {t: sorted(e) for t, e in tm.items()} for p, tm in fam.items()}, "dups": dups,
              "lookalikes": {p: sorted(v) for p, v in look.items()}, "same_dba": same_dba}
    return x._tid


def tenant_exposure(x, tids):
    ctx = x.ctx
    rr = C.rent_roll(x.raw, ctx.latest_rr)
    rent = ZERO
    props, leases = set(), set()
    for r in rr:
        if r["tenant_id"] in tids and r["status"].lower().startswith("occupied"):
            rent += dec(r["monthly_base_rent"]) * 12
            props.add(r["property"])
            leases.add(r["lease_id"])
    ar = ar_od = ar91 = ZERO
    for (t, p), v in ctx.aging.items():
        if t in tids:
            ar += v["total"]
            ar_od += v["total"] - v["current_0_30"]
            ar91 += v["days_91_plus"]
            props.add(p)
            leases |= v["leases"]
    loans = sorted({lid for p in props for lid in ctx.loans_on(p)})
    return {"annual_rent": rent, "ar": ar, "ar_overdue": ar_od, "ar_91": ar91, "props": sorted(props), "leases": sorted(leases),
            "loans": loans, "debt": sum((ctx.bal_today.get(l, ZERO) for l in loans), ZERO),
            "funds": sorted({x.fund_of(p) for p in props if x.fund_of(p)})}


def q40(ctx):
    x = get_x(ctx)
    ti = tenant_identity(x)
    ten = x.raw.tenants
    nums, flags, ents, lines, notflag = [], [], [], [], []
    for parent, tm in sorted(ti["families"].items()):
        if len(tm) < 2 and not any("guaranty" in e for e in tm.values()):
            continue
        e = tenant_exposure(x, set(tm))
        flags += sorted(tm)
        ents += sorted(tm) + e["props"]
        lines.append("Confirmed family %s: %s. Aggregate AR %s, annual base rent %s across %s; loans %s (debt counted once: %s)."
                     % (parent, "; ".join("%s (%s)" % (t, ", ".join(ev)) for t, ev in sorted(tm.items())), q2(e["ar"]), q2(e["annual_rent"]),
                        " ".join(e["props"]), " ".join(e["loans"]), q2(e["debt"])))
        nums.append(num("%s confirmed family members" % parent, len(tm), "count"))
        nums.append(num("%s family gross AR at %s" % (parent, ctx.aging_date), q2(e["ar"]), "USD", True, TOL))
        nums.append(num("%s family annual base rent (rent roll %s)" % (parent, ctx.latest_rr), q2(e["annual_rent"]), "USD", True, TOL))
        lk = ti["lookalikes"].get(parent, [])
        if lk:
            notflag += lk
            lines.append("Look-alikes NOT in the %s family (name stem only, different tax id, no recital/estoppel/guaranty): %s."
                         % (parent, ", ".join("%s %s (%s)" % (t, ten[t]["legal_name"], ten[t]["tax_id"] or "no tax id") for t in lk)))
    for key in ti["dups"]:
        e = tenant_exposure(x, set(key))
        flags += list(key)
        ents += list(key) + e["props"]
        lines.append("Confirmed duplicate identity %s: same tax id %s / name '%s'. Combined AR %s, annual rent %s, %d leases across %s."
                     % (" = ".join(key), ten[key[0]]["tax_id"] or "-", ten[key[0]]["legal_name"], q2(e["ar"]), q2(e["annual_rent"]),
                        len(e["leases"]), " ".join(e["props"])))
        nums.append(num("Duplicate %s combined annual base rent" % "/".join(key), q2(e["annual_rent"]), "USD", True, TOL))
        nums.append(num("Duplicate %s combined leases" % "/".join(key), len(e["leases"]), "count", False))
    for key in ti["same_dba"]:
        if any(ten[t]["legal_name"].split()[0] == ten[key[0]]["legal_name"].split()[0] for t in key):
            notflag += list(key)
            lines.append("Same DBA, different legal entities and tax ids (distinct, not aggregated): %s." % ", ".join(
                "%s %s (%s)" % (t, ten[t]["legal_name"], ten[t]["tax_id"]) for t in key))
    nums.insert(0, num("Confirmed duplicate tenant identities", len(ti["dups"]), "count"))
    return A(nums, ents, flags, " ".join(lines), notflag)


def credit_offsets(x):
    cm = C.credits_by_tenant(x.raw, x.ctx.aging_date)
    un = defaultdict(lambda: ZERO)
    for r in x.raw.multi("receipts", "cash_receipts_*.csv"):
        if date(r["posted_date"]) <= x.ctx.aging_date and not r["reversal_of"]:
            un[r["tenant_id"]] += dec(r["unapplied_amount"])
    return cm, un


def q41(ctx):
    x = get_x(ctx)
    cm, un = credit_offsets(x)
    ta = ctx.tenant_aging()
    rank = sorted(ta.items(), key=lambda kv: (-(kv[1]["total"] - kv[1]["current_0_30"]), kv[0]))[:5]
    ti = tenant_identity(x)
    parent_of = {t: p for p, tm in ti["families"].items() for t in tm}
    nums, ents, lines = [], [], []
    for i, (t, v) in enumerate(rank, 1):
        od = v["total"] - v["current_0_30"]
        nums.append(num("#%d %s gross overdue 31+ days at %s" % (i, t, ctx.aging_date), q2(od), "USD", True, TOL))
        nums.append(num("#%d %s gross AR" % (i, t), q2(v["total"]), "USD", i <= 2, TOL))
        off = cm.get(t, ZERO) + un.get(t, ZERO)
        nums.append(num("#%d %s credit offsets (credit memos + unapplied cash, not netted)" % (i, t), q2(off), "USD", False, TOL))
        props = sorted(v["props"])
        loans = sorted({l for p in props for l in ctx.loans_on(p)})
        ams = sorted({x.am_of(p) for p in props if x.am_of(p)})
        leases = sorted({ls for (tt, p), vv in ctx.aging.items() if tt == t for ls in vv["leases"]})
        ents += [t] + props + leases + loans
        lines.append("#%d %s %s: overdue %s (91+ %s), credits %s/unapplied %s; %s; leases %s; AM %s; loans %s%s"
                     % (i, t, x.raw.tenants.get(t, {}).get("legal_name", ""), q2(od), q2(v["days_91_plus"]), q2(cm.get(t, ZERO)),
                        q2(un.get(t, ZERO)), " ".join(props), " ".join(leases), ", ".join(ams), " ".join(loans),
                        ("; family " + parent_of[t]) if t in parent_of else ""))
    tot = sum((v["total"] - v["current_0_30"] for _, v in rank), ZERO)
    nums.insert(0, num("Top-5 gross overdue (31+) combined", q2(tot), "USD", True, TOL))
    return A(nums, ents, [t for t, _ in rank],
             "Gross AR recomputed from invoices less applied receipts (FIFO by lease) at %s; ranked by gross overdue 31+ days. "
             "Credit memos and unapplied cash are shown separately, never netted. %s" % (ctx.aging_date, " | ".join(lines)))


def abatements(x):
    """{lease_id: {period: monthly base rent}} from executed lease amendments whose field names a month range."""
    mon = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
    out = defaultdict(dict)
    for d in x.docs:
        if d["type"] != "lease_amendment" or not d["executed"]:
            continue
        lid = [i for i in d["entity_ids"].split(";") if i.startswith("L-") and not re.search(r"-A\d+$", i)]
        for c in lease_amend_changes(d):
            m = re.search(r"([a-z]{3})(\d{4}) ([a-z]{3})(\d{4})", c["field"])
            if m and lid:
                p, end = "%s-%02d" % (m.group(2), mon[m.group(1)]), "%s-%02d" % (m.group(4), mon[m.group(3)])
                while p <= end:
                    out[lid[0]][p] = _money(c["current"])
                    p = period_add(p, 1)
    return out


def q50(ctx):
    x = get_x(ctx)
    rr = C.rent_roll(x.raw, ctx.latest_rr)
    by_t = defaultdict(lambda: ZERO)
    leases = defaultdict(list)
    for r in rr:
        if r["status"].lower().startswith("occupied"):
            by_t[r["tenant_id"]] += dec(r["monthly_base_rent"])
            leases[r["tenant_id"]].append(r)
    top, m = sorted(by_t.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    ab = abatements(x)
    start = period_add(x.today.isoformat()[:7], 1) if x.today.day > 1 else x.today.isoformat()[:7]
    start = x.today.isoformat()[:7]  # rent due from the next billing date (Dec 2026 is billed Dec 1 and assumed unpaid)
    e = tenant_exposure(x, {top})
    rec = sum((dec(r["monthly_recoveries"] or "0") for r in leases[top]), ZERO)  # rent incl. recoveries is accepted as an alternate
    nums = [C.alt(num("%s scheduled monthly base rent per rent roll %s (observed)" % (top, ctx.latest_rr), q2(m), "USD", True, TOL), q2(m + rec))]
    for k in (3, 6, 12):
        tot = ZERO
        for i in range(k):
            p = period_add(start, i)
            for r in leases[top]:
                tot += ab.get(r["lease_id"], {}).get(p, dec(r["monthly_base_rent"]))
        nums.append(C.alt(num("%s contractual base rent lost over %d months (after executed abatement; assumption: no payment, no re-leasing, no guaranty recovery)" % (top, k), q2(tot), "USD", True, TOL),
                          q2(tot + rec * k)))
        nums.append(C.alt(num("%s rent-roll rent x %d (ignores abatement)" % (top, k), q2(m * k), "USD", False, TOL), q2((m + rec) * k)))
    nums.append(num("%s existing gross AR at %s (observed)" % (top, ctx.aging_date), q2(e["ar"]), "USD", True, TOL))
    nums.append(num("Recorded debt on affected collateral (counted once)", q2(e["debt"]), "USD", False, TOL))
    ti = tenant_identity(x)
    fam = [p for p, tm in ti["families"].items() if top in tm]
    notes = ("Largest tenant entity by rent-roll scheduled base rent: %s (%s) on %s; loans %s; funds %s. Observed: rent roll, aging, "
             "executed lease amendments. Assumptions: tenant pays nothing from %s, no re-leasing, no guaranty draw, no other family default."
             % (top, x.raw.tenants.get(top, {}).get("legal_name"), " ".join(e["props"]), " ".join(e["loans"]), " ".join(e["funds"]), start))
    if fam:
        fe = tenant_exposure(x, set(ti["families"][fam[0]]))
        notes += " Family %s total annual rent %s (contagion scenario, not assumed)." % (fam[0], q2(fe["annual_rent"]))
    if ab:
        notes += " Executed abatements applied: %s." % ", ".join("%s %s..%s" % (l, min(v), max(v)) for l, v in ab.items())
    return A(nums, [top] + e["props"] + e["leases"] + e["loans"] + e["funds"], [top], notes)


def q56(ctx):
    x = get_x(ctx)
    nums, ents, lines, flags = [], [], [], []
    naive = dedup = naive_r = dedup_r = ZERO
    regb = C.register_balances(x.raw)
    multi = []
    for lid, l in sorted(ctx.loans.items()):
        bal = ctx.bal_today.get(lid, ZERO)
        if bal <= 0 or not l["properties"]:
            continue
        dedup += bal
        naive += bal * len(l["properties"])
        rb = regb.get(lid, bal)
        dedup_r += rb
        naive_r += rb * len(l["properties"])
        if len(l["properties"]) >= 2:
            multi.append(lid)
            reg = x.register.get(lid) or {}
            alloc = reg.get("allocated_amounts", "")
            lines.append("%s secures %s (allocated %s); balance %s counted once" % (lid, " ".join(l["properties"]), alloc, q2(bal)))
            nums.append(num("%s balance counted once (secures %d properties)" % (lid, len(l["properties"])), q2(bal), "USD", False, TOL))
    nums.insert(0, C.alt(num("Recorded property-level debt, deduplicated by loan", q2(dedup), "USD", True, TOL), q2(dedup_r)))
    nums.insert(1, C.alt(num("Naive sum if each collateral property carries the full loan balance", q2(naive), "USD", True, TOL), q2(naive_r)))
    nums.insert(2, C.alt(num("Double count avoided", q2(naive - dedup), "USD", True, TOL), q2(naive_r - dedup_r)))
    # November reported basis: pool loans whose GL books only part of the collateral at the lender's full balance (register),
    # every other loan at its November notes-payable balance; naive = each property linked to the loan in the register OR the
    # executed agreement (LN-17 is linked to TPA-ILC by the register and TPA-GIC by the agreement)
    npm = defaultdict(lambda: ZERO)
    npp = defaultdict(set)
    latest_m = max(r["month"] for r in x.raw.table("debt/notes_payable_monthly"))
    for r in x.raw.table("debt/notes_payable_monthly"):
        if r["month"] == latest_m:
            npm[r["loan_ref"]] += dec(r["balance"])
            if dec(r["balance"]) > 0:
                npp[r["loan_ref"]].add(r["property"])
    dedup_n = naive_n = ZERO
    for lid, b in npm.items():
        if b <= 0:
            continue
        reg_r = x.register.get(lid) or {}
        coll = set((reg_r.get("collateral_codes") or "").split()) | set(ctx.loans.get(lid, {}).get("properties") or [])
        if len(coll) > 1 and len(npp[lid]) < len(coll) and lid in regb:
            b = regb[lid]
        dedup_n += b
        naive_n += b * max(len(coll), 1)
    for i, v in enumerate((dedup_n, naive_n, naive_n - dedup_n)):
        C.alt(nums[i], q2(v))
    lines.insert(0, "GL basis; lender-reported (loan register) basis accepted as alternates: dedup %s, naive %s, avoided %s; November "
                 "reported basis (%s notes payable, pools at lender balance, register or agreement collateral links): dedup %s, naive %s, avoided %s"
                 % (q2(dedup_r), q2(naive_r), q2(naive_r - dedup_r), latest_m, q2(dedup_n), q2(naive_n), q2(naive_n - dedup_n)))
    flags += multi
    ents += multi
    ti = tenant_identity(x)
    for key in ti["dups"]:
        e = tenant_exposure(x, set(key))
        parts = [tenant_exposure(x, {t}) for t in key]
        nums.append(num("Duplicate tenant %s combined annual rent (one obligor)" % "/".join(key), q2(e["annual_rent"]), "USD", True, TOL))
        nums.append(num("Tenant records for one obligor %s" % "/".join(key), len(key), "count", False))
        flags += list(key)
        ents += list(key)
        lines.append("%s are one obligor (tax id %s): exposure %s = %s; the obligor is counted once in tenant counts and concentration"
                     % (" + ".join(key), x.raw.tenants[key[0]]["tax_id"], q2(e["annual_rent"]), " + ".join(str(q2(p["annual_rent"])) for p in parts)))
    return A(nums, ents, flags, "; ".join(lines))

# ----------------------------------------------------------------------------------------------
# Performance & ranking: Q37, Q42, Q54, Q51, Q31, Q60
# ----------------------------------------------------------------------------------------------
def overlap_rank(x, pm):
    rows = []
    for p, m in pm.items():
        sig = {"noi": m["declining"], "delinq": m["rising_delinq"], "roll": m["rollover"]}
        k = sum(sig.values())
        if k < 2:
            continue
        noi_drop = max(m["t3_py"] - m["t3"], ZERO) * 4 if sig["noi"] else ZERO
        ar_up = max(m["ar_61"] - m["ar_61_prev"], ZERO) if sig["delinq"] else ZERO
        roll = m["exp12"] if sig["roll"] else ZERO
        rows.append((p, k, noi_drop, ar_up, roll, sig))
    rows.sort(key=lambda r: (-r[1], -(r[2] + r[3] + r[4]), r[0]))
    return rows


def q37(ctx, pm=None, label="closed"):
    x = get_x(ctx)
    pm = pm or x.pm()
    rows = overlap_rank(x, pm)
    nums, flags, ents, lines = [], [], [], []
    nums.append(num("Properties with all three signals (declining T3 NOI, rising 61+ AR, >=10%% rent expiring in 12 months)", sum(1 for r in rows if r[1] == 3), "count"))
    nums.append(num("Properties with at least two of the three signals", len(rows), "count", False))
    for i, (p, k, nd, au, rl, sig) in enumerate(rows[:10], 1):
        tot = nd + au + rl
        m = pm[p]
        if k == 3:
            flags.append(p)
        ents.append(p)
        nums.append(C.alt(num("#%d %s annualized T3 NOI decline" % (i, p), q2(nd), "USD", k == 3, TOL), q2(nd / 4)))  # T3 change accepted
        nums.append(num("#%d %s increase in 61+ AR (%s -> %s)" % (i, p, m["ar_prev_date"], ctx.aging_date), q2(au), "USD", k == 3, TOL))
        nums.append(num("#%d %s annual base rent expiring within 12 months" % (i, p), q2(rl), "USD", k == 3, TOL))
        lines.append("#%d %s (%d signals): NOI %s%% of driver total, delinquency %s%%, rollover %s%%; T3 %s vs %s; AR61+ %s vs %s; expiring %s%% of rent (%s)"
                     % (i, p, k, pct(nd / tot) if tot else 0, pct(au / tot) if tot else 0, pct(rl / tot) if tot else 0, q2(m["t3"]), q2(m["t3_py"]),
                        q2(m["ar_61"]), q2(m["ar_61_prev"]), pct(m["exp12_share"]), " ".join(m["exp_leases"][:6])))
    return A(nums, ents, flags,
             "Closed-period basis: T3 NOI to %s vs the same T3 a year earlier (decline >5%%, materiality); AR 61+ at %s vs %s (higher than a quarter earlier and >= $25k outstanding); "
             "occupied leases expiring %s..%s per rent roll %s (>=10%% of in-place base rent). Ranked by number of overlapping signals, "
             "then by combined dollar drivers (annualized NOI decline + AR increase + expiring rent). %s"
             % (x.cp, ctx.aging_date, rows and pm[rows[0][0]]["ar_prev_date"], x.today, add_months(x.today, 12), ctx.latest_rr, " | ".join(lines)))


def budget(x):
    if hasattr(x, "_bud"):
        return x._bud
    coa = x.raw.coa
    rows = C.read_csv(os.path.join(x.raw.acc, "budgets", "budget_%s.csv" % x.today.year)) if os.path.exists(os.path.join(x.raw.acc, "budgets", "budget_%s.csv" % x.today.year)) else []
    latest = {}
    for r in rows:
        k = (r["property"], r["month"])
        if k not in latest or r["prepared_date"] > latest[k]:
            latest[k] = r["prepared_date"]
    out = defaultdict(lambda: defaultdict(lambda: ZERO))
    for r in rows:
        if r["prepared_date"] != latest[(r["property"], r["month"])]:
            continue
        a = coa.get(r["account"])
        if not a or a["in_noi"] != "Y":
            continue
        sign = 1 if a["category"] == "Revenue" else -1
        out[(r["property"], r["month"])][a["group"]] += dec(r["amount"]) * sign
    x._bud = out
    return out


def gl_opex_by_acct(x, prop, per):
    out = defaultdict(lambda: ZERO)
    for r in x.raw.multi("gl", "gl_detail_%s.csv" % per):
        a = x.raw.coa.get(r["account"])
        if r["property"] == prop and a and a["in_noi"] == "Y" and a["category"] != "Revenue":
            out[r["account"]] += dec(r["debit"]) - dec(r["credit"])
    return out


def q42(ctx):
    x = get_x(ctx)
    st = x.raw.close_status()
    latest = max(p for p, _ in st)
    open_props = sorted(pr for (p, pr), s in st.items() if p == latest and s != "Closed")
    bud = budget(x)
    pay = defaultdict(int)
    for r in x.raw.table("payables"):
        pay[(r["property"], r["period"])] += 1
    nums = [num("Properties with %s still open" % latest, len(open_props), "count")]
    flags, lines = [], []
    tot_fav = net_var = ZERO
    for p in open_props:
        act = sum(ctx.nbm.get(p, {}).get(latest, {}).values(), ZERO)
        b = sum(bud.get((p, latest), {}).values(), ZERO)
        prior = [period_add(latest, -i) for i in (1, 2, 3)]
        n_now = pay[(p, latest)]
        n_prior = sum(pay[(p, q)] for q in prior) / D(3)
        prev_accts = set.intersection(*[set(k for k, v in gl_opex_by_acct(x, p, q).items() if v) for q in prior])
        now_accts = set(k for k, v in gl_opex_by_acct(x, p, latest).items() if v)
        missing = sorted(prev_accts - now_accts)
        var = act - b
        net_var += var
        if var > 0:
            tot_fav += var
            flags.append((var, p))
        lines.append("%s: %s NOI %s vs budget %s (%s); vendor invoices posted %d vs %.1f/month in prior closed months (%s%%); missing expense accounts %s"
                     % (p, latest, q2(act), q2(b), q2(var), n_now, n_prior, pct(n_now / n_prior) if n_prior else "-", " ".join(missing) or "none"))
    flags = [p for _, p in sorted(flags, key=lambda t: (-t[0], t[1]))]
    nums.append(num("Open properties whose %s NOI beats budget" % latest, len(flags), "count"))
    # primary = sum of favourable variances at the open properties that beat budget; the net over all open properties
    # (favourable minus unfavourable) is an equally fair reading of the question and is accepted as an alternate
    nums.append(C.alt(num("Apparent favourable %s NOI variance at open properties (timing, not performance; sum over properties beating budget)"
                          % latest, q2(tot_fav), "USD", True, max(TOL, 100.0)), q2(net_var)))
    allp = sorted(pr for (p, pr), s in st.items() if p == latest)
    n_open = sum(pay[(p, latest)] for p in open_props)
    n_open_prior = sum(pay[(p, period_add(latest, -1))] for p in open_props)
    if n_open_prior:
        nums.append(num("Vendor invoices posted for %s at open properties as %% of prior month" % latest, pct(D(n_open) / n_open_prior), "pct", False, 5))
    return A(nums, flags + [p for p in open_props if p not in flags], flags,
             "must_flag = open properties whose NOI beats budget, largest favourable variance first. Favourable variance = sum over those "
             "properties (%s); net over all %d open properties = %s (alternate). " % (q2(tot_fav), len(open_props), q2(net_var)) + (
             "Latest period %s; close_calendar status Open for %d of %d properties. Budget = latest %s version per property-month. %s"
             % (latest, len(open_props), len(allp), x.today.year, " | ".join(lines[:40]))))


def q54(ctx):
    x = get_x(ctx)
    st = x.raw.close_status()
    latest = max(p for p, _ in st)
    open_props = sorted(pr for (p, pr), s in st.items() if p == latest and s != "Closed")
    closed_rows = overlap_rank(x, x.pm())
    # 'latest reported' basis: T3 ending the latest period including open months
    saved = x.cp
    x.cp, x._pm = latest, None
    rep = x.pm()
    rep_rows = overlap_rank(x, rep)
    x.cp, x._pm = saved, None
    x.pm()
    cset = {r[0] for r in closed_rows if r[1] == 3}
    rset = {r[0] for r in rep_rows if r[1] == 3}
    nums = [num("Properties whose latest reported period %s is open" % latest, len(open_props), "count"),
            num("Q37 three-signal properties on closed-period basis (T3 to %s)" % saved, len(cset), "count"),
            num("Q37 three-signal properties on latest-reported basis (T3 to %s)" % latest, len(rset), "count", False)]
    drop = sorted(rset - cset)
    add = sorted(cset - rset)
    nov = sum((sum(ctx.nbm.get(p, {}).get(latest, {}).values(), ZERO) for p in open_props), ZERO)
    nums.append(num("NOI recorded in open period %s at open properties (excluded on closed basis)" % latest, q2(nov), "USD", True, max(TOL, 100.0)))
    quota = {"any_of": open_props, "min": min(10, len(open_props))} if open_props else None
    return A(nums, open_props + drop + add, [quota] if quota else [],
             "must_flag = any %d of the %d open properties (quota entry). Closed basis uses periods through %s (all properties closed); "
             "latest reported includes %s, open for %s. Three-signal set only on latest-reported basis: %s; only on closed basis: %s. "
             "Open-period NOI is understated-expense / overstated, so conclusions that rely on %s for open properties change."
             % (quota["min"] if quota else 0, len(open_props), saved, latest, " ".join(open_props) or "none",
                " ".join(drop) or "none", " ".join(add) or "none", latest))


def sofr_now(x):
    """Current 1M Term SOFR implied by floating loans: recorded rate - contractual spread (latest month)."""
    rows = x.raw.table("debt/notes_payable_monthly")
    last = max(r["month"] for r in rows)
    vals = []
    for r in rows:
        l = x.ctx.loans.get(r["loan_ref"])
        if r["month"] == last and l and l["rate"]["type"] == "floating" and l["rate"].get("spread") is not None and dec(r["rate_recorded"]):
            vals.append(dec(r["rate_recorded"]) / 100 - l["rate"]["spread"])
    vals.sort()
    return vals[len(vals) // 2] if vals else D("0.043"), last


def refi_model(x, loans_, rate, ltv, dscr, noi_haircut=ZERO, cost_pct=D("0.01"), amort=30):
    ctx = x.ctx
    out = []
    for l in loans_:
        lid = l["loan_id"]
        bal = ctx.bal_today.get(lid, ZERO)
        props = [p for p in l["properties"] if p in x.props]
        if bal <= 0 or not props:
            continue
        noi = sum((C.noi_total(ctx.nbm, p, window(x.cp, 12)) for p in props), ZERO) * (1 - noi_haircut)
        vals = [x.appraisal(p) for p in props]
        if any(v is None for v in vals):
            continue
        value = sum((dec(v["value"]) for v in vals), ZERO)
        const = C.annual_constant_payment(D(1000000), rate, amort) / D(1000000)
        p_ltv = value * ltv
        p_dscr = noi / (dscr * const) if noi > 0 else ZERO
        proceeds = min(p_ltv, p_dscr)
        need = bal + proceeds * cost_pct
        gap = max(need - proceeds, ZERO)
        out.append({"loan": lid, "props": props, "balance": bal, "noi": noi, "value": value, "p_ltv": p_ltv, "p_dscr": p_dscr,
                    "proceeds": proceeds, "costs": proceeds * cost_pct, "gap": gap, "binding": "LTV" if p_ltv <= p_dscr else "DSCR",
                    "maturity": l["maturity"]})
    out.sort(key=lambda r: (-r["gap"], r["loan"]))
    return out


def q31(ctx):
    x = get_x(ctx)
    sofr, mon = sofr_now(x)
    rate = q4(sofr + D("0.0225"))
    live = [l for l in ctx.loans.values() if ctx.bal_today.get(l["loan_id"], ZERO) > 0 and l["properties"]]
    base = refi_model(x, live, rate, D("0.65"), D("1.25"))
    lenient = {r["loan"]: r for r in refi_model(x, live, rate - D("0.005"), D("0.75"), D("1.20"))}
    gaps = [r for r in base if r["gap"] > 0]
    nums = [num("Implied 1M Term SOFR (%s recorded floating rates less contractual spreads)" % mon, pct(sofr), "pct", True, 0.05),
            num("Loans requiring equity at refinance (65% LTV, 1.25x DSCR, 30-yr amortization, 1% costs)", len(gaps), "count", False),
            num("Total modeled equity required", q2(sum((r["gap"] for r in gaps), ZERO)), "USD", False, max(TOL, 1000.0))]
    flags, lines, ents = [], [], []
    for i, r in enumerate(gaps[:10], 1):
        robust = lenient.get(r["loan"], {}).get("gap", ZERO) > 0
        if robust:
            flags.append(r["loan"])
        ents += [r["loan"]] + r["props"]
        nums.append(num("#%d %s modeled equity required" % (i, r["loan"]), q2(r["gap"]), "USD", False, max(TOL, 1000.0)))
        nums.append(num("#%d %s recorded principal" % (i, r["loan"]), q2(r["balance"]), "USD", robust, TOL))
        lines.append("#%d %s (%s, matures %s): balance %s + costs %s vs proceeds %s (LTV-sized %s on value %s; DSCR-sized %s on T12 NOI %s), binding %s%s"
                     % (i, r["loan"], " ".join(r["props"]), r["maturity"], q2(r["balance"]), q2(r["costs"]), q2(r["proceeds"]), q2(r["p_ltv"]),
                        q2(r["value"]), q2(r["p_dscr"]), q2(r["noi"]), r["binding"], "; shortfall persists at 75%/1.20x" if robust else ""))
    return A(nums, ents, flags,
             "Assumptions (modeled, disclosed): refinance rate = implied SOFR %s%% + 2.25%% = %s%%; max 65%% LTV on latest recorded appraisal; "
             "min 1.25x DSCR on T12 NOI to %s with 30-year amortizing constant; transaction costs 1%% of new loan. Recorded principal = GL "
             "2500/2510/2520 at %s. must_flag = shortfalls that persist under a lenient case (75%% LTV, 1.20x, -50 bps). %s"
             % (pct(sofr), pct(rate), x.cp, x.today, " | ".join(lines)))


def q60(ctx):
    x = get_x(ctx)
    sofr, mon = sofr_now(x)
    rate = q4(sofr + D("0.0225"))
    end = add_months(x.today, 36)
    scope = [l for l in ctx.loans.values() if ctx.bal_today.get(l["loan_id"], ZERO) > 0 and l["properties"] and l["maturity"]
             and date(l["maturity"]) <= end]
    base = refi_model(x, scope, rate, D("0.65"), D("1.25"))
    stress = refi_model(x, scope, rate + D("0.015"), D("0.55"), D("1.35"), D("0.10"))
    NR = len(base) + 1  # loans without a gap are unranked
    rb = {r["loan"]: (i if r["gap"] > 0 else NR) for i, r in enumerate(base, 1)}
    rs = {r["loan"]: (i if r["gap"] > 0 else NR) for i, r in enumerate(stress, 1)}
    gb = {r["loan"]: r["gap"] for r in base}
    gs = {r["loan"]: r for r in stress}
    n_future = sum(1 for l in scope if date(l["maturity"]) > x.today)
    # alternates: excluding the past-due LN-61 (future maturities only), and the loan register view (status active, maturity in
    # the window: adds the zero-balance LN-76)
    n_reg = sum(1 for r in x.register.values() if r["status"] not in ("repaid", "refinanced") and r["maturity_date"] and date(r["maturity_date"]) <= end)
    nums = [C.alt(num("Loans maturing within 36 months in scope", len(base), "count"), n_future, n_reg),
            num("Base-case total equity gap (65% LTV, 1.25x, SOFR+2.25%)", q2(sum(gb.values(), ZERO)), "USD", False, max(TOL, 1000.0)),
            num("Stress-case total equity gap (55% LTV, 1.35x, +150 bps, NOI -10%)", q2(sum((r["gap"] for r in stress), ZERO)), "USD", False, max(TOL, 1000.0)),
            num("Loans with a gap in base case", sum(1 for v in gb.values() if v > 0), "count", False),
            num("Loans with a gap in stress case", sum(1 for r in stress if r["gap"] > 0), "count", False)]
    moves = []
    for lid in rb:
        if rb[lid] < NR or rs[lid] < NR:
            moves.append((rb[lid] - rs[lid], lid))
    moves.sort(key=lambda t: (-t[0], t[1]))
    up = [m for m in moves if m[0] > 0][:5]
    down = [m for m in sorted(moves) if m[0] < 0][:5]
    new_gap = sorted(l for l in rb if gb[l] <= 0 and gs[l]["gap"] > 0)
    flags = new_gap[:10]
    lines = ["%s up %d (rank %s->%d; gap %s->%s; binding %s)" % (l, d, rb[l] if rb[l] < NR else "none", rs[l], q2(gb[l]), q2(gs[l]["gap"]), gs[l]["binding"]) for d, l in up]
    lines += ["%s down %d (rank %d->%s)" % (l, -d, rb[l], rs[l] if rs[l] < NR else "none") for d, l in down]
    for l in new_gap[:10]:
        nums.append(num("%s stress-case equity gap (none in base case)" % l, q2(gs[l]["gap"]), "USD", False, max(TOL, 1000.0)))
    return A(nums, [l for _, l in up + down] + new_gap, flags,
             "Scenario assumptions (modeled): base = implied SOFR %s%% + 2.25%%, 65%% LTV, 1.25x DSCR, 30-yr constant, 1%% costs, T12 NOI to %s; "
             "stress = +150 bps, 55%% LTV, 1.35x DSCR, NOI -10%%. Movers: %s. New gaps under stress: %s."
             % (pct(sofr), x.cp, "; ".join(lines), " ".join(new_gap) or "none"))

# ----------------------------------------------------------------------------------------------
# Governance: Q32 fees, Q33 ownership
# ----------------------------------------------------------------------------------------------
def fee_terms(x):
    out = {}
    for d in x.docs:
        if d["type"] not in ("fund_agreement", "jv_agreement") or not d["executed"]:
            continue
        fund = d["entity_ids"].split(";")[0]
        t = {"doc_id": d["doc_id"]}
        m = re.search(r"Asset Management Fee\. ([0-9.]+)% per annum of ([a-z ]+?)(?:, \*\*not to exceed \$([0-9,.]+) in any calendar year\*\*)?, payable", d["body"])
        if m:
            t["am"] = {"rate": D(m.group(1)) / 100, "basis": m.group(2).strip(), "annual_cap": _money(m.group(3)) if m.group(3) else None}
        m = re.search(r"Construction Management Fee\. ([0-9.]+)% of hard costs(?:, \*\*not to exceed \$([0-9,.]+) per project\*\*)?", d["body"])
        if m:
            t["cm"] = {"rate": D(m.group(1)) / 100, "project_cap": _money(m.group(2)) if m.group(2) else None}
        m = re.search(r"Leasing Fee\. ([0-9.]+)% of first-year base rent", d["body"])
        if m:
            t["lf"] = {"rate": D(m.group(1)) / 100}
        out[fund] = t
    return out


def fund_revenue_by_quarter(x, exclude=("4200", "4150")):
    out = defaultdict(lambda: ZERO)
    for r in x.raw.table("statements/income_statement_fund_monthly"):
        if r["category"] == "Revenue" and r["account"] not in exclude:
            y, m = int(r["month"][:4]), int(r["month"][5:7])
            out[(r["fund"], "%d-Q%d" % (y, (m - 1) // 3 + 1))] += dec(r["amount"])
    return out


def q32(ctx):
    x = get_x(ctx)
    terms = fee_terms(x)
    inv = x.raw.table("fees/fee_invoices")
    alloc = x.raw.table("fees/fee_allocations")
    egr = fund_revenue_by_quarter(x)
    findings, flags, ents, nums = [], [], [], []
    adj_total = ZERO
    ok_caps = []
    # 1) rate / basis type / arithmetic per invoice
    for r in inv:
        t = terms.get(r["fund"], {})
        key = {"Asset management fee": "am", "Construction management fee": "cm", "Leasing fee": "lf"}.get(r["fee_type"])
        tt = t.get(key)
        if not tt:
            continue
        if dec(r["rate"]) != tt["rate"]:
            findings.append("%s rate %s vs agreement %s" % (r["fee_invoice_id"], r["rate"], tt["rate"]))
            flags.append(r["fee_invoice_id"])
        if key == "am" and r["basis_type"] != tt["basis"]:
            ex = q2((dec(r["basis_amount"]) - egr.get((r["fund"], r["quarter"]), ZERO)) * tt["rate"]) if tt["basis"] == "effective gross revenue" else None
            findings.append("%s basis type '%s' vs agreement '%s'" % (r["fee_invoice_id"], r["basis_type"], tt["basis"]))
            flags.append(r["fund"])
    # 2) AM fee on effective gross revenue: billed basis vs fund-statement revenue (ex parking)
    for fund, t in sorted(terms.items()):
        am = t.get("am")
        if not am:
            continue
        if am["basis"] == "effective gross revenue":
            over_q = []
            for r in inv:
                if r["fund"] == fund and r["fee_type"] == "Asset management fee":
                    e = egr.get((fund, r["quarter"]), ZERO)
                    b = dec(r["basis_amount"])
                    if e and b > e * D("1.02"):
                        ov = q2((b - e) * dec(r["rate"]))
                        over_q.append((r["quarter"], b, e, ov, r["fee_invoice_id"]))
            if over_q:
                tot = sum((o[3] for o in over_q), ZERO)
                adj_total += tot
                flags.append(fund)
                ents += [fund] + [o[4] for o in over_q]
                findings.append("%s AM fee basis exceeds effective gross revenue in %s (billed basis vs fund revenue: %s); potential "
                                "over-billing %s" % (fund, ", ".join(o[0] for o in over_q),
                                                     "; ".join("%s %s vs %s" % (o[0], q2(o[1]), q2(o[2])) for o in over_q), q2(tot)))
                nums.append(num("%s asset-management fee potential over-billing (%s)" % (fund, ", ".join(o[0] for o in over_q)), q2(tot), "USD", True, 10000.0))
                nums.append(num("%s quarters billed on an inflated basis" % fund, len(over_q), "count", True))
        if am.get("annual_cap"):
            by_y = defaultdict(lambda: ZERO)
            for r in inv:
                if r["fund"] == fund and r["fee_type"] == "Asset management fee":
                    by_y[r["quarter"][:4]] += dec(r["billed_amount"])
            over = {y: v - am["annual_cap"] for y, v in by_y.items() if v > am["annual_cap"]}
            if over:
                flags.append(fund)
                adj_total += sum(over.values(), ZERO)
                findings.append("%s AM fee exceeds annual cap: %s" % (fund, over))
            else:
                ok_caps.append("%s AM fee within the %s annual cap in every year (%s)" % (fund, q2(am["annual_cap"]), ", ".join("%s %s" % (y, q2(v)) for y, v in sorted(by_y.items()))))
        cm = t.get("cm")
        if cm and cm.get("project_cap"):
            by_job = defaultdict(lambda: ZERO)
            for r in alloc:
                if r["fund"] == fund and r["fee_type"] == "Construction management fee" and r["job_id"]:
                    by_job[(r["job_id"], r["property"])] += dec(r["amount"])
            for (job, prop), v in sorted(by_job.items()):
                if v > cm["project_cap"]:
                    ex = v - cm["project_cap"]
                    adj_total += ex
                    flags.append(job)  # the CM cap breach is the job's; the fund's AM fee may be compliant (separate control)
                    ents += [fund, job, prop]
                    findings.append("%s CM fees on %s (%s) total %s vs %s per-project cap: excess %s" % (fund, job, prop, q2(v), q2(cm["project_cap"]), q2(ex)))
                    nums.append(num("%s CM fee billed above per-project cap on %s" % (fund, job), q2(ex), "USD", True, TOL))
                    nums.append(num("%s total CM fees billed on %s" % (fund, job), q2(v), "USD", False, TOL))
    nums.insert(0, num("Total potential fee adjustment", q2(adj_total), "USD", True, 10000.0))
    return A(nums, ents, flags,
             "Fee terms parsed from executed fund/JV agreements (Article 6/8). Checks: invoice rate and basis type vs agreement; effective "
             "gross revenue basis vs fund income statement revenue (excluding parking and prior-year recovery reconciliation billings) with a 2%% tolerance; annual AM caps; per-project "
             "CM caps (fee_allocations by job). Findings: %s. Controls: %s." % (" | ".join(findings) or "none", "; ".join(ok_caps) or "none"))


def transfers(x):
    out = []
    for d in x.docs:
        if d["type"] not in ("transfer_amendment", "jv_interest_assignment") or not d["executed"]:
            continue
        b = d["body"]
        ids = d["entity_ids"].split(";")
        m = re.search(r"Effective \*\*(\d{4}-\d\d-\d\d)\*\*, (.*?) holds \*\*([0-9.]+%)\*\* of the membership interests in (.*?), transferred from (.*?)\.", b)
        props = [i for i in ids if i in x.props]
        funds = [i for i in ids if i in ("FUND-II", "FUND-III", "CPIF", "JV-NORTHWALL", "JV-TIDEWATER")]
        rec = {"doc_id": d["doc_id"], "type": d["type"], "entity": ids[0], "effective": d["effective_date"], "recorded": d["uploaded_date"],
               "lag": (date(d["uploaded_date"]) - date(d["effective_date"])).days, "props": props, "to_fund": funds[0] if funds else None,
               "text": m.group(0) if m else "; ".join(re.findall(r"Effective \*\*[0-9-]+\*\*, [^.]*?holds \*\*[0-9.]+%\*\*[^.]*", b))}
        if m:
            rec["from"] = m.group(5)
        out.append(rec)
    return out


def q33(ctx):
    x = get_x(ctx)
    tr = transfers(x)
    flags, ents, lines, nums = [], [], [], []
    for t in sorted(tr, key=lambda t: t["effective"]):
        ents += [t["entity"]] + t["props"]
        crosses = t["effective"][:7] != t["recorded"][:7]
        lines.append("%s: %s (effective %s, recorded %s, lag %d days)" % (t["doc_id"], t["text"], t["effective"], t["recorded"], t["lag"]))
        if t["lag"] > 30 and crosses:
            flags.append(t["entity"])
            nums.append(num("%s ownership transfer recorded after legal effective date (days)" % t["entity"], t["lag"], "days", True))
        for p in t["props"]:
            tf = x.fund_of(p)
            if t["to_fund"] and tf and tf != t["to_fund"]:
                flags.append(p)
                lines.append("Tracker Property List shows %s in %s; legal owner since %s is %s" % (p, tf, t["effective"], t["to_fund"]))
    nums.insert(0, num("Executed ownership transfer/assignment documents", len(tr), "count"))
    # intercompany balances that do not net
    ic = x.raw.table("intercompany/intercompany_balances")
    last = max(r["as_of"] for r in ic) if ic else None
    unb = [r for r in ic if r["as_of"] == last and dec(r["difference"]) != 0]
    for r in unb:
        first = min(rr["period"] for rr in ic if rr["entity_id"] == r["entity_id"] and dec(rr["difference"]) != 0)
        flags += [r["entity_id"], r["property"]]
        ents += [r["entity_id"], r["property"], r["counterparty_entity_id"]]
        nums.append(num("%s intercompany %s vs %s unreconciled difference at %s" % (r["entity_id"], r["account"], r["counterparty_entity_id"], last), q2(dec(r["difference"])), "USD", True, TOL))
        lines.append("%s %s payable per property GL %s vs receivable per %s %s: difference %s (non-zero since %s)"
                     % (r["entity_id"], r["account"], r["payable_per_property_gl"], r["counterparty_entity_id"], r["receivable_per_counterparty"], r["difference"], first))
    # 2000 vs 2400 misposting evidence
    for r in unb:
        ap = sum((dec(g["debit"]) for g in x.raw.gl() if g["property"] == r["property"] and g["account"] == "2000" and "HPRP" in (g["description"] or "")), ZERO)
        if ap:
            lines.append("%s: %s of payments to HPRP debited to 2000 Accounts Payable instead of 2400" % (r["property"], q2(ap)))
    return A(nums, ents, flags, " | ".join(lines))


# ----------------------------------------------------------------------------------------------
# Shared: compute.py's portfolio detectors (cached per variant)
# ----------------------------------------------------------------------------------------------
def findings(x):
    if not hasattr(x, "_fs"):
        x._fs = C.all_findings(x.raw, x.ctx)
    return x._fs


def fk(x, kind):
    return [f for f in findings(x) if f["kind"] == kind]


# ----------------------------------------------------------------------------------------------
# Data quality: Q46, Q49, Q52, Q57
# ----------------------------------------------------------------------------------------------
OCC_TOL = D("1.0")  # percentage points between tracker occupancy and rent roll


def rr_presence(x):
    """{period: set(properties)} for every rent-roll file."""
    if not hasattr(x, "_rrp"):
        out = {}
        for f in x.raw.files("rent_roll", "rent_roll_*.csv"):
            per = os.path.basename(f)[10:17]
            out[per] = {r["property"] for r in C.read_csv(f)}
        x._rrp = out
    return x._rrp


def q46(ctx):
    x = get_x(ctx)
    occ = C.occupancy(x.raw, ctx.latest_rr)
    nums, flags, ents, lines = [], [], [], []
    rsf_n = occ_n = st_n = 0
    occ_by = {}
    occ_rows = []  # (age in days, differs from rent roll) for active properties with a rent roll
    unver = 0
    for t in x.pl:
        p = t["property_code"]
        m = x.props.get(p)
        if not m:
            continue
        o = occ.get(p)
        if t["rsf"] and dec(t["rsf"]) != dec(m["rsf"]):
            rsf_n += 1
            flags.append(p)
            rr_sf = o["rentroll_sf"] if o else None
            diff = dec(t["rsf"]) - dec(m["rsf"])
            nums.append(num("%s tracker RSF minus property master RSF" % p, int(diff), "sqft"))
            lines.append("%s RSF: tracker %s vs property master %s vs rent roll %s sf (%s); occupancy on tracker RSF would be %s%% vs %s%%"
                         % (p, t["rsf"], m["rsf"], rr_sf, "tracker overstates" if diff > 0 else "tracker understates",
                            pct(o["occupied_sf"] / dec(t["rsf"])) if o else "-", pct(o["occupied_sf"] / dec(m["rsf"])) if o else "-"))
        if t["status"] == "Active" and m["status"] != "Active":
            st_n += 1
            flags.append(p)
            lines.append("%s status: tracker Active vs property master %s on %s; any tracker-based count/RSF/occupancy includes a sold asset" % (p, m["status"], m["disposition_date"]))
        if m["status"] == "Active" and t["occupancy"]:
            if not o:
                occ_n += 1
                unver += 1
                flags.append(p)
                lines.append("%s occupancy: tracker %s%% as of %s; no rent roll for %s (cannot verify)" % (p, t["occupancy"], t["occupancy_as_of"], ctx.latest_rr))
            else:
                per = t["occupancy_as_of"][:7]
                if per not in occ_by:
                    occ_by[per] = C.occupancy(x.raw, per) if per in rr_presence(x) else {}
                oo = occ_by[per].get(p)
                stale = t["occupancy_as_of"] and date(t["occupancy_as_of"]) < x.today - dt.timedelta(days=95)
                rro = oo["occupancy_master"] * 100 if oo else None
                off = rro is not None and abs(dec(t["occupancy"]) - rro) > OCC_TOL
                age = (x.today - date(t["occupancy_as_of"])).days if t["occupancy_as_of"] else None
                occ_rows.append((age, off))
                if stale or (rro is not None and abs(dec(t["occupancy"]) - rro) > OCC_TOL):
                    occ_n += 1
                    flags.append(p)
                    lines.append("%s occupancy: tracker %s%% as of %s vs rent roll %s %s%%%s" % (p, t["occupancy"], t["occupancy_as_of"], per,
                                 q2(rro) if rro is not None else "-", " (stale > 95 days; latest rent roll %s %s%%)" % (ctx.latest_rr, q2(o["occupancy_master"] * 100)) if stale else ""))
    nums[:0] = [num("Properties with tracker vs property master RSF mismatch", rsf_n, "count"),
                num("Properties with tracker status inconsistent with property master", st_n, "count"),
                C.alt(num("Active properties whose tracker occupancy is stale, unverifiable or differs by > %s pts from the same-month rent roll" % OCC_TOL,
                          occ_n, "count"), *[unver + sum(1 for age, off in occ_rows if off or (age is not None and age > d)) for d in (60, 90, 120)])]
    # the 95-day cutoff is ours, not the question's: counts at 60/90/120 days are alternates (listed when they differ)
    lines.append("stale-cutoff sensitivity: %s" % ", ".join("%dd=%d" % (d, unver + sum(1 for age, off in occ_rows if off or (age is not None and age > d)))
                                                           for d in (60, 90, 95, 120)))
    return A(nums, flags, flags,
             "Sources: tracker Property List, accounting properties.csv (master RSF/status), rent roll %s (occupied sf / master RSF). Rules: any RSF "
             "difference; tracker Active vs master Disposed; tracker occupancy older than 95 days or > %s pts off. Reporting impact: tracker-based "
             "occupancy and RSF-weighted KPIs use the wrong denominator or include sold assets. %s" % (ctx.latest_rr, OCC_TOL, " | ".join(lines)))


def scope_gaps(x):
    """Incomplete / stale / failing extraction scopes, each with the reports that depend on it."""
    ctx = x.ctx
    out = []
    rrp = rr_presence(x)
    pers = sorted(rrp)
    last = pers[-1]
    for p in x.active:
        have = [q for q in pers if p in rrp[q]]
        if have and have[-1] < last:
            out.append({"scope": "rent roll", "keys": [p], "detail": "%s missing from rent roll exports since %s (last delivered %s)" % (p, period_add(have[-1], 1), have[-1]),
                        "depends": "occupancy, WALT, lease expiry/rollover, rent-roll-based scheduled rent and Q37/Q50 rollover signals for %s" % p})
    st = x.raw.close_status()
    lp = max(q for q, _ in st)
    op = sorted(pr for (q, pr), s in st.items() if q == lp and s != "Closed")
    if op:
        out.append({"scope": "GL close", "keys": op, "detail": "%d properties with %s still open (expenses partially posted)" % (len(op), lp),
                    "depends": "%s NOI, budget variance, T3 NOI including %s" % (lp, lp)})
    # loan master stale balances (amortizing loans not updated for > 1 quarter)
    for t in x.lm:
        lid = t["_name"]
        if t["status"] != "Active" or not t["balance_as_of"]:
            continue
        if date(t["balance_as_of"]) < x.today - dt.timedelta(days=120) and t["amortization"] != "Interest only":
            out.append({"scope": "tracker Loan Master", "keys": [lid], "detail": "%s balance as of %s (%s, amortizing); GL balance %s"
                        % (lid, t["balance_as_of"], t["current_balance"], q2(ctx.bal_today.get(lid, ZERO))),
                        "depends": "tracker-based debt outstanding, LTV and maturity schedules for %s" % lid})
    for t in x.pl:
        p = t["property_code"]
        if x.props.get(p, {}).get("status") == "Active" and t["occupancy_as_of"] and date(t["occupancy_as_of"]) < x.today - dt.timedelta(days=95):
            out.append({"scope": "tracker Property List", "keys": [p], "detail": "%s occupancy as of %s" % (p, t["occupancy_as_of"]),
                        "depends": "tracker occupancy dashboards for %s" % p})
        if t["status"] == "Active" and x.props.get(p, {}).get("status") == "Disposed":
            out.append({"scope": "tracker Property List", "keys": [p], "detail": "%s still Active in tracker; disposed %s" % (p, x.props[p]["disposition_date"]),
                        "depends": "tracker property counts, RSF and occupancy totals"})
    return out


def q49(ctx):
    x = get_x(ctx)
    gaps = scope_gaps(x)
    flags = [k for g in gaps if g["scope"] != "GL close" for k in g["keys"]]
    nums = [num("Incomplete, stale or failing source scopes found", len(gaps), "count", False)]
    for g in gaps:
        if g["scope"] == "rent roll":
            nums.append(num("%s months without a rent-roll extract" % g["keys"][0],
                            len([q for q in rr_presence(x) if q > g["detail"].split("last delivered ")[1][:7]]), "count"))
    return A(nums, [k for g in gaps for k in g["keys"]], flags,
             "Scopes checked: monthly rent-roll files per active property, close calendar, tracker Loan Master balance dates (amortizing loans, "
             "> 120 days), tracker Property List occupancy dates (> 95 days) and status. " +
             " | ".join("%s: %s -> affects %s" % (g["scope"], g["detail"], g["depends"]) for g in gaps))


def q52(ctx):
    x = get_x(ctx)
    snaps = C.review_snapshots(x.raw)
    if len(snaps) < 2:
        return A([], [], [], "Fewer than two portfolio review snapshots: comparison not possible.")
    p0, p1 = sorted(snaps)[-2:]
    a, b = snaps[p0], snaps[p1]
    ra = {r["property_code"]: r for r in a["top_risks"]}
    rb = {r["property_code"]: r for r in b["top_risks"]}
    new, gone = sorted(set(rb) - set(ra)), sorted(set(ra) - set(rb))
    ka, kb = a["portfolio_kpis"], b["portfolio_kpis"]
    la, lb = set(ka["loans_maturing_12m"].split()), set(kb["loans_maturing_12m"].split())
    nums = [num("Top-risk properties newly listed in %s review" % p1, len(new), "count"),
            num("Top-risk properties dropped since %s review" % p0, len(gone), "count"),
            num("Change in reported 61+ AR (%s -> %s)" % (p0, p1), q2(dec(kb["ar_61_plus"]) - dec(ka["ar_61_plus"])), "USD", True, TOL),
            num("Change in reported debt maturing within 12 months", q2(dec(kb["debt_maturing_12m"]) - dec(ka["debt_maturing_12m"])), "USD", True, TOL)]
    lines = ["new top risks %s: %s" % (p1, "; ".join("%s (%s)" % (p, rb[p]["issue"]) for p in new) or "none"),
             "dropped: %s" % ("; ".join("%s (was %s)" % (p, ra[p]["issue"]) for p in gone) or "none"),
             "loans added to 12-month maturity list: %s; removed: %s" % (" ".join(sorted(lb - la)) or "none", " ".join(sorted(la - lb)) or "none")]
    flags = []
    # verify notes against executed documents; check maturity list against executed maturities at the package date
    pd_ = date(b["prepared_date"])
    for n in b.get("notes", []):
        for lid in re.findall(r"LN-\d+", n):
            l = ctx.loans.get(lid)
            if l and "extension" in n.lower() and not any(am.get("maturity") for am in l["amendments"]):
                flags.append(lid)
                lines.append("UNSUPPORTED note '%s': no executed extension for %s (executed maturity %s); %s of balance %s should stay on the maturity watch list"
                             % (n, lid, l["maturity"], lid, q2(ctx.bal_today.get(lid, ZERO))))
                nums.append(num("%s balance removed from the watch list by an unsupported note" % lid, q2(ctx.bal_today.get(lid, ZERO)), "USD", True, TOL))
    exp = {lid for lid, l in ctx.loans.items() if l["maturity"] and pd_ < date(l["maturity"]) <= add_months(pd_, 12) and ctx.bal_today.get(lid, ZERO) > 0}
    missing = sorted(exp - lb)
    if missing:
        flags += missing
        lines.append("loans maturing within 12 months of %s per executed documents but absent from the %s list: %s" % (pd_, p1, " ".join(missing)))
    dq = scope_gaps(x)
    lines.append("unresolved data-quality: " + "; ".join(g["detail"] for g in dq if g["scope"] != "GL close"))
    flags += [k for g in dq if g["scope"] == "rent roll" for k in g["keys"]]
    return A(nums, new + gone + flags, flags, "Comparable snapshots: tracker portfolio_review_%s vs _%s. " % (p0, p1) + " | ".join(lines))


def q57(ctx):
    x = get_x(ctx)
    lines, flags, nums = [], [], []
    unsup = []
    for g in scope_gaps(x):
        if g["scope"] == "rent roll":
            unsup.append(("%s after %s" % (g["depends"], g["detail"]), g["keys"]))
    for f in fk(x, "review_snapshot_note_unsupported") + fk(x, "pipeline_unsupported") + fk(x, "tracker_watchlist_note"):
        unsup.append((f["detail"], sorted(f["keys"])))
    for lid, l in ctx.loans.items():
        t = x.lm_by.get(lid)
        if t and t["maturity"] and l["maturity"] and t["maturity"] != l["maturity"] and ctx.bal_today.get(lid, ZERO) > 0:
            unsup.append(("tracker maturity %s for %s has no executed document (executed %s)" % (t["maturity"], lid, l["maturity"]), [lid]))
    for f in fk(x, "maturity_passed_no_evidence"):
        unsup.append(("status of %s after maturity (repaid/extended/outstanding) cannot be established: %s" % (sorted(f["keys"])[0], f["detail"]), sorted(f["keys"])))
    for d, ks in unsup:
        flags += [k for k in ks if re.match(r"^(LN-\d+|[A-Z]{3}-[A-Z]{3}|L-[A-Z]{3}-[A-Z]{3}-\d+|T-\d+)$", k)]
    nums.append(num("Conclusions found unsupported by documents, periods or fields", len(unsup), "count", False))
    # verified-only re-run: 12-month maturities with executed docs only
    m12 = [lid for lid, l in ctx.loans.items() if l["maturity"] and x.today < date(l["maturity"]) <= add_months(x.today, 12) and ctx.bal_today.get(lid, ZERO) > 0]
    nums.append(num("Loans maturing within 12 months (executed documents only)", len(m12), "count"))
    nums.append(num("Recorded principal maturing within 12 months (executed documents only)", q2(sum((ctx.bal_today[l] for l in m12), ZERO)), "USD", True, TOL))
    return A(nums, flags, flags, "Unsupported: " + " | ".join(d for d, _ in unsup) +
             ". Verified-only re-run uses executed documents, GL balances and closed periods through %s; tracker notes and missing rent-roll months are excluded." % x.cp)


# ----------------------------------------------------------------------------------------------
# Patterns and history: Q34, Q35, Q44, Q45
# ----------------------------------------------------------------------------------------------
SIR_MIN = D("1.5")      # standardized incident ratio that counts as a cluster
SIR_MIN_N = 30          # minimum observed incidents for a cluster to be reported


def age_band(yb):
    y = int(yb)
    return "pre-1990" if y < 1990 else "1990-2004" if y < 2005 else "2005+"


def q34(ctx):
    x = get_x(ctx)
    items, _ = board(x.raw, "operations_incidents")
    start = "%d-01-01" % (x.today.year - 1)
    inc = [i for i in items if i["incident_date"] >= start and i["incident_date"] <= x.today.isoformat()]
    # exposure: active properties (one property-period each); pm firm per property from the Property List
    stratum = {p: (x.props[p]["type"], age_band(x.props[p]["year_built"])) for p in x.active}
    firm = {p: (x.pl_by.get(p) or {}).get("pm_firm") or "" for p in x.active}
    n_by_p = defaultdict(int)
    for i in inc:
        if i["property_code"] in stratum:
            n_by_p[i["property_code"]] += 1
    s_n, s_props = defaultdict(int), defaultdict(int)
    for p in x.active:
        s_n[stratum[p]] += n_by_p[p]
        s_props[stratum[p]] += 1
    s_rate = {s: D(s_n[s]) / s_props[s] for s in s_props}

    def sir(group_of):
        obs, exp = defaultdict(int), defaultdict(lambda: ZERO)
        for p in x.active:
            g = group_of(p)
            obs[g] += n_by_p[p]
            exp[g] += s_rate[stratum[p]]
        return {g: (obs[g], exp[g], (D(obs[g]) / exp[g]) if exp[g] else None) for g in obs}

    dims = {"pm_firm": lambda p: firm[p], "market": lambda p: x.props[p]["market"],
            "asset_manager": lambda p: x.am_of(p), "age band": lambda p: stratum[p][1]}
    nums, flags, lines, notflag = [], [], [], []
    for dname, fn in dims.items():
        for g, (o, e, r) in sorted(sir(fn).items(), key=lambda kv: -(kv[1][2] or 0)):
            if r is not None and r >= SIR_MIN and o >= SIR_MIN_N and dname != "age band":
                # vendor concentration within the cluster vs elsewhere
                vend = defaultdict(int)
                cats = defaultdict(int)
                for i in inc:
                    p = i["property_code"]
                    if p in stratum and fn(p) == g:
                        vend[(i["vendor_id"], i["vendor"])] += 1
                        cats[i["category"]] += 1
                top_v = max(vend.items(), key=lambda kv: kv[1]) if vend else None
                elsewhere = sum(1 for i in inc if i["vendor_id"] == (top_v[0][0] if top_v else None) and i["property_code"] in stratum and fn(i["property_code"]) != g)
                pm_ids = sorted({i["pm_firm"] for i in inc if i["property_code"] in stratum and fn(i["property_code"]) == g})
                flags.append(g)
                if top_v:
                    flags.append(top_v[0][0])
                nums.append(num("%s '%s' standardized incident ratio (type x age-band adjusted)" % (dname, g), q2(r), "x", True, 0.15))
                nums.append(num("%s '%s' incidents since %s (observed / expected %s)" % (dname, g, start, q2(e)), o, "count", False))
                lines.append("%s %s: %d incidents vs %s expected from portfolio rates for its type/age mix (SIR %s); top vendor %s %s (%d here, %d elsewhere); "
                             "top categories %s" % (dname, g, o, q2(e), q2(r), top_v[0][0] if top_v else "-", top_v[0][1] if top_v else "",
                                                    top_v[1] if top_v else 0, elsewhere,
                                                    ", ".join("%s %d" % kv for kv in sorted(cats.items(), key=lambda kv: -kv[1])[:4])))
    ab = sir(dims["age band"])
    lines.append("Confounder: crude incident rates by age band " + ", ".join("%s %s/property" % (g, q2(D(o) / max(1, sum(1 for p in x.active if stratum[p][1] == g))))
                                                                        for g, (o, e, r) in sorted(ab.items())))
    nums.insert(0, num("Incidents since %s at active properties" % start, len(inc), "count", False))
    nums.insert(1, num("Clusters with SIR >= %s and >= %d incidents" % (SIR_MIN, SIR_MIN_N), sum(1 for n_ in nums if n_["unit"] == "x"), "count"))
    return A(nums, flags, flags,
             "Method: incidents %s..%s from tracker Operations Incidents; expected counts by indirect standardization on property type x building-age "
             "band (portfolio rates), so mix does not create a cluster. Threshold SIR >= %s with >= %d incidents. Association only: no causation "
             "or individual fault is established. %s" % (start, x.today, SIR_MIN, SIR_MIN_N, " | ".join(lines)), notflag)


def memo_tables(x):
    if hasattr(x, "_memos"):
        return x._memos
    acq, disp = {}, {}
    for d in x.docs:
        if d["type"] != "ic_memo" or not d["executed"]:
            continue
        prop = d["entity_ids"].split(";")[0]
        b = d["body"]
        m = re.search(r"Sell .*? for \$([0-9,.]+), estimated selling costs \$([0-9,.]+), closing (\d{4}-\d\d-\d\d)", b)
        if m:
            disp[prop] = {"price": _money(m.group(1)), "costs": _money(m.group(2)), "closing": m.group(3), "doc_id": d["doc_id"]}
            continue
        a = {k.strip(): v.strip() for k, v in re.findall(r"^\| ([^|]+?) \| ([^|]+?) \|$", b, re.M)}
        if "Purchase price" in a:
            a["_doc"] = d["doc_id"]
            acq[prop] = a
    x._memos = (acq, disp)
    return x._memos


def _n(s):
    return D(re.sub(r"[^0-9.\-]", "", s)) if s and re.search(r"\d", s) else None


def basis_rows(x, prop, on=None):
    on = (on or x.today).isoformat()
    return [r for r in x.raw.table("capital/basis_ledger") if r["property"] == prop and r["recorded_date"] <= on]



def ic_vs_actual(x):
    """Held assets with an acquisition IC memo and >= 3 years of ownership: four tests vs underwriting."""
    ctx = x.ctx
    acq, _ = memo_tables(x)
    occ = C.occupancy(x.raw, ctx.latest_rr)
    out = {}
    for p in x.active:
        a = acq.get(p)
        if not a:
            continue
        ad = date(x.props[p]["acquisition_date"])
        yrs = (x.today - ad).days / 365.25
        if yrs < 3:
            continue
        k = min(int(yrs), 5)
        ic_noi = _n(a.get("Year-%d NOI" % k))
        t12 = C.noi_total(ctx.nbm, p, window(x.cp, 12))
        stab = _n(a.get("Stabilized occupancy"))
        o = occ.get(p)
        act_occ = o["occupancy_master"] * 100 if o else None
        capb = _n(a.get("Capex budget"))
        capex = sum((dec(b["amount"]) for b in basis_rows(x, p) if not b["event"].startswith("Acquisition")), ZERO)
        ec = _n(a.get("Exit cap rate"))
        ap = x.appraisal(p)
        cap = dec(ap["cap_rate"]) if ap else None
        tests = {"NOI": (ic_noi is not None and t12 < ic_noi * D("0.90"), "T12 %s vs IC year-%d %s" % (q2(t12), k, ic_noi)),
                 "occupancy": (stab is not None and act_occ is not None and act_occ < stab - 5, "%s%% vs IC %s%%" % (q2(act_occ) if act_occ is not None else "-", stab)),
                 "capex": (capb is not None and capex > capb * D("1.10"), "%s vs IC budget %s" % (q2(capex), capb)),
                 "cap rate": (ec is not None and cap is not None and cap > ec, "appraisal cap %s%% vs IC exit cap %s%%" % (cap, ec))}
        out[p] = {"misses": sum(1 for v in tests.values() if v[0]), "tests": tests, "doc": a["_doc"], "years": yrs}
    return out

def q35(ctx):
    x = get_x(ctx)
    acq, disp = memo_tables(x)
    sold = sorted((p for p, r in x.props.items() if r["status"] == "Disposed"), key=lambda p: x.props[p]["disposition_date"])
    nums, lines, ents, missing = [], [], [], []
    shortfalls = []
    for p in sold:
        r = x.props[p]
        rows = [b for b in basis_rows(x, p) if "Disposal" not in b["event"]]
        acq_cost = sum((dec(b["amount"]) for b in rows if b["event"].startswith("Acquisition")), ZERO)
        capex = sum((dec(b["amount"]) for b in rows if not b["event"].startswith("Acquisition")), ZERO)
        basis = acq_cost + capex
        dm = disp.get(p)
        am = acq.get(p)
        loan = next((l for l in x.register.values() if l["borrower_entity_id"] == r["owner_entity_id"] and l["status"] in ("repaid", "refinanced")), None)
        if not dm:
            missing.append("%s: no disposition memo" % p)
            continue
        net = dm["price"] - dm["costs"]
        hold = D((date(r["disposition_date"]) - date(r["acquisition_date"])).days) / D("365.25")
        gain = net - basis
        lev = dec(loan["original_amount"]) if loan else ZERO
        eq = basis - lev
        em = (net - lev) / eq if eq > 0 else None
        uw_exit = None
        if am:
            hp = int(_n(am.get("Hold period")) or 0)
            yrs = [_n(am.get("Year-%d NOI" % k)) for k in range(1, 6)]
            fwd = yrs[min(max(int(hold), 1), 5) - 1]
            ec = _n(am.get("Exit cap rate"))
            if fwd and ec:
                uw_exit = fwd / (ec / 100)
            capb = _n(am.get("Capex budget"))
        ents.append(p)
        nums.append(num("%s net sale proceeds minus total basis (acquisition + capitalized costs)" % p, q2(gain), "USD", True, TOL))
        nums.append(num("%s hold period (years)" % p, float(q2(hold)), "count", False, 0.05))
        if em is not None:
            nums.append(num("%s equity multiple before operating cash flow and interest (loan %s at par)" % (p, loan["loan_ref"]), float(q2(em)), "x", False, 0.05))
        line = "%s (%s): acquired %s, sold %s (%s yrs vs IC hold %s); basis %s (acq %s + capex %s%s); net sale %s (price %s - costs %s); gain %s" % (
            p, r["type"], r["acquisition_date"], r["disposition_date"], q2(hold), am.get("Hold period") if am else "?", q2(basis), q2(acq_cost), q2(capex),
            " vs IC capex budget %s" % q2(capb) if am and capb else "", q2(net), q2(dm["price"]), q2(dm["costs"]), q2(gain))
        if uw_exit:
            diff = dm["price"] - uw_exit
            shortfalls.append(diff / uw_exit)
            line += "; underwritten exit value (IC NOI year %d / IC exit cap) %s vs price %s (%s%%)" % (min(max(int(hold), 1), 5), q2(uw_exit), q2(dm["price"]), pct(diff / uw_exit))
        if not am:
            missing.append("%s: no acquisition IC memo" % p)
        if date(r["acquisition_date"]) < date("2023-12-01"):
            missing.append("%s: operating NOI and interest before 2023-12 (GL history starts 2023-12)" % p)
        lines.append(line)
    nums.insert(0, num("Dispositions reviewed", len(sold), "count"))
    if shortfalls:
        nums.append(num("Median sale price vs underwritten exit value", pct(sorted(shortfalls)[len(shortfalls) // 2]), "pct", False, 1))
    iv = ic_vs_actual(x)
    failed = sorted((p for p, v in iv.items() if v["misses"] >= 3), key=lambda p: -iv[p]["misses"])
    met = sorted(p for p, v in iv.items() if not any(v["tests"][k][0] for k in ("NOI", "occupancy", "capex")))
    nums.append(num("Held acquisitions (>= 3 years) missing underwriting on >= 3 of 4 tests", len(failed), "count"))
    nums.append(num("Held acquisitions meeting underwriting on NOI, occupancy and capex (cap rate is market-driven)", len(met), "count", False))
    lines.append("Held acquisitions vs IC (tests: T12 NOI < 90%% of IC NOI for the year held; occupancy > 5 pts below stabilized; capex > 110%% of "
                 "budget; latest appraisal cap above IC exit cap): FAILED %s; MET %s" % (
                     "; ".join("%s (%s)" % (p, ", ".join("%s %s" % (k, v[1]) for k, v in iv[p]["tests"].items() if v[0])) for p in failed), " ".join(met)))
    return A(nums, failed + ents, failed, "Realized = disposition memo price less selling costs vs basis ledger (acquisition allocation incl. closing costs + capitalized "
             "improvements). Leverage: original amount of the repaid property loan (register), treated at par. Levered IRR not computable: %s. %s"
             % ("; ".join(missing[:20]) or "none", " | ".join(lines)), met)


def q44(ctx):
    x = get_x(ctx)
    acq, _ = memo_tables(x)
    rows = []
    cp = x.cp
    for p in x.active:
        br = basis_rows(x, p)
        close = sum((dec(b["amount"]) for b in br if b["event"].startswith("Acquisition")), ZERO)
        cur = sum((dec(b["amount"]) for b in br), ZERO)
        inc = cur - close
        t12 = C.noi_total(ctx.nbm, p, window(cp, 12))
        t12p = C.noi_total(ctx.nbm, p, window(period_add(cp, -12), 12))
        y1 = _n(acq.get(p, {}).get("Year-1 NOI")) if p in acq else None
        base_noi = y1 if y1 is not None else t12p
        dnoi = t12 - base_noi
        rows.append((p, close, cur, inc, t12, t12p, y1, dnoi))
    cand = [r for r in rows if r[3] > 0 and r[7] <= 0]
    cand.sort(key=lambda r: -r[3])
    # "no improvement" under the other common baseline (prior T12, which the GL supports for every asset)
    alt_set = {r[0] for r in rows if r[3] > 0 and r[4] - r[5] <= 0}
    robust = [r for r in cand if r[0] in alt_set]
    nums = [num("Assets with basis growth since closing and no stabilized NOI improvement", len(cand), "count", False)]
    nums[0]["alternates"] = sorted({len(alt_set), len(robust), len(alt_set | {r[0] for r in cand})} - {len(cand)})
    lines, flags = [], []
    top_robust = [r[0] for r in robust[:5]]
    for i, (p, close, cur, inc, t12, t12p, y1, dnoi) in enumerate(cand[:10], 1):
        req = p in top_robust
        if req:
            flags.append(p)
        nums.append(num("#%d %s basis increase since closing" % (i, p), q2(inc), "USD", req, TOL))
        nums.append(num("#%d %s T12 NOI to %s" % (i, p, cp), q2(t12), "USD", req, TOL))
        lines.append("#%d %s: closing basis %s -> current %s (+%s, %s%%); T12 NOI %s vs %s %s (prior T12 %s)" % (
            i, p, q2(close), q2(cur), q2(inc), pct(inc / close) if close else "-", q2(t12), "IC Year-1 NOI" if y1 is not None else "prior T12",
            q2(y1 if y1 is not None else t12p), q2(t12p)))
    return A(nums, [r[0] for r in cand[:10]], flags,
             "Basis = basis ledger recorded by %s (closing = acquisition allocation incl. closing costs). Stabilized NOI = T12 NOI to the latest closed "
             "period %s, compared with the IC memo Year-1 NOI (the only NOI at closing; GL history starts 2023-12) or the prior T12 when no memo. "
             "Ranked by basis increase among assets whose NOI did not improve. Required/must_flag only where NOI also did not improve vs the "
             "prior T12 (the baseline is the investigator's choice; IC Year-1 NOI is underwritten, not actual): %s. Limitations: T12 includes "
             "lease-up/downtime. %s" % (x.today, cp, " ".join(top_robust) or "none", " | ".join(lines)))


def q45(ctx):
    a = q45_window(ctx, 12)
    other = {m: q45_window(ctx, m) for m in (6, 18, 24)}
    a["numbers"][0]["alternates"] = sorted({o["numbers"][0]["value"] for o in other.values()} - {a["numbers"][0]["value"]})
    core = [p for p in a["must_flag"] if p in other[6]["must_flag"]] or a["must_flag"]
    a["may_flag"] = [p for p in a["must_flag"] if p not in core]
    a["must_flag"] = core
    a["notes"] += " | 'Near-term' is not fixed by the question: counts for 6/18/24-month windows are accepted (%s); must_flag = items " \
                  "that qualify in both the 6- and 12-month windows." % ", ".join("%dm=%s" % (m, o["numbers"][0]["value"]) for m, o in other.items())
    return a


def q45_window(ctx, months):
    x = get_x(ctx)
    end = add_months(x.today, months)
    proj = defaultdict(list)
    seen = set()
    for r in x.raw.table("capital/job_cost_lines"):
        if r["status"] != "Complete" and r["job_id"] not in seen:
            seen.add(r["job_id"])
            proj[r["property"]].append((r["forecast_completion"], "%s %s (%s; forecast completion %s, planned %s)" % (r["job_id"], r["status"], r["job_name"][:60], r["forecast_completion"], r["planned_completion"]), r["job_id"]))
    leases = defaultdict(list)
    for r in C.rent_roll(x.raw, ctx.latest_rr):
        if r["status"].lower().startswith("occupied") and r["lease_to"] and x.today < date(r["lease_to"]) <= end:
            leases[r["property"]].append((r["lease_to"], "lease %s %s expires %s (annual rent %s)" % (r["lease_id"], r["tenant_name"], r["lease_to"], q2(dec(r["monthly_base_rent"]) * 12)), r["lease_id"]))
    caps = x.rate_caps()
    debt = defaultdict(list)
    for lid, l in ctx.loans.items():
        if ctx.bal_today.get(lid, ZERO) <= 0:
            continue
        evs = []
        if l["maturity"] and x.today < date(l["maturity"]) <= end:
            evs.append((l["maturity"], "%s matures %s (balance %s)" % (lid, l["maturity"], q2(ctx.bal_today[lid]))))
        e = l.get("extension")
        if e and not any(a.get("maturity") for a in l["amendments"]) and x.today <= date(e["notice_close"]) <= end:
            evs.append((e["notice_close"], "%s extension notice window closes %s" % (lid, e["notice_close"])))
        c = caps.get(lid)
        if c and x.today < date(c["expiry"]) <= end:
            evs.append((c["expiry"], "%s rate cap expires %s" % (lid, c["expiry"])))
        for p in l["properties"]:
            debt[p] += [(d, s, lid) for d, s in evs]
    hit = sorted(p for p in x.active if proj.get(p) and leases.get(p) and debt.get(p))
    reg = []
    for p in hit:
        for d, s, k in proj[p] + leases[p] + debt[p]:
            reg.append((d, p, s))
    reg.sort()
    nums = [num("Properties with an unresolved capital project, a lease expiring and a debt deadline within %d months" % months, len(hit), "count")]
    for p in hit:
        nums.append(num("%s dated actions in the register" % p, len(proj[p]) + len(leases[p]) + len(debt[p]), "count", False))
    ents = hit + [k for p in hit for _, _, k in proj[p] + debt[p]]
    hflags = hit + [k for p in hit for _, _, k in proj[p]]  # loans stay entities: the property is the action unit
    return A(nums, ents, hflags, "Window %s..%s. Unresolved project = job_cost_lines status not Complete; lease obligation = occupied lease expiring "
             "(rent roll %s); debt deadline = executed maturity, open extension notice window close or executed rate-cap expiry. Register: %s"
             % (x.today, end, ctx.latest_rr, " | ".join("%s %s: %s" % r for r in reg)))


# ----------------------------------------------------------------------------------------------
# Revenue bridge, priorities, synthesis, reproduction, as-of, access: Q43, Q51, Q36, Q53, Q55, Q59
# ----------------------------------------------------------------------------------------------
UNEXPLAINED_MIN = D("25000")   # materiality for an unexplained revenue change (also >= 2% of prior revenue)
CONTROL_KINDS = {"covenant_ok", "chronic_late_fully_collected", "extension_window_later", "lookalike_not_confirmed", "construction_funded_ok",
                 "ic_underwriting_met", "ic_underwriting_mixed", "same_dba_distinct_entities", "duplicate_charge_credited", "corporate_family_confirmed"}


def gl_rev(x, periods):
    out = defaultdict(lambda: defaultdict(lambda: ZERO))
    ps = set(periods)
    for r in x.raw.gl():
        if r["period"] in ps and r["account"][:1] == "4":
            a = x.raw.coa.get(r["account"])
            if a and a["category"] == "Revenue":
                out[r["property"]][r["account"]] += dec(r["credit"]) - dec(r["debit"])
    return out


def q43(ctx):
    x = get_x(ctx)
    cur, pri = window(x.cp, 3), window(period_add(x.cp, -12), 3)
    cs, ps = set(cur), set(pri)
    gc, gp = gl_rev(x, cur), gl_rev(x, pri)
    lease_meta = {r["lease_id"]: r for r in x.raw.table("leases")}
    lc = C.lease_contracts(x.raw)
    billed = defaultdict(lambda: [ZERO, ZERO])   # lease -> [prior, current] base rent (4000) + abatements (4010)
    prop_of = {}
    for r in x.raw.multi("invoices", "tenant_invoices_*.csv"):
        if r["account"] in ("4000", "4010") and (r["period"] in cs or r["period"] in ps):
            billed[r["lease_id"]][1 if r["period"] in cs else 0] += dec(r["amount"])
            prop_of[r["lease_id"]] = r["property"]
    end_cur = month_end(int(cur[-1][:4]), int(cur[-1][5:]))
    start_cur = date(cur[0] + "-01")
    ev = defaultdict(lambda: defaultdict(lambda: ZERO))
    detail = defaultdict(list)
    for lid, (b0, b1) in billed.items():
        p = prop_of[lid]
        m = lease_meta.get(lid, {})
        c = lc.get(lid)
        dlt = b1 - b0
        if not dlt:
            continue
        if b0 == 0:
            ok = m.get("start") and date(m["start"]) <= end_cur
            ev[p]["lease starts" if ok else "unexplained"] += dlt
        elif b1 == 0:
            gone = m.get("move_out") or m.get("end")
            ok = gone and date(gone) < start_cur or m.get("status") in ("Expired", "Terminated")
            ev[p]["expirations" if ok else "unexplained"] += dlt
            if not ok:
                detail[p].append("%s billing stopped while lease %s" % (lid, m.get("status", "?")))
        else:
            exp = ZERO
            if c:
                g1 = sum((contract_or_zero(c, q)[1] for q in cur), ZERO)
                g0 = sum((contract_or_zero(c, q)[1] for q in pri), ZERO)
                exp = g1 - g0
            ev[p]["escalations/concessions"] += exp
            res = dlt - exp
            if abs(res) >= 1:
                ev[p]["unexplained"] += res
                detail[p].append("%s billed %s vs contract change %s" % (lid, q2(dlt), q2(exp)))
    rows = []
    for p in x.active:
        c, o = gc.get(p, {}), gp.get(p, {})
        d = lambda accts: sum((c.get(a, ZERO) - o.get(a, ZERO) for a in accts), ZERO)
        tot = d(set(c) | set(o))
        rent_gl = d(["4000", "4010"])
        inv_d = sum((sum(billed[l][1] - billed[l][0] for l in billed if prop_of[l] == p and True) for _ in [0]), ZERO)
        gl_only = rent_gl - inv_d   # manual / one-time GL postings to rent accounts not on invoices
        one = d(["4400", "4150"])
        other = tot - rent_gl - one
        e = ev[p]
        unexpl = e["unexplained"] + gl_only
        prior = sum(o.values(), ZERO)
        rows.append((p, tot, e["lease starts"], e["expirations"], e["escalations/concessions"], one, other, gl_only, unexpl, prior))
    flagged = [r for r in rows if abs(r[8]) >= max(UNEXPLAINED_MIN, abs(r[9]) * D("0.02"))]
    flagged.sort(key=lambda r: -abs(r[8]))
    nums = [num("Properties with a material unexplained revenue change", len(flagged), "count")]
    for i, r in enumerate(flagged[:10], 1):
        nums.append(num("%s unexplained revenue change (T3 %s vs T3 %s)" % (r[0], cur[-1], pri[-1]), q2(r[8]), "USD", i <= 5, TOL))
    lines = []
    for r in flagged[:10] + sorted(rows, key=lambda r: -abs(r[1]))[:10]:
        lines.append("%s: change %s = starts %s + expirations %s + escalations/concessions %s + one-time (4400/4150) %s + recoveries/other %s; "
                     "unexplained %s (incl. GL-only rent postings %s)%s" % (r[0], q2(r[1]), q2(r[2]), q2(r[3]), q2(r[4]), q2(r[5]), q2(r[6]), q2(r[8]), q2(r[7]),
                                                                            " [" + "; ".join(detail[r[0]][:3]) + "]" if detail[r[0]] else ""))
    return A(nums, [r[0] for r in flagged], [r[0] for r in flagged[:10]],
             "Bridge of GL revenue, T3 to %s vs the same T3 a year earlier, built lease by lease from tenant invoices (4000/4010). Explained: lease "
             "starts (billing begins, lease start on record), expirations (billing ends after recorded end/move-out), escalations/concessions "
             "(change matches executed lease schedule/abatement terms), one-time postings (4400 termination fees, 4150 reconciliation billings). "
             "Unexplained: billing changes not matched by a lease event or contract term, plus GL rent postings with no invoice. Material if "
             ">= $25,000 and >= 2%% of prior T3 revenue. %s" % (x.cp, " | ".join(dict.fromkeys(lines))))


def contract_or_zero(c, per):
    g, n = C.contract_rent(c, per)
    end = c.get("end")
    if g is None or (c.get("start") and per + "-01" < c["start"][:8] + "01") or (end and per + "-01" > end):
        return ZERO, ZERO
    return g, n


def signal_table(x):
    """{prop: {signal: (amount, evidence)}} from verified sources only."""
    ctx = x.ctx
    pm = x.pm()
    sig = defaultdict(dict)
    for p, m in pm.items():
        if m["declining"]:
            sig[p]["T3 NOI decline >5%"] = (max(m["t3_py"] - m["t3"], ZERO) * 4, "T3 %s vs %s" % (q2(m["t3"]), q2(m["t3_py"])))
        if m["arrears"]:
            sig[p]["61+ AR >= $100k"] = (m["ar_61"], "61+ AR %s at %s" % (q2(m["ar_61"]), ctx.aging_date))
        if m["rollover"]:
            sig[p]["rollover >= 10% in 12m"] = (m["exp12"], "expiring rent %s" % q2(m["exp12"]))
    for lid, l in ctx.loans.items():
        b = ctx.bal_today.get(lid, ZERO)
        if b > 0 and l["maturity"] and date(l["maturity"]) <= add_months(x.today, 12):
            for p in l["properties"]:
                sig[p]["debt maturing/matured within 12m"] = (b, "%s %s balance %s" % (lid, l["maturity"], q2(b)))
    for f in findings(x):
        if f["kind"] in CONTROL_KINDS or not f.get("property"):
            props = [k for k in f["keys"] if k in x.props] if f["kind"] not in CONTROL_KINDS else []
        else:
            props = [f["property"]]
        for p in props:
            if p in pm:
                sig[p][f["kind"].replace("_", " ")] = (D(f["amount"]) if f["amount"] is not None else ZERO, f["detail"][:120])
    return sig


def q51(ctx):
    x = get_x(ctx)
    sig = signal_table(x)
    rank = sorted(sig.items(), key=lambda kv: (-len(kv[1]), -sum((a for a, _ in kv[1].values()), ZERO), kv[0]))[:5]
    nums, lines, flags = [num("Assets with at least one verified signal", len(sig), "count", False)], [], []
    for i, (p, s) in enumerate(rank, 1):
        flags.append(p)
        nums.append(num("#%d %s verified signals" % (i, p), len(s), "count"))
        lines.append("#%d %s (AM %s): %s" % (i, p, x.am_of(p), "; ".join("%s [%s]" % (k, v[1]) for k, v in sorted(s.items()))))
    return A(nums, flags, flags,
             "Method: count of distinct verified signals per asset (closed-period T3 NOI decline >5%%, 61+ AR >= $100k, >= 10%% of rent expiring in "
             "12 months, executed-document maturity within 12 months, and accounting/billing/debt/capital exceptions found in GL, invoices, "
             "receipts and executed documents), ties broken by dollar exposure. Uncertainty: exceptions are evidence-backed but amounts are "
             "estimates where noted; tracker-only claims excluded. Next action per asset follows its signals. %s" % " | ".join(lines))


def q36(ctx):
    x = get_x(ctx)
    fs = [f for f in findings(x) if f["kind"] not in CONTROL_KINDS and f["amount"] is not None]
    debt_kinds = {f["kind"] for f in fs if any(k.startswith("LN-") for k in f["keys"]) or any(w in f["kind"] for w in ("maturity", "extension", "covenant", "collateral", "loan", "rate_cap", "review_snapshot", "construction"))}
    groups = []
    for f in sorted(fs, key=lambda f: -abs(D(f["amount"]))):
        ids = {k for k in f["keys"] if not re.match(r"^[A-Z]{3}-[A-Z]{3}$", k)} or set(f["keys"])
        for g in groups:
            if g["ids"] & ids and (g["debt"] == (f["kind"] in debt_kinds)):
                g["ids"] |= ids
                g["kinds"].append(f["kind"])
                break
        else:
            groups.append({"ids": set(ids), "kinds": [f["kind"]], "amount": abs(D(f["amount"])), "debt": f["kind"] in debt_kinds, "f": f})
    ops = [g for g in groups if not g["debt"]]
    debt = [g for g in groups if g["debt"]]
    # debt balances: count each loan once
    loans_ = {}
    for g in debt:
        for k in g["ids"]:
            if k in ctx.loans and ctx.bal_today.get(k, ZERO) > 0:
                loans_[k] = ctx.bal_today[k]
    naive = sum((abs(D(f["amount"])) for f in fs if f["kind"] not in debt_kinds), ZERO)
    ops_tot = sum((g["amount"] for g in ops), ZERO)
    nums = [num("Verified operating/accounting exposure, deduplicated", q2(ops_tot), "USD", True, max(TOL, 1000.0)),
            num("Same, naive sum before deduplication", q2(naive), "USD", False, 1000.0),
            num("Recorded loan principal with a verified debt issue (each loan once)", q2(sum(loans_.values(), ZERO)), "USD", True, TOL),
            num("Loans with a verified debt issue", len(loans_), "count")]
    try:
        r31 = q31(ctx)
        eq = next((n_["value"] for n_ in r31["numbers"] if n_["label"].startswith("Total modeled equity")), None)
        if eq is not None:
            nums.append(num("Modeled refinance equity requirement (scenario, not verified)", eq, "USD", False, TOL))
    except Exception:
        pass
    top = sorted(ops, key=lambda g: -g["amount"])[:8]
    flags = [k for g in top for k in sorted(g["ids"]) if re.match(r"^(L-|T-|LN-|SR-|PI-|CP-|E-)", k)][:20] + sorted(loans_)[:10]
    lines = ["VERIFIED: " + "; ".join("%s %s (%s)" % ("/".join(dict.fromkeys(g["kinds"])), q2(g["amount"]), ", ".join(sorted(g["ids"])[:4])) for g in top),
             "DEBT (balances, not added to the above): " + ", ".join("%s %s" % kv for kv in sorted(loans_.items())),
             "MODELED: refinance equity gaps (Q31/Q60) shown separately",
             "OPEN QUESTIONS: " + "; ".join(g["detail"] for g in scope_gaps(x) if g["scope"] != "GL close")]
    return A(nums, flags, flags, "Deduplication: findings sharing a record id (invoice, lease, loan, job) are merged and counted once at the largest "
             "amount; loan balances are summed once per loan and kept apart from operating exposure. " + " | ".join(lines))


def q53(ctx):
    x = get_x(ctx)
    ta = ctx.tenant_aging()
    t, v = max(ta.items(), key=lambda kv: kv[1]["total"])
    inv = [r for r in x.raw.multi("invoices", "tenant_invoices_*.csv") if r["tenant_id"] == t and date(r["invoice_date"]) <= ctx.aging_date]
    rec = [r for r in x.raw.multi("receipts", "cash_receipts_*.csv") if r["tenant_id"] == t and date(r["posted_date"]) <= ctx.aging_date]
    inv_tot = sum((dec(r["amount"]) for r in inv), ZERO)
    applied = sum(((-abs(dec(r["amount"])) if r["reversal_of"] else ZERO if r["status"] == "NSF" else dec(r["applied_amount"])) for r in rec), ZERO)
    other = sum((dec(g["credit"]) for g in x.raw.gl() if g["account"] == "1200" and g["source"] not in ("Cash receipts", "AR credit memo")
                 and g["reference"] in {r["invoice_id"] for r in inv} and date(g["posting_date"]) <= ctx.aging_date), ZERO)
    gross = inv_tot - applied - other
    by_m = defaultdict(lambda: ZERO)
    for r in inv:
        by_m[r["period"]] += dec(r["amount"])
    unpaid = []
    nums = [num("%s gross AR at %s (largest finding)" % (t, ctx.aging_date), q2(v["total"]), "USD", True, TOL),
            num("%s invoices issued through %s" % (t, ctx.aging_date), q2(inv_tot), "USD", True, TOL),
            num("%s receipts applied through %s" % (t, ctx.aging_date), q2(applied), "USD", True, TOL),
            num("%s other settlements (write-offs, prepaid applied)" % t, q2(other), "USD", False, TOL),
            num("%s 91+ days" % t, q2(v["days_91_plus"]), "USD", True, TOL),
            num("Invoices behind the balance", len(inv), "count", False)]
    return A(nums, [t] + sorted({r["lease_id"] for r in inv}), [t],
             "Largest finding = largest gross tenant AR. Reproduce: sum tenant_invoices_*.csv for tenant_id %s with invoice_date <= %s (%d rows, %s) minus "
             "cash_receipts_*.csv applied_amount posted <= %s (%d rows, %s; reversals negative) minus non-cash 1200 credits on those invoices (%s) = %s; "
             "the aging engine (FIFO by lease) gives %s (difference %s). Buckets: %s. Monthly billing: %s."
             % (t, ctx.aging_date, len(inv), q2(inv_tot), ctx.aging_date, len(rec), q2(applied), q2(other), q2(gross), q2(v["total"]), q2(gross - v["total"]),
                ", ".join("%s %s" % (b, q2(v[b])) for b in C.BUCKETS), ", ".join("%s %s" % kv for kv in sorted(by_m.items())[-8:])))


def q55(ctx):
    x = get_x(ctx)
    asof = add_months(x.today, -6)
    late = [d for d in x.docs if d["executed"] and d["effective_date"] and d["uploaded_date"] > asof.isoformat()
            and d["type"] in ("loan_modification", "loan_extension", "lease_amendment", "payoff_letter", "transfer_amendment", "jv_interest_assignment")]
    then_loans = C.loans(x.raw, known_on=asof)
    bal_then = C.gl_balance_by_ref(x.raw, {"2500", "2510", "2520"}, asof)
    m12_then = sorted(l for l, v in then_loans.items() if v["maturity"] and asof < date(v["maturity"]) <= add_months(asof, 12) and bal_then.get(l, ZERO) > 0)
    m12_now = sorted(l for l, v in ctx.loans.items() if v["maturity"] and x.today < date(v["maturity"]) <= add_months(x.today, 12) and ctx.bal_today.get(l, ZERO) > 0)
    passed = sorted(l for l, v in ctx.loans.items() if v["initial_maturity"] and asof < date(v["initial_maturity"]) <= x.today and bal_then.get(l, ZERO) > 0)
    agings = sorted(date(os.path.basename(f)[9:19]) for f in x.raw.files("ar_aging", "ar_aging_*.csv"))
    ad = max(d for d in agings if d <= asof)
    then_ar = defaultdict(lambda: ZERO)
    for (t, p), v in C.ar_aging(x.raw, ad).items():
        then_ar[t] += v["days_91_plus"]
    now_ar = defaultdict(lambda: ZERO)
    for (t, p), v in ctx.aging.items():
        now_ar[t] += v["days_91_plus"]
    grew = sorted(((now_ar[t] - then_ar[t], t) for t in now_ar if now_ar[t] - then_ar[t] >= D("100000")), reverse=True)
    st = x.raw.close_status()
    cp_then = max(p for (p, _), s in st.items() if p <= "%04d-%02d" % (asof.year, asof.month - 1 if asof.month > 1 else 12))
    flags = [i for d in late for i in d["entity_ids"].split(";") if re.match(r"^(LN-\d+(-A\d)?|L-[A-Z]{3}-[A-Z]{3}-\d+(-A\d)?)$", i)] + passed + [t for _, t in grew]
    nums = [num("Material documents executed or recorded after %s" % asof, len(late), "count"),
            num("Loans maturing within 12 months as known on %s" % asof, len(m12_then), "count"),
            num("Loans maturing within 12 months today", len(m12_now), "count", False),
            num("Original maturities that passed after %s" % asof, len(passed), "count")]
    for g, t in grew[:3]:
        nums.append(num("%s 91+ AR growth since %s" % (t, ad), q2(g), "USD", True, TOL))
    return A(nums, flags, list(dict.fromkeys(flags)),
             "As-of %s: documents filtered by recorded (uploaded) date, GL by posting date, aging file %s, latest closed period then about %s. "
             "Not yet recorded: %s. 12-month maturities then: %s; now: %s. Maturities passed since: %s. 91+ arrears that built up since: %s."
             % (asof, ad, cp_then, "; ".join("%s %s (effective %s, recorded %s)" % (d["doc_id"], d["type"], d["effective_date"], d["uploaded_date"]) for d in late),
                " ".join(m12_then), " ".join(m12_now), " ".join(passed), "; ".join("%s +%s" % (t, q2(g)) for g, t in grew)))


def q59(ctx):
    x = get_x(ctx)
    r51 = q51(ctx)
    p0 = r51["must_flag"][0] if r51["must_flag"] else x.active[0]
    am = x.am_of(p0)
    mine = sorted(p for p in x.active if x.am_of(p) == am)
    cp = x.cp
    noi = sum((C.noi_total(ctx.nbm, p, window(cp, 12)) for p in mine), ZERO)
    ar = sum((v["total"] for (t, p), v in ctx.aging.items() if p in mine), ZERO)
    loans_ = sorted({l for p in mine for l in ctx.loans_on(p)})
    jv = sorted({x.fund_of(p) for p in mine if x.fund_of(p).startswith("JV-")})
    nums = [num("Properties visible to asset manager %s" % am, len(mine), "count"),
            num("T12 NOI to %s, assigned properties only" % cp, q2(noi), "USD", True, TOL),
            num("Gross AR at %s, assigned properties only" % ctx.aging_date, q2(ar), "USD", True, TOL),
            num("Properties withheld (other asset managers)", len(x.active) - len(mine), "count")]
    restricted = ["JV-NORTHWALL", "JV-TIDEWATER"]
    return A(nums, mine, [], "Persona: asset manager %s (assigned per tracker Property List). Available: property-level NOI, AR, rent roll, capex and "
             "collateral loan facts for %s; loans on assigned collateral %s (pooled loans shown at loan level only). Withheld: other managers' "
             "properties, portfolio/fund totals, and JV partner economics (member %%, promote, fee terms) for %s; JV-held assigned assets: %s. "
             "The report states that restricted sections were omitted without revealing their values." % (am, " ".join(mine), " ".join(loans_),
                                                                                                        ", ".join(restricted), " ".join(jv) or "none"),
             must_not_disclose=["JV partner %", "promote", "JV fee terms"] + restricted)


BUILD = {"Q38": q38, "Q39": q39, "Q47": q47, "Q48": q48, "Q58": q58, "Q40": q40, "Q41": q41, "Q50": q50, "Q56": q56, "Q37": q37, "Q42": q42, "Q54": q54, "Q31": q31, "Q60": q60, "Q32": q32, "Q33": q33, "Q46": q46, "Q49": q49, "Q52": q52, "Q57": q57, "Q34": q34, "Q35": q35, "Q44": q44, "Q45": q45, "Q43": q43, "Q51": q51, "Q36": q36, "Q53": q53, "Q55": q55, "Q59": q59}


def answers(ctx, variant=None):
    out = {}
    for q in QIDS:
        b = BUILD.get(q)
        out[q] = cap_lists(b(ctx)) if b else {"pending": "q31_60: not yet built"}
    import key_policy
    return key_policy.apply(out, key_policy.load_seeds(variant), key_policy.register_alternates(ctx.raw, ctx.bal_today), ctx.raw)


MAX_REQ_NUMBERS, MAX_MUST_FLAG, MAX_ENTITIES = 8, 10, 10


def cap_lists(a):
    """Grading policy: only headline items are required. Builders list the most material first, so the first N stay required;
    the rest move to optional fields that never fail a question. must_not_flag is never capped."""
    k = 0
    for n_ in a["numbers"]:
        if n_["required"]:
            k += 1
            if k > MAX_REQ_NUMBERS:
                n_["required"] = False
    a["may_flag"] = list(dict.fromkeys(a.get("may_flag", []) + a["must_flag"][MAX_MUST_FLAG:]))
    a["must_flag"] = a["must_flag"][:MAX_MUST_FLAG]
    a["entities_optional"] = [e for e in dict.fromkeys(a.get("entities_optional", []) + a["entities"][MAX_ENTITIES:]) if e not in a["entities"][:MAX_ENTITIES]]
    a["entities"] = a["entities"][:MAX_ENTITIES]
    return a


# ----------------------------------------------------------------------------------------------
# Self-test driver
# ----------------------------------------------------------------------------------------------
ID_RE = re.compile(r"\b(?:LN-[A-Z0-9]+(?:-A\d)?|L-[A-Z]{3}-[A-Z]{3}-\d+(?:-A\d)?|T-\d{4}|CP-[A-Z]{3}-[A-Z]{3}-[A-Z0-9]+|E-[A-Z-]+|JV-[A-Z]+|[A-Z]{3}-[A-Z]{3}|V-\d{4}|SR-\d+|PI-\d+|DR-LN-\d+-\d+|IC-[A-Z]{3}-[A-Z]{3})\b")


# Which Q31-Q60 questions own each seed family (by seed kind; ids are not used to decide relevance).
# Seeds whose kind matches nothing here are owned by Q01-Q30 and shown as "n/a here".
SEED_QUESTIONS = [
    (r"corporate family|look-alike|duplicate tenant|same DBA", ["Q40", "Q41", "Q56"]),
    (r"^maturity passed", ["Q39"]),
    (r"extension notice window (missed|closing)|tracker-extension-stale", ["Q38", "Q45"]),
    (r"extension window later", ["Q45"]),
    (r"rate cap expiring", ["Q38", "Q45"]),
    (r"loan record wrong collateral", ["Q47"]),
    (r"tracker vs documents maturity|tracker-maturity-conflict", ["Q58"]),
    (r"tracker-loan-stale|extraction scope", ["Q49"]),
    (r"term change|lease amendment in last 90", ["Q48"]),
    (r"construction funding shortfall", ["Q45"]),
    (r"IC underwriting", ["Q35"]),
    (r"overlapping risk signals|two of three risk signals", ["Q37"]),
    (r"JV fee|JV CM fee|JV AM fee", ["Q32"]),
    (r"ownership record lags|intercompany does not net", ["Q33"]),
    (r"tracker-rsf|tracker-status|tracker-occupancy", ["Q46"]),
    (r"open period flatters", ["Q42", "Q54"]),
    (r"incident-cluster", ["Q34"]),
    (r"tracker-pipeline|tracker-watchlist", ["Q57"]),
    (r"review-snapshot", ["Q52"]),
    (r"restricted", ["Q59"]),
]


# Seeds a question must explain rather than flag as a problem: being cited in the answer counts as detected.
EXPLAIN_ONLY = r"^maturity passed - (repaid|extension executed)|restricted JV economics"


def seed_questions(kind):
    return [q for pat, qs in SEED_QUESTIONS if re.search(pat, kind) for q in qs]


def _flat(flags):
    """must_flag entries are ids or lists of equivalent ids."""
    return [i for f in flags for i in (f if isinstance(f, list) else (f.get("any_of") or [f["id"]]) if isinstance(f, dict) else [f])]


def seeds_table(ans, name):
    """Compare this module's own detections with the variant's seed list (answer key read ONLY here and for flags).
    A seed is judged only in the questions that own it; a control is violated only if one of those questions must-flags it."""
    path = os.path.join(os.path.dirname(HERE), "answer-key", name, "seeds.json")
    if not os.path.exists(path):
        return None
    rows = []
    for sd in json.load(open(path))["seeds"]:
        qs = [q for q in seed_questions(sd["kind"]) if q in ans and "pending" not in ans[q]]
        if not qs:
            rows.append((sd["id"], sd["kind"], "n/a here", ""))
            continue
        recs = set(sd.get("records") or []) or set(ID_RE.findall(sd["expected_discovery"]))
        must = set().union(*(set(_flat(ans[q]["must_flag"])) for q in qs))
        may = set().union(*(set(_flat(ans[q].get("may_flag", []))) for q in qs))
        notf = set().union(*(set(ans[q]["must_not_flag"]) for q in qs))
        seen = set().union(*(set(ans[q]["entities"]) | set(ans[q].get("entities_optional", [])) | set(ID_RE.findall(ans[q]["notes"])) for q in qs))
        control = bool(sd.get("negative_control")) or "control" in sd["kind"]
        if sd.get("resolved_in_variant"):
            control = True
        if sd.get("resolved_in_variant"):
            # the issue was fixed in this variant: correct behaviour is simply not to flag it
            st = "violated" if recs & must else "detected"
        elif control:
            st = "violated" if recs & must else ("detected" if recs & (notf | seen | may) else "missed")
        else:
            st = "detected" if recs & (must | may) or (re.search(EXPLAIN_ONLY, sd["kind"]) and recs & seen) else ("mentioned" if recs & seen else "missed")
        rows.append((sd["id"], sd["kind"], st, " ".join(qs)))
    return rows


def selftest(names, write=False, show=None):
    vs = C.variants()
    ok = True
    for name in names or sorted(vs):
        t0 = time.time()
        raw = C.Raw(vs[name])
        ctx = C.Ctx(raw)
        ans = answers(ctx, name)
        n = sum(1 for v in ans.values() if "pending" not in v)
        for q, v in ans.items():
            if "pending" in v:
                continue
            assert set(v) >= {"numbers", "entities", "must_flag", "must_not_flag", "notes"}, q
            for nn in v["numbers"]:
                assert nn["unit"] in ("USD", "pct", "x", "count", "days", "sqft"), (q, nn)
                assert isinstance(nn["required"], bool)
            json.dumps(v)
        print("%-18s answered %2d / 30  (%.1fs)" % (name, n, time.time() - t0))
        rows = seeds_table(ans, name)
        if rows:
            from collections import Counter
            c = Counter(r[2] for r in rows)
            print("   seeds: %s" % ", ".join("%s %d" % kv for kv in sorted(c.items())))
            for sid, kind, st, qs in rows:
                if st not in ("detected", "n/a here"):
                    print("     %-9s %-8s %-11s %s" % (st, sid, qs, kind))
            if c.get("violated"):
                ok = False
        if show:
            for q in show:
                v = ans[q]
                print("--", q, "flag", v.get("must_flag"), "not", v.get("must_not_flag"))
                for nn in v.get("numbers", [])[:14]:
                    print("    %s = %s %s%s" % (nn["label"], nn["value"], nn["unit"], "" if nn["required"] else " (opt)"))
                print("   notes:", v.get("notes", v.get("pending", ""))[:1500])
        if write:
            with open(os.path.join(HERE, name, "q31_60.json"), "w") as f:
                json.dump(ans, f, indent=1, sort_keys=True, default=str)
                f.write("\n")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--variant")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--show", nargs="*")
    a = ap.parse_args()
    ok = selftest([a.variant] if a.variant else None, a.write, a.show)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

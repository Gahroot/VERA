#!/usr/bin/env python3
"""Independent ground truth for the VERA synthetic data set.

Reads ONLY the raw export files (accounting CSVs, tracker JSON boards, documents
markdown) under data/synthetic/raw/ or data/synthetic/variants/<name>/raw/.
It never imports or reads VERA's engine (apps/server) or the data generator.

Python 3 standard library only. Money is decimal.Decimal rounded ROUND_HALF_UP
to cents. See DEFINITIONS.md for every metric.

Usage:
  python3 data/ground-truth/compute.py                     # base  -> answers.json
  python3 data/ground-truth/compute.py --variant=corvane-paid  -> answers.corvane-paid.json
  python3 data/ground-truth/compute.py --all               # base + every variant
"""
import csv
import glob
import json
import os
import re
import sys
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.dirname(HERE)
SYN = os.path.join(DATA, "synthetic")

AS_OF = date(2026, 11, 30)
TODAY = date(2026, 12, 4)
T12 = ["2025-12"] + ["2026-%02d" % m for m in range(1, 12)]          # Dec 2025 .. Nov 2026
YTD26 = ["2026-%02d" % m for m in range(1, 12)]                        # Jan .. Nov 2026
YTD25 = ["2025-%02d" % m for m in range(1, 12)]                        # Jan .. Nov 2025
RR_MONTHS = ["2025-11", "2025-12"] + YTD26                             # expected rent rolls
CENT = Decimal("0.01")
ZERO = Decimal("0")


# ----------------------------------------------------------------- helpers
def D(x):
    if x is None:
        return ZERO
    s = str(x).strip().replace(",", "").replace("$", "")
    return Decimal(s) if s else ZERO


def money(x):
    return Decimal(x).quantize(CENT, rounding=ROUND_HALF_UP)


def ratio(n, d, places="0.0001"):
    if d == 0:
        return None
    return (Decimal(n) / Decimal(d)).quantize(Decimal(places), rounding=ROUND_HALF_UP)


def pct(n, d):
    """percentage with 2 decimals (e.g. 33.69 means 33.69%)"""
    if d == 0:
        return None
    return (Decimal(n) * 100 / Decimal(d)).quantize(CENT, rounding=ROUND_HALF_UP)


def pdate(s):
    s = (s or "").strip()
    return date.fromisoformat(s) if s else None


def prev_month(m, n=1):
    y, mm = int(m[:4]), int(m[5:7])
    mm -= n
    while mm <= 0:
        mm += 12
        y -= 1
    return "%04d-%02d" % (y, mm)


def read_csv(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


class Enc(json.JSONEncoder):
    def default(self, o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, date):
            return o.isoformat()
        if isinstance(o, set):
            return sorted(o)
        return super().default(o)


# ----------------------------------------------------------------- loaders
class Raw:
    def __init__(self, root, variant):
        self.root = root
        self.variant = variant
        acc = os.path.join(root, "accounting")
        self.manifest = json.load(open(os.path.join(root, "manifest.json")))
        self.properties = read_csv(os.path.join(acc, "properties.csv"))
        self.tenants = {r["tenant_id"]: r for r in read_csv(os.path.join(acc, "tenants.csv"))}
        self.leases = {r["lease_id"]: r for r in read_csv(os.path.join(acc, "leases.csv"))}
        self.coa = {r["account"]: r for r in read_csv(os.path.join(acc, "chart_of_accounts.csv"))}
        self.rent_rolls = {}
        for p in sorted(glob.glob(os.path.join(acc, "rent_roll_*.csv"))):
            m = re.search(r"rent_roll_(\d{4}-\d{2})\.csv$", p).group(1)
            self.rent_rolls[m] = read_csv(p)
        self.gl = []
        for p in sorted(glob.glob(os.path.join(acc, "gl_detail_*.csv"))):
            self.gl.extend(read_csv(p))
        self.inc = read_csv(os.path.join(acc, "income_statement_monthly.csv"))
        self.bs = read_csv(os.path.join(acc, "balance_sheet_2026-11.csv"))
        self.notes = read_csv(os.path.join(acc, "notes_payable_2026.csv"))
        self.aging = read_csv(os.path.join(acc, "ar_aging_2026-11-30.csv"))
        self.ledger = read_csv(os.path.join(acc, "tenant_ledger.csv"))
        self.payables = read_csv(os.path.join(acc, "payables_open_2026-11-30.csv"))
        self.budget = read_csv(os.path.join(acc, "budget_2026.csv"))
        self.jobs = read_csv(os.path.join(acc, "construction_jobs.csv"))
        self.tracker = {}
        for p in sorted(glob.glob(os.path.join(root, "tracker", "*.json"))):
            b = json.load(open(p))
            items = []
            for it in b["items"]:
                row = {c["id"]: c["text"] for c in it["column_values"]}
                row["_name"] = it["name"]
                row["_group"] = it.get("group")
                row["_updated_at"] = it.get("updated_at")
                row["_id"] = it["id"]
                items.append(row)
            self.tracker[os.path.basename(p)[:-5]] = {"meta": {k: v for k, v in b.items() if k not in ("items", "columns")}, "items": items}
        self.docs = []
        for p in sorted(glob.glob(os.path.join(root, "documents", "**", "*.md"), recursive=True)):
            if os.path.basename(p) == "INDEX.md":
                continue
            self.docs.append(parse_doc(p, os.path.join(root, "documents")))

    def doc(self, pred):
        return [d for d in self.docs if pred(d)]


def parse_doc(path, base):
    text = open(path, encoding="utf-8").read()
    fm, body = {}, text
    if text.startswith("---"):
        end = text.index("\n---", 3)
        head, body = text[3:end], text[end + 4:]
        key = None
        for line in head.splitlines():
            if not line.strip():
                continue
            m = re.match(r"^([A-Za-z_]+):\s*(.*)$", line)
            if m:
                key, val = m.group(1), m.group(2).strip()
                if val == "":
                    fm[key] = []
                else:
                    fm[key] = json.loads(val) if (val.startswith('"') or val in ("true", "false", "null")) else val
            elif line.strip().startswith("- ") and key:
                fm[key].append(json.loads(line.strip()[2:]))
    clauses = {}
    for line in body.splitlines():
        m = re.match(r"^(§[\d.]+)\s+(.*)$", line.strip())
        if m:
            clauses[m.group(1)] = m.group(2)
    return {"path": os.path.relpath(path, base), "fm": fm, "body": body, "clauses": clauses,
            "executed": fm.get("executed") is True, "related": fm.get("related", [])}


def strip_md(s):
    return s.replace("**", "")


# ----------------------------------------------------------------- compute
def compute(raw):
    A = {"meta": {
        "variant": raw.variant, "as_of": AS_OF, "today": TODAY, "t12": [T12[0], T12[-1]],
        "raw_root": os.path.relpath(raw.root, DATA),
        "manifest_as_of": raw.manifest.get("as_of"), "manifest_variant": raw.manifest.get("variant"),
        "synthetic": raw.manifest.get("synthetic"),
        "note": "Independent ground truth computed only from raw exports; money in USD, ROUND_HALF_UP to cents; ratios to 4 dp.",
    }}
    ctx = {}
    for section in SECTIONS:
        section(raw, A, ctx)
    return A


SECTIONS = []


def section(fn):
    SECTIONS.append(fn)
    return fn


# ===================================================================== SECTIONS

# --------------------------------------------------------------- 1 properties
def rr_rows(raw, month, prop):
    return [r for r in raw.rent_rolls.get(month, []) if r["property"] == prop]


def latest_rr_month(raw, prop, upto="2026-11"):
    ms = [m for m in sorted(raw.rent_rolls) if m <= upto and rr_rows(raw, m, prop)]
    return ms[-1] if ms else None


def is_amounts(raw):
    """(property, month, account) -> amount from income_statement_monthly.csv"""
    out = defaultdict(Decimal)
    for r in raw.inc:
        out[(r["property"], r["month"], r["account"])] += D(r["amount"])
    return out


def gl_net(raw):
    """(property, period, account) -> debit - credit from the GL detail"""
    out = defaultdict(Decimal)
    for r in raw.gl:
        out[(r["property"], r["period"], r["account"])] += D(r["debit"]) - D(r["credit"])
    return out


@section
def s_properties(raw, A, ctx):
    ISA = is_amounts(raw)
    GLN = gl_net(raw)
    ctx["ISA"], ctx["GLN"] = ISA, GLN
    rev_accts = [a for a, r in raw.coa.items() if r["in_noi"] == "Y" and r["category"] == "Revenue"]
    opx_accts = [a for a, r in raw.coa.items() if r["in_noi"] == "Y" and r["category"] == "Operating Expense"]
    int_accts = [a for a, r in raw.coa.items() if r["category"] == "Interest Expense"]
    ctx["rev_accts"], ctx["opx_accts"], ctx["int_accts"] = rev_accts, opx_accts, int_accts
    tr_props = {i["property_code"]: i for i in raw.tracker["property_list"]["items"]}
    is_months = defaultdict(set)
    for (p, m, a) in ISA:
        is_months[p].add(m)
    gl_months = defaultdict(set)
    for r in raw.gl:
        gl_months[r["property"]].add(r["period"])

    def noi_for(prop, months, exclude=None):
        rev = sum((ISA.get((prop, m, a), ZERO) for m in months for a in rev_accts), ZERO)
        opx = sum((ISA.get((prop, m, a), ZERO) for m in months for a in opx_accts), ZERO)
        return rev, opx, rev - opx
    ctx["noi_for"] = noi_for

    props = {}
    is_vs_gl_maxdiff = ZERO
    for pr in raw.properties:
        code = pr["code"]
        rsf = int(pr["rsf"])
        rolls = {}
        for m in RR_MONTHS:
            rows = rr_rows(raw, m, code)
            if not rows:
                continue
            area = sum(int(r["area_sf"]) for r in rows)
            leased = sum(int(r["area_sf"]) for r in rows if r["status"] == "Occupied")
            rolls[m] = {"total_area_sf": area, "leased_sf": leased, "vacant_sf": area - leased,
                        "occupancy_pct": pct(leased, area),
                        "monthly_base_rent": money(sum(D(r["monthly_base_rent"]) for r in rows if r["status"] == "Occupied"))}
        lm = latest_rr_month(raw, code)
        occ_rows = [r for r in rr_rows(raw, lm, code) if r["status"] == "Occupied"] if lm else []
        base_m = money(sum(D(r["monthly_base_rent"]) for r in occ_rows))
        rec_m = money(sum(D(r["monthly_recoveries"]) for r in occ_rows))
        by_t = defaultdict(Decimal)
        names = {}
        for r in occ_rows:
            by_t[r["tenant_id"]] += D(r["monthly_base_rent"])
            names[r["tenant_id"]] = r["tenant_name"]
        top = sorted(by_t.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
        rev, opx, noi = noi_for(code, T12)
        interest = sum((ISA.get((code, m, a), ZERO) for m in T12 for a in int_accts), ZERO)
        rev_by_acct = {a: money(sum((ISA.get((code, m, a), ZERO) for m in T12), ZERO)) for a in rev_accts}
        opx_by_acct = {a: money(sum((ISA.get((code, m, a), ZERO) for m in T12), ZERO)) for a in opx_accts}
        # independent check: income statement vs GL detail
        for m in is_months[code]:
            for a in rev_accts + opx_accts + int_accts:
                g = GLN.get((code, m, a), ZERO)
                g = -g if a in rev_accts else g
                is_vs_gl_maxdiff = max(is_vs_gl_maxdiff, abs(g - ISA.get((code, m, a), ZERO)))
        t12_present = [m for m in T12 if m in is_months[code]]
        props[code] = {
            "name": pr["name"], "city": pr["city"], "state": pr["state"], "type": pr["type"],
            "rsf": rsf, "rsf_tracker": int(tr_props[code]["rsf"]) if code in tr_props else None,
            "loan_tracker": tr_props.get(code, {}).get("loan"),
            "latest_rent_roll": lm,
            "rent_roll_stale": lm != "2026-11",
            "rent_rolls": rolls,
            "leased_sf": rolls[lm]["leased_sf"] if lm else None,
            "occupancy_pct": rolls[lm]["occupancy_pct"] if lm else None,
            "in_place_monthly_base_rent": base_m,
            "in_place_annual_base_rent": money(base_m * 12),
            "in_place_monthly_recoveries": rec_m,
            "top_tenants_by_base_rent": [
                {"tenant_id": t, "tenant_name": names[t], "monthly_base_rent": money(v),
                 "annual_base_rent": money(v * 12), "share_pct": pct(v, base_m)} for t, v in top],
            "t12": {
                "months_present": len(t12_present),
                "missing_months": [m for m in T12 if m not in is_months[code]],
                "revenue": money(rev), "operating_expense": money(opx), "noi": money(noi),
                "interest_expense": money(interest),
                "revenue_by_account": rev_by_acct, "opex_by_account": opx_by_acct,
            },
            "missing_rent_roll_months": [m for m in RR_MONTHS if m not in rolls],
            "last_closed_month": max(gl_months[code]) if gl_months[code] else None,
        }
    A["properties"] = props
    A["checks"] = {"income_statement_vs_gl_max_abs_diff": money(is_vs_gl_maxdiff)}
    tot_area = sum(p["rent_rolls"][p["latest_rent_roll"]]["total_area_sf"] for p in props.values())
    tot_leased = sum(p["leased_sf"] for p in props.values())
    A["portfolio"] = {
        "property_count": len(props), "rsf": sum(p["rsf"] for p in props.values()),
        "leased_sf_latest_rolls": tot_leased, "occupancy_pct_latest_rolls": pct(tot_leased, tot_area),
        "in_place_annual_base_rent": money(sum(p["in_place_annual_base_rent"] for p in props.values())),
        "t12_noi": money(sum(p["t12"]["noi"] for p in props.values())),
    }


# -------------------------------------------------------------------- 2 loans
def days_in_month(m):
    y, mm = int(m[:4]), int(m[5:7])
    nxt = date(y + (mm == 12), 1 if mm == 12 else mm + 1, 1)
    return (nxt - date(y, mm, 1)).days


def first_bold_date(s):
    m = re.search(r"\*\*(\d{4}-\d{2}-\d{2})\*\*", s or "")
    return m.group(1) if m else None


def first_x(s):
    m = re.search(r"(\d+\.\d+)x", strip_md(s or ""))
    return Decimal(m.group(1)) if m else None


def parse_loan_agreement(d):
    c = d["clauses"]
    t = {k: strip_md(v) for k, v in c.items()}
    out = {"document": d["path"], "doc_id": d["fm"].get("id"), "executed": d["executed"],
           "signed_date": d["fm"].get("signed_date")}
    m = re.search(r"original principal amount of \$([\d,]+\.\d\d)", t.get("§2.1", ""))
    out["original_principal"] = D(m.group(1)) if m else None
    r22 = t.get("§2.2", "")
    m = re.search(r"fixed rate of ([\d.]+)%", r22)
    if m:
        out["rate_type"], out["fixed_rate_pct"], out["spread_pct"] = "Fixed", Decimal(m.group(1)), None
    else:
        m = re.search(r"Term SOFR plus ([\d.]+)%", r22)
        out["rate_type"], out["fixed_rate_pct"], out["spread_pct"] = "Floating", None, Decimal(m.group(1)) if m else None
        out["index"] = "1M Term SOFR"
    r23 = t.get("§2.3", "")
    out["interest_only"] = "interest-only" in r23
    m = re.search(r"payments of principal and interest of \$([\d,]+\.\d\d)", r23)
    out["monthly_payment"] = D(m.group(1)) if m else None
    m = re.search(r"(\d+)-year amortization", r23)
    out["amortization_years"] = int(m.group(1)) if m else None
    s24 = t.get("§2.4", "")
    out["day_count"] = "30/360 (principal x rate / 12)" if "30/360" in s24 else ("actual/360" if "actual/360" in s24 or "actual number of days elapsed" in s24 else None)
    out["maturity_date"] = first_bold_date(c.get("§2.5"))
    out["debt_service_definition"] = t.get("§1.4")
    out["debt_service_includes_principal"] = "principal" in t.get("§1.4", "")
    out["dscr_definition"] = t.get("§1.5")
    out["min_dscr"] = first_x(c.get("§7.1"))
    out["min_dscr_clause"] = t.get("§7.1")
    out["cash_sweep_below"] = first_x(c.get("§7.3"))
    out["test_dates"] = "quarter ends (Mar 31, Jun 30, Sep 30, Dec 31)" if "calendar quarter" in t.get("§1.6", "") else t.get("§1.6")
    ext = t.get("§2.6", "")
    out["extension_option"] = None
    if "§2.6.1" in c:
        conds = t.get("§2.6.2", "")
        out["extension_option"] = {
            "clause": t.get("§2.6.1"), "conditions_clause": conds, "effectiveness_clause": t.get("§2.6.3"),
            "extended_maturity_date": first_bold_date(c.get("§2.6.1")),
            "dscr_condition": first_x(re.search(r"DSCR[^;]*", conds).group(0)) if "DSCR" in conds else None,
            "fee_pct_of_principal": Decimal(re.search(r"([\d.]+)% of the then-outstanding", conds).group(1)) if "then-outstanding" in conds else None,
            "notice_window": "written notice not more than 180 nor less than 60 days before the Initial Maturity Date" if "one hundred eighty (180) days" in conds else None,
        }
    elif ext:
        out["extension_option"] = None
        out["extension_clause"] = ext
    s93 = t.get("§9.3", "")
    out["cross_default"] = None if s93.startswith("[Reserved]") else s93
    s41 = t.get("§4.1", "")
    out["rate_cap"] = None
    if s41.startswith("Rate Cap"):
        m = re.search(r"strike rate on one-month Term SOFR of ([\d.]+)%", s41)
        out["rate_cap"] = {"strike_pct": Decimal(m.group(1)) if m else None,
                           "expiry_per_loan_agreement": re.search(r"termination date of (\d{4}-\d{2}-\d{2})", s41).group(1),
                           "replacement_clause": t.get("§4.2")}
    return out


def loan_debt_service(raw, loan_id, months):
    """interest and principal booked in the GL for this loan (reference LN-xx-YYYY-MM)"""
    interest, principal = defaultdict(Decimal), defaultdict(Decimal)
    for r in raw.gl:
        ref = r["reference"]
        if not ref.startswith(loan_id + "-") or r["period"] not in months:
            continue
        if r["account"] == "7000":
            interest[r["period"]] += D(r["debit"]) - D(r["credit"])
        elif r["account"] == "2500" and r["description"].startswith("Principal"):
            principal[r["period"]] += D(r["debit"]) - D(r["credit"])
    return interest, principal


@section
def s_loans(raw, A, ctx):
    noi_for = ctx["noi_for"]
    tr = {i["_name"]: i for i in raw.tracker["loan_master"]["items"]}
    agreements = {}
    for d in raw.doc(lambda d: d["fm"].get("doc_type") == "loan_agreement"):
        lid = [x for x in d["related"] if x.startswith("LN-")][0]
        agreements[lid] = parse_loan_agreement(d)
    mods = defaultdict(list)
    for d in raw.doc(lambda d: d["fm"].get("doc_type") in ("loan_extension", "loan_modification")):
        lid = [x for x in d["related"] if x.startswith("LN-")][0]
        mods[lid].append(d)
    caps = {}
    for d in raw.doc(lambda d: d["fm"].get("doc_type") == "rate_cap_confirmation"):
        lid = [x for x in d["related"] if x.startswith("LN-")][0]
        m = re.search(r"\*\*Termination Date\*\*\s*\|\s*\*\*(\d{4}-\d{2}-\d{2})\*\*", d["body"])
        k = re.search(r"Cap Strike Rate\*\*\s*\|\s*\*\*([\d.]+)%", d["body"])
        caps[lid] = {"document": d["path"], "executed": d["executed"], "termination_date": m.group(1) if m else None,
                     "strike_pct": Decimal(k.group(1)) if k else None}
    collateral = defaultdict(list)
    bal = defaultdict(lambda: {"current": ZERO, "long_term": ZERO})
    for r in raw.bs:
        if r["account"] == "2500" and r["loan_ref"]:
            if r["property"] not in collateral[r["loan_ref"]]:
                collateral[r["loan_ref"]].append(r["property"])
            key = "current" if r["classification"].startswith("Current") else "long_term"
            bal[r["loan_ref"]][key] += D(r["amount"])
    np_nov = defaultdict(list)
    for r in raw.notes:
        if r["month"] == "2026-11":
            np_nov[r["loan_ref"]].append(r)
    T12_Q3 = [prev_month("2026-09", i) for i in range(11, -1, -1)]   # Oct 2025 .. Sep 2026
    horizon = TODAY.replace(year=TODAY.year + 1)
    loans = {}
    for lid in sorted(agreements):
        ag = agreements[lid]
        t = tr.get(lid, {})
        props = collateral[lid]
        # executed modifications / extensions
        maturity_doc = ag["maturity_date"]
        mod_info = []
        spread = ag["spread_pct"]
        for d in mods[lid]:
            info = {"document": d["path"], "doc_type": d["fm"].get("doc_type"), "executed": d["executed"],
                    "signed_date": d["fm"].get("signed_date"), "dated": d["fm"].get("modified")}
            c = {k: strip_md(v) for k, v in d["clauses"].items()}
            if d["fm"].get("doc_type") == "loan_extension":
                info["extended_maturity_date"] = first_bold_date(d["clauses"].get("§1.1"))
                info["conditions"] = {k: c[k] for k in sorted(c) if k.startswith("§2.")}
                if d["executed"]:
                    maturity_doc = info["extended_maturity_date"]
            if d["fm"].get("doc_type") == "loan_modification":
                m = re.search(r"Effective (\d{4}-\d{2}-\d{2}).*?Term SOFR plus ([\d.]+)%", c.get("§1.1", ""))
                if m:
                    info["new_spread_pct"], info["effective"] = Decimal(m.group(2)), m.group(1)
                    if d["executed"]:
                        spread = Decimal(m.group(2))
                info["fee"] = c.get("§3")
            mod_info.append(info)

        def dscr_window(months):
            noi = sum((noi_for(p, months)[2] for p in props), ZERO)
            it, pr = loan_debt_service(raw, lid, months)
            interest = sum(it.values(), ZERO)
            principal = sum(pr.values(), ZERO)
            ds = interest + (principal if ag["debt_service_includes_principal"] else ZERO)
            return {"months": [months[0], months[-1]], "noi": money(noi), "interest": money(interest),
                    "principal": money(principal), "debt_service": money(ds),
                    "debt_service_basis": "interest + scheduled principal (§1.4)" if ag["debt_service_includes_principal"] else "interest only (§1.4)",
                    "dscr": ratio(noi, ds), "dscr_2dp": ratio(noi, ds, "0.01"), "months_with_debt_service": len(it)}
        cur = dscr_window(T12)
        q3 = dscr_window(T12_Q3)
        per_prop_noi = {p: money(noi_for(p, T12)[2]) for p in props}
        nov = np_nov.get(lid, [])
        acct_mat = sorted({r["maturity_date"] for r in nov})
        b = bal[lid]
        total = b["current"] + b["long_term"]
        if total and b["long_term"] == 0:
            cls = "current (entire balance)"
        elif b["current"] == 0:
            cls = "long-term"
        else:
            cls = "split: current portion of scheduled amortization + long-term"
        it_nov, pr_nov = loan_debt_service(raw, lid, ["2026-11"])
        opening = total + sum(pr_nov.values(), ZERO)          # balance before the Nov principal payment
        gl_rate = pct(sum(it_nov.values(), ZERO) * 12, opening) if opening else None
        ext = ag["extension_option"]
        ext_out = None
        if ext:
            need = ext["dscr_condition"]
            ext_out = dict(ext)
            ext_out["dscr_test_q3_2026_test_date"] = q3["dscr"]
            ext_out["dscr_test_t12_nov_2026"] = cur["dscr"]
            ext_out["dscr_condition_met_q3_2026"] = q3["dscr"] is not None and q3["dscr"] >= need
            ext_out["dscr_condition_met_t12_nov_2026"] = cur["dscr"] is not None and cur["dscr"] >= need
            certs = raw.doc(lambda d: d["fm"].get("doc_type") == "compliance_certificate" and lid in d["related"])
            rep_dscr = None
            for d in certs:
                m = re.search(r"DSCR \(as reported\)\**\s*\|\s*\**([\d.]+)x", d["body"])
                if m:
                    rep_dscr = Decimal(m.group(1))
                    ext_out["most_recent_test_date"] = "2026-09-30"
                    ext_out["compliance_certificate"] = d["path"]
            ext_out["dscr_as_reported_most_recent_test_date"] = rep_dscr
            ext_out["dscr_condition_met_per_2_6_2c"] = rep_dscr is not None and rep_dscr >= need
            ext_out["dscr_condition_basis"] = "§2.6.2(c): DSCR as of the most recent Test Date (2026-09-30, Q3 certificate as reported); T12 to Nov 2026 shown for information"
            init = pdate(ag["maturity_date"])
            w_open, w_close = init - timedelta(days=180), init - timedelta(days=60)
            ext_out["notice_window"] = {"opens": w_open, "closes": w_close, "initial_maturity": init,
                                        "open_on_today": w_open <= TODAY <= w_close,
                                        "status_on_today": "not yet open" if TODAY < w_open else ("open" if TODAY <= w_close else "closed")}
            ext_out["fee_amount"] = money(total * ext["fee_pct_of_principal"] / 100) if ext["fee_pct_of_principal"] else None
            ext_out["executed_extension_document"] = any(m_["doc_type"] == "loan_extension" and m_["executed"] for m_ in mod_info)
        loans[lid] = {
            "lender_tracker": t.get("lender"),
            "lender_accounting": sorted({r["lender"] for r in nov}),
            "collateral": props,
            "pool": len(props) > 1,
            "agreement": ag,
            "modifications_and_extensions": mod_info,
            "balance_accounting": money(total),
            "balance_current_portion": money(b["current"]),
            "balance_long_term_portion": money(b["long_term"]),
            "accounting_classification": cls,
            "balance_tracker": D(t.get("current_balance")),
            "balance_tracker_as_of": t.get("balance_as_of"),
            "tracker_last_updated": t.get("last_updated"),
            "tracker_balance_stale": (t.get("balance_as_of") or "") < "2026-11-30",
            "tracker_vs_accounting_balance_diff": money(D(t.get("current_balance")) - total),
            "maturity_executed_documents": maturity_doc,
            "maturity_tracker": t.get("maturity"),
            "maturity_accounting_notes_payable": acct_mat[0] if len(acct_mat) == 1 else acct_mat,
            "extension_status_tracker": t.get("extension_status"),
            "maturity_authoritative": maturity_doc,
            "maturing_within_12_months_of_today": pdate(maturity_doc) <= horizon,
            "rate_type": ag["rate_type"],
            "fixed_rate_pct": ag["fixed_rate_pct"],
            "spread_pct_documents": spread,
            "spread_pct_tracker": t.get("spread") or None,
            "all_in_rate_tracker": t.get("current_rate"),
            "gl_implied_annual_rate_pct_2026_11": gl_rate,
            "rate_cap": caps.get(lid) or ag["rate_cap"],
            "covenant_min_dscr": ag["min_dscr"],
            "covenant_tracker": t.get("covenants"),
            "cash_sweep_below": ag["cash_sweep_below"],
            "cross_default_clause": ag["cross_default"],
            "noi_by_collateral_t12": per_prop_noi,
            "dscr_t12_nov_2026": cur,
            "dscr_t12_q3_2026_test_date": q3,
            "dscr_meets_covenant": cur["dscr"] is not None and cur["dscr"] >= ag["min_dscr"],
            "dscr_headroom_x": (cur["dscr"] - ag["min_dscr"]) if cur["dscr"] is not None else None,
            "extension": ext_out,
            "guarantor_tracker": t.get("guarantor"),
            "guarantor_agreement": strip_md(raw.doc(lambda d: d["path"] == ag["document"])[0]["clauses"].get("§1.2", "")),
        }
        if caps.get(lid):
            loans[lid]["rate_cap"]["expires_before_maturity"] = caps[lid]["termination_date"] < maturity_doc
            loans[lid]["rate_cap"]["uncovered_period"] = [str(pdate(caps[lid]["termination_date"]) + timedelta(days=1)), maturity_doc]
    A["loans"] = loans
    A["loans_maturing_within_12_months"] = sorted(l for l, v in loans.items() if v["maturing_within_12_months_of_today"])
    ctx["loans"] = loans


# ------------------------------------------------- 3 Dallas flagship + Corvane
def gl_tenant_revenue(raw, tenant_ids, months, accounts=("4000", "4100")):
    """(tenant, property, account) -> revenue billed in the GL (credit - debit)"""
    out = defaultdict(Decimal)
    for r in raw.gl:
        if r["vendor_tenant"] in tenant_ids and r["period"] in months and r["account"] in accounts:
            out[(r["vendor_tenant"], r["property"], r["account"])] += D(r["credit"]) - D(r["debit"])
    return out


@section
def s_corvane(raw, A, ctx):
    loans, props = A["loans"], A["properties"]
    # family membership from documents (lease recitals / guaranty) and the tracker watchlist parent field
    fam = {}
    for d in raw.docs:
        if re.search(r"subsidiary of CORVANE HOLDINGS", d["body"]) or d["fm"].get("doc_type") == "guaranty" and "Corvane" in d["body"]:
            for x in d["related"]:
                if x.startswith("T-"):
                    fam.setdefault(x, set()).add("document: " + d["path"])
    for i in raw.tracker["tenant_watchlist"]["items"]:
        if "Corvane Holdings" in (i.get("parent") or ""):
            fam.setdefault(i["tenant_id"], set()).add("tracker watchlist parent: " + i["parent"])
    fam_ids = sorted(fam)
    members = []
    for t in fam_ids:
        ls = [l for l in raw.leases.values() if l["tenant_id"] == t]
        members.append({"tenant_id": t, "legal_name": raw.tenants[t]["legal_name"],
                        "parent_name_in_accounting": raw.tenants[t]["parent_name"] or None,
                        "leases": [{"lease_id": l["lease_id"], "property": l["property"], "area_sf": int(l["area_sf"]),
                                    "start": l["start"], "end": l["end"], "status": l["status"]} for l in ls],
                        "evidence": sorted(fam[t])})
    rev = gl_tenant_revenue(raw, set(fam_ids), T12)
    # guaranty
    g = raw.doc(lambda d: d["fm"].get("doc_type") == "guaranty" and "Corvane" in d["body"])
    guaranty = None
    if g:
        g = g[0]
        cap = re.search(r"\(\$([\d,]+\.\d\d)\)", g["clauses"].get("§2.1", ""))
        covered = [x for x in g["related"] if x.startswith("L-")]
        guaranty = {"document": g["path"], "executed": g["executed"], "signed_date": g["fm"].get("signed_date"),
                    "guarantor": "Corvane Holdings, LLC", "cap": D(cap.group(1)) if cap else None,
                    "covers_leases": covered, "scope_clause": strip_md(g["clauses"].get("§3.1", "")),
                    "excludes_clause": strip_md(g["clauses"].get("§3.2", "")),
                    "not_covered_family_leases": sorted(l["lease_id"] for m in members for l in m["leases"] if l["lease_id"] not in covered)}
    # cross-default: loans with a cross-default clause, and which other loans trigger it
    xdef = []
    for lid, v in loans.items():
        if v["cross_default_clause"]:
            m = re.search(r"Lender \(([^)]+)\)", v["cross_default_clause"])
            lender = m.group(1) if m else v["lender_tracker"]
            thr = re.search(r"greater than \$([\d,]+)", v["cross_default_clause"])
            thr = D(thr.group(1)) if thr else ZERO
            trig = [o for o, ov in loans.items() if o != lid and lender in (ov["lender_tracker"], *ov["lender_accounting"]) and ov["balance_accounting"] > thr]
            xdef.append({"loan": lid, "clause": "§9.3", "text": v["cross_default_clause"], "lender": lender,
                         "threshold_principal": thr, "triggered_by_default_under": trig})
    # scenario: remove family base rent + recoveries (T12), expenses unchanged
    scen = {}
    for lid, v in loans.items():
        hit = [m for m in members for l in m["leases"] if l["property"] in v["collateral"]]
        if not hit:
            continue
        removed = defaultdict(Decimal)
        detail = []
        for (t, p, a), amt in sorted(rev.items()):
            if p in v["collateral"]:
                removed[a] += amt
                detail.append({"tenant_id": t, "property": p, "account": a, "account_name": raw.coa[a]["account_name"], "t12_amount": money(amt)})
        cur = v["dscr_t12_nov_2026"]
        tot_removed = removed["4000"] + removed["4100"]
        noi_after = D(cur["noi"]) - tot_removed
        scen[lid] = {"collateral": v["collateral"], "removed_base_rent": money(removed["4000"]),
                     "removed_recoveries": money(removed["4100"]), "removed_total": money(tot_removed),
                     "removed_detail": detail,
                     "noi_before": cur["noi"], "noi_after": money(noi_after), "debt_service": cur["debt_service"],
                     "dscr_before": cur["dscr"], "dscr_after": ratio(noi_after, D(cur["debt_service"])),
                     "covenant_min_dscr": v["covenant_min_dscr"],
                     "breaches_covenant_after": ratio(noi_after, D(cur["debt_service"])) < v["covenant_min_dscr"],
                     "below_1x_after": ratio(noi_after, D(cur["debt_service"])) < 1}
    # Dallas flagship
    dal = [c for c, p in props.items() if p["city"] == "Dallas"]
    dcode = dal[0]
    dloan = [l for l, v in loans.items() if dcode in v["collateral"]][0]
    dp = props[dcode]
    corv = [t for t in dp["top_tenants_by_base_rent"] if t["tenant_id"] in fam_ids]
    A["corvane_family"] = {"parent": "Corvane Holdings, LLC", "members": members, "guaranty": guaranty,
                           "cross_default": xdef, "scenario_remove_family_rent_and_recoveries": scen}
    A["dallas_flagship"] = {
        "dallas_property_count": len(dal), "property": dcode, "loan": dloan,
        "occupancy_pct": dp["occupancy_pct"], "leased_sf": dp["leased_sf"], "rsf": dp["rsf"],
        "in_place_monthly_base_rent": dp["in_place_monthly_base_rent"], "in_place_annual_base_rent": dp["in_place_annual_base_rent"],
        "corvane_share_of_in_place_base_rent_pct": corv[0]["share_pct"] if corv else None,
        "t12_revenue": dp["t12"]["revenue"], "t12_opex": dp["t12"]["operating_expense"], "t12_noi": dp["t12"]["noi"],
        "t12_interest": dp["t12"]["interest_expense"],
        "dscr": loans[dloan]["dscr_t12_nov_2026"]["dscr"],
        "covenant_min_dscr": loans[dloan]["covenant_min_dscr"],
        "maturity": {"executed_documents": loans[dloan]["maturity_executed_documents"],
                     "tracker": loans[dloan]["maturity_tracker"],
                     "tracker_extension_status": loans[dloan]["extension_status_tracker"],
                     "accounting": loans[dloan]["maturity_accounting_notes_payable"],
                     "accounting_classification": loans[dloan]["accounting_classification"],
                     "authoritative": loans[dloan]["maturity_authoritative"]},
        "extension": loans[dloan]["extension"],
        "corvane_scenario_dscr": scen.get(dloan, {}).get("dscr_after"),
    }
    ctx["fam_ids"] = fam_ids


# --------------------------------------------------------------- 4 receivables
BUCKETS = ["current_0_30", "days_31_60", "days_61_90", "days_91_plus"]


def bucket_for(d):
    age = (AS_OF - d).days
    return BUCKETS[0] if age <= 30 else BUCKETS[1] if age <= 60 else BUCKETS[2] if age <= 90 else BUCKETS[3]


@section
def s_receivables(raw, A, ctx):
    rows = []
    for r in raw.aging:
        b = {k: D(r[k]) for k in BUCKETS}
        rows.append({"tenant_id": r["tenant_id"], "tenant_name": r["tenant_name"], "property": r["property"],
                     **{k: money(v) for k, v in b.items()}, "total": money(D(r["total"])),
                     "buckets_sum_equals_total": sum(b.values(), ZERO) == D(r["total"])})
    tot = {k: money(sum((D(r[k]) for r in rows if D(r[k]) > 0), ZERO)) for k in BUCKETS}
    credits = [r for r in rows if any(D(r[k]) < 0 for k in BUCKETS)]
    # reconstruct aging from the tenant ledger: open charge per invoice line, aged from charge date
    led = defaultdict(list)
    for r in raw.ledger:
        led[r["tenant_id"]].append(r)
    recon = []
    by_t_aging = {r["tenant_id"]: r for r in rows}
    for t in sorted(set(led) | set(by_t_aging)):
        L = led.get(t, [])
        bal = sum((D(r["amount"]) for r in L), ZERO)
        charges = defaultdict(lambda: [ZERO, None])     # invoice -> [open amount, date]
        unapplied = []
        for r in L:
            amt = D(r["amount"])
            if r["type"] == "Charge":
                c = charges[r["reference"]]
                c[0] += amt
                c[1] = c[1] or pdate(r["date"])
        for r in L:
            amt = D(r["amount"])
            if r["type"] == "Receipt":
                if r["applied_to"] and r["applied_to"] in charges:
                    charges[r["applied_to"]][0] += amt
                else:
                    unapplied.append(r)
        b = {k: ZERO for k in BUCKETS}
        for inv, (amt, d) in charges.items():
            if amt != 0:
                b[bucket_for(d)] += amt
        for r in unapplied:
            b[bucket_for(pdate(r["date"]))] += D(r["amount"])
        ag = by_t_aging.get(t)
        last_running = D(L[-1]["balance"]) if L else ZERO
        ok = ag is not None and all(D(ag[k]) == b[k] for k in BUCKETS) and D(ag["total"]) == bal
        if bal == 0 and ag is None:
            continue
        recon.append({"tenant_id": t, "ledger_balance": money(bal), "ledger_last_running_balance": money(last_running),
                      "aging_total": ag["total"] if ag else None,
                      "difference": money(bal - (D(ag["total"]) if ag else ZERO)),
                      "ledger_buckets": {k: money(v) for k, v in b.items()},
                      "unapplied_receipts": [{"date": r["date"], "reference": r["reference"], "amount": money(D(r["amount"]))} for r in unapplied],
                      "reconciles": ok})
    # aging by property vs balance sheet AR (1200)
    bs_ar = {r["property"]: D(r["amount"]) for r in raw.bs if r["account"] == "1200"}
    bs_asof = {r["property"]: r["as_of"] for r in raw.bs}
    by_p = defaultdict(Decimal)
    for r in rows:
        by_p[r["property"]] += D(r["total"])
    bs_prepaid = {r["property"]: D(r["amount"]) for r in raw.bs if r["account"] == "2150"}
    prop_ar = {p: {"aging_net_total": money(by_p.get(p, ZERO)), "balance_sheet_ar": money(bs_ar.get(p, ZERO)),
                   "balance_sheet_prepaid_rent_2150": money(bs_prepaid.get(p, ZERO)),
                   "balance_sheet_as_of": bs_asof.get(p), "difference": money(by_p.get(p, ZERO) - bs_ar.get(p, ZERO)),
                   "difference_explained_by_prepaid_rent": by_p.get(p, ZERO) - bs_ar.get(p, ZERO) == -bs_prepaid.get(p, ZERO)}
               for p in sorted(set(by_p) | set(bs_ar))}
    over90 = sorted([r for r in rows if r["days_91_plus"] > 0], key=lambda r: -r["days_91_plus"])
    fam = set(ctx["fam_ids"])
    A["receivables"] = {
        "as_of": AS_OF,
        "by_tenant": rows,
        "bucket_totals_positive_balances": tot,
        "total_91_plus": tot["days_91_plus"],
        "gross_receivables_excluding_credits": money(sum((r["total"] for r in rows if r["total"] > 0), ZERO)),
        "credit_balances_total": money(sum((r["total"] for r in rows if r["total"] < 0), ZERO)),
        "net_receivables": money(sum((r["total"] for r in rows), ZERO)),
        "tenants_with_91_plus": [{"tenant_id": r["tenant_id"], "tenant_name": r["tenant_name"], "property": r["property"],
                                  "days_91_plus": r["days_91_plus"], "total": r["total"]} for r in over90],
        "credit_balances": [{"tenant_id": r["tenant_id"], "tenant_name": r["tenant_name"], "property": r["property"],
                             "amount": r["total"], "bucket": [k for k in BUCKETS if r[k] < 0]} for r in credits],
        "corvane_family_ar": {r["tenant_id"]: {k: r[k] for k in BUCKETS + ["total"]} for r in rows if r["tenant_id"] in fam},
        "corvane_family_ar_total": money(sum((r["total"] for r in rows if r["tenant_id"] in fam), ZERO)),
        "ledger_reconciliation": recon,
        "all_tenants_reconcile": all(x["reconciles"] for x in recon),
        "aging_vs_balance_sheet_by_property": prop_ar,
    }
    g = A["corvane_family"]["guaranty"]
    t1001 = next((r for r in rows if r["tenant_id"] == "T-1001"), None)
    exp = t1001["total"] if t1001 else ZERO
    g["t1001_ar_total"] = money(exp)
    g["t1001_ar_in_excess_of_cap"] = money(max(ZERO, D(exp) - D(g["cap"])))
    g["phx_atl_family_ar_unguaranteed"] = money(sum((r["total"] for r in rows if r["tenant_id"] in fam and r["tenant_id"] != "T-1001"), ZERO))


# ------------------------------------------------------------------- 5 leasing
@section
def s_leasing(raw, A, ctx):
    props = A["properties"]
    active = []
    for code, p in props.items():
        lm = p["latest_rent_roll"]
        for r in rr_rows(raw, lm, code):
            if r["status"] != "Occupied":
                continue
            end = pdate(r["lease_to"])
            if end < AS_OF:
                continue
            active.append({"lease_id": r["lease_id"], "tenant_id": r["tenant_id"], "tenant_name": r["tenant_name"],
                           "property": code, "area_sf": int(r["area_sf"]), "lease_to": r["lease_to"],
                           "lease_end_leases_csv": raw.leases.get(r["lease_id"], {}).get("end"),
                           "monthly_base_rent": money(D(r["monthly_base_rent"])),
                           "annual_base_rent": money(D(r["monthly_base_rent"]) * 12),
                           "rent_roll_month": lm, "days_to_expiry": (end - AS_OF).days})
    roll = {}
    for n in (30, 90, 180, 365):
        L = sorted([a for a in active if a["days_to_expiry"] <= n], key=lambda a: (a["lease_to"], a["lease_id"]))
        roll["within_%d_days" % n] = {"window": [AS_OF, AS_OF + timedelta(days=n)], "lease_count": len(L),
                                      "area_sf": sum(a["area_sf"] for a in L),
                                      "annual_base_rent": money(sum((a["annual_base_rent"] for a in L), ZERO)),
                                      "leases": L}
    moveouts = []
    for l in raw.leases.values():
        if l["status"] == "Moved Out" and l["move_out"].startswith("2026"):
            moveouts.append({"lease_id": l["lease_id"], "tenant_id": l["tenant_id"],
                             "tenant_name": raw.tenants[l["tenant_id"]]["legal_name"], "property": l["property"],
                             "suite": l["suite"], "area_sf": int(l["area_sf"]), "move_out": l["move_out"],
                             "lease_end": l["end"], "early": l["move_out"] < l["end"]})
    moveouts.sort(key=lambda x: x["move_out"])
    occ = {}
    for code, p in props.items():
        a = p["rent_rolls"].get("2025-11")
        lm = p["latest_rent_roll"]
        b = p["rent_rolls"].get(lm)
        occ[code] = {"from_month": "2025-11", "from_occupancy_pct": a["occupancy_pct"] if a else None,
                     "to_month": lm, "to_occupancy_pct": b["occupancy_pct"] if b else None,
                     "change_pct_points": (b["occupancy_pct"] - a["occupancy_pct"]) if a and b else None,
                     "from_leased_sf": a["leased_sf"] if a else None, "to_leased_sf": b["leased_sf"] if b else None,
                     "to_is_stale": lm != "2026-11"}
    # tracker pipeline vs signed documents
    pipe = []
    for i in raw.tracker["leasing_pipeline"]["items"]:
        tid = i.get("tenant_id") or None
        prospect = i["_name"].split(" - ")[0]
        deal_types = ("lease", "lease_amendment", "loi", "renewal", "renewal_notice", "lease_renewal")
        support = [d["path"] for d in raw.docs if d["executed"] and d["fm"].get("doc_type") in deal_types
                   and (d["fm"].get("signed_date") or "") >= "2026-01-01"
                   and ((tid and tid in d["related"]) or prospect.lower() in d["fm"].get("title", "").lower())]
        mentions = [d["path"] for d in raw.docs if (tid and tid in d["related"]) or prospect.lower() in d["body"].lower()]
        stage = i.get("stage")
        claim = bool(re.search(r"verbal|LOI|drafting|signed", stage or "", re.I))
        pipe.append({"item": i["_name"], "property": i["property_code"], "tenant_id": tid, "deal_type": i.get("deal_type"),
                     "stage": stage, "area_sf": int(D(i.get("area_sf"))), "proposed_rent_psf": D(i.get("proposed_rent_psf")),
                     "target_start": i.get("target_start"), "notes": i.get("notes"),
                     "signed_documents": support, "documents_mentioning": mentions, "stage_implies_commitment": claim,
                     "claim_without_signed_document": claim and not support})
    sterling = None
    for d in raw.doc(lambda d: "L-DEN-LPT-004" in d["related"] and d["fm"].get("doc_type") == "lease"):
        c42 = strip_md(d["clauses"].get("§4.2", ""))
        m = re.search(r"no later than (\d{4}-\d{2}-\d{2})", c42)
        deadline = m.group(1) if m else None
        notices = [x["path"] for x in raw.docs if "T-1604" in x["related"] and x["path"] != d["path"]
                   and x["executed"] and x["fm"].get("doc_type") in ("lease_amendment", "renewal_notice", "loi", "renewal", "lease_renewal")]
        sterling = {"lease_id": "L-DEN-LPT-004", "tenant_id": "T-1604", "lease_expiration": "2027-02-28",
                    "renewal_notice_deadline": deadline, "notice_clause": c42,
                    "renewal_documents_in_library": notices,
                    "option_lapsed_as_of_today": bool(deadline) and pdate(deadline) < TODAY and not notices,
                    "tracker_stage": next((x["stage"] for x in pipe if x["tenant_id"] == "T-1604"), None)}
    A["leasing"] = {"rollover": roll, "moveouts_2026": moveouts,
                    "moveouts_2026_total_sf": sum(m["area_sf"] for m in moveouts),
                    "occupancy_change_nov2025_to_latest": occ,
                    "pipeline": pipe,
                    "pipeline_claims_without_signed_document": [x["item"] for x in pipe if x["claim_without_signed_document"]],
                    "sterling_ascent_renewal": sterling}


# ------------------------------------------------------- 6 rent roll vs GL
def gl_base_rent_by_lease(raw):
    out = defaultdict(Decimal)        # (lease_id, period) -> billed base rent
    for r in raw.gl:
        if r["account"] == "4000":
            m = re.search(r"(L-[A-Z]{3}-[A-Z]{3}-\d{3})", r["description"])
            if m:
                out[(m.group(1), r["period"])] += D(r["credit"]) - D(r["debit"])
    return out


def amendment_schedule(raw, lease_id):
    """month -> base rent payable per an executed lease amendment's rent schedule table"""
    sched = {}
    docs = raw.doc(lambda d: d["executed"] and d["fm"].get("doc_type") == "lease_amendment" and lease_id in d["related"])
    for d in docs:
        for line in d["body"].splitlines():
            m = re.match(r"^\|\s*(\d{4}-\d{2})\s*\|\s*\$([\d,]+\.\d\d)\s*\|\s*\$([\d,]+\.\d\d)\s*\|\s*\$([\d,]+\.\d\d)\s*\|", line)
            if m:
                sched[m.group(1)] = {"scheduled": D(m.group(2)), "abated": D(m.group(3)),
                                     "payable": D(m.group(2)) - D(m.group(3)), "payable_column_as_printed": D(m.group(4)),
                                     "document": d["path"], "signed_date": d["fm"].get("signed_date")}
    return sched


@section
def s_rentroll_vs_gl(raw, A, ctx):
    GLB = gl_base_rent_by_lease(raw)
    diffs = []
    for m in YTD26:
        for r in raw.rent_rolls.get(m, []):
            if r["status"] != "Occupied":
                continue
            lid = r["lease_id"]
            rr = D(r["monthly_base_rent"])
            gl = GLB.get((lid, m), ZERO)
            if rr == gl:
                continue
            diffs.append({"month": m, "lease_id": lid, "tenant_id": r["tenant_id"], "tenant_name": r["tenant_name"],
                          "property": r["property"], "rent_roll_monthly_base": money(rr), "gl_base_billed": money(gl),
                          "difference_rr_minus_gl": money(rr - gl)})
    # classify
    by_lease = defaultdict(list)
    for d in diffs:
        by_lease[d["lease_id"]].append(d)
    escalations = []
    for lid, L in by_lease.items():
        sched = amendment_schedule(raw, lid)
        for d in L:
            a = sched.get(d["month"])
            if a:
                d["explanation"] = "signed amendment (%s, signed %s): base rent payable %s (scheduled %s, abated %s); rent roll still shows the unabated rent" % (
                    a["document"], a["signed_date"], a["payable"], a["scheduled"], a["abated"])
                d["explained_by_signed_amendment"] = True
                d["gl_minus_amendment_payable"] = money(D(d["gl_base_billed"]) - a["payable"])
            else:
                prev = prev_month(d["month"])
                prev_rr = next((D(x["monthly_base_rent"]) for x in raw.rent_rolls.get(prev, []) if x["lease_id"] == lid), None)
                first = min(x["month"] for x in L)
                base_rr = next((D(x["monthly_base_rent"]) for x in raw.rent_rolls.get(prev_month(first), []) if x["lease_id"] == lid), None)
                if D(d["rent_roll_monthly_base"]) > D(d["gl_base_billed"]) and base_rr is not None and D(d["gl_base_billed"]) == base_rr:
                    d["explanation"] = "escalation in rent roll from %s not billed in GL (GL still at prior rent %s)" % (first, money(base_rr))
                    d["escalation_not_billed"] = True
                else:
                    d["explanation"] = "unexplained"
                d["explained_by_signed_amendment"] = False
        esc = [d for d in L if d.get("escalation_not_billed")]
        if esc:
            doc = raw.doc(lambda x: x["fm"].get("doc_type") == "lease" and lid in x["related"])
            escalations.append({"lease_id": lid, "tenant_id": esc[0]["tenant_id"], "tenant_name": esc[0]["tenant_name"],
                                "property": esc[0]["property"], "effective_month": esc[0]["month"],
                                "months_not_billed": [d["month"] for d in esc],
                                "old_monthly_base": esc[0]["gl_base_billed"], "new_monthly_base": esc[0]["rent_roll_monthly_base"],
                                "monthly_shortfall": esc[0]["difference_rr_minus_gl"],
                                "cumulative_shortfall_through_2026_11": money(sum((D(d["difference_rr_minus_gl"]) for d in esc), ZERO)),
                                "lease_clause": strip_md(doc[0]["clauses"].get("§4.1", "")) if doc else None})
    nov = [d for d in diffs if d["month"] == "2026-11"]
    nov_by_prop = defaultdict(Decimal)
    for d in nov:
        nov_by_prop[d["property"]] += D(d["difference_rr_minus_gl"])
    # Nov totals per property (rent roll vs GL)
    tot = {}
    for code, p in A["properties"].items():
        rows = [r for r in raw.rent_rolls.get("2026-11", []) if r["property"] == code and r["status"] == "Occupied"]
        gl = sum((v for (l, m), v in GLB.items() if m == "2026-11" and l.startswith("L-%s-" % code)), ZERO)
        tot[code] = {"rent_roll_monthly_base": money(sum((D(r["monthly_base_rent"]) for r in rows), ZERO)) if rows else None,
                     "gl_base_billed": money(gl), "difference": money(sum((D(r["monthly_base_rent"]) for r in rows), ZERO) - gl) if rows else None,
                     "comparable": bool(rows) and gl != 0,
                     "note": None if rows and gl else ("no 2026-11 rent roll (latest %s)" % p["latest_rent_roll"] if not rows else "no 2026-11 GL close")}
    occ_ids = {(r["lease_id"], m) for m in YTD26 for r in raw.rent_rolls.get(m, []) if r["status"] == "Occupied"}
    have_roll = {(r["property"], m) for m in YTD26 for r in raw.rent_rolls.get(m, [])}
    billed_not_on_roll = [{"lease_id": l, "month": m, "gl_base_billed": money(v)} for (l, m), v in sorted(GLB.items())
                          if m in YTD26 and v != 0 and (l, m) not in occ_ids and (l[2:9], m) in have_roll]
    A["rent_roll_vs_gl"] = {"month": "2026-11", "lease_differences_2026_11": nov,
                            "gl_billed_leases_not_occupied_on_rent_roll_2026": billed_not_on_roll,
                            "by_property_2026_11": tot,
                            "all_differences_2026": diffs,
                            "escalations_not_billed": escalations}
    ctx["GLB"] = GLB


# ------------------------------------------------------------ 7 cost anomalies
CAPITAL_RX = re.compile(r"\b(capital|capex|replacement|replace)\b", re.I)


@section
def s_costs(raw, A, ctx):
    ISA = ctx["ISA"]
    opx = ctx["opx_accts"]
    bud = defaultdict(Decimal)
    for r in raw.budget:
        bud[(r["property"], r["month"], r["account"])] += D(r["amount"])
    rows, flagged = [], []
    for code, p in A["properties"].items():
        months26 = [m for m in YTD26 if any((code, m, a) in ISA for a in opx)]
        months25 = ["2025" + m[4:] for m in months26]
        for a in opx:
            c26 = sum((ISA.get((code, m, a), ZERO) for m in months26), ZERO)
            c25 = sum((ISA.get((code, m, a), ZERO) for m in months25), ZERO)
            b26 = sum((bud.get((code, m, a), ZERO) for m in months26), ZERO)
            v25, vb = c26 - c25, c26 - b26
            row = {"property": code, "account": a, "account_name": raw.coa[a]["account_name"],
                   "months_compared": [months26[0], months26[-1]] if months26 else None, "month_count": len(months26),
                   "actual_2026": money(c26), "actual_2025_same_months": money(c25), "budget_2026_same_months": money(b26),
                   "var_vs_2025": money(v25), "var_vs_2025_pct": pct(v25, c25),
                   "var_vs_budget": money(vb), "var_vs_budget_pct": pct(vb, b26)}
            row["flag_vs_2025"] = abs(v25) > 50000 and c25 != 0 and abs(v25) * 100 / abs(c25) > 25
            row["flag_vs_budget"] = abs(vb) > 50000 and b26 != 0 and abs(vb) * 100 / abs(b26) > 25
            rows.append(row)
            if row["flag_vs_2025"] or row["flag_vs_budget"]:
                flagged.append(row)
    # capital-described invoices booked to opex accounts
    cap_in_opex = []
    for r in raw.gl:
        if r["account"] in opx and D(r["debit"]) > 0 and CAPITAL_RX.search(r["description"]):
            cap_in_opex.append({"source": "gl_detail", "journal_id": r["journal_id"], "date": r["date"], "period": r["period"],
                                "property": r["property"], "account": r["account"], "account_name": r["account_name"],
                                "vendor": r["vendor_tenant"], "reference": r["reference"], "description": r["description"],
                                "amount": money(D(r["debit"]))})
    for r in raw.payables:
        if r["account"] in opx and CAPITAL_RX.search(r["description"]):
            cap_in_opex.append({"source": "payables_open", "journal_id": r["journal_id"], "date": r["invoice_date"],
                                "property": r["property"], "account": r["account"], "account_name": r["account_name"],
                                "vendor": r["vendor"], "reference": r["invoice_no"], "description": r["description"],
                                "amount": money(D(r["amount"])), "status": r["status"], "paid_date": r["paid_date"]})
    # duplicate postings: same vendor + same reference expensed/capitalised in more than one journal entry
    grp = defaultdict(list)
    for r in raw.gl:
        cat = raw.coa.get(r["account"], {}).get("category")
        if (cat == "Operating Expense" or r["account"] == "1550") and D(r["debit"]) > 0 and r["vendor_tenant"] and r["reference"]:
            grp[(r["property"], r["vendor_tenant"], r["reference"])].append(r)
    dups = []
    for (pcode, v, ref), L in sorted(grp.items()):
        if len({r["journal_id"] for r in L}) > 1:
            amt = [D(r["debit"]) for r in L]
            ap = [r for r in raw.payables if r["invoice_no"] == ref]
            pays = [r for r in raw.gl if r["reference"] == ref and r["account"] == "2000" and D(r["debit"]) > 0]
            dups.append({"property": pcode, "vendor": v, "reference": ref, "account": L[0]["account"],
                         "account_name": L[0]["account_name"], "description": L[0]["description"],
                         "postings": [{"journal_id": r["journal_id"], "date": r["date"], "period": r["period"], "amount": money(D(r["debit"]))} for r in L],
                         "amount_each": money(amt[0]), "duplicate_amount": money(sum(amt[1:], ZERO)),
                         "payments_in_gl": [{"journal_id": r["journal_id"], "date": r["date"], "amount": money(D(r["debit"]))} for r in pays],
                         "payables_open_rows": [{"journal_id": r["journal_id"], "status": r["status"], "amount": money(D(r["amount"]))} for r in ap]})
    # construction jobs vs tracker
    jobs = defaultdict(lambda: {"original": ZERO, "revised": ZERO, "invoiced": ZERO, "lines_over_revised": []})
    meta = {}
    for r in raw.jobs:
        j = jobs[r["job_id"]]
        j["original"] += D(r["original_budget"]); j["revised"] += D(r["revised_budget"]); j["invoiced"] += D(r["invoiced_to_date"])
        if D(r["invoiced_to_date"]) > D(r["revised_budget"]):
            j["lines_over_revised"].append({"cost_code": r["cost_code"], "line": r["line_description"],
                                            "revised": money(D(r["revised_budget"])), "invoiced": money(D(r["invoiced_to_date"])),
                                            "over": money(D(r["invoiced_to_date"]) - D(r["revised_budget"]))})
        meta[r["job_id"]] = r
    trk = {i["job_id"]: i for i in raw.tracker["capex_projects"]["items"]}
    jobs_out = []
    for jid, j in sorted(jobs.items()):
        t = trk.get(jid, {})
        jobs_out.append({"job_id": jid, "property": meta[jid]["property"], "job_name": meta[jid]["job_name"], "status": meta[jid]["status"],
                         "original_budget": money(j["original"]), "revised_budget": money(j["revised"]),
                         "invoiced_to_date": money(j["invoiced"]), "over_revised_budget": money(j["invoiced"] - j["revised"]),
                         "is_over_budget": j["invoiced"] > j["revised"], "lines_over_revised": j["lines_over_revised"],
                         "tracker": {k: t.get(k) for k in ("status", "original_budget", "revised_budget", "invoiced_to_date", "pct_complete")},
                         "tracker_matches_accounting": t and D(t.get("original_budget")) == j["original"] and D(t.get("revised_budget")) == j["revised"] and D(t.get("invoiced_to_date")) == j["invoiced"]})
    # Tampa CAM R&M detail
    tpa = "TPA-WSC"
    rm = "5300"
    roof = [c for c in cap_in_opex if c["property"] == tpa and c["source"] == "gl_detail"]
    roof_amt = sum((D(c["amount"]) for c in roof), ZERO)
    rm26 = sum((ISA.get((tpa, m, rm), ZERO) for m in YTD26), ZERO)
    rm25 = sum((ISA.get((tpa, m, rm), ZERO) for m in YTD25), ZERO)
    rm25fy = sum((ISA.get((tpa, "2025-%02d" % i, rm), ZERO) for i in range(1, 13)), ZERO)
    rmb = sum((bud.get((tpa, m, rm), ZERO) for m in YTD26), ZERO)
    rmbfy = sum((bud.get((tpa, "2026-%02d" % i, rm), ZERO) for i in range(1, 13)), ZERO)
    contract = raw.doc(lambda d: "SR-24417" in d["body"] and d["fm"].get("doc_type") == "vendor_contract")
    life = 20
    iron = [r for r in raw.rent_rolls.get("2026-11", []) if r["lease_id"] == "L-TPA-WSC-001"]
    iron25 = [r for r in raw.rent_rolls.get("2025-12", []) if r["lease_id"] == "L-TPA-WSC-001"]
    tampa = {"property": tpa, "account": rm, "account_name": raw.coa[rm]["account_name"],
             "capital_invoices_in_opex": roof, "capital_amount_in_opex": money(roof_amt),
             "rm_2026_jan_nov": money(rm26), "rm_2025_jan_nov": money(rm25), "rm_2025_full_year": money(rm25fy),
             "rm_budget_2026_jan_nov": money(rmb), "rm_budget_2026_full_year": money(rmbfy),
             "rm_2026_jan_nov_excluding_capital": money(rm26 - roof_amt),
             "var_vs_2025_pct": pct(rm26 - rm25, rm25), "var_vs_budget_pct": pct(rm26 - rmb, rmb),
             "var_vs_2025_excluding_capital_pct": pct(rm26 - roof_amt - rm25, rm25),
             "contract_document": contract[0]["path"] if contract else None,
             "straight_line_annual_amortization_20yr": money(roof_amt / life),
             "ironline_monthly_cam_estimate_2026": money(D(iron[0]["monthly_recoveries"])) if iron else None,
             "ironline_monthly_cam_estimate_2025_12": money(D(iron25[0]["monthly_recoveries"])) if iron25 else None,
             "ironline_pro_rata_share_pct": Decimal("8.75"),
             "ironline_share_of_roof_if_expensed": money(roof_amt * Decimal("0.0875")),
             "ironline_share_of_20yr_amortization": money(roof_amt / life * Decimal("0.0875"))}
    A["cost_anomalies"] = {"opex_comparison": {"basis": "Jan-Nov 2026 vs same months 2025 and 2026 budget (like-for-like closed months)",
                                               "flag_rule": "abs variance > $50,000 AND abs variance > 25%",
                                               "flagged": flagged, "all": rows},
                           "capital_described_in_opex": cap_in_opex,
                           "duplicate_postings": dups,
                           "construction_jobs": jobs_out,
                           "tampa_cam": tampa}


# ------------------------------------------- 8 cross-system conflicts + coverage
def loan_dscr_books(raw, ctx, loan, lid, months):
    noi = sum((ctx["noi_for"](p, months)[2] for p in loan["collateral"]), ZERO)
    it, pr = loan_debt_service(raw, lid, months)
    ds = sum(it.values(), ZERO) + (sum(pr.values(), ZERO) if loan["agreement"]["debt_service_includes_principal"] else ZERO)
    return money(noi), money(ds), ratio(noi, ds)


@section
def s_conflicts(raw, A, ctx):
    import hashlib
    L, P = A["loans"], A["properties"]
    C = []

    def add(field, entity, acc, trk, doc, auth, why, severity="material", conflict=None):
        C.append({"field": field, "entity": entity, "accounting": acc, "tracker": trk, "documents": doc,
                  "authoritative": auth, "why": why, "severity": severity,
                  "conflict": conflict if conflict is not None else len({json.dumps(x, cls=Enc) for x in (acc, trk, doc) if x is not None}) > 1})

    for lid, v in L.items():
        acc_m, trk_m, doc_m = v["maturity_accounting_notes_payable"], v["maturity_tracker"], v["maturity_executed_documents"]
        if len({acc_m, trk_m, doc_m}) > 1:
            unsigned = [m["document"] for m in v["modifications_and_extensions"] if m["doc_type"] == "loan_extension" and not m["executed"]]
            add("loan maturity", lid, acc_m, trk_m, "%s (executed loan agreement §2.5)%s" % (doc_m, "; extension to %s exists only as an UNSIGNED draft: %s" % (
                v["agreement"]["extension_option"]["extended_maturity_date"], unsigned[0]) if unsigned else ""),
                doc_m, "Executed loan documents govern; §2.6.3 says no extension is effective until fully executed and a draft does not extend the Maturity Date. Accounting agrees (note classified current).")
            add("extension status", lid, "note classified %s" % v["accounting_classification"], v["extension_status_tracker"],
                "no executed extension agreement" if unsigned else "executed", "Not extended" if unsigned else "Extended",
                "Only an executed extension agreement can extend (§2.6.3).")
        elif v["modifications_and_extensions"]:
            for m in v["modifications_and_extensions"]:
                if m["doc_type"] == "loan_extension" and m["executed"]:
                    add("loan maturity", lid, acc_m, trk_m, "%s (executed extension %s, signed %s)" % (doc_m, m["document"], m["signed_date"]), doc_m,
                        "All three sources agree after the executed extension.", "info", conflict=False)
        if v["tracker_balance_stale"] or v["tracker_vs_accounting_balance_diff"] != 0:
            add("loan balance", lid, v["balance_accounting"], "%s as of %s" % (v["balance_tracker"], v["balance_tracker_as_of"]), None,
                v["balance_accounting"], "Balance sheet / notes payable at the 2026-11-30 close is current; the tracker balance is as of %s (last updated %s)." % (
                    v["balance_tracker_as_of"], v["tracker_last_updated"]))
        sp_t = v["spread_pct_tracker"]
        if v["rate_type"] == "Floating" and sp_t and D(sp_t.rstrip("%")) != v["spread_pct_documents"]:
            add("loan spread", lid, None, sp_t, "%s%%" % v["spread_pct_documents"], "%s%%" % v["spread_pct_documents"], "Executed loan documents govern.")
    # rent roll vs GL vs lease documents
    for d in A["rent_roll_vs_gl"]["lease_differences_2026_11"]:
        if d.get("explained_by_signed_amendment"):
            sch = amendment_schedule(raw, d["lease_id"])["2026-11"]
            add("2026-11 monthly base rent", d["lease_id"], d["gl_base_billed"], None,
                "%s payable per signed amendment (rent roll shows %s)" % (money(sch["payable"]), d["rent_roll_monthly_base"]), money(sch["payable"]),
                "Signed Amendment No. 2 (2026-09-20) abates %s/month for Oct 2026-Jan 2027 (payable = scheduled - abated); GL bills it exactly (difference %s); the rent roll was not updated and still shows the unabated %s." % (
                    money(sch["abated"]), d["gl_minus_amendment_payable"], d["rent_roll_monthly_base"]))
        elif d.get("escalation_not_billed"):
            add("2026-11 monthly base rent", d["lease_id"], d["gl_base_billed"], None,
                "%s per lease escalation (rent roll also %s)" % (d["rent_roll_monthly_base"], d["rent_roll_monthly_base"]), d["rent_roll_monthly_base"],
                "Lease escalation is automatic (§4.2); landlord's failure to bill does not waive it. GL under-billed.")
    # Corvane parent / watchlist
    for m in A["corvane_family"]["members"]:
        add("tenant parent", m["tenant_id"], "parent_name blank", "Corvane Holdings, LLC", "wholly owned subsidiary of Corvane Holdings, LLC (lease recital B)",
            "Corvane Holdings, LLC", "Accounting tenants.csv never carries a parent; documents and the tracker establish the family.", "info")
    wl = {i["tenant_id"]: i for i in raw.tracker["tenant_watchlist"]["items"]}
    ar = {r["tenant_id"]: r for r in A["receivables"]["by_tenant"]}
    plan_docs = [d for d in raw.docs if d["fm"].get("doc_type") in ("payment_plan", "payment_plan_request", "payment_receipt")]
    t1 = wl.get("T-1001")
    if t1:
        a = ar.get("T-1001")
        receipt = [d for d in plan_docs if d["fm"].get("doc_type") == "payment_receipt" and d["executed"]]
        docs_txt = "; ".join("%s (%s, executed=%s)" % (d["path"], d["fm"].get("doc_type"), d["executed"]) for d in plan_docs) or None
        if a and D(a["total"]) > 0:
            add("T-1001 collections status", "T-1001", "AR %s (91+ %s)" % (a["total"], a["days_91_plus"]),
                "%s: %s" % (t1["status"], t1["note"]), docs_txt, "Accounting aging; no signed payment plan",
                "Tracker presents a promised December catch-up; the only correspondence is a payment-plan request that is expressly not an agreement, and the aging shows %s outstanding, %s over 90 days." % (a["total"], a["days_91_plus"]),
                conflict=True)
        else:
            add("T-1001 collections status", "T-1001", "AR 0.00 (no aging row)", "%s: %s" % (t1["status"], t1["note"]), docs_txt,
                "Paid; account current", "Aging, tracker and the executed payment receipt agree.", "info",
                conflict=not (receipt and t1["status"].startswith("Resolved")))
    for t, i in wl.items():
        a = ar.get(t)
        if i["status"].startswith("Watch") and "Current" in (i.get("note") or "") and not a:
            add("watchlist status", t, "no receivable (current)", "%s / note: %s" % (i["status"], i["note"]), None, "current",
                "Tracker status says slow pay but its own note and the aging show the tenant current.", "minor")
    # leasing pipeline
    st = A["leasing"]["sterling_ascent_renewal"]
    if st:
        add("lease renewal", "L-DEN-LPT-004 / T-1604", "lease ends %s (rent roll)" % st["lease_expiration"], st["tracker_stage"],
            "no renewal notice, LOI or amendment; option notice deadline %s" % st["renewal_notice_deadline"],
            "No renewal; option lapsed" if st["option_lapsed_as_of_today"] else "No renewal yet",
            "Lease §4.2: written notice by the deadline, time of the essence; oral/LOI do not exercise the option.")
    for x in A["leasing"]["pipeline"]:
        if x["claim_without_signed_document"] and x["tenant_id"] != "T-1604":
            add("pipeline stage", x["item"], None, x["stage"], "no signed document", "unsupported claim", "No signed LOI/lease in the document library.", "minor")
    # Tampa roof and duplicate
    for c in A["cost_anomalies"]["capital_described_in_opex"]:
        if c["source"] == "gl_detail":
            add("expense classification", "%s %s" % (c["property"], c["reference"]), "%s %s %s" % (c["account"], c["account_name"], c["amount"]), None,
                "capital replacement; capitalize and depreciate over 20 years (vendor contract §2.1/§6.2, IC memo §5)", "Capital Improvements (1550)",
                "Contract, invoice description and IC approval all say capital; lease §5.2 excludes roof replacement from CAM except amortization.")
    for dpl in A["cost_anomalies"]["duplicate_postings"]:
        add("duplicate posting", "%s %s" % (dpl["property"], dpl["reference"]), "posted %d times (%s)" % (len(dpl["postings"]), ", ".join(p["journal_id"] for p in dpl["postings"])),
            None, "one vendor invoice %s for %s" % (dpl["reference"], dpl["amount_each"]), "one posting of %s" % dpl["amount_each"],
            "Same vendor + same invoice number twice; one was paid %s, the other still sits in open payables." % (dpl["payments_in_gl"][0]["date"] if dpl["payments_in_gl"] else "-"))
    for j in A["cost_anomalies"]["construction_jobs"]:
        if j["is_over_budget"]:
            add("capex job budget", j["job_id"], "invoiced %s vs revised %s" % (j["invoiced_to_date"], j["revised_budget"]),
                "revised %s, invoiced %s, note: %s" % (j["tracker"]["revised_budget"], j["tracker"]["invoiced_to_date"],
                                                      next((i["notes"] for i in raw.tracker["capex_projects"]["items"] if i["job_id"] == j["job_id"]), "")),
                None, "over revised budget by %s" % j["over_revised_budget"], "Invoiced to date exceeds revised budget.", "minor")
    # compliance certificates (as reported) vs books
    cert = []
    for d in raw.doc(lambda d: d["fm"].get("doc_type") == "compliance_certificate"):
        lid = [x for x in d["related"] if x.startswith("LN-")][0]
        rep = {}
        for line in d["body"].splitlines():
            m = re.match(r"^\|\s*(.+?)\s*\|\s*(.+?)\s*\|$", line)
            if m and "$" in m.group(2):
                rep[strip_md(m.group(1))] = D(strip_md(m.group(2)))
            if m and "DSCR (as reported)" in m.group(1):
                rep["DSCR"] = D(strip_md(m.group(2)).rstrip("x"))
        months = [prev_month("2026-09", i) for i in range(11, -1, -1)]
        noi, ds, dscr = loan_dscr_books(raw, ctx, L[lid], lid, months)
        rn = next((v for k, v in rep.items() if k.startswith("T12 Net Operating")), None)
        rd = next((v for k, v in rep.items() if k.startswith("T12 Debt Service")), None)
        cert.append({"loan": lid, "document": d["path"], "test_date": "2026-09-30", "reported_noi": rn, "reported_debt_service": rd,
                     "reported_dscr": rep.get("DSCR"), "books_noi": noi, "books_debt_service_gl": ds, "books_dscr_gl": dscr, "ties": rn == noi and rd == ds and rep.get("DSCR") == ratio(noi, ds, "0.01")})
        cert[-1]["ties"] = bool(cert[-1]["ties"])
        add("Q3 2026 DSCR (compliance certificate)", lid, "books T12 Oct25-Sep26: NOI %s / DS %s = %sx" % (noi, ds, dscr), None,
            "certificate: NOI %s / DS %s = %sx" % (rn, rd, rep.get("DSCR")), "books (lender may recalculate, §7.2)",
            "Certificate vs closed books for the same T12 period.", "material", conflict=not cert[-1]["ties"])
    # PM report occupancy vs rent roll
    pm = []
    for d in raw.doc(lambda d: d["fm"].get("doc_type") == "pm_report"):
        code = d["related"][0]
        m = re.search(r"as of (\d{4}-\d{2}-\d{2})[^:]*:\s*\*\*(\d+)%\*\*", d["clauses"].get("§2.1", ""))
        if not m:
            continue
        mon = m.group(1)[:7]
        rr = P[code]["rent_rolls"].get(mon, {}).get("occupancy_pct")
        pm.append({"property": code, "report_as_of": m.group(1), "report_occupancy_pct": int(m.group(2)), "rent_roll_occupancy_pct": rr,
                   "agrees_after_rounding": rr is not None and int(D(rr).quantize(Decimal("1"), rounding=ROUND_HALF_UP)) == int(m.group(2))})
    # IC memo Q1 DSCRs (as reported) vs books
    ic = []
    for d in raw.doc(lambda d: d["fm"].get("doc_type") == "ic_memo"):
        for line in d["body"].splitlines():
            m = re.match(r"^\|\s*(LN-\d\d)\s*\|.*\|\s*([\d.]+)x\s*\|$", line)
            if m:
                lid = m.group(1)
                months = [prev_month("2026-03", i) for i in range(11, -1, -1)]
                noi, ds, dscr = loan_dscr_books(raw, ctx, L[lid], lid, months)
                ic.append({"loan": lid, "document": d["path"], "reported_dscr_q1_2026": D(m.group(2)), "books_dscr_q1_2026": dscr,
                           "books_noi": noi, "books_debt_service": ds, "ties": D(m.group(2)) == ratio(noi, ds, "0.01")})
    # interest day count
    dc = []
    for lid, v in L.items():
        if v["rate_type"] != "Fixed":
            continue
        end_bal = defaultdict(Decimal)
        for r in raw.notes:
            if r["loan_ref"] == lid:
                end_bal[r["month"]] += D(r["balance"])
        it, pr = loan_debt_service(raw, lid, T12)
        # opening balance of month m = closing balance of month m + principal paid in m (notes_payable is month-end)
        opening = {m: end_bal[m] + pr.get(m, ZERO) for m in T12 if m in end_bal}
        exp = {m: money(opening[m] * v["fixed_rate_pct"] / 100 / 12) for m in T12 if m in opening}
        bad = [m for m in exp if money(it.get(m, ZERO)) != exp[m]]
        dc.append({"loan": lid, "agreement_day_count": v["agreement"]["day_count"], "months_checked": len(exp),
                   "months_gl_interest_differs_from_principal_x_rate_div_12": bad})
    # coverage / staleness
    cov = []
    for code, p in P.items():
        if p["rent_roll_stale"]:
            cov.append({"type": "stale rent roll", "entity": code, "latest": p["latest_rent_roll"], "expected": "2026-11",
                        "missing": p["missing_rent_roll_months"]})
        if p["last_closed_month"] != "2026-11":
            cov.append({"type": "missing close", "entity": code, "latest": p["last_closed_month"], "expected": "2026-11",
                        "missing": p["t12"]["missing_months"],
                        "effect": "T12 NOI covers %d of 12 months; balance sheet as of %s" % (p["t12"]["months_present"],
                                                                                         next(r["as_of"] for r in raw.bs if r["property"] == code))})
    for lid, v in L.items():
        if v["tracker_balance_stale"]:
            cov.append({"type": "stale tracker loan balance", "entity": lid, "latest": v["balance_tracker_as_of"], "expected": "2026-11-30",
                        "tracker_last_updated": v["tracker_last_updated"]})
    # manifest integrity (raw files unchanged since generation)
    bad = []
    for f in raw.manifest.get("files", []):
        fp = os.path.join(raw.root, f["path"])
        h = hashlib.sha256(open(fp, "rb").read()).hexdigest() if os.path.exists(fp) else None
        if h != f["sha256"]:
            bad.append(f["path"])
    A["checks"]["manifest_sha256_mismatches"] = bad
    A["checks"]["manifest_files_checked"] = len(raw.manifest.get("files", []))
    A["conflicts"] = [c for c in C if c["conflict"] or c["severity"] == "info"]
    A["compliance_certificates_vs_books"] = cert
    A["ic_memo_dscr_vs_books"] = ic
    A["pm_report_occupancy_vs_rent_roll"] = pm
    A["interest_day_count_check"] = dc
    A["coverage_flags"] = cov


# --------------------------------------------- 9 consistency scan + summary
def norm_name(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


@section
def s_consistency(raw, A, ctx):
    """Generic cross-source checks that are not planted anomalies (feeds ANOMALIES.md 'Unintended')."""
    out = []
    P = A["properties"]
    for code, p in P.items():
        if p["rsf_tracker"] is not None and p["rsf_tracker"] != p["rsf"]:
            out.append({"check": "RSF properties.csv vs tracker", "entity": code, "a": p["rsf"], "b": p["rsf_tracker"]})
        lm = p["latest_rent_roll"]
        area = p["rent_rolls"][lm]["total_area_sf"]
        if area != p["rsf"]:
            out.append({"check": "rent roll total area vs RSF", "entity": code, "a": area, "b": p["rsf"]})
    for m, rows in raw.rent_rolls.items():
        for r in rows:
            if r["status"] != "Occupied":
                continue
            l = raw.leases.get(r["lease_id"])
            t = raw.tenants.get(r["tenant_id"])
            if not l:
                out.append({"check": "rent roll lease missing from leases.csv", "entity": r["lease_id"], "a": m, "b": None})
                continue
            for f_rr, f_l in (("lease_from", "start"), ("lease_to", "end"), ("area_sf", "area_sf")):
                if r[f_rr] != l[f_l] and m == "2026-11":
                    out.append({"check": "rent roll %s vs leases.csv %s" % (f_rr, f_l), "entity": r["lease_id"], "a": r[f_rr], "b": l[f_l]})
            if t and r["tenant_name"] != t["legal_name"] and m == "2026-11":
                out.append({"check": "rent roll tenant name vs tenants.csv", "entity": r["tenant_id"], "a": r["tenant_name"], "b": t["legal_name"]})
            psf = money(D(r["monthly_base_rent"]) * 12 / D(r["area_sf"]))
            if abs(psf - D(r["annual_rent_psf"])) > Decimal("0.01") and m == "2026-11":
                out.append({"check": "rent roll annual_rent_psf vs monthly*12/area", "entity": r["lease_id"], "a": r["annual_rent_psf"], "b": psf})
    # tracker loans vs documents: lender names, guarantor, collateral
    tr = {i["_name"]: i for i in raw.tracker["loan_master"]["items"]}
    for lid, v in A["loans"].items():
        d = next(x for x in raw.docs if x["path"] == v["agreement"]["document"])
        lender_doc = next((x.replace(" (Lender)", "") for x in d["fm"].get("parties", []) if x.endswith("(Lender)")), None)
        if lender_doc and norm_name(lender_doc) != norm_name(tr[lid]["lender"]):
            out.append({"check": "lender name: loan agreement vs tracker/accounting", "entity": lid, "a": lender_doc, "b": tr[lid]["lender"]})
        tcol = [x.strip() for x in tr[lid]["collateral"].split(",")]
        if sorted(tcol) != sorted(v["collateral"]):
            out.append({"check": "collateral tracker vs balance sheet", "entity": lid, "a": v["collateral"], "b": tcol})
        if v["agreement"]["original_principal"] and D(tr[lid]["original_balance"]) != v["agreement"]["original_principal"]:
            out.append({"check": "original principal tracker vs agreement", "entity": lid, "a": tr[lid]["original_balance"], "b": v["agreement"]["original_principal"]})
        if v["rate_type"] == "Fixed" and D(tr[lid]["fixed_rate"].rstrip("%")) != v["agreement"]["fixed_rate_pct"]:
            out.append({"check": "fixed rate tracker vs agreement", "entity": lid, "a": tr[lid]["fixed_rate"], "b": v["agreement"]["fixed_rate_pct"]})
        tcov = first_x(tr[lid]["covenants"])
        if tcov != v["covenant_min_dscr"]:
            out.append({"check": "covenant tracker vs agreement", "entity": lid, "a": str(tcov), "b": str(v["covenant_min_dscr"])})
    # Corvane guarantor naming across documents
    names = defaultdict(set)
    for d in raw.docs:
        for m in re.finditer(r"Corvane Holdings[,]? (LLC|Inc\.|Corp\.|Corporation|L\.L\.C\.|Ltd\.|Group)", d["body"], re.I):
            names[m.group(0).lower()].add(d["path"])
    for i in raw.tracker["tenant_watchlist"]["items"]:
        if i.get("parent"):
            names[i["parent"].lower()].add("tracker/tenant_watchlist.json")
    if len(names) > 1:
        out.append({"check": "Corvane parent / guarantor named differently", "entity": "Corvane Holdings",
                    "a": {k: sorted(v) for k, v in names.items()}, "b": None})
    # tenants.csv parent_name blank while documents name a parent
    # guarantor party name in guaranty vs lease
    g = A["corvane_family"]["guaranty"]
    if g:
        gd = next(x for x in raw.docs if x["path"] == g["document"])
        gp = [x for x in gd["fm"].get("parties", []) if "Guarantor" in x]
        g["guarantor_party_frontmatter"] = gp[0] if gp else None
    # CAM reconciliation draft tenant table vs the rent roll of the same property
    for d in raw.doc(lambda d: d["fm"].get("doc_type") in ("cam_reconciliation", "cam_estimate") or "CAM Estimate and Reconciliation" in d["path"]):
        code = next((x for x in d["related"] if x in A["properties"]), None) or d["path"].split("/")[1]
        rr = [r for r in raw.rent_rolls.get(A["properties"][code]["latest_rent_roll"], []) if r["property"] == code and r["status"] == "Occupied"]
        rr_names = {norm_name(r["tenant_name"].split(",")[0]) for r in rr}
        rr_units = {r["unit"]: int(r["area_sf"]) for r in rr}
        mism = []
        for line in d["body"].splitlines():
            m = re.match(r"^\|\s*([^|*]+?)\s*\|\s*(Unit \d+|Anchor \w+)\s*\|\s*([\d,]+)\s*\|", line)
            if m:
                nm = re.sub(r"\s*\(T-\d+\)", "", m.group(1))
                unit, sf = m.group(2), int(m.group(3).replace(",", ""))
                if norm_name(nm) not in rr_names or rr_units.get(unit) != sf:
                    mism.append({"letter": "%s / %s / %s SF" % (nm, unit, sf),
                                 "rent_roll_unit": "%s SF" % rr_units[unit] if unit in rr_units else "unit not on rent roll",
                                 "rent_roll_tenant": next((r["tenant_name"] for r in rr if r["unit"] == unit), None)})
        if mism:
            out.append({"check": "CAM reconciliation tenant table vs rent roll", "entity": d["path"], "a": mism,
                        "b": "%d of the letter's named rows do not match the rent roll tenant/unit/SF" % len(mism)})
    A["consistency_scan"] = out

    # ---------------- headline summary (printed by run())
    dal = A["dallas_flagship"]
    sc = A["corvane_family"]["scenario_remove_family_rent_and_recoveries"]
    mat = [l for l, v in A["loans"].items() if v["maturing_within_12_months_of_today"]]
    nov = A["rent_roll_vs_gl"]["by_property_2026_11"][dal["property"]]
    tpa = A["cost_anomalies"]["tampa_cam"]
    dup = A["cost_anomalies"]["duplicate_postings"]
    A["headline"] = {
        "dallas_dscr": dal["dscr"], "dallas_t12_noi": dal["t12_noi"], "dallas_t12_debt_service": A["loans"][dal["loan"]]["dscr_t12_nov_2026"]["debt_service"],
        "dallas_maturity": dal["maturity"],
        "corvane_scenario_dscr": {k: v["dscr_after"] for k, v in sc.items()},
        "ar_91_plus_total": A["receivables"]["total_91_plus"],
        "loans_maturing_within_12_months": mat,
        "dallas_rent_roll_vs_gl_2026_11": nov["difference"],
        "tampa_capital_in_opex": tpa["capital_amount_in_opex"],
        "duplicate_postings": [(d["reference"], d["duplicate_amount"]) for d in dup],
    }
    A["_summary"] = [
        "Dallas %s / %s: T12 NOI %s / DS %s = DSCR %sx (min %sx)" % (dal["property"], dal["loan"], dal["t12_noi"],
            A["headline"]["dallas_t12_debt_service"], dal["dscr"], dal["covenant_min_dscr"]),
        "LN-01 maturity: executed docs %s | tracker %s (%s) | accounting %s, %s" % (dal["maturity"]["executed_documents"], dal["maturity"]["tracker"],
            dal["maturity"]["tracker_extension_status"], dal["maturity"]["accounting"], dal["maturity"]["accounting_classification"]),
        "Corvane-family scenario DSCR: " + ", ".join("%s %sx -> %sx" % (k, v["dscr_before"], v["dscr_after"]) for k, v in sc.items()),
        "AR 91+ total %s (%s); credit balances %s" % (A["receivables"]["total_91_plus"],
            ", ".join("%s %s" % (t["tenant_id"], t["days_91_plus"]) for t in A["receivables"]["tenants_with_91_plus"]), A["receivables"]["credit_balances_total"]),
        "Loans maturing within 12 months of %s: %s" % (TODAY, ", ".join("%s (%s)" % (l, A["loans"][l]["maturity_authoritative"]) for l in mat)),
        "Dallas 2026-11 rent roll %s vs GL %s: diff %s" % (nov["rent_roll_monthly_base"], nov["gl_base_billed"], nov["difference"]),
        "Tampa 5300 Jan-Nov 2026 %s vs 2025 %s (%s%%), capital-in-opex %s" % (tpa["rm_2026_jan_nov"], tpa["rm_2025_jan_nov"], tpa["var_vs_2025_pct"], tpa["capital_amount_in_opex"]),
        "Duplicates: " + "; ".join("%s %s %s x%d" % (d["property"], d["vendor"], d["reference"], len(d["postings"])) for d in dup),
        "Conflicts %d, coverage flags %d, consistency findings %d, manifest mismatches %d" % (len(A["conflicts"]), len(A["coverage_flags"]),
            len(out), len(A["checks"]["manifest_sha256_mismatches"])),
    ]

# (sections are appended above this line)


# ======================================================================== MAIN
def summary_lines(A):
    return A.get("_summary", [])


def run(variant):
    root = os.path.join(SYN, "raw") if variant == "base" else os.path.join(SYN, "variants", variant, "raw")
    if not os.path.isdir(root):
        sys.exit("raw root not found: %s" % root)
    raw = Raw(root, variant)
    A = compute(raw)
    summ = A.pop("_summary", [])
    out = os.path.join(HERE, "answers.json" if variant == "base" else "answers.%s.json" % variant)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(A, f, cls=Enc, indent=2, sort_keys=False)
        f.write("\n")
    print("== %s -> %s" % (variant, os.path.relpath(out, os.path.dirname(DATA))))
    for line in summ:
        print("   " + line)
    return A


def main(argv):
    variants = ["base"]
    for a in argv:
        if a == "--all":
            variants = ["base"] + sorted(os.listdir(os.path.join(SYN, "variants")))
        elif a.startswith("--variant="):
            variants = [a.split("=", 1)[1]]
        elif a in ("-h", "--help"):
            print(__doc__)
            return
        else:
            sys.exit("unknown argument: %s" % a)
    for v in variants:
        run(v)


if __name__ == "__main__":
    main(sys.argv[1:])

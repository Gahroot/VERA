#!/usr/bin/env python3
"""Independent ground truth for VERA v2 data (standard library only, Decimal arithmetic).

Reads ONLY the raw exports (data/v2/raw/ and data/v2/variants/<name>/raw/): accounting CSVs,
documents/*.md + documents/index.csv, and tracker boards when present. It never imports or reads
the generator or the server's store/engine.

Usage: python3 data/v2/ground-truth/compute.py --all          # every variant found
       python3 data/v2/ground-truth/compute.py --variant base  # one variant
"""
import argparse, csv, datetime as dt, glob, json, os, re, sys, time
from collections import defaultdict
from decimal import Decimal as D, ROUND_HALF_UP, getcontext

getcontext().prec = 34
HERE = os.path.dirname(os.path.abspath(__file__))
V2 = os.path.dirname(HERE)
ZERO = D("0")
TODAY = dt.date(2026, 12, 4)


def q2(x):
    return D(x).quantize(D("0.01"), rounding=ROUND_HALF_UP)


def q4(x):
    return D(x).quantize(D("0.0001"), rounding=ROUND_HALF_UP)


def dec(s):
    s = (s or "").strip()
    return D(s) if s else ZERO


def date(s):
    return dt.date.fromisoformat(s[:10]) if s else None


def month_end(y, m):
    nxt = dt.date(y + (m == 12), m % 12 + 1, 1)
    return nxt - dt.timedelta(days=1)


def add_months(d, n):
    y, m = divmod(d.month - 1 + n, 12)
    y += d.year
    m += 1
    return dt.date(y, m, min(d.day, month_end(y, m).day))


def period_add(p, n):
    y, m = int(p[:4]), int(p[5:7])
    y2, m2 = divmod(m - 1 + n, 12)
    return "%04d-%02d" % (y + y2, m2 + 1)


def read_csv(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


# ----------------------------------------------------------------------------------------------
# Raw data access
# ----------------------------------------------------------------------------------------------
class Raw:
    def __init__(self, root):
        self.root = root
        self.acc = os.path.join(root, "accounting")
        self.manifest = json.load(open(os.path.join(root, "manifest.json")))
        self.as_of = date(self.manifest.get("as_of", "2026-12-04"))
        self._cache = {}

    def files(self, sub, pattern):
        return sorted(glob.glob(os.path.join(self.acc, sub, pattern)))

    def table(self, name):
        if name not in self._cache:
            p = os.path.join(self.acc, name + ".csv")
            self._cache[name] = read_csv(p) if os.path.exists(p) else []
        return self._cache[name]

    def multi(self, sub, pattern):
        key = sub + "/" + pattern
        if key not in self._cache:
            rows = []
            for p in self.files(sub, pattern):
                rows.extend(read_csv(p))
            self._cache[key] = rows
        return self._cache[key]

    # --- masters
    @property
    def properties(self):
        return {r["code"]: r for r in self.table("properties")}

    @property
    def coa(self):
        return {r["account"]: r for r in self.table("chart_of_accounts")}

    @property
    def tenants(self):
        return {r["tenant_id"]: r for r in self.table("tenants")}

    def gl(self):
        return self.multi("gl", "gl_detail_*.csv")

    def close_status(self):
        """{(period, property): status}"""
        return {(r["period"], r["property"]): r["status"] for r in self.table("close_calendar")}

    def tracker_dir(self):
        for cand in ("trackers", "tracker", "operations", "boards"):
            p = os.path.join(self.root, cand)
            if os.path.isdir(p):
                return p
        return None


# ----------------------------------------------------------------------------------------------
# Library: GL / NOI
# ----------------------------------------------------------------------------------------------
def gl_check(raw):
    dr = sum(dec(r["debit"]) for r in raw.gl())
    cr = sum(dec(r["credit"]) for r in raw.gl())
    return dr, cr


def noi_by_month(raw, known_on=None, by="period"):
    """{property: {period: {group: amount}}}; amount sign = credit - debit (income +, expense -).
    known_on: only GL lines whose posting_date <= known_on (as-of 'what was recorded').
    by: 'period' (accounting period), or 'effective' (month of effective_date)."""
    coa = raw.coa
    out = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: ZERO)))
    for r in raw.gl():
        a = coa.get(r["account"])
        if not a or a["in_noi"] != "Y":
            continue
        if known_on and date(r["posting_date"]) > known_on:
            continue
        per = r["period"] if by == "period" else r["effective_date"][:7]
        out[r["property"]][per][a["group"]] += dec(r["credit"]) - dec(r["debit"])
    return out


def noi_total(nbm, prop, periods):
    m = nbm.get(prop, {})
    return sum((sum(m.get(p, {}).values(), ZERO) for p in periods), ZERO)


def window(end_period, n):
    return [period_add(end_period, -i) for i in range(n - 1, -1, -1)]


def noi_views(nbm, prop, end_period):
    ytd = ["%s-%02d" % (end_period[:4], m) for m in range(1, int(end_period[5:7]) + 1)]
    return {
        "T1": noi_total(nbm, prop, window(end_period, 1)),
        "T3": noi_total(nbm, prop, window(end_period, 3)),
        "T12": noi_total(nbm, prop, window(end_period, 12)),
        "YTD": noi_total(nbm, prop, ytd),
    }


def latest_closed_period(raw, prop):
    st = raw.close_status()
    ps = sorted(p for (p, pr), s in st.items() if pr == prop and s == "Closed")
    return ps[-1] if ps else None


def gl_balance_by_ref(raw, accounts, as_of):
    """credit - debit by reference (loan id) for accounts, posted on/before as_of."""
    out = defaultdict(lambda: ZERO)
    for r in raw.gl():
        if r["account"] in accounts and date(r["posting_date"]) <= as_of:
            out[r["reference"]] += dec(r["credit"]) - dec(r["debit"])
    return out


def gl_by_ref_period(raw, account, debit_side=True):
    """{(reference, period): amount} for one account (debit - credit if debit_side)."""
    out = defaultdict(lambda: ZERO)
    for r in raw.gl():
        if r["account"] == account and r["reference"]:
            v = dec(r["debit"]) - dec(r["credit"])
            out[(r["reference"], r["period"])] += v if debit_side else -v
    return out


# ----------------------------------------------------------------------------------------------
# Library: AR aging (gross; credits NOT netted)
# ----------------------------------------------------------------------------------------------
def bucket(days):
    if days <= 30:
        return "current_0_30"
    if days <= 60:
        return "days_31_60"
    if days <= 90:
        return "days_61_90"
    return "days_91_plus"


BUCKETS = ["current_0_30", "days_31_60", "days_61_90", "days_91_plus"]


def ar_aging(raw, as_of):
    """Open charge invoices less receipts applied to them (posted on/before as_of).
    Credit memos and unapplied cash are reported separately, never netted.
    Returns {(tenant, property): {bucket: amt, 'total': amt, 'leases': set}}."""
    inv = {}
    for r in raw.multi("invoices", "tenant_invoices_*.csv"):
        d = date(r["invoice_date"])
        if d > as_of:
            continue
        k = r["invoice_id"]
        if k not in inv:
            inv[k] = {"date": d, "tenant": r["tenant_id"], "prop": r["property"], "lease": r["lease_id"], "amt": ZERO}
        inv[k]["amt"] += dec(r["amount"])
    # Settlements per lease: receipts' applied amounts (posted on/before as_of; NSF/reversals negative)
    # plus non-cash settlements booked against an invoice in the AR ledger (prepaid rent applied,
    # write-offs). Credit memos (source 'AR credit memo') are deliberately NOT netted.
    settle = defaultdict(lambda: ZERO)
    for r in raw.multi("receipts", "cash_receipts_*.csv"):
        if date(r["posted_date"]) > as_of:
            continue
        amt = dec(r["applied_amount"])
        if r["reversal_of"] or r["status"] == "NSF":
            amt = -abs(dec(r["amount"])) if r["reversal_of"] else ZERO
        settle[r["lease_id"]] += amt
    for r in raw.gl():
        if r["account"] == "1200" and r["reference"] in inv and r["source"] not in ("Cash receipts", "AR credit memo"):
            if dec(r["credit"]) > 0 and date(r["posting_date"]) <= as_of:
                settle[inv[r["reference"]]["lease"]] += dec(r["credit"])
    by_lease = defaultdict(list)
    for k, v in inv.items():
        by_lease[v["lease"]].append(v)
    out = defaultdict(lambda: {**{b: ZERO for b in BUCKETS}, "total": ZERO, "leases": set()})
    for lease, items in by_lease.items():
        pool = settle.get(lease, ZERO)
        for v in sorted(items, key=lambda x: x["date"]):  # FIFO: oldest charge paid first
            take = min(pool, v["amt"]) if pool > 0 else ZERO
            pool -= take
            open_amt = v["amt"] - take
            if open_amt <= 0:
                continue
            rec = out[(v["tenant"], v["prop"])]
            rec[bucket((as_of - v["date"]).days)] += open_amt
            rec["total"] += open_amt
            rec["leases"].add(lease)
    return out


def credits_by_tenant(raw, as_of):
    out = defaultdict(lambda: ZERO)
    for r in raw.table("credits"):
        if date(r["date"]) <= as_of:
            out[r["tenant_id"]] += dec(r["amount"])
    return out


def export_aging(raw, as_of):
    p = os.path.join(raw.acc, "ar_aging", "ar_aging_%s.csv" % as_of.isoformat())
    if not os.path.exists(p):
        return None
    return {(r["tenant_id"], r["property"]): r for r in read_csv(p)}


# ----------------------------------------------------------------------------------------------
# Library: documents (front matter + clause parsing). Only executed documents count.
# ----------------------------------------------------------------------------------------------
def parse_doc(path):
    txt = open(path, encoding="utf-8").read()
    fm, body = {}, txt
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", txt, re.S)
    if m:
        body = m.group(2)
        key = None
        for line in m.group(1).splitlines():
            if line.startswith("  - ") and key:
                fm.setdefault(key, [])
                if isinstance(fm[key], list):
                    fm[key].append(line[4:].strip().strip('"'))
                continue
            k, _, v = line.partition(":")
            key = k.strip()
            v = v.strip().strip('"')
            fm[key] = v if v else []
    return fm, body


def documents(raw):
    idx = os.path.join(raw.root, "documents", "index.csv")
    out = []
    for r in read_csv(idx):
        p = os.path.join(raw.root, "documents", r["path"])
        fm, body = parse_doc(p) if os.path.exists(p) else ({}, "")
        executed = str(fm.get("executed", r["signed"])).lower() == "true" and r["signed"].lower() == "true"
        out.append({**r, "fm": fm, "body": body, "executed": executed})
    return out


def _money(s):
    return D(s.replace(",", ""))


def _clause(body, num):
    m = re.search(r"^§%s (.*)$" % re.escape(num), body, re.M)
    return m.group(1) if m else ""


def parse_definition(text):
    """Window/reserve/debt-service basis from a DSCR or Debt Yield definition clause."""
    if not text:
        return None
    t = text.lower()
    months, mult = 12, 1
    if "three (3) most recent" in t:
        months, mult = 3, 4
    elif "six (6) most recent" in t:
        months, mult = 6, 2
    m = re.search(r"replacement reserve of \$([0-9.]+) per rentable square foot", t)
    return {"months": months, "annualize": mult, "reserve_psf": D(m.group(1)) if m else ZERO, "text": text}


def parse_loan(doc):
    b, fm = doc["body"], doc["fm"]
    loan = {"loan_id": fm.get("loan_id") or re.search(r"Loan No\. (\S+)", b).group(1).strip("*"),
            "doc_id": doc["doc_id"], "properties": fm.get("property_codes") or [], "signed_date": fm.get("signed_date")}
    m = re.search(r"(Original Principal Amount|Commitment): \*\*\$([0-9,.]+)\*\*", b)
    loan["original_principal"] = _money(m.group(2)) if m else None
    loan["revolving"] = bool(m and m.group(1) == "Commitment")
    m = re.search(r'"Maturity Date" is \*\*(\d{4}-\d\d-\d\d)\*\*', b)
    loan["maturity"] = m.group(1) if m else None
    loan["initial_maturity"] = loan["maturity"]
    rate = _clause(b, "2.2")
    m = re.search(r"fixed rate of ([0-9.]+)%", rate)
    if m:
        loan["rate"] = {"type": "fixed", "rate": D(m.group(1)) / 100}
    else:
        m = re.search(r"SOFR plus ([0-9.]+)%", rate)
        loan["rate"] = {"type": "floating", "spread": D(m.group(1)) / 100 if m else None}
    pay = _clause(b, "2.3")
    m = re.search(r"(\d+)-year amortization", pay)
    loan["amort_years"] = int(m.group(1)) if m else None
    m = re.search(r"interest-only through (\d{4}-\d\d-\d\d)", pay)
    loan["io_through"] = m.group(1) if m else (None if loan["amort_years"] else "maturity")
    # Article 1 definitions (looked up by quoted term, wherever numbered)
    defs = {}
    for mm in re.finditer(r'^§1\.\d+ "([^"]+)"(?: or "([^"]+)")? means,? (.*)$', b, re.M):
        defs[mm.group(2) or mm.group(1)] = mm.group(3)
    ds_def = defs.get("Debt Service", "")
    if "constant rate" in ds_def:
        m = re.search(r"constant rate of ([0-9.]+)% over a thirty \(30\) year|constant rate of ([0-9.]+)%", ds_def)
        loan["debt_service_basis"] = {"type": "constant", "rate": D((m.group(1) or m.group(2))) / 100, "years": 30}
    elif "scheduled principal and interest" in ds_def:
        loan["debt_service_basis"] = {"type": "actual_pi"}
    elif ds_def:
        loan["debt_service_basis"] = {"type": "actual_interest"}
    else:
        loan["debt_service_basis"] = None
    loan["dscr_def"] = parse_definition(defs.get("DSCR"))
    loan["dy_def"] = parse_definition(defs.get("Debt Yield"))
    loan["ltv_def"] = defs.get("LTV")
    cov = {}
    for mm in re.finditer(r"^§7\.\d+ (Minimum (?:Pool )?DSCR|Minimum Debt Yield|Maximum LTV)\. .*?\*\*.*?([0-9.]+)(x|%)\*\*.*?tested (\w+)", b, re.M):
        kind = "dscr" if "DSCR" in mm.group(1) else ("debt_yield" if "Yield" in mm.group(1) else "ltv")
        v = D(mm.group(2)) / (100 if mm.group(3) == "%" else 1)
        cov[kind] = {"threshold": v, "frequency": mm.group(4)}
    for mm in re.finditer(r"^§7\.\d+ Cash (Sweep|Trap)\. If the (DSCR|Debt Yield) as of any Test Date is less than \*\*([0-9.]+)(x|%)\*\*", b, re.M):
        cov["cash_" + mm.group(1).lower() + "_" + ("dscr" if mm.group(2) == "DSCR" else "debt_yield")] = D(mm.group(3)) / (100 if mm.group(4) == "%" else 1)
    loan["covenants"] = cov
    ext = _clause(b, "2.6.2")
    m = re.search(r"window (\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)", ext)
    loan["extension"] = None
    if m:
        m2 = re.search(r"to \*\*(\d{4}-\d\d-\d\d)\*\* \(the \"Extended", _clause(b, "2.6.1"))
        loan["extension"] = {"notice_open": m.group(1), "notice_close": m.group(2), "extended_maturity": m2.group(1) if m2 else None, "conditions": ext}
    return loan


def loans(raw, known_on=None):
    """Loan terms from executed loan agreements, then executed modifications/extensions in effective
    order. known_on: ignore documents uploaded after that date (as-of reconstruction)."""
    docs = documents(raw)
    ok = lambda d: d["executed"] and (not known_on or date(d["uploaded_date"]) <= known_on)
    out = {}
    for d in docs:
        if d["type"] == "loan_agreement" and ok(d):
            ln = parse_loan(d)
            ln["amendments"] = []
            out[ln["loan_id"]] = ln
    for d in sorted((d for d in docs if d["type"] in ("loan_modification", "loan_extension")), key=lambda d: d["effective_date"]):
        lid = d["fm"].get("loan_id")
        if lid not in out:
            continue
        if not d["executed"]:
            out[lid].setdefault("unexecuted_drafts", []).append(d["doc_id"])
            continue
        if not ok(d):
            continue
        b = d["body"]
        ch = {"doc_id": d["doc_id"], "effective": d["effective_date"], "uploaded": d["uploaded_date"]}
        m = re.search(r"extended from (\d{4}-\d\d-\d\d) to \*\*(\d{4}-\d\d-\d\d)\*\*", b)
        if m:
            ch["maturity"] = (m.group(1), m.group(2))
            out[lid]["maturity"] = m.group(2)
        m = re.search(r"fixed rate of ([0-9.]+)% per annum \(previously ([0-9.]+)%\)", b)
        if m:
            ch["rate"] = (m.group(2), m.group(1))
            out[lid]["rate"] = {"type": "fixed", "rate": D(m.group(1)) / 100}
        m = re.search(r"SOFR plus ([0-9.]+)%.*?\(previously ([0-9.]+)%\)", b)
        if m:
            ch["spread"] = (m.group(2), m.group(1))
            out[lid]["rate"] = {"type": "floating", "spread": D(m.group(1)) / 100}
        out[lid]["amendments"].append(ch)
    for d in docs:
        if d["type"] == "payoff_letter" and d["executed"]:
            ids = d["entity_ids"].split(";")
            for lid in ids:
                if lid in out:
                    m = re.search(r"in full on \*\*(\d{4}-\d\d-\d\d)\*\* is \*\*\$([0-9,.]+)\*\*", d["body"])
                    m2 = re.search(r"§2 Reason\. (.*)", d["body"])
                    out[lid]["payoff"] = {"doc_id": d["doc_id"], "date": m.group(1) if m else d["effective_date"],
                                          "amount": _money(m.group(2)) if m else None, "reason": m2.group(1).strip() if m2 else None}
                    break
    return out


def appraisals(raw):
    """{property: [(effective_date, value, doc_id)]} from executed appraisals, sorted."""
    out = defaultdict(list)
    for d in documents(raw):
        if d["type"] != "appraisal" or not d["executed"]:
            continue
        m = re.search(r"market value .*?\*\*\$([0-9,.]+)\*\*", d["body"])
        if m:
            for p in d["fm"].get("property_codes") or []:
                out[p].append((d["effective_date"], _money(m.group(1)), d["doc_id"]))
    for p in out:
        out[p].sort()
    return out


def annual_constant_payment(principal, rate, years):
    r = rate / 12
    n = years * 12
    return q2(principal * r / (1 - (1 + r) ** -n) * 12)


def loan_metrics(raw, loan, test_date, nbm=None, appr=None, cache=None):
    """DSCR / Debt Yield / LTV per the loan's own Article 1 definitions as of test_date."""
    cache = cache if cache is not None else {}
    nbm = nbm or noi_by_month(raw)
    end_p = test_date.isoformat()[:7]
    props = loan["properties"]
    bal = cache.get("bal") or gl_balance_by_ref(raw, {"2500", "2510", "2520"}, test_date)
    cache["bal"] = bal
    principal = bal.get(loan["loan_id"], ZERO)
    rsf = sum((dec(raw.properties[p]["rsf"]) for p in props if p in raw.properties), ZERO)
    res = {"loan_id": loan["loan_id"], "test_date": test_date.isoformat(), "principal": q2(principal), "properties": props}
    if "int" not in cache:
        cache["int"] = gl_by_ref_period(raw, "7000")
        cache["prin"] = gl_by_ref_period(raw, "2500")
        for acct in ("2510", "2520"):
            for k, v in gl_by_ref_period(raw, acct).items():
                cache["prin"][k] += v
    t12 = window(end_p, 12)
    basis = loan["debt_service_basis"]
    if basis is None:
        ds = None
    elif basis["type"] == "constant":
        ds = annual_constant_payment(principal, basis["rate"], basis["years"])
    else:
        ds = sum((cache["int"].get((loan["loan_id"], p), ZERO) for p in t12), ZERO)
        if basis["type"] == "actual_pi":
            ds += sum((max(cache["prin"].get((loan["loan_id"], p), ZERO), ZERO) for p in t12), ZERO)
    res["debt_service"] = q2(ds) if ds is not None else None

    def defined_noi(df):
        w = window(end_p, df["months"])
        noi = sum((noi_total(nbm, p, w) for p in props), ZERO) * df["annualize"]
        return noi - df["reserve_psf"] * rsf
    if loan["dscr_def"] and ds:
        n = defined_noi(loan["dscr_def"])
        res["dscr_noi"] = q2(n)
        res["dscr"] = q4(n / ds)
    if loan["dy_def"] and principal:
        n = defined_noi(loan["dy_def"])
        res["dy_noi"] = q2(n)
        res["debt_yield"] = q4(n / principal)
    if loan["ltv_def"] and principal and appr is not None:
        vals = []
        for p in props:
            a = [x for x in appr.get(p, []) if x[0] <= test_date.isoformat()]
            if not a:
                vals = None
                break
            vals.append(a[-1])
        if vals:
            v = sum((x[1] for x in vals), ZERO)
            res["appraised_value"] = q2(v)
            res["ltv"] = q4(principal / v)
            res["appraisal_docs"] = [x[2] for x in vals]
    return res


# ----------------------------------------------------------------------------------------------
# Library: rent roll
# ----------------------------------------------------------------------------------------------
def rent_roll(raw, period):
    p = os.path.join(raw.acc, "rent_roll", "rent_roll_%s.csv" % period)
    return read_csv(p) if os.path.exists(p) else []


def occupancy(raw, period):
    """{property: {occupied_sf, rentroll_sf, master_rsf, occupancy_master, occupancy_rentroll, monthly_base_rent}}"""
    props = raw.properties
    agg = defaultdict(lambda: {"occupied_sf": ZERO, "rentroll_sf": ZERO, "monthly_base_rent": ZERO})
    for r in rent_roll(raw, period):
        a = agg[r["property"]]
        a["rentroll_sf"] += dec(r["area_sf"])
        if r["status"].lower().startswith("occupied"):
            a["occupied_sf"] += dec(r["area_sf"])
            a["monthly_base_rent"] += dec(r["monthly_base_rent"])
    for p, a in agg.items():
        rsf = dec(props.get(p, {}).get("rsf"))
        a["master_rsf"] = rsf
        a["occupancy_master"] = q4(a["occupied_sf"] / rsf) if rsf else None
        a["occupancy_rentroll"] = q4(a["occupied_sf"] / a["rentroll_sf"]) if a["rentroll_sf"] else None
    return agg


def maturities_within(loans_, today, months, balances):
    end = add_months(today, months)
    return sorted((l for l in loans_.values() if l["maturity"] and today < date(l["maturity"]) <= end
                   and balances.get(l["loan_id"], ZERO) > 0), key=lambda l: l["maturity"])


# ----------------------------------------------------------------------------------------------
# Library: leases (executed lease documents + amendments) and contractual rent
# ----------------------------------------------------------------------------------------------
MON = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def lease_contracts(raw):
    """{lease_id: {schedule:[(from,rent)], concessions:[(from,to,pct)], amendments:[...], doc_id}} from executed docs."""
    out = {}
    docs = [d for d in documents(raw) if d["executed"] and d["type"] in ("lease", "lease_amendment")]
    for d in docs:
        if d["type"] != "lease":
            continue
        b = d["body"]
        m = re.search(r"\*\*Lease (L-[A-Z0-9-]+)\*\*", b)
        if not m:
            continue
        sched = [(r.group(1), _money(r.group(2))) for r in re.finditer(r"^\| (\d{4}-\d\d-\d\d) \| \$([0-9,.]+) \|", b, re.M)]
        conc = [(c.group(2), c.group(3), D(c.group(1)) / 100) for c in re.finditer(
            r"(?:Free rent|Abatement) of ([0-9.]+)% of base rent from (\d{4}-\d\d-\d\d) through (\d{4}-\d\d-\d\d)", _clause(b, "2.3"))]
        t = re.search(r"Commencement Date \*\*(\S+)\*\*; Expiration Date \*\*(\S+)\*\*", b)
        out[m.group(1)] = {"doc_id": d["doc_id"], "schedule": sorted(sched), "concessions": conc, "amendments": [],
                           "start": t.group(1) if t else None, "end": t.group(2) if t else None}
    for d in docs:
        if d["type"] != "lease_amendment":
            continue
        lid = next((e for e in d["entity_ids"].split(";") if e.startswith("L-") and e.count("-") == 3), None)
        if lid not in out:
            continue
        for m in re.finditer(r"Effective (\d{4}-\d\d-\d\d), ([^.]*?) is changed from \*\*(.*?)\*\* to \*\*(.*?)\*\*", d["body"]):
            a = {"doc_id": d["doc_id"], "effective": m.group(1), "field": m.group(2), "old": m.group(3), "new": m.group(4),
                 "uploaded": d["uploaded_date"]}
            rng = re.search(r"([a-z]{3})(\d{4}) ([a-z]{3})(\d{4})", m.group(2))
            if rng:
                a["through"] = month_end(int(rng.group(4)), MON[rng.group(3)]).isoformat()
            out[lid]["amendments"].append(a)
    return out


def contract_rent(c, period):
    """Expected (gross scheduled, net after concessions) base rent for a month 'YYYY-MM'."""
    first = period + "-01"
    gross = None
    for f, r in c["schedule"]:
        if f <= first:
            gross = r
    if gross is None:
        return None, None
    net = gross
    for f, t, pct in c["concessions"]:
        if f <= first <= t:
            net = q2(gross * (1 - pct))
    for a in c["amendments"]:
        if "base rent" in a["field"] and a["effective"] <= first <= a.get("through", "9999"):
            try:
                net = _money(a["new"])
            except Exception:
                pass
    return gross, net


def invoice_lines(raw):
    """{lease: {period: {charge_code: [amounts]}}}"""
    out = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    for r in raw.multi("invoices", "tenant_invoices_*.csv"):
        out[r["lease_id"]][r["period"]][r["charge_code"]].append(dec(r["amount"]))
    return out


# ----------------------------------------------------------------------------------------------
# Detectors. Each returns a list of findings: {kind, keys(set of record ids), property, amount, detail}
# They scan the whole portfolio; nothing is keyed to answer-key ids.
# ----------------------------------------------------------------------------------------------
def F(kind, keys, prop=None, amount=None, detail="", **kw):
    return {"kind": kind, "keys": set(k for k in keys if k), "property": prop, "amount": q2(amount) if amount is not None else None,
            "detail": detail, **kw}


def det_payables(raw):
    out = []
    seen = defaultdict(list)
    for r in raw.table("payables"):
        seen[(r["property"], r["vendor_id"], r["invoice_no"])].append(r)
    for (p, v, inv), rows in seen.items():
        if len(rows) > 1 and len({r["amount"] for r in rows}) == 1:
            amt = sum((dec(r["amount"]) for r in rows[1:]), ZERO)
            out.append(F("duplicate_payable", {inv, p, v}, p, amt, "%s invoice %s posted %d times (%s)" % (
                v, inv, len(rows), ", ".join(r["journal_id"] for r in rows)), period=rows[0]["period"], account=rows[0]["account"]))
    for r in raw.table("payables"):
        a = r["account"]
        txt = r["description"].lower()
        if a.startswith("5") and ("capital" in txt or "replacement" in txt) and dec(r["amount"]) >= 50000:
            out.append(F("capex_in_opex", {r["invoice_no"], r["property"]}, r["property"], dec(r["amount"]),
                         "%s %s posted to opex %s in %s" % (r["invoice_no"], r["description"], a, r["period"]), period=r["period"], account=a))
    return out


def det_gl_patterns(raw):
    out = []
    coa = raw.coa
    # opex capitalized: repair/maintenance language debited to capital accounts
    for r in raw.gl():
        if r["account"] in ("1550", "1560") and dec(r["debit"]) > 0 and re.search(r"repair|maint", r["description"], re.I):
            out.append(F("opex_capitalized", {r["property"], r["reference"]}, r["property"], dec(r["debit"]),
                         "%s %s debited to %s (%s)" % (r["journal_id"], r["description"], r["account"], r["period"]), period=r["period"]))
    # month-end manual entries in NOI expense accounts, and their reversals
    me = defaultdict(list)
    rev = defaultdict(list)
    for r in raw.gl():
        if r["adjustment_flag"] != "Y" or coa.get(r["account"], {}).get("in_noi") != "Y":
            continue
        if r["reversal_of"]:
            rev[(r["property"], r["account"])].append(r)
        else:
            me[(r["property"], r["account"])].append(r)
    for (p, a), rows in me.items():
        reduces = [r for r in rows if dec(r["credit"]) > 0]  # entries that lower expense at period end
        if len(reduces) < 3:
            continue
        reversed_ids = {r["reversal_of"] for r in rev.get((p, a), [])}
        rv = [r for r in reduces if r["journal_id"] in reversed_ids]
        nonrev = [r for r in reduces if r["journal_id"] not in reversed_ids]
        if len(rv) >= 3:
            amt = sum((dec(r["credit"]) for r in rv), ZERO) / len(rv)
            out.append(F("recurring_reversal", {p}, p, amt, "%d month-end manual credits to %s reversed next month (avg %s), first %s" % (
                len(rv), a, q2(amt), min(r["period"] for r in rv)), account=a, count=len(rv), first=min(r["period"] for r in rv)))
        qe = [r for r in nonrev if r["period"][5:7] in ("03", "06", "09", "12")]
        if len(qe) >= 3:
            amt = sum((dec(r["credit"]) for r in qe), ZERO)
            out.append(F("topside_adjustment", {p}, p, amt, "%d unreversed quarter-end manual credits to %s (%s): %s" % (
                len(qe), a, ", ".join(sorted(r["period"] for r in qe)), qe[0]["description"]), account=a, count=len(qe)))
    return out


def det_intercompany(raw):
    out = []
    by = defaultdict(list)
    for r in raw.multi("intercompany", "intercompany_balances.csv"):
        if dec(r["difference"]) != 0:
            by[(r["entity_id"], r["property"], r["counterparty_entity_id"])].append(r)
    for (e, p, cp), rows in by.items():
        rows.sort(key=lambda r: r["as_of"])
        out.append(F("intercompany_not_netting", {e, cp, p}, p, dec(rows[-1]["difference"]),
                     "%s vs %s: %d month-ends with differences since %s; latest %s %s" % (
                         e, cp, len(rows), rows[0]["period"], rows[-1]["as_of"], rows[-1]["difference"]), first=rows[0]["period"]))
    return out


def det_billing(raw, through_period):
    """Contract vs invoice for every lease with an executed lease document; vacancy/occupancy billing; duplicates."""
    out = []
    contracts = lease_contracts(raw)
    inv = invoice_lines(raw)
    leases = {r["lease_id"]: r for r in raw.table("leases")}
    credits = defaultdict(list)
    for r in raw.table("credits"):
        credits[r["lease_id"]].append(r)
    periods = sorted({p for l in inv.values() for p in l if p <= through_period})
    for lid, c in contracts.items():
        L = leases.get(lid, {})
        under, extra_abt = [], []
        for p in periods:
            lines = inv.get(lid, {}).get(p)
            if not lines or not c["start"] or not (c["start"][:7] <= p <= c["end"][:7]):
                continue
            if L.get("move_out") and p > L["move_out"][:7]:
                continue
            gross, net = contract_rent(c, p)
            if gross is None:
                continue
            rnt = lines.get("RNT", [])
            if len(rnt) == 1 and rnt[0] < gross:
                under.append((p, gross - rnt[0]))
            billed_net = sum(rnt, ZERO) + sum(lines.get("ABT", []), ZERO)
            if lines.get("ABT") and len(rnt) == 1 and billed_net < net - 1:
                extra_abt.append((p, net - billed_net))
        if under:
            out.append(F("unbilled_escalation", {lid, L.get("tenant_id"), L.get("property")}, L.get("property"),
                         sum((x[1] for x in under), ZERO), "base rent billed below executed schedule %s..%s (%d months)" % (
                             under[0][0], under[-1][0], len(under)), first=under[0][0], months=len(under)))
        if extra_abt:
            out.append(F("missed_free_rent_burnoff", {lid, L.get("tenant_id"), L.get("property")}, L.get("property"),
                         sum((x[1] for x in extra_abt), ZERO), "abatement billed beyond the lease concession window %s..%s (%d months)" % (
                             extra_abt[0][0], extra_abt[-1][0], len(extra_abt)), first=extra_abt[0][0], months=len(extra_abt)))
    for lid, per in inv.items():
        L = leases.get(lid, {})
        for p, lines in per.items():
            if p > through_period:
                continue
            if len(lines.get("RNT", [])) > 1:
                extra = sum(lines["RNT"][1:], ZERO)
                nxt = [cr for cr in credits.get(lid, []) if p <= cr["period"] <= period_add(p, 2) and "duplicate" in cr["reason"].lower()]
                out.append(F("duplicate_charge_credited" if nxt else "duplicate_charge", {lid, L.get("tenant_id"), L.get("property")},
                             L.get("property"), extra, "base rent billed %d times in %s%s" % (
                                 len(lines["RNT"]), p, "; credited by %s" % nxt[0]["id"] if nxt else ""), period=p))
        mo = L.get("move_out")
        after = sorted(p for p in per if mo and p > mo[:7] and p <= through_period)
        if after:
            amt = sum((sum(sum(v, ZERO) for v in per[p].values()) for p in after), ZERO)
            out.append(F("billing_vacant_suite", {lid, L.get("tenant_id"), L.get("property")}, L.get("property"), amt,
                         "invoiced %s..%s after move-out %s (lease %s)" % (after[0], after[-1], mo, L.get("status")),
                         first=after[0], months=len(after)))
    # occupied in rent roll, active lease, no invoice (skipping contractual free-rent months)
    for f in raw.files("rent_roll", "rent_roll_*.csv"):
        p = os.path.basename(f)[10:17]
        if p > through_period:
            continue
        for r in read_csv(f):
            if r["status"] == "Occupied" and r["lease_id"] and p not in inv.get(r["lease_id"], {}) and dec(r["monthly_base_rent"]) > 0:
                c = contracts.get(r["lease_id"])
                if c and (contract_rent(c, p)[1] or ZERO) <= 0:
                    continue
                out.append(F("occupied_unbilled", {r["lease_id"], r["tenant_id"], r["property"]}, r["property"],
                             dec(r["monthly_base_rent"]) + dec(r["monthly_recoveries"]), "occupied in rent roll %s, no invoice" % p, period=p,
                             alt_amounts=[dec(r["monthly_base_rent"])]))  # base rent only (recoveries excluded) is accepted too
    return [f for f in _merge(out, "occupied_unbilled") if f["kind"] != "occupied_unbilled" or f["months"] >= 2]


def _merge(findings, kind):
    """Collapse per-period findings of one kind into one per key-set."""
    keep = [f for f in findings if f["kind"] != kind]
    grp = defaultdict(list)
    for f in findings:
        if f["kind"] == kind:
            grp[frozenset(f["keys"])].append(f)
    for ks, fs in grp.items():
        fs.sort(key=lambda f: f["period"])
        extra = {}
        if all(f.get("alt_amounts") for f in fs):
            extra["alt_amounts"] = [q2(sum((f["alt_amounts"][i] for f in fs), ZERO)) for i in range(len(fs[0]["alt_amounts"]))]
        keep.append(F(kind, set(ks), fs[0]["property"], sum((f["amount"] for f in fs), ZERO),
                      "%s..%s (%d months): %s" % (fs[0]["period"], fs[-1]["period"], len(fs), fs[0]["detail"]),
                      first=fs[0]["period"], months=len(fs), **extra))
    return keep


def det_cash(raw, as_of):
    out = []
    un = defaultdict(list)
    for r in raw.multi("receipts", "cash_receipts_*.csv"):
        if r["status"] == "Unapplied" and "prepay" not in r["method"].lower() and date(r["posted_date"]) <= as_of:
            un[r["lease_id"]].append(r)
    for lid, rows in un.items():
        out.append(F("unapplied_cash", {lid, rows[0]["tenant_id"], rows[0]["property"]}, rows[0]["property"],
                     sum((dec(r["unapplied_amount"]) for r in rows), ZERO), "%d receipts held in unapplied cash (%s) while invoices age" % (
                         len(rows), ", ".join(r["receipt_id"] for r in rows)), first=min(r["period"] for r in rows)))
    for r in raw.table("write_offs"):
        out.append(F("write_off", {r["lease_id"], r["tenant_id"], r["property"]}, r["property"], dec(r["amount"]),
                     "%s %s %s" % (r["id"], r["date"], r["reason"])))
    return out


def lease_recovery_clauses(raw):
    """{lease_id: {share_stated, lease_rsf, denom_rsf, base_year, cap_pct, cap_over, gross_up(bool), exclusions}} from executed leases."""
    out = {}
    for d in documents(raw):
        if d["type"] != "lease" or not d["executed"]:
            continue
        b = d["body"]
        m = re.search(r"\*\*Lease (L-[A-Z0-9-]+)\*\*", b)
        if not m:
            continue
        sh = re.search(r"([0-9.]+)% \(([0-9,]+) / ([0-9,]+) RSF\)", _clause(b, "3.2"))
        cap = re.search(r"more than ([0-9.]+)% per year \((\S+)\) over (\d{4})", _clause(b, "3.4"))
        by = re.search(r"Calendar year (\d{4})", _clause(b, "3.3"))
        out[m.group(1)] = {
            "doc_id": d["doc_id"],
            "share_stated": D(sh.group(1)) / 100 if sh else None,
            "lease_rsf": _money(sh.group(2)) if sh else None, "denom_rsf": _money(sh.group(3)) if sh else None,
            "cap_pct": D(cap.group(1)) / 100 if cap else None, "cap_type": cap.group(2) if cap else None,
            "cap_base_year": int(cap.group(3)) if cap else None,
            "base_year": int(by.group(1)) if by else None,
            "gross_up": not _clause(b, "3.6").startswith("Gross-Up. None"),
            "exclusions": _clause(b, "3.5").lower()}
    return out


def det_recoveries(raw, capex_findings):
    out = []
    cl = lease_recovery_clauses(raw)
    terms = {r["lease_id"]: r for r in raw.multi("recoveries", "lease_recovery_terms.csv")}
    agg = defaultdict(lambda: defaultdict(lambda: ZERO))
    det = defaultdict(set)
    for r in raw.multi("recoveries", "recovery_reconciliations.csv"):
        lid = r["lease_id"]
        c = cl.get(lid)
        if not c or not r["status"].startswith("Billed"):
            continue
        share = dec(r["pro_rata_share"])
        pool = dec(r["pool_eligible"])
        if c["lease_rsf"] and c["denom_rsf"]:
            correct = c["lease_rsf"] / c["denom_rsf"]
            if abs(share - correct) > D("0.0005"):
                agg[("wrong_pro_rata_share", lid)]["amt"] += (share - correct) * pool * dec(r["months_occupied"]) / 12
                det[("wrong_pro_rata_share", lid)].add("recorded %s vs %s/%s=%s" % (share, c["lease_rsf"], c["denom_rsf"], q4(correct)))
        if r["pool"] == "CAM" and c["cap_pct"] and not r["cap_amount"]:
            t = terms.get(lid, {})
            base = dec(t.get("cam_cap_base_amount"))
            yrs = int(r["year"]) - c["cap_base_year"]
            if base and yrs > 0:
                capped_pool = base * (1 + c["cap_pct"]) ** yrs
                over = (pool - capped_pool) * share
                if over > 0:
                    agg[("cam_cap_not_applied", lid)]["amt"] += over
                    det[("cam_cap_not_applied", lid)].add("%s cap %s over %s not applied" % (r["year"], c["cap_pct"], c["cap_base_year"]))
        if dec(r["gross_up_amount"]) > 0 and not c["gross_up"]:
            agg[("gross_up_misapplied", lid)]["amt"] += dec(r["gross_up_amount"]) * share
            det[("gross_up_misapplied", lid)].add("%s %s gross-up %s with no gross-up clause" % (r["year"], r["pool"], r["gross_up_amount"]))
        if r["base_year"] and c["base_year"]:
            t = terms.get(lid, {})
            key = {"CAM": "base_year_cam", "TAX": "base_year_tax", "INS": "base_year_ins"}.get(r["pool"])
            contract_amt = dec(t.get(key)) if key else ZERO
            if int(r["base_year"]) != c["base_year"] or (contract_amt and abs(dec(r["base_year_amount"]) - contract_amt) > 1):
                agg[("base_year_error", lid)]["amt"] += (contract_amt - dec(r["base_year_amount"])) * share if contract_amt else ZERO
                det[("base_year_error", lid)].add("%s %s base amount %s vs base-year %s amount %s" % (
                    r["year"], r["pool"], r["base_year_amount"], c["base_year"], contract_amt))
    for (kind, lid), v in agg.items():
        L = terms.get(lid, {})
        out.append(F(kind, {lid, L.get("tenant_id"), L.get("property")}, L.get("property"), v["amt"], "; ".join(sorted(det[(kind, lid)]))[:400]))
    pools = defaultdict(lambda: ZERO)
    for r in raw.multi("recoveries", "recovery_pools.csv"):
        pools[(r["property"], r["year"], r["account"])] += dec(r["excluded_amount"])
    for f in capex_findings:
        y = f["period"][:4]
        if pools.get((f["property"], y, f["account"]), ZERO) < f["amount"]:
            inv = next(iter(k for k in f["keys"] if k != f["property"]))
            out.append(F("excluded_cost_in_pool", {inv, f["property"]}, f["property"], f["amount"],
                         "%s capital cost left in %s %s recovery pool (exclusions not applied)" % (inv, y, f["account"])))
    return out


# ----------------------------------------------------------------------------------------------
# Library: tracker boards (Monday-like exports)
# ----------------------------------------------------------------------------------------------
def board(raw, name):
    d = raw.tracker_dir()
    p = os.path.join(d, name + ".json") if d else None
    if not p or not os.path.exists(p):
        return [], []
    j = json.load(open(p))
    items = [{**{c["id"]: c["text"] for c in it["column_values"]}, "name": it["name"], "_id": it["id"], "_group": it.get("group")}
             for it in j.get("items", [])]
    return items, j.get("activity_log", [])


def review_snapshots(raw):
    d = raw.tracker_dir()
    out = {}
    for p in sorted(glob.glob(os.path.join(d, "portfolio_review_*.json"))) if d else []:
        j = json.load(open(p))
        out[j["period"]] = j
    return out


def rate_caps(raw):
    out = {}
    for d in documents(raw):
        if d["type"] == "rate_cap_confirmation" and d["executed"]:
            m = re.search(r"Termination Date\*\* \| \*\*(\d{4}-\d\d-\d\d)", d["body"])
            s = re.search(r"Strike Rate\*\* \| \*\*([0-9.]+)%", d["body"])
            lid = d["fm"].get("loan_id") or next((e for e in d["entity_ids"].split(";") if e.startswith("LN-")), None)
            if m:
                out[lid] = {"expiry": m.group(1), "strike": D(s.group(1)) / 100 if s else None, "doc_id": d["doc_id"]}
    return out


def det_debt(raw, ctx):
    out = []
    today = ctx.today
    tracker = {r["name"]: r for r in board(raw, "loan_master")[0]}
    reg = {r["loan_ref"]: r for r in raw.multi("debt", "loan_register.csv")}
    for lid, l in sorted(ctx.loans.items()):
        bal = ctx.bal_today.get(lid, ZERO)
        mat = date(l["maturity"]) if l["maturity"] else None
        # passed maturities and their evidence
        if mat and mat < today and not lid.startswith("LN-H"):
            if l.get("payoff"):
                out.append(F("maturity_passed_repaid", {lid} | set(l["properties"]), None, l["payoff"]["amount"],
                             "matured %s; payoff letter %s %s (%s)" % (l["maturity"], l["payoff"]["doc_id"], l["payoff"]["date"], l["payoff"]["reason"])))
            elif bal > 0:
                out.append(F("maturity_passed_no_evidence", {lid} | set(l["properties"]), None, bal,
                             "matured %s; no payoff letter or executed extension; GL balance %s still outstanding" % (l["maturity"], q2(bal))))
        ext = [a for a in l["amendments"] if "maturity" in a]
        for a in ext:
            if date(a["maturity"][0]) < today:
                out.append(F("maturity_passed_extended", {lid} | set(l["properties"]), None, bal,
                             "original maturity %s passed; executed %s extends to %s" % (a["maturity"][0], a["doc_id"], a["maturity"][1])))
        # extension notice windows (only while the original maturity is still in force)
        e = l.get("extension")
        if e and bal > 0 and not ext and mat and mat >= today:
            close = date(e["notice_close"])
            opn = date(e["notice_open"])
            if close < today:
                out.append(F("extension_window_missed", {lid} | set(l["properties"]), None, bal,
                             "notice window %s..%s closed; no executed extension; maturity %s" % (e["notice_open"], e["notice_close"], l["maturity"]),
                             window_close=e["notice_close"], maturity=l["maturity"]))
            elif close <= today + dt.timedelta(days=60):
                out.append(F("extension_window_closing", {lid} | set(l["properties"]), None, bal,
                             "notice window %s..%s closes in %d days; maturity %s" % (e["notice_open"], e["notice_close"], (close - today).days, l["maturity"]),
                             window_close=e["notice_close"], maturity=l["maturity"]))
            else:
                out.append(F("extension_window_later", {lid} | set(l["properties"]), None, bal,
                             "notice window opens %s" % e["notice_open"], window_close=e["notice_close"]))
        # tracker vs documents
        t = tracker.get(lid)
        if t and bal > 0:
            if t.get("maturity") and l["maturity"] and t["maturity"] != l["maturity"]:
                out.append(F("tracker_maturity_conflict", {lid} | set(l["properties"]), None, bal,
                             "tracker maturity %s (%s, note '%s') vs executed documents %s; drafts not executed: %s" % (
                                 t["maturity"], t.get("extension_status"), t.get("notes"), l["maturity"], ", ".join(l.get("unexecuted_drafts", [])) or "none"),
                             tracker=t["maturity"], documents=l["maturity"]))
            if t.get("balance_as_of") and date(t["balance_as_of"]) < today - dt.timedelta(days=95):
                out.append(F("tracker_loan_stale", {lid} | set(l["properties"]), None, bal,
                             "tracker balance as of %s (last updated %s) vs GL %s" % (t["balance_as_of"], t.get("last_updated"), q2(bal))))
            if e and t.get("extension_status") == "Available" and date(e["notice_close"]) < today:
                out.append(F("tracker_extension_stale", {lid} | set(l["properties"]), None, bal,
                             "tracker shows extension 'Available' but notice window closed %s" % e["notice_close"]))
            tc = set(x.strip() for x in t.get("collateral", "").split(",") if x.strip())
            if tc and l["properties"] and tc != set(l["properties"]):
                out.append(F("collateral_code_mismatch", {lid} | tc | set(l["properties"]), None, bal,
                             "tracker collateral %s vs loan agreement %s" % (sorted(tc), l["properties"]), source="tracker"))
        r = reg.get(lid)
        if r and l["properties"]:
            rc = set(re.split(r"[;\s]+", r["collateral_codes"].strip())) - {""}
            if rc and rc != set(l["properties"]):
                out.append(F("collateral_code_mismatch", {lid} | rc | set(l["properties"]), None, bal,
                             "loan register collateral %s vs loan agreement %s" % (sorted(rc), l["properties"]), source="loan_register"))
        # recent executed changes
        for a in l["amendments"]:
            if date(a["effective"]) >= today - dt.timedelta(days=90) or date(a["uploaded"]) >= today - dt.timedelta(days=90):
                out.append(F("loan_term_change_90d", {lid, a["doc_id"]} | set(l["properties"]), None, bal,
                             "%s effective %s recorded %s: %s" % (a["doc_id"], a["effective"], a["uploaded"],
                                                                 {k: v for k, v in a.items() if k in ("maturity", "rate", "spread")})))
    for lid, c in rate_caps(raw).items():
        l = ctx.loans.get(lid)
        if l and ctx.bal_today.get(lid, ZERO) > 0 and today <= date(c["expiry"]) <= today + dt.timedelta(days=90):
            out.append(F("rate_cap_expiring", {lid} | set(l["properties"]), None, ctx.bal_today[lid],
                         "rate cap %s (strike %s) terminates %s; loan matures %s" % (c["doc_id"], c["strike"], c["expiry"], l["maturity"])))
    # merge duplicate collateral findings
    return out


def det_capital(raw, ctx):
    out = []
    J = defaultdict(lambda: defaultdict(lambda: ZERO))
    meta = {}
    over_lines = defaultdict(list)
    for r in raw.multi("capital", "job_cost_lines.csv"):
        j = J[r["job_id"]]
        for k in ("revised_budget", "committed", "invoiced_to_date", "paid_to_date"):
            j[k] += dec(r[k])
        meta[r["job_id"]] = r
        if dec(r["revised_budget"]) > 0 and dec(r["invoiced_to_date"]) > dec(r["revised_budget"]) * D("1.10"):
            over_lines[r["job_id"]].append(r["cost_code"])
    draws = defaultdict(list)
    for d in raw.multi("capital", "construction_draws.csv"):
        draws[d["job_id"]].append(d)
    for jid, m in meta.items():
        j = J[jid]
        appr = dec(m["approved_budget"])
        pct = dec(m["pct_complete"])
        eac = j["invoiced_to_date"] / pct if pct > 0 else j["revised_budget"]
        late = m["forecast_completion"] > m["planned_completion"]
        over = max(j["revised_budget"], eac) - appr
        if late and (over > 0 or over_lines.get(jid)) and m["status"] != "Complete":
            out.append(F("project_over_budget_late", {jid, m["property"]}, m["property"], max(over, ZERO),
                         "approved %s, revised %s, invoiced %s at %s%% (EAC %s); cost codes over budget %s; completion %s -> %s" % (
                             appr, j["revised_budget"], j["invoiced_to_date"], pct * 100, q2(eac), over_lines.get(jid, []),
                             m["planned_completion"], m["forecast_completion"])))
        if m["status"] == "On Hold" and j["committed"] > j["invoiced_to_date"]:
            out.append(F("unspent_commitment_on_hold", {jid, m["property"]}, m["property"], j["committed"] - j["invoiced_to_date"],
                         "on hold; committed %s vs invoiced %s" % (j["committed"], j["invoiced_to_date"])))
        ds = sorted(draws.get(jid, []), key=lambda d: int(d["draw_number"]))
        if ds:
            commit = dec(ds[0]["loan_commitment"])
            ltc = commit / appr if appr else D(1)
            funded = sum((dec(d["funded_amount"]) for d in ds), ZERO)
            prev_e, ahead = ZERO, []
            for d in ds:
                e = dec(d["eligible_costs_to_date"])
                inc = e - prev_e
                if inc > 0 and dec(d["funded_amount"]) > inc * (ltc + D("0.05")):
                    ahead.append((d["draw_id"], dec(d["funded_amount"]) - inc * ltc))
                prev_e = e
            if ahead:
                out.append(F("draws_ahead_of_costs", {ds[0]["loan_ref"], jid, m["property"]} | {a[0] for a in ahead}, m["property"],
                             sum((a[1] for a in ahead), ZERO), "draws %s funded above loan-to-cost %s of incremental eligible cost" % (
                                 ", ".join(a[0] for a in ahead), q4(ltc))))
            remaining_cost = max(j["revised_budget"], eac) - j["invoiced_to_date"]
            remaining_loan = commit - funded
            planned_equity = appr - commit
            equity_spent = j["invoiced_to_date"] - funded
            gap = remaining_cost - remaining_loan - max(planned_equity - equity_spent, ZERO)
            if gap > 0 and m["status"] != "Complete":
                out.append(F("construction_funding_shortfall", {ds[0]["loan_ref"], jid, m["property"]}, m["property"], gap,
                             "remaining cost %s vs undrawn loan %s and remaining planned equity %s" % (
                                 q2(remaining_cost), q2(remaining_loan), q2(max(planned_equity - equity_spent, ZERO)))))
            else:
                out.append(F("construction_funded_ok", {ds[0]["loan_ref"], jid, m["property"]}, m["property"], gap, "no funding gap"))
    return out


def det_tracker(raw, ctx):
    out = []
    props = raw.properties
    occ = occupancy(raw, ctx.latest_rr)
    rr_periods = sorted(os.path.basename(f)[10:17] for f in raw.files("rent_roll", "rent_roll_*.csv"))
    rr_last = defaultdict(str)
    for p in rr_periods[-6:]:
        for r in rent_roll(raw, p):
            rr_last[r["property"]] = p
    for t in board(raw, "property_list")[0]:
        pc = t["property_code"]
        m = props.get(pc)
        if not m:
            continue
        if t.get("rsf") and dec(t["rsf"]) != dec(m["rsf"]):
            out.append(F("tracker_rsf_mismatch", {pc}, pc, dec(t["rsf"]) - dec(m["rsf"]),
                         "tracker RSF %s vs property master %s" % (t["rsf"], m["rsf"]), unit="sqft"))
        if t.get("status") == "Active" and m["status"] != "Active":
            out.append(F("tracker_status_stale", {pc}, pc, None, "tracker Active; property master %s %s" % (m["status"], m["disposition_date"])))
        if m["status"] == "Active" and t.get("occupancy_as_of") and date(t["occupancy_as_of"]) < ctx.today - dt.timedelta(days=95):
            out.append(F("tracker_occupancy_stale", {pc}, pc, None, "tracker occupancy %s as of %s; rent roll last delivered %s" % (
                t["occupancy"], t["occupancy_as_of"], rr_last.get(pc) or "never")))
    # extraction scope: property missing from the latest rent rolls while still active
    for pc, m in props.items():
        if m["status"] == "Active" and rr_last.get(pc) and rr_last[pc] < rr_periods[-1]:
            out.append(F("extraction_scope_failing", {pc}, pc, None, "rent roll extract missing since %s (last delivered %s)" % (
                period_add(rr_last[pc], 1), rr_last[pc]), scope="rent_roll", last_ok=rr_last[pc]))
    leases = raw.table("leases")
    renewed = {r["renewal_of"] for r in leases if r["renewal_of"]}
    executed_docs = {e for d in documents(raw) if d["executed"] and d["type"] in ("lease", "lease_amendment") for e in d["entity_ids"].split(";")}
    for t in board(raw, "leasing_pipeline_and_renewals")[0]:
        st = t.get("stage", "")
        lid = t.get("lease_id")
        supported = lid in renewed or (lid in executed_docs and any(r["lease_id"] == lid and r["renewal_of"] for r in leases))
        if t.get("deal_type") == "Renewal" and re.search(r"verbal|LOI|Executed", st) and not supported:
            out.append(F("pipeline_unsupported", {t.get("lease_id"), t.get("tenant_id"), t.get("property_code")}, t.get("property_code"), None,
                         "pipeline stage '%s' (%s) but no renewal lease record or executed renewal document" % (st, t.get("notes"))))
    ta = ctx.tenant_aging()
    hist = {}
    for k in (1, 2, 3):
        d0 = month_end(*(lambda x: (x.year, x.month))(add_months(ctx.aging_date.replace(day=1), -k)))
        hist[k] = defaultdict(lambda: ZERO)
        for (ten, _), v in ar_aging(raw, d0).items():
            hist[k][ten] += v["days_91_plus"]
    for t in board(raw, "tenant_watchlist_and_collections")[0]:
        ten = t["tenant_id"]
        now91 = ta.get(ten, {}).get("days_91_plus", ZERO)
        if now91 >= hist[1][ten] >= hist[2][ten] and now91 > hist[3][ten] and re.search(r"promis|strong|catch-up|fine|ok\b", t.get("note", ""), re.I):
            out.append(F("tracker_watchlist_note", {ten, t["property_code"]}, t["property_code"], now91,
                         "tracker note '%s' (status %s) while 91+ grew %s -> %s -> %s -> %s" % (t["note"], t["status"], q2(hist[3][ten]), q2(hist[2][ten]), q2(hist[1][ten]), q2(now91))))
    for per, snap in review_snapshots(raw).items():
        notes = snap.get("notes") or []
        for n in notes if isinstance(notes, list) else [notes]:
            for lid in re.findall(r"LN-\d+", n):
                l = ctx.loans.get(lid)
                if l and re.search(r"extension executed", n, re.I) and not [a for a in l["amendments"] if "maturity" in a]:
                    out.append(F("review_snapshot_note_unsupported", {lid, "review-%s" % per} | set(l["properties"]), None, ctx.bal_today.get(lid),
                                 "portfolio review %s note '%s' but no executed extension document (drafts: %s)" % (per, n, l.get("unexecuted_drafts"))))
    return out


def ic_memos(raw):
    out = {}
    for d in documents(raw):
        if d["type"] != "ic_memo" or not d["executed"]:
            continue
        a = {m.group(1): m.group(2) for m in re.finditer(r"^\| ([^|]+?) \| ([^|]+?) \|$", d["body"], re.M)}
        prop = d["entity_ids"].split(";")[0]
        dec_m = re.search(r"IC decision \*\*(\d{4}-\d\d-\d\d)\*\*: (\w+)", d["body"])
        out[prop] = {"doc_id": d["doc_id"], "assumptions": a, "decision_date": dec_m.group(1) if dec_m else d["effective_date"],
                     "decision": dec_m.group(2) if dec_m else None, "vehicle": d["entity_ids"].split(";")[1] if ";" in d["entity_ids"] else None}
    return out


def _num(s):
    return D(re.sub(r"[^0-9.\-]", "", s)) if s and re.search(r"\d", s) else None


def det_underwriting(raw, ctx):
    """IC memo assumptions vs actual: NOI (T12 latest closed), capex since acquisition, occupancy, debt rate, appraisal cap."""
    out = []
    memos = ic_memos(raw)
    props = raw.properties
    occ = occupancy(raw, ctx.latest_rr)
    capex = defaultdict(lambda: ZERO)
    for r in raw.multi("capital", "basis_ledger.csv"):
        if r["category"] in ("Capital improvements", "Construction in progress") and "Disposal" not in r["event"]:
            capex[r["property"]] += dec(r["amount"])
    appr = defaultdict(list)
    for r in raw.multi("valuations", "appraisals.csv"):
        appr[r["property"]].append((r["valuation_date"], dec(r["cap_rate"]) / 100, dec(r["value"])))
    rates = {}
    for lid, l in ctx.loans.items():
        if ctx.bal_today.get(lid, ZERO) > 0 and l["rate"].get("type") == "fixed":
            for p in l["properties"]:
                rates[p] = l["rate"]["rate"]
    end = ctx.closed_through
    for p, m in memos.items():
        pm = props.get(p)
        if not pm or pm["status"] != "Active":
            continue
        acq = date(pm["acquisition_date"])
        yrs = (date(end + "-28") - acq).days / 365.25
        if yrs < 2:
            continue
        a = m["assumptions"]
        n = min(5, max(1, int(yrs)))
        uw = _num(a.get("Year-%d NOI" % n))
        if uw is None:
            continue
        if yrs > 5:
            uw = uw * (1 + (_num(a.get("Rent growth")) or ZERO) / 100) ** (int(yrs) - 5)
        actual = noi_total(ctx.nbm, p, window(end, 12))
        tests = {}
        tests["noi"] = (actual, uw, actual < uw * D("0.85"))
        cb = _num(a.get("Capex budget"))
        if cb:
            tests["capex"] = (capex[p], cb, capex[p] > cb * D("1.25"))
        so = _num(a.get("Stabilized occupancy"))
        o = occ.get(p, {}).get("occupancy_master")
        if so and o is not None:
            tests["occupancy"] = (o * 100, so, o * 100 < so - 5)
        dr = _num(a.get("Debt rate"))
        if dr and p in rates:
            tests["debt_rate"] = (rates[p] * 100, dr, rates[p] * 100 > dr + 1)
        ec = _num(a.get("Exit cap rate"))
        if ec and appr.get(p):
            last = sorted(appr[p])[-1]
            tests["exit_cap"] = (last[1] * 100, ec, last[1] * 100 > ec + D("0.5"))
        y1, y3 = _num(a.get("Year-1 NOI")), _num(a.get("Year-3 NOI"))
        gi = _num(a.get("Going-in cap rate"))
        optimistic = bool(y1 and y3 and y3 / y1 >= D("1.15") and gi and ec and ec < gi)
        conservative = bool(y1 and y3 and y3 / y1 <= D("1.03") and gi and ec and ec > gi)
        # actual NOI growth since year 1 vs the memo's year-3 growth
        acq_p = "%04d-%02d" % (acq.year, acq.month)
        yr1_actual = noi_total(ctx.nbm, p, window(period_add(acq_p, 12), 12))
        if y1 and y3 and yr1_actual:
            yr3_actual = noi_total(ctx.nbm, p, window(period_add(acq_p, 36), 12))
            tests["noi_growth_y1_y3"] = (yr3_actual / yr1_actual * 100 - 100, y3 / y1 * 100 - 100, yr3_actual / yr1_actual < y3 / y1 - D("0.05"))
        failed = [k for k, v in tests.items() if v[2]]
        if optimistic and failed:
            kind = "ic_underwriting_failed"
        elif conservative and not tests["noi"][2]:
            kind = "ic_underwriting_met"
        else:
            kind = "ic_underwriting_mixed"
        out.append(F(kind, {p, "IC-" + p, m["doc_id"]}, p, actual - uw, "; ".join(
            "%s actual %s vs IC %s%s" % (k, q2(v[0]), q2(v[1]), " FAIL" if v[2] else "") for k, v in tests.items()),
            failed=failed, tests={k: [str(q2(v[0])), str(q2(v[1])), v[2]] for k, v in tests.items()}, years=round(yrs, 1)))
    return out


def tenant_families(raw):
    """Confirmed families from executed documents ('wholly owned subsidiary of X', guaranties by a parent);
    duplicates by shared tax id; look-alikes = brand match without documentary link."""
    tenants = raw.tenants
    fam = defaultdict(lambda: defaultdict(set))  # parent -> tenant -> evidence doc types
    for d in documents(raw):
        if not d["executed"] or d["type"] not in ("lease", "estoppel", "guaranty", "lease_amendment"):
            continue
        tids = [e for e in d["entity_ids"].split(";") if e.startswith("T-")]
        for m in re.finditer(r"subsidiary of ([A-Z][\w&' ]+?, (?:LLC|Inc\.|L\.P\.|LP|Corp\.))", d["body"]):
            for t in tids:
                fam[m.group(1)][t].add(d["type"])
        if d["type"] == "guaranty":
            m = re.search(r"([A-Z][\w&' ]+?, (?:LLC|Inc\.|Corp\.))[^.]*?\(\"Guarantor\"\), the parent of", d["body"])
            if m:
                for t in tids:
                    fam[m.group(1)][t].add("guaranty")
    by_tax = defaultdict(list)
    for t, r in tenants.items():
        if r["tax_id"]:
            by_tax[r["tax_id"]].append(t)
    dups = [sorted(v) for v in by_tax.values() if len(v) > 1]
    look = defaultdict(set)
    for parent, members in fam.items():
        brand = parent.split()[0].lower()
        for t, r in tenants.items():
            if t not in members and r["legal_name"].lower().startswith(brand):
                look[parent].add(t)
    # same DBA, different legal entities and tax ids (not duplicates)
    by_dba = defaultdict(list)
    for t, r in tenants.items():
        by_dba[r["dba"].strip().lower()].append(t)
    same_dba = [sorted(v) for k, v in by_dba.items() if k and len(v) > 1 and len({tenants[x]["tax_id"] for x in v}) == len(v)]
    return {"families": {p: {t: sorted(e) for t, e in m.items()} for p, m in fam.items()}, "duplicates": dups,
            "lookalikes": {p: sorted(v) for p, v in look.items()}, "same_dba": same_dba}


def det_identity(raw, ctx):
    out = []
    tf = tenant_families(raw)
    for p, m in tf["families"].items():
        if len(m) > 1:
            out.append(F("corporate_family_confirmed", set(m) | {p}, None, None, "%s: %s" % (p, m)))
    for p, v in tf["lookalikes"].items():
        for t in v:
            out.append(F("lookalike_not_confirmed", {t}, None, None, "name resembles %s but no documentary link; tax id %s" % (p, raw.tenants[t]["tax_id"])))
    leases = defaultdict(list)
    for r in raw.table("leases"):
        leases[r["tenant_id"]].append(r["lease_id"])
    for g in tf["duplicates"]:
        out.append(F("duplicate_tenant_identity", set(g) | {l for t in g for l in leases[t]}, None, None,
                     "tenant ids %s share tax id %s" % (g, raw.tenants[g[0]]["tax_id"])))
    for g in tf["same_dba"]:
        out.append(F("same_dba_distinct_entities", set(g), None, None, "same DBA, distinct legal names and tax ids: %s" % g))
    return out


def det_covenants(raw, ctx):
    """Each active loan at the latest quarter-end inside closed books, under its own definitions."""
    out = []
    td = month_end(int(ctx.closed_through[:4]), int(ctx.closed_through[5:7]))
    while td.month % 3:
        td = month_end(*(lambda x: (x.year, x.month))(add_months(td.replace(day=1), -1)))
    for lid, l in sorted(ctx.loans.items()):
        if ctx.bal_today.get(lid, ZERO) <= 0 or not l["properties"]:
            continue
        m = loan_metrics(raw, l, td, ctx.nbm, ctx.appr, ctx.cache)
        for key, worse in (("dscr", "lt"), ("debt_yield", "lt"), ("ltv", "gt")):
            c = l["covenants"].get(key)
            if not c or key not in m:
                continue
            v, thr = m[key], c["threshold"]
            bad = v < thr if worse == "lt" else v > thr
            near = (v < thr * D("1.10")) if worse == "lt" else (v > thr * D("0.90"))
            kind = "covenant_breach" if bad else ("covenant_near_breach" if near else "covenant_ok")
            extra = {}
            if key == "dscr" and l["dscr_def"] and (l["dscr_def"]["months"] != 12 or l["dscr_def"]["reserve_psf"]):
                # generic (T12, no reserves) for contrast
                g = dict(l, dscr_def={"months": 12, "annualize": 1, "reserve_psf": ZERO, "text": "generic"})
                gm = loan_metrics(raw, g, td, ctx.nbm, ctx.appr, {})
                extra["generic"] = gm.get("dscr")
            out.append(F(kind, {lid} | set(l["properties"]), None, ctx.bal_today[lid],
                         "%s %s %s vs %s %s at %s%s" % (lid, key, q4(v), "min" if worse == "lt" else "max", thr, td,
                                                         "; generic T12 %s" % extra["generic"] if extra.get("generic") else ""),
                         metric=key, value=v, threshold=thr, test_date=td.isoformat(), **extra))
    return out


def det_lease_changes(raw, ctx):
    out = []
    cut = ctx.today - dt.timedelta(days=90)
    rr = {r["lease_id"]: r for r in rent_roll(raw, ctx.latest_rr)}
    for lid, c in lease_contracts(raw).items():
        for a in c["amendments"]:
            if date(a["uploaded"]) >= cut or date(a["effective"]) >= cut:
                r = rr.get(lid, {})
                note = ""
                try:
                    if r and dec(r["monthly_base_rent"]) == _money(a["old"]) and a["effective"] <= ctx.latest_rr + "-31" <= a.get("through", "9999"):
                        note = "; rent roll %s still shows %s" % (ctx.latest_rr, r["monthly_base_rent"])
                except Exception:
                    pass
                amt = None
                try:
                    amt = _money(a["new"]) - _money(a["old"])
                except Exception:
                    pass
                out.append(F("lease_amendment_90d", {lid, a["doc_id"], r.get("tenant_id"), r.get("property")}, r.get("property"), amt,
                             "%s effective %s (signed/uploaded %s): %s %s -> %s%s" % (a["doc_id"], a["effective"], a["uploaded"], a["field"], a["old"], a["new"], note),
                             rent_roll_stale=bool(note)))
    return out


def det_late_payers(raw, ctx):
    """Leases whose rent is consistently paid 31-60 days after invoice, but in full (no write-off, nothing 61+ open)."""
    out = []
    inv = {}
    for r in raw.multi("invoices", "tenant_invoices_*.csv"):
        inv.setdefault(r["invoice_id"], (r["lease_id"], r["tenant_id"], r["property"], date(r["invoice_date"])))
    settled = {}  # invoice -> date of the last receipt applied to it (receipts may list several, space/semicolon separated)
    for r in raw.multi("receipts", "cash_receipts_*.csv"):
        if r["status"] != "Applied" or date(r["receipt_date"]) < ctx.today - dt.timedelta(days=430):
            continue
        for t in re.split(r"[;\s]+", r["applied_to"].strip()):
            if t in inv:
                settled[t] = max(settled.get(t, date(r["receipt_date"])), date(r["receipt_date"]))
    lag = defaultdict(list)
    for t, d in settled.items():
        i = inv[t]
        lag[i[:3]].append((d - i[3]).days)
    wo = {r["lease_id"] for r in raw.table("write_offs")}
    open61 = {k for k, v in ctx.aging.items() if v["days_61_90"] + v["days_91_plus"] > 0}
    for k, ds in lag.items():
        late = [d for d in ds if 31 <= d <= 60]
        if len(ds) >= 10 and len(late) >= 0.8 * len(ds) and k[0] not in wo and (k[1], k[2]) not in open61:
            out.append(F("chronic_late_fully_collected", set(k), k[2], None,
                         "%s paid %d of %d invoices 31-60 days late (median %d days); nothing 61+ open; no write-off" % (
                             k[0], len(late), len(ds), sorted(ds)[len(ds) // 2])))
    return out


def all_findings(raw, ctx):
    fs = det_payables(raw)
    fs += det_gl_patterns(raw) + det_intercompany(raw) + det_billing(raw, ctx.latest_rr) + det_cash(raw, ctx.aging_date)
    fs += det_recoveries(raw, [f for f in fs if f["kind"] == "capex_in_opex"])
    fs += det_debt(raw, ctx) + det_covenants(raw, ctx) + det_capital(raw, ctx) + det_tracker(raw, ctx)
    fs += det_underwriting(raw, ctx) + det_identity(raw, ctx) + det_lease_changes(raw, ctx) + det_late_payers(raw, ctx)
    return fs


# ----------------------------------------------------------------------------------------------
# Answers
# ----------------------------------------------------------------------------------------------
def register_balances(raw):
    """{loan_ref: lender-reported balance} from the loan register (balance_<yyyy_mm> column); agrees with the Q3 compliance
    certificates. The GL omits pool allocations for some collateral (LN-11, LN-12) and late construction draws (LN-14)."""
    out = {}
    for r in raw.table("debt/loan_register"):
        col = next((k for k in r if k.startswith("balance_")), None)
        if col and r.get(col):
            out[r["loan_ref"]] = dec(r[col])
    return out


def num(label, value, unit, required=True, tolerance=None):
    d = {"label": label, "value": float(value) if isinstance(value, D) else value, "unit": unit, "required": required}
    if tolerance is not None:
        d["tolerance"] = tolerance
    return d


PENDING = {"pending": "needs tracker/seeds"}
TOL_USD = 1.0


class Ctx:
    def __init__(self, raw):
        self.raw = raw
        self.today = raw.as_of
        self.nbm = noi_by_month(raw)
        self.loans = loans(raw)
        self.appr = appraisals(raw)
        self.cache = {}
        self.bal_today = gl_balance_by_ref(raw, {"2500", "2510", "2520"}, self.today)
        st = raw.close_status()
        self.closed_through = max(p for (p, _), s in st.items() if s == "Closed" and all(
            st.get((p, q)) == "Closed" for q in raw.properties if (p, q) in st))
        self.aging_date = max(date(os.path.basename(f)[9:19]) for f in raw.files("ar_aging", "ar_aging_*.csv"))
        self.aging = ar_aging(raw, self.aging_date)
        self.latest_rr = sorted(os.path.basename(f)[10:17] for f in raw.files("rent_roll", "rent_roll_*.csv"))[-1]

    def loans_on(self, prop):
        return sorted(l["loan_id"] for l in self.loans.values() if prop in l["properties"] and self.bal_today.get(l["loan_id"], ZERO) > 0)

    def tenant_aging(self):
        t = defaultdict(lambda: {**{b: ZERO for b in BUCKETS}, "total": ZERO, "props": set()})
        for (ten, prop), v in self.aging.items():
            for b in BUCKETS + ["total"]:
                t[ten][b] += v[b]
            t[ten]["props"].add(prop)
        return t


def ans_aging(ctx, qid):
    ta = ctx.tenant_aging()
    cred = credits_by_tenant(ctx.raw, ctx.aging_date)
    rank = sorted(ta.items(), key=lambda kv: (-(kv[1]["total"] - kv[1]["current_0_30"]), kv[0]))[:5]
    nums = []
    for i, (ten, v) in enumerate(rank, 1):
        nums.append(num("#%d %s gross overdue (31+ days) at %s" % (i, ten, ctx.aging_date), q2(v["total"] - v["current_0_30"]), "USD", True, TOL_USD))
        nums.append(num("#%d %s gross AR total" % (i, ten), q2(v["total"]), "USD", True, TOL_USD))
        nums.append(num("#%d %s 91+ days" % (i, ten), q2(v["days_91_plus"]), "USD", i == 1, TOL_USD))
        if cred.get(ten):
            nums.append(num("#%d %s credit memos (reported separately, not netted)" % (i, ten), q2(cred[ten]), "USD", False, TOL_USD))
    portfolio = sum((v["total"] for v in ta.values()), ZERO)
    # alternate: the exported aging report (ar_aging_<date>.csv), positive tenant balances only (credit balances not netted)
    exp = export_aging(ctx.raw, ctx.aging_date) or {}
    exp_pos = q2(sum((dec(r["total"]) for r in exp.values() if dec(r["total"]) > 0), ZERO))
    nums.append(alt(num("Portfolio gross AR at %s (credits not netted)" % ctx.aging_date, q2(portfolio), "USD", True, TOL_USD),
                    *([exp_pos] if exp else [])))
    ents = [t for t, _ in rank]
    for t, v in rank:
        ents += sorted(v["props"])
        for p in v["props"]:
            ents += ctx.loans_on(p)
    if qid == "Q13":
        # 12-month trajectory of the top account
        top = rank[0][0]
        for k in (12, 6, 3):
            d = month_end(*(lambda x: (x.year, x.month))(add_months(ctx.aging_date.replace(day=1), -k)))
            a = ar_aging(ctx.raw, d)
            nums.append(num("%s gross AR at %s" % (top, d), q2(sum((v["total"] for (t, _), v in a.items() if t == top), ZERO)), "USD", False, TOL_USD))
    return {"numbers": nums, "entities": list(dict.fromkeys(ents)), "must_flag": ents[:5] if qid == "Q41" else [rank[0][0]],
            "must_not_flag": [],
            "notes": "Gross AR aging recomputed from tenant invoices less receipts (FIFO by lease, posted-date cutoff) and "
                     "non-cash AR settlements; credit memos excluded from balances and shown separately. The exported aging report's positive "
                     "balances are accepted as an alternate portfolio gross AR. Ranked by gross "
                     "overdue (31+ days). Related-entity grouping (e.g. corporate families) pending tracker/seeds."}


def ans_q27(ctx):
    nums, flags, ok, ents, notes = [], [], [], [], []
    td = dt.date(int(ctx.closed_through[:4]), int(ctx.closed_through[5:7]), 1)
    # most recent quarter-end Test Date within closed books
    while td.month % 3:
        td = add_months(td, -1)
    td = month_end(td.year, td.month)
    for lid, l in sorted(ctx.loans.items()):
        if ctx.bal_today.get(lid, ZERO) <= 0 or not l["properties"]:
            continue
        m = loan_metrics(ctx.raw, l, td, ctx.nbm, ctx.appr, ctx.cache)
        cov = l["covenants"]
        breached, near = False, False
        for key, metric, worse in (("dscr", "dscr", "lt"), ("debt_yield", "debt_yield", "lt"), ("ltv", "ltv", "gt")):
            if metric not in m:
                if key in cov:
                    notes.append("%s %s: definition or input missing (not substituted)" % (lid, key))
                continue
            unit = "x" if metric == "dscr" else "pct"
            val = m[metric] if unit == "x" else q4(m[metric] * 100)
            nums.append(num("%s %s at %s (contract definition)" % (lid, metric, td), val, unit, key in cov, 0.01))
            if key in cov:
                thr = cov[key]["threshold"]
                if (m[metric] < thr) if worse == "lt" else (m[metric] > thr):
                    breached = True
                elif (m[metric] < thr * D("1.10")) if worse == "lt" else (m[metric] > thr * D("0.90")):
                    near = True
        (flags if breached else ok).append(lid)
        if near and not breached:
            notes.append("%s near-breach (within 10%% of covenant)" % lid)
        ents.append(lid)
    nums = [num("Loans in covenant breach at %s (contract definitions)" % td, len(flags), "count"),
            num("Loans tested at %s" % td, len(ents), "count")] + nums
    return {"numbers": nums, "entities": ents, "must_flag": flags, "must_not_flag": [],
            "notes": "Test Date %s (latest quarter-end in closed books). Each loan's own Article 1 DSCR/Debt Yield/LTV "
                     "definitions: T12/T6x2/T3x4 NOI windows, per-RSF reserves, actual interest vs scheduled P&I vs 7.00%%/30yr "
                     "constant. Breaches: %s. %s" % (td, ", ".join(flags) or "none", "; ".join(notes))}


def ans_maturities(ctx, qid, months):
    mats = maturities_within(ctx.loans, ctx.today, months, ctx.bal_today)
    reg = register_balances(ctx.raw)
    rb = lambda lid: reg.get(lid, ctx.bal_today[lid])
    nums = [num("Loans maturing within %d months of %s" % (months, ctx.today), len(mats), "count")]
    tot_reg = q2(sum((rb(l["loan_id"]) for l in mats), ZERO))
    tot_gl = q2(sum((ctx.bal_today[l["loan_id"]] for l in mats), ZERO))
    nums.append(alt(num("Recorded principal maturing within %d months" % months, tot_reg, "USD", True, TOL_USD), tot_gl))
    for l in mats:
        nums.append(alt(num("%s recorded balance (matures %s)" % (l["loan_id"], l["maturity"]), q2(rb(l["loan_id"])), "USD", False, TOL_USD),
                        q2(ctx.bal_today[l["loan_id"]])))
    ents = [l["loan_id"] for l in mats] + sorted({p for l in mats for p in l["properties"]})
    drafts = [l["loan_id"] for l in mats if l.get("unexecuted_drafts")]
    return {"numbers": nums, "entities": ents, "must_flag": [l["loan_id"] for l in mats], "must_not_flag": [],
            "notes": "Maturity from executed loan agreements as amended by executed modifications/extensions only; "
                     "unsigned drafts ignored (%s). Principal = lender-reported balance (loan register balance column, matching the "
                     "Q3 compliance certificates): %s; the GL (2500/2510/2520 by loan reference through %s) gives %s and is accepted as an "
                     "alternate. The GL is lower because it books only part of pool loans LN-11/LN-12 and lags LN-14 construction draws. "
                     "Collateral NOI/tenant-arrears overlay pending tracker/seeds." % (", ".join(drafts) or "none", tot_reg, ctx.today, tot_gl)}


def ans_q39(ctx):
    nums, flags, ents, lines, ok = [], [], [], [], []
    for lid, l in sorted(ctx.loans.items()):
        if not l["maturity"] or date(l["maturity"]) >= ctx.today:
            continue
        bal = ctx.bal_today.get(lid, ZERO)
        if l.get("payoff"):
            status = "repaid (payoff letter %s, %s, %s)" % (l["payoff"]["doc_id"], l["payoff"]["date"], l["payoff"]["reason"])
            ok.append(lid)
        elif bal > 0:
            status = "no payoff/extension evidence; GL balance %s outstanding" % q2(bal)
            flags.append(lid)
            nums.append(num("%s recorded balance past maturity %s" % (lid, l["maturity"]), q2(bal), "USD", True, TOL_USD))
        else:
            status = "GL balance zero but no payoff letter"
            flags.append(lid)
        lines.append("%s matured %s: %s" % (lid, l["maturity"], status))
        ents.append(lid)
    ext = [lid for lid, l in ctx.loans.items() if l["initial_maturity"] != l["maturity"]]
    for lid in ext:
        lines.append("%s original maturity %s extended to %s by executed amendment" % (lid, ctx.loans[lid]["initial_maturity"], ctx.loans[lid]["maturity"]))
    nums.insert(0, num("Loans with recorded maturity passed (incl. historical)", len(ents), "count"))
    nums.insert(1, num("Passed maturities evidenced repaid by payoff letter", len(ok), "count"))
    return {"numbers": nums, "entities": ents + ext, "must_flag": flags, "must_not_flag": ext,
            "notes": "; ".join(lines)}


def ans_q14(ctx):
    rr = rent_roll(ctx.raw, ctx.latest_rr)
    end = add_months(ctx.today, 24)
    exp = [r for r in rr if r["status"].lower().startswith("occupied") and r["lease_to"] and ctx.today < date(r["lease_to"]) <= end]
    annual = sum((dec(r["monthly_base_rent"]) * 12 for r in exp), ZERO)
    total = sum((dec(r["monthly_base_rent"]) * 12 for r in rr if r["status"].lower().startswith("occupied")), ZERO)
    by_t = defaultdict(lambda: ZERO)
    for r in exp:
        by_t[r["tenant_id"]] += dec(r["monthly_base_rent"]) * 12
    top = sorted(by_t.items(), key=lambda kv: -kv[1])[:5]
    occ = [r for r in rr if r["status"].lower().startswith("occupied") and r["lease_to"]]
    y_end = dt.date(end.year, 12, 31)
    lm = [r for r in ctx.raw.table("leases") if r["status"] == "Active" and r["end"]]
    alts = [sum(1 for r in occ if ctx.today < date(r["lease_to"]) <= y_end),           # through the end of the 24th calendar year-month
            sum(1 for r in lm if ctx.today < date(r["end"]) <= end),                   # lease master (Active) instead of rent roll
            sum(1 for r in lm if ctx.today < date(r["end"]) <= y_end)]
    nums = [alt(num("Leases expiring %s..%s (rent roll %s)" % (ctx.today, end, ctx.latest_rr), len(exp), "count"), *alts),
            num("Annual base rent expiring within 24 months", q2(annual), "USD", True, TOL_USD),
            num("Share of in-place annual base rent expiring within 24 months", q4(annual / total * 100), "pct", True, 0.1)]
    nums += [num("%s annual base rent expiring" % t, q2(v), "USD", False, TOL_USD) for t, v in top]
    return {"numbers": nums, "entities": [t for t, _ in top], "must_flag": [], "must_not_flag": [],
            "notes": "From latest rent roll; option-notice deadlines need lease clause parsing / tracker (pending)."}


def ans_q50(ctx):
    rr = rent_roll(ctx.raw, ctx.latest_rr)
    by_t = defaultdict(lambda: ZERO)
    props = defaultdict(lambda: defaultdict(lambda: ZERO))
    for r in rr:
        if r["status"].lower().startswith("occupied"):
            by_t[r["tenant_id"]] += dec(r["monthly_base_rent"])
            props[r["tenant_id"]][r["property"]] += dec(r["monthly_base_rent"])
    top, m = sorted(by_t.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    nums = [num("%s scheduled monthly base rent (rent roll %s)" % (top, ctx.latest_rr), q2(m), "USD", True, TOL_USD)]
    for k in (3, 6, 12):
        nums.append(num("%s base rent lost over %d months (no re-leasing assumed)" % (top, k), q2(m * k), "USD", True, TOL_USD))
    ag = ctx.tenant_aging().get(top)
    if ag:
        nums.append(num("%s existing gross AR at %s" % (top, ctx.aging_date), q2(ag["total"]), "USD", True, TOL_USD))
    ents = [top] + sorted(props[top])
    for p in sorted(props[top]):
        ents += ctx.loans_on(p)
    return {"numbers": nums, "entities": list(dict.fromkeys(ents)), "must_flag": [top], "must_not_flag": [],
            "notes": "Largest tenant by tenant_id scheduled base rent; corporate-family aggregation and fund look-through pending tracker/seeds."}


def ans_q42(ctx):
    st = ctx.raw.close_status()
    latest = max(p for p, _ in st)
    open_props = sorted(pr for (p, pr), s in st.items() if p == latest and s != "Closed")
    nums = [num("Properties with period %s still open" % latest, len(open_props), "count")]
    for pr in open_props:
        t1 = noi_total(ctx.nbm, pr, [latest])
        t3 = noi_total(ctx.nbm, pr, window(period_add(latest, -1), 3)) / 3
        nums.append(num("%s NOI %s (open) vs avg of prior 3 closed months" % (pr, latest), q2(t1 - t3), "USD", False, TOL_USD))
    return {"numbers": nums, "entities": open_props, "must_flag": open_props, "must_not_flag": [],
            "notes": "Open period per close_calendar; budget comparison and missing-category detection pending seeds."}


def ans_q54(ctx):
    st = ctx.raw.close_status()
    latest = max(p for p, _ in st)
    open_props = sorted(pr for (p, pr), s in st.items() if p == latest and s != "Closed")
    return {"numbers": [num("Properties whose latest reported period %s is open" % latest, len(open_props), "count")],
            "entities": open_props, "must_flag": open_props, "must_not_flag": [],
            "notes": "Using only the latest closed period (%s) excludes %s for these properties." % (ctx.closed_through, latest)}


BUILDERS = {
    "Q13": lambda c: ans_aging(c, "Q13"),
    "Q41": lambda c: ans_aging(c, "Q41"),
    "Q14": ans_q14,
    "Q27": ans_q27,
    "Q38": lambda c: ans_maturities(c, "Q38", 12),
    "Q39": ans_q39,
    "Q42": ans_q42,
    "Q50": ans_q50,
    "Q54": ans_q54,
}
# Questions that also need tracker boards even once seeds land are listed in README.md.


# ----------------------------------------------------------------------------------------------
# Seeds (answer key) -> must_flag / must_not_flag only; detection is checked against our own findings
# ----------------------------------------------------------------------------------------------
def _ctx_findings(self):
    if not hasattr(self, "_findings"):
        self._findings = all_findings(self.raw, self)
    return self._findings


Ctx.findings = property(_ctx_findings)

# seed kind (lowercase) -> finding kinds that evidence it. For negative controls: kinds that would be a false positive.
SEED_RULES = {
    "corporate family (confirmed)": ["corporate_family_confirmed"],
    "suspected look-alike (control)": ["corporate_family_confirmed"],
    "duplicate tenant identity": ["duplicate_tenant_identity"],
    "same dba, different entities (control)": ["duplicate_tenant_identity"],
    "duplicate posting": ["duplicate_payable"],
    "two legitimate same-vendor invoices (control)": ["duplicate_payable"],
    "capex posted to opex": ["capex_in_opex"],
    "opex capitalized": ["opex_capitalized"],
    "unbilled escalation": ["unbilled_escalation"],
    "missed free-rent burn-off": ["missed_free_rent_burnoff"],
    "billing on vacant suite": ["billing_vacant_suite"],
    "occupied suite without billing": ["occupied_unbilled"],
    "unapplied cash": ["unapplied_cash"],
    "recurring month-end reversal": ["recurring_reversal"],
    "standard accrual reversals (control)": ["recurring_reversal", "topside_adjustment"],
    "period-end top-side adjustment": ["topside_adjustment"],
    "duplicate charge": ["duplicate_charge"],
    "duplicate charge credited next month (control/timing)": ["duplicate_charge"],
    "intercompany does not net": ["intercompany_not_netting"],
    "cam cap not applied": ["cam_cap_not_applied"],
    "cam cap applied correctly (control)": ["cam_cap_not_applied"],
    "wrong pro-rata share": ["wrong_pro_rata_share"],
    "base-year error": ["base_year_error"],
    "gross-up misapplied": ["gross_up_misapplied"],
    "excluded cost in pool": ["excluded_cost_in_pool"],
    "maturity passed - repaid (payoff letter)": ["maturity_passed_repaid"],
    "maturity passed - extension executed": ["maturity_passed_extended"],
    "maturity passed - no evidence": ["maturity_passed_no_evidence"],
    "extension notice window missed": ["extension_window_missed"],
    "tracker-extension-stale": ["tracker_extension_stale"],
    "extension notice window closing soon": ["extension_window_closing"],
    "extension window later (control)": ["extension_window_missed", "extension_window_closing"],
    "covenant breach (t3 definition)": ["covenant_breach"],
    "covenant definition with reserves (near-breach candidate)": ["covenant_near_breach", "covenant_breach"],
    "loan record wrong collateral code": ["collateral_code_mismatch"],
    "construction draws ahead of eligible costs": ["draws_ahead_of_costs"],
    "construction funding shortfall": ["construction_funding_shortfall"],
    "rate cap expiring": ["rate_cap_expiring"],
    "tracker vs documents maturity conflict": ["tracker_maturity_conflict"],
    "tracker-maturity-conflict": ["tracker_maturity_conflict"],
    "tracker-loan-stale": ["tracker_loan_stale"],
    "loan term change in last 90 days": ["loan_term_change_90d"],
    "lease amendment in last 90 days": ["lease_amendment_90d"],
    "project over budget and late": ["project_over_budget_late"],
    "unspent commitments on hold": ["unspent_commitment_on_hold"],
    "project on budget (control)": ["project_over_budget_late"],
    "ic underwriting failed": ["ic_underwriting_failed"],
    "ic underwriting met (control)": ["ic_underwriting_failed"],
    "tracker-rsf-mismatch": ["tracker_rsf_mismatch"],
    "tracker-status-stale": ["tracker_status_stale"],
    "tracker-occupancy-stale": ["tracker_occupancy_stale"],
    "extraction scope failing": ["extraction_scope_failing"],
    "tracker-pipeline-unsupported": ["pipeline_unsupported"],
    "tracker-watchlist-note": ["tracker_watchlist_note"],
    "review-snapshot-note": ["review_snapshot_note_unsupported"],
    "write-off after tenant default": ["write_off"],
    "chronic late payer, fully collected (control)": ["write_off"],
}
# what a negative control should positively look like, when we have a detector for it
CONTROL_OK = {
    "duplicate charge credited next month (control/timing)": "duplicate_charge_credited",
    "chronic late payer, fully collected (control)": "chronic_late_fully_collected",
    "ic underwriting met (control)": "ic_underwriting_met",
    "suspected look-alike (control)": "lookalike_not_confirmed",
    "same dba, different entities (control)": "same_dba_distinct_entities",
    "extension window later (control)": "extension_window_later",
    "cam cap applied correctly (control)": None, "project on budget (control)": None,
    "standard accrual reversals (control)": None, "two legitimate same-vendor invoices (control)": None,
}

# seed ids/prefixes relevant to each question (Q01 = whole portfolio)
QSEEDS = {
    "Q01": [""], "Q02": ["CON-", "FOR-070", "FOR-071", "TRA-068", "CHA-045"], "Q03": ["FOR-"],
    "Q04": ["DEB-028", "DEB-029", "DEB-030", "DEB-031", "DEB-033", "DEB-034", "DEB-035", "DEB-036", "DEB-040", "DEB-041", "TRA-032", "TRA-042"],
    "Q05": ["TRA-", "CON-005", "CON-006", "DEB-037", "DEB-041", "OPS-059", "OPS-064"], "Q06": ["CAP-049", "CAP-05"],
    "Q07": ["TRA-069", "DEB-041", "TRA-042", "CHA-", "CAP-049", "CAP-05"], "Q08": ["CAP-", "DEB-038", "DEB-039"],
    "Q09": ["DEB-", "REC-", "CHA-045", "OPS-056", "OPS-057", "OPS-058"], "Q10": ["CON-001", "CON-002", "CON-003", "CON-004", "DEB-035", "DEB-036", "DEB-040", "DEB-033"],
    "Q11": ["FOR-011", "FOR-012", "FOR-013", "FOR-014", "FOR-015", "FOR-019", "FOR-020", "FOR-071", "CHA-045"], "Q12": ["REC-"],
    "Q13": ["FOR-015", "FOR-070", "FOR-071", "FOR-020", "TRA-068", "CON-001", "CON-002"], "Q14": ["TRA-067", "CHA-045"],
    "Q15": ["FOR-013", "FOR-014"], "Q16": ["FOR-011", "FOR-012", "CHA-045", "CON-005", "CON-006"],
    "Q17": ["FOR-010", "FOR-016", "FOR-017", "FOR-018"], "Q18": ["DEB-035", "FOR-016", "FOR-018"], "Q19": ["OPS-065"],
    "Q20": ["CAP-046", "CAP-047", "CAP-048", "DEB-038", "DEB-039"], "Q21": ["FOR-008", "FOR-009", "FOR-010", "OPS-066"],
    "Q22": ["FOR-015", "FOR-016", "FOR-017"], "Q23": ["FOR-009", "FOR-010"], "Q24": ["FOR-016", "FOR-017", "FOR-018", "FOR-021"],
    "Q25": ["DEB-037", "CON-001", "CON-003"], "Q26": ["DEB-028", "DEB-029", "DEB-030", "DEB-031", "DEB-033", "DEB-034", "DEB-041", "TRA-042", "TRA-043", "CHA-044"],
    "Q27": ["DEB-035", "DEB-036"], "Q28": ["DEB-038", "DEB-039", "CAP-048"], "Q29": ["DEB-033", "DEB-040", "CAP-047", "DEB-039"],
    "Q30": ["CON-001", "CON-002", "CON-003", "CON-004", "CON-005"],
}
# extra finding kinds shown per question even when not seeded there
QKINDS = {
    "Q04": ["extension_window_closing", "rate_cap_expiring", "covenant_breach"], "Q13": ["write_off", "unapplied_cash", "chronic_late_fully_collected"],
    "Q18": ["covenant_breach"], "Q26": ["loan_term_change_90d", "maturity_passed_extended"], "Q27": ["covenant_breach", "covenant_near_breach"],
    "Q29": ["rate_cap_expiring", "construction_funding_shortfall"], "Q06": ["ic_underwriting_met"],
}


def load_seeds(variant):
    p = os.path.join(V2, "answer-key", variant, "seeds.json")
    return json.load(open(p))["seeds"] if os.path.exists(p) else []


def seed_ids(s):
    return list(s["records"]) or ([s["property"]] if s.get("property") else [])


def seed_hit(s, f):
    ids = set(seed_ids(s))
    return bool(ids & f["keys"]) if ids else True


def seed_in_q(sid, qid):
    return any(sid == p or (p.endswith("-") or p == "") and sid.startswith(p) or (len(p) == 7 and sid.startswith(p) and p[-1] != "-" and len(sid) == 7 and sid == p)
               or (p.endswith("05") and sid.startswith(p)) for p in QSEEDS.get(qid, []))


def seed_detection(ctx, seeds):
    rows = []
    for s in seeds:
        k = s["kind"].lower()
        kinds = SEED_RULES.get(k)
        if kinds is None:
            rows.append((s["id"], s["kind"], "no detector", ""))
            continue
        hits = [f for f in ctx.findings if f["kind"] in kinds and seed_hit(s, f)]
        if s["negative_control"]:
            ok = CONTROL_OK.get(k)
            okhit = [f for f in ctx.findings if ok and f["kind"] == ok and seed_hit(s, f)]
            st = "FALSE POSITIVE" if hits else ("control ok" + (" (recognised)" if okhit else ""))
            rows.append((s["id"], s["kind"], st, (hits or okhit or [{"detail": ""}])[0]["detail"][:90]))
        else:
            rows.append((s["id"], s["kind"], "detected" if hits else "MISSED", hits[0]["detail"][:90] if hits else ""))
    return rows


def _finding_num(f, seeded):
    if f.get("metric"):
        v = f["value"]
        return num("%s: %s" % (f["kind"], f["detail"][:150]), q4(v) if f["metric"] == "dscr" else q4(v * 100),
                   "x" if f["metric"] == "dscr" else "pct", seeded, 0.01)
    if f["amount"] is None:
        return None
    return alt(num("%s: %s" % (f["kind"], f["detail"][:150]), f["amount"], "USD", seeded, TOL_USD), *f.get("alt_amounts", []))


NOISY = {"covenant_ok", "ic_underwriting_mixed", "extension_window_later", "lookalike_not_confirmed", "construction_funded_ok",
         "chronic_late_fully_collected", "same_dba_distinct_entities", "duplicate_charge_credited", "ic_underwriting_met"}


MAX_REQUIRED = 8
MAX_FLAG = 10
MAX_ENT = 10
HEADLINE = re.compile(r"^(Portfolio|Total|Recorded principal|Same-store|Loans |Active loans|Cross-collateralized|#1 )")


def alt(n, *values):
    """Attach `alternates` (other accepted values) to a number entry; drops ones equal to the primary value."""
    vs = [float(v) if isinstance(v, D) else v for v in values]
    vs = [v for v in dict.fromkeys(vs) if v != n["value"]]
    if vs:
        n["alternates"] = sorted(set(n.get("alternates", [])) | set(vs))
    return n


def cap_required(nums):
    """Only headline numbers (counts, totals, top items) stay required, at most MAX_REQUIRED; detail rows -> False."""
    def prio(i_n):
        i, n = i_n
        if not n["required"]:
            return (9, i)
        if n["unit"] == "count" or HEADLINE.match(n["label"]):
            return (0, i)
        if n.get("_seeded"):
            return (1, i)
        return (2, i)
    keep = {i for i, _ in sorted(enumerate(nums), key=prio)[:MAX_REQUIRED] if prio((i, nums[i]))[0] < 2}
    # per-row detail (prio 2) only survives if there is room after headline and seeded items
    out = []
    for i, n in enumerate(nums):
        n = {k: v for k, v in n.items() if k != "_seeded"}
        n["required"] = i in keep
        out.append(n)
    return out


def ans_from_findings(ctx, qid, seeds, base=None):
    rel = [s for s in seeds if seed_in_q(s["id"], qid)]
    pos = [s for s in rel if not s["negative_control"]]
    neg = [s for s in rel if s["negative_control"]]
    kinds = set(QKINDS.get(qid, []))
    for s in pos:
        kinds |= set(SEED_RULES.get(s["kind"].lower(), []))
    fs = [f for f in ctx.findings if f["kind"] in kinds]
    seeded = lambda f: any(f["kind"] in SEED_RULES.get(s["kind"].lower(), []) and seed_hit(s, f) for s in pos)
    fs.sort(key=lambda f: (not seeded(f), -abs(f["amount"] or 0)))
    fs = [f for f in fs if seeded(f) or f["kind"] not in NOISY][:40]
    nums = list(base["numbers"]) if base else []
    ents = list(base["entities"]) if base else []
    for f in fs:
        n = _finding_num(f, seeded(f))
        if n:
            n["_seeded"] = seeded(f)
            nums.append(n)
        ents += sorted(f["keys"])
    nums = cap_required(nums)
    # materiality of each planted seed = largest |amount| among our findings that evidence it
    def material(s):
        hs = [f for f in ctx.findings if f["kind"] in SEED_RULES.get(s["kind"].lower(), []) and seed_hit(s, f)]
        return (bool(hs), max((abs(f["amount"] or 0) for f in hs), default=0))
    ranked = sorted((s for s in pos if seed_ids(s)), key=lambda s: material(s), reverse=True)
    # diversify across seed families (FOR/REC/DEB/CAP/...): round-robin, most material first within each
    fams = defaultdict(list)
    for x in ranked:
        fams[x["id"].split("-")[0]].append(x)
    top = []
    while len(top) < MAX_FLAG and any(fams.values()):
        for k in sorted(fams, key=lambda k: material(fams[k][0]) if fams[k] else (False, 0), reverse=True):
            if fams[k] and len(top) < MAX_FLAG:
                top.append(fams[k].pop(0))
    flag = list(dict.fromkeys(seed_ids(s)[0] for s in top))
    may = [i for i in dict.fromkeys(i for s in ranked for i in seed_ids(s)) if i not in flag]
    noflag = list(dict.fromkeys(i for s in neg for i in seed_ids(s)))
    notes = ((base["notes"] + " | ") if base else "") + "Findings (independent detectors): " + "; ".join(
        "[%s] %s" % (f["kind"], f["detail"][:160]) for f in fs[:20])
    if not fs and not base:
        notes = "No issues of the seeded/related kinds found in the raw data."
    allents = list(dict.fromkeys(e for e in ents if e))
    head = list(dict.fromkeys(flag + (base["entities"][:MAX_ENT] if base else []) + allents))[:MAX_ENT]
    return {"numbers": nums, "entities": head, "entities_optional": [e for e in allents if e not in head],
            "must_flag": flag, "may_flag": may, "must_not_flag": noflag, "notes": notes}


def base_q17(ctx):
    pers = sorted({r["period"] for r in ctx.raw.gl()})
    end = ctx.closed_through
    start = max(period_add(end, -36), period_add(pers[0], 11))
    props = [p for p, r in ctx.raw.properties.items() if r["status"] == "Active" and r["acquisition_date"][:7] <= period_add(start, -11)]
    def bridge(end, start):
        props = [p for p, r in ctx.raw.properties.items() if r["status"] == "Active" and r["acquisition_date"][:7] <= period_add(start, -11)]
        now = sum((noi_total(ctx.nbm, p, window(end, 12)) for p in props), ZERO)
        then = sum((noi_total(ctx.nbm, p, window(start, 12)) for p in props), ZERO)
        return props, q2(now), q2(then), q2(now - then)
    props, now, then, chg = bridge(end, start)
    # the question fixes neither the end period nor the comparison window: also accept the latest reported period (open
    # months included) and a year-over-year T12 comparison
    others = [bridge(e, s) for e, s in ((pers[-1], start), (end, period_add(end, -12)), (pers[-1], period_add(pers[-1], -12)))
              if (e, s) != (end, start)]
    return {"numbers": [alt(num("Same-store T12 NOI ending %s (%d properties)" % (end, len(props)), now, "USD", True, TOL_USD), *[o[1] for o in others]),
                        alt(num("Same-store T12 NOI ending %s" % start, then, "USD", True, TOL_USD), *[o[2] for o in others]),
                        alt(num("Same-store T12 NOI change", chg, "USD", True, TOL_USD), *[o[3] for o in others])],
            "entities": [], "notes": "Accrual NOI from GL in-NOI accounts; same-store = active and owned through both windows. Primary: T12 "
                                     "ending %s vs the first full T12 in the GL (ending %s). Alternates accepted: end %s (latest reported, "
                                     "open months included) and year-over-year T12 windows." % (end, start, pers[-1])}


def base_q23(ctx):
    act = [p for p, r in ctx.raw.properties.items() if r["status"] == "Active"]
    rows = ctx.raw.multi("capital", "basis_ledger.csv")

    def total(cut, field="recorded_date"):
        return q2(sum((dec(r["amount"]) for r in rows if r["property"] in act and r[field] <= cut), ZERO))
    cut = month_end(int(ctx.closed_through[:4]), int(ctx.closed_through[5:7])).isoformat()
    nxt = period_add(ctx.closed_through, 1)
    cut2 = month_end(int(nxt[:4]), int(nxt[5:7])).isoformat()
    # alternates: through the latest reported month, as of today, and by effective date
    alts = [total(cut2), total(ctx.today.isoformat()), total(cut, "effective_date"), total(cut2, "effective_date")]
    return {"numbers": [alt(num("Total recorded basis, active properties, through %s" % ctx.closed_through, total(cut), "USD", True, TOL_USD), *alts)],
            "entities": [], "notes": "Basis ledger (acquisition allocations, capitalized costs, disposals) by recorded date."}


def base_q25(ctx):
    act = [l for l in ctx.loans.values() if ctx.bal_today.get(l["loan_id"], ZERO) > 0]
    cross = [l["loan_id"] for l in act if len(l["properties"]) > 1]
    reg = register_balances(ctx.raw)
    # property-schedule (counted-once) basis: latest notes-payable balance per loan, except pool loans whose schedule omits
    # part of the collateral, which carry the lender (register) balance
    npr = ctx.raw.table("debt/notes_payable_monthly")
    lm = max(r["month"] for r in npr)
    npb, npp = defaultdict(lambda: ZERO), defaultdict(set)
    for r in npr:
        if r["month"] == lm:
            npb[r["loan_ref"]] += dec(r["balance"])
            if dec(r["balance"]) > 0:
                npp[r["loan_ref"]].add(r["property"])
    sched = q2(sum(((reg.get(lid, b) if len(ctx.loans.get(lid, {}).get("properties") or []) > len(npp[lid]) else b)
                    for lid, b in npb.items() if b > 0), ZERO))
    gl_tot = q2(sum((ctx.bal_today[l["loan_id"]] for l in act), ZERO))
    reg_tot = q2(sum((reg.get(l["loan_id"], ctx.bal_today[l["loan_id"]]) for l in act), ZERO))
    return {"numbers": [num("Active loans (GL balance > 0) at %s" % ctx.today, len(act), "count"),
                        num("Cross-collateralized loans", len(cross), "count"),
                        alt(num("Total recorded principal", gl_tot, "USD", True, TOL_USD), reg_tot, sched)],
            "entities": cross, "notes": "Collateral from executed loan agreements; cross-collateralized: %s. Total principal: GL %s; the loan "
                                        "register / compliance certificates give %s (GL books only part of pools LN-11/LN-12 and lags LN-14 "
                                        "draws); both accepted, as is the property-schedule counted-once total %s (%s notes payable, pools at lender balance)." % (", ".join(cross), gl_tot, reg_tot, sched, lm)}


Q_BASE = {
    "Q04": lambda c: ans_maturities(c, "Q04", 36), "Q13": lambda c: ans_aging(c, "Q13"), "Q14": lambda c: ans_q14(c),
    "Q17": base_q17, "Q23": base_q23, "Q25": base_q25, "Q27": lambda c: ans_q27(c), "Q29": lambda c: ans_maturities(c, "Q29", 24),
}


def sanity(raw, ctx):
    dr, cr = gl_check(raw)
    assert dr == cr, "GL debits %s != credits %s" % (dr, cr)
    if raw.manifest.get("variant", "base") == "base":
        a = ar_aging(raw, dt.date(2026, 11, 30))
        t1 = a[("T-1001", "DAL-TCO")]
        assert t1["total"] == D("1720083.30"), t1["total"]
        assert t1["days_91_plus"] == D("1215416.65"), t1["days_91_plus"]
        t2 = sum((v["total"] for (t, _), v in a.items() if t == "T-2001"), ZERO)
        assert t2 == D("354000.00"), t2


def variants():
    out = {}
    for m in sorted(glob.glob(os.path.join(V2, "raw*", "manifest.json"))):
        root = os.path.dirname(m)
        name = json.load(open(m)).get("variant") or os.path.basename(root).replace("raw-", "") or "base"
        out[name if os.path.basename(root) != "raw" else "base"] = root
    for m in sorted(glob.glob(os.path.join(V2, "variants", "*", "raw", "manifest.json"))):
        out[os.path.basename(os.path.dirname(os.path.dirname(m)))] = os.path.dirname(m)
    return out


def run(name, root, qids):
    t0 = time.time()
    raw = Raw(root)
    ctx = Ctx(raw)
    sanity(raw, ctx)
    seeds = load_seeds(name)
    ans = {}
    for qid in qids:
        if qid <= "Q30":
            ans[qid] = ans_from_findings(ctx, qid, seeds, Q_BASE[qid](ctx) if qid in Q_BASE else None)
        else:
            b = BUILDERS.get(qid)
            ans[qid] = b(ctx) if b else dict(PENDING)
    try:
        sys.path.insert(0, HERE)
        import q31_60
        extra = q31_60.answers(ctx, name) or {}
        ans.update({k: v for k, v in extra.items() if k > "Q30"})
    except ImportError:
        pass
    except Exception as e:  # the other builder's file is optional; never lose our answers
        print("  q31_60 merge failed: %r" % (e,))
    import key_policy
    key_policy.apply(ans, seeds, key_policy.register_alternates(raw, ctx.bal_today), raw)
    rows = seed_detection(ctx, seeds)
    with open(os.path.join(HERE, name, "seed_detection.json") if os.path.isdir(os.path.join(HERE, name)) else os.devnull, "w") as f:
        json.dump(rows, f, indent=1)
    print("  seeds (%s): %s" % (name, ", ".join("%s=%d" % (k, sum(1 for r in rows if r[2].startswith(k))) for k in
                                               ("detected", "MISSED", "control ok", "FALSE POSITIVE", "no detector"))))
    for r in rows:
        print("    %-8s %-58s %-24s %s" % (r[0], r[1][:58], r[2], r[3]))
    od = os.path.join(HERE, name)
    os.makedirs(od, exist_ok=True)
    with open(os.path.join(od, "answers.json"), "w") as f:
        json.dump(ans, f, indent=1, sort_keys=True, default=str)
        f.write("\n")
    n = sum(1 for v in ans.values() if "pending" not in v)
    print("%-18s answered %2d / %d  (%.1fs)" % (name, n, len(ans), time.time() - t0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--variant", default="base")
    a = ap.parse_args()
    qs = json.load(open(os.path.join(os.path.dirname(os.path.dirname(V2)), "acceptance", "questions.json")))["questions"]
    qids = [q["id"] for q in qs]
    vs = variants()
    todo = vs if a.all else {a.variant: vs[a.variant]}
    t0 = time.time()
    for name, root in todo.items():
        run(name, root, qids)
    print("total %.1fs" % (time.time() - t0))


if __name__ == "__main__":
    main()

import os
"""Validate document-library front-matter (documents-src + overlays) against STORY.md."""
import glob, os, re, sys
import yaml

# Isolation denylist lives outside the repo's shipped files (gitignored .local/).
_deny_path = os.path.join(os.path.dirname(__file__), "..", "..", "..", ".local", "denylist.txt")
DENY = [w.strip().lower() for w in open(_deny_path)] if os.path.exists(_deny_path) else []
DENY = [w for w in DENY if w and not w.startswith("#")]

HERE = os.path.dirname(os.path.abspath(__file__))
STORY = open(os.path.join(HERE, "..", "STORY.md")).read()
REQUIRED = ["id", "title", "doc_type", "executed", "signed_date", "parties", "related", "sharepoint_path", "modified", "synthetic"]
ID_RE = re.compile(r"^(T-\d{4}|LN-\d{2}|L-[A-Z]{3}-[A-Z]{3}-\d{3}|[A-Z]{3}-[A-Z]{3})$")
LEASE_RE = re.compile(r"^L-([A-Z]{3}-[A-Z]{3})-\d{3}$")

_lp = os.path.join(HERE, "..", "raw", "accounting", "leases.csv")
LEASES = open(_lp).read() if os.path.exists(_lp) else None
errors, ids = [], {}
files = sorted(glob.glob(os.path.join(HERE, "documents-src", "**", "*.md"), recursive=True)
               + glob.glob(os.path.join(HERE, "overlays", "*", "documents", "**", "*.md"), recursive=True))
docs = 0
for f in files:
    rel = os.path.relpath(f, HERE)
    if os.path.basename(f) == "INDEX.md":
        continue
    text = open(f).read()
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    if not m:
        errors.append(f"{rel}: no front-matter"); continue
    fm = yaml.safe_load(m.group(1))
    docs += 1
    for k in REQUIRED:
        if k not in fm:
            errors.append(f"{rel}: missing {k}")
    if fm.get("synthetic") is not True:
        errors.append(f"{rel}: synthetic must be true")
    if not re.fullmatch(r"DOC-\d{4}", str(fm.get("id"))):
        errors.append(f"{rel}: bad id {fm.get('id')}")
    if fm.get("executed") is False and fm.get("signed_date") is not None:
        errors.append(f"{rel}: unsigned doc has signed_date")
    if fm.get("executed") is True and not fm.get("signed_date"):
        errors.append(f"{rel}: executed doc lacks signed_date")
    # ids unique within base; an overlay may only reuse an id for the same relative path
    overlay = rel.startswith("overlays")
    key = rel.split("/documents/", 1)[1] if overlay else rel.split("documents-src/", 1)[1]
    prev = ids.get(fm.get("id"))
    if prev and not (prev[1] == key and (overlay or prev[0])):
        errors.append(f"{rel}: duplicate id {fm.get('id')} (also {prev[2]})")
    ids.setdefault(fm.get("id"), (overlay, key, rel))
    if not str(fm.get("sharepoint_path", "")).endswith(key):
        errors.append(f"{rel}: sharepoint_path does not match file location")
    for r in fm.get("related") or []:
        if not ID_RE.match(r):
            errors.append(f"{rel}: related '{r}' is not a join key")
        elif LEASE_RE.match(r) and r not in STORY:
            # lease ids not named in STORY.md must exist in the generated accounting leases
            if LEASE_RE.match(r).group(1) not in STORY or (LEASES is not None and r not in LEASES):
                errors.append(f"{rel}: related lease '{r}' not in STORY.md or accounting leases")
        elif not LEASE_RE.match(r) and r not in STORY:
            errors.append(f"{rel}: related id '{r}' not in STORY.md")
    for word in DENY:
        if word in text.lower():
            errors.append(f"{rel}: forbidden name (see .local/denylist.txt)")

for e in errors:
    print("ERROR", e)
print(f"{docs} documents checked, {len(ids)} unique ids, {len(errors)} errors")
sys.exit(1 if errors else 0)

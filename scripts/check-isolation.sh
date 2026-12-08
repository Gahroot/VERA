#!/usr/bin/env bash
# Release gate: no names from the source project or its clients anywhere in VERA.
# Provenance notes are allowed only in the private docs ARCHITECTURE.md, APP_SHELL.md, INVESTIGATOR.md and DATA_V2.md.
# The denylist is kept out of shipped files, in .local/denylist.txt (one term per line).
set -euo pipefail
cd "$(dirname "$0")/.."
list=.local/denylist.txt
[ -f "$list" ] || { echo "missing $list"; exit 2; }
pattern=$(grep -v '^#' "$list" | grep -v '^$' | paste -sd'|' -)
if grep -rniE "$pattern" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.local --exclude=ARCHITECTURE.md --exclude=APP_SHELL.md --exclude=INVESTIGATOR.md --exclude=DATA_V2.md . ; then
  echo "ISOLATION FAILED"; exit 1
fi
echo "isolation ok"

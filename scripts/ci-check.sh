#!/usr/bin/env bash
# Rebuild, check that committed build outputs are current, and run every test.
# Used by .github/workflows/ci.yml; run it locally before pushing:  scripts/ci-check.sh
#
# Environment:
#   FEHB_YEAR     plan year to build (default 2027)
#   SMOKE_SHOTS   optional directory for browser smoke-test screenshots
set -euo pipefail
cd "$(dirname "$0")/.."
YEAR="${FEHB_YEAR:-2027}"
DATA="generated/fehb-${YEAR}.json"

step() { echo; echo "==> $*"; }

# Reuse the committed build date so an up-to-date rebuild is byte-for-byte identical.
if [[ -f "$DATA" ]]; then
  FEHB_BUILD_DATE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["meta"]["buildDate"])' "$DATA")"
  export FEHB_BUILD_DATE
fi

step "Build data and bundle (plan year $YEAR)"
python3 build.py --year "$YEAR"

step "Check committed build outputs are up to date"
if ! git diff --quiet -- dist generated reports || [[ -n "$(git ls-files --others --exclude-standard -- dist generated reports)" ]]; then
  git status --short -- dist generated reports
  git diff --stat -- dist generated reports
  echo "::error::Build outputs in dist/, generated/ or reports/ are out of date. Run 'python3 build.py' and commit the results."
  exit 1
fi
echo "Build outputs match the committed files."

step "Parser unit tests"
python3 -m unittest discover -s tests

step "Engine unit and golden tests"
node --test tests/*.test.mjs

step "Browser smoke test"
if [[ -n "${SMOKE_SHOTS:-}" ]]; then mkdir -p "$SMOKE_SHOTS"; fi
node tests/smoke.mjs ${SMOKE_SHOTS:+"$SMOKE_SHOTS"}

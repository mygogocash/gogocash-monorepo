#!/usr/bin/env bash
# run-all.sh: every offline test for the card-delivery scripts. Throwaway repos and a stub gh
# only; nothing talks to GitHub. Needs git, jq, python3 and node.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
S=$HERE/..
rc=0
for f in closeout.sh gate.sh ship.sh push-coord.sh; do
  bash -n "$S/$f" && zsh -n "$S/$f" && echo "PASS  bash -n and zsh -n $f" || { echo "FAIL  syntax $f"; rc=1; }
done
python3 -c 'import ast, sys; ast.parse(open(sys.argv[1]).read())' "$S/card-check.py" && echo "PASS  card-check.py parses" || rc=1
# summary <exit> <output>: print the failures and the totals line, and record a failure.
summary() { printf '%s\n' "$2" | grep -E '^(FAIL|[a-z-]+ tests:)'; [ "$1" = 0 ] || rc=1; }
for t in test-clean-status.sh test-closeout.sh test-ship.sh test-push-coord.sh; do
  out=$("$HERE/$t" 2>&1); summary $? "$out"
done
out=$(python3 -I "$HERE/test_card_check.py" "$S/card-check.py" 2>&1); summary $? "$out"
out=$(node "$HERE/test-workflows.mjs" "$S/workflows" 2>&1); summary $? "$out"
[ "$rc" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$rc"

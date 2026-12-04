#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# run-all.sh: every offline test for the card-delivery scripts. Throwaway repos and a stub gh
# only; nothing talks to GitHub. Needs git, jq, python3 and node; zsh when it is installed.
# It runs under bash or zsh (`zsh run-all.sh`), and runs the closeout, close guard, gate, ship
# and step 0 tests twice: once with the scripts started by bash and once by zsh. Without zsh (a CI
# runner may lack it) the zsh passes print SKIP and the rest still runs.
# CI runs it in the `delivery scripts · guards` job (.depot/workflows/ci.yml).
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
S=$HERE/..
rc=0
# skip <shell>: true for zsh when it is not installed. (A list in one variable would not
# split into words under zsh, so each loop names both shells.)
zsh=1; command -v zsh >/dev/null 2>&1 || { zsh=0; echo "SKIP  zsh passes (zsh is not installed)"; }
skip() { [ "$1" = zsh ] && [ "$zsh" = 0 ]; }
for f in closeout.sh close-guard.sh gate.sh ship.sh; do
  for sh in bash zsh; do
    skip "$sh" && continue
    if "$sh" -n "$S/$f"; then echo "PASS  $sh -n $f"; else echo "FAIL  $sh -n $f"; rc=1; fi
  done
done
if python3 -c 'import ast, sys; ast.parse(open(sys.argv[1]).read())' "$S/card-check.py"; then echo "PASS  card-check.py parses"; else rc=1; fi
# summary <label> <exit> <output>: print the failures and the totals line, and record a failure.
summary() {
  printf '%s\n' "$3" | grep -E '^FAIL' | sed "s/^/[$1] /"
  printf '%s\n' "$3" | grep -E '^[a-z0-9-]+ tests:' | sed "s/^/[$1] /"
  [ "$2" = 0 ] || rc=1
}
out=$("$HERE/test-clean-status.sh" 2>&1); summary bash $? "$out"
for sh in bash zsh; do
  skip "$sh" && continue
  for t in test-closeout.sh test-close-guard.sh test-gate.sh test-ship.sh test-skill-step0.sh; do
    out=$(CARD_TEST_SHELL=$sh "$HERE/$t" 2>&1); summary "$sh" $? "$out"
  done
done
out=$(python3 -I "$HERE/test_card_check.py" "$S/card-check.py" 2>&1); summary python $? "$out"
out=$(node "$HERE/test-workflows.mjs" "$S/workflows" 2>&1); summary node $? "$out"
# The review route and bot gate scripts (founder decision "CR review: A", 1 Dec 2026). Each
# file is named: Node 26 runs no test for a folder argument. REPO_DIR points the route tests
# at the risk-tier rules and .coderabbit.yaml: REPO_DIR when set (a copy in a session folder
# sets it to the primary checkout), else this checkout. No test ran, or any test skipped,
# counts as a failure (#7344 CodeRabbit).
top=${REPO_DIR:-$(git -C "$S" rev-parse --show-toplevel 2>/dev/null || true)}
out=$(REPO_DIR=$top node --test --test-reporter=tap "$HERE/bots-verdict.test.mjs" "$HERE/review-route.test.mjs" 2>&1); st=$?
np=$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9][0-9]*\)$/\1/p')
nf=$(printf '%s\n' "$out" | sed -n 's/^# fail \([0-9][0-9]*\)$/\1/p')
ns=$(printf '%s\n' "$out" | sed -n 's/^# skipped \([0-9][0-9]*\)$/\1/p')
[ "${np:-0}" -gt 0 ] || st=1
[ "${ns:-0}" = 0 ] || st=1
summary node "$st" "$(printf '%s\n' "$out" | grep -E '^[[:space:]]*not ok' | sed 's/^[[:space:]]*/FAIL  /')
$([ -n "$top" ] || echo 'FAIL  no checkout for the route rules: set REPO_DIR to the primary checkout')
review-gate tests: ${np:-0} passed, ${nf:-unknown} failed, ${ns:-unknown} skipped"
if [ "$rc" = 0 ]; then echo "ALL PASS"; else echo "SOME FAILED"; fi
exit "$rc"

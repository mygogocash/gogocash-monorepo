#!/usr/bin/env bash
# run-all.sh: every offline test for the card-delivery scripts. Throwaway repos and a stub gh
# only; nothing talks to GitHub. Needs git, jq, python3, node and zsh.
# It runs under bash or zsh (`zsh run-all.sh`), and runs the closeout, ship and push-coord
# tests twice: once with the scripts started by bash and once by zsh.
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
S=$HERE/..
rc=0
for f in closeout.sh gate.sh ship.sh push-coord.sh; do
  if bash -n "$S/$f" && zsh -n "$S/$f"; then echo "PASS  bash -n and zsh -n $f"; else echo "FAIL  syntax $f"; rc=1; fi
done
if python3 -c 'import ast, sys; ast.parse(open(sys.argv[1]).read())' "$S/card-check.py"; then echo "PASS  card-check.py parses"; else rc=1; fi
# summary <label> <exit> <output>: print the failures and the totals line, and record a failure.
summary() {
  printf '%s\n' "$3" | grep -E '^FAIL' | sed "s/^/[$1] /"
  printf '%s\n' "$3" | grep -E '^[a-z-]+ tests:' | sed "s/^/[$1] /"
  [ "$2" = 0 ] || rc=1
}
out=$("$HERE/test-clean-status.sh" 2>&1); summary bash $? "$out"
for sh in bash zsh; do
  for t in test-closeout.sh test-ship.sh test-push-coord.sh; do
    out=$(CARD_TEST_SHELL=$sh "$HERE/$t" 2>&1); summary "$sh" $? "$out"
  done
done
out=$(python3 -I "$HERE/test_card_check.py" "$S/card-check.py" 2>&1); summary python $? "$out"
out=$(node "$HERE/test-workflows.mjs" "$S/workflows" 2>&1); summary node $? "$out"
if [ "$rc" = 0 ]; then echo "ALL PASS"; else echo "SOME FAILED"; fi
exit "$rc"

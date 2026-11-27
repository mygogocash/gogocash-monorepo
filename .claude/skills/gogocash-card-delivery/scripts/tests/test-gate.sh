#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# Stub-gh tests for gate.sh: the `CI / CI gate` state on the exact head, and an ERROR line
# (never "none", which means "not started") when a gh call fails. Nothing talks to GitHub.
# usage: test-gate.sh [gate.sh]   (needs jq)
# CARD_TEST_SHELL=zsh runs gate.sh through zsh (it must hand itself to bash).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
GATE=${1:-$HERE/../gate.sh}
RUNSH=${CARD_TEST_SHELL:-bash}
T=$(mktemp -d "${TMPDIR:-/tmp}/gate-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/state"; cp "$HERE/stub-gh" "$T/bin/gh"; chmod +x "$T/bin/gh"
export PATH="$T/bin:$PATH" STUB_STATE="$T/state"
H=0123456789abcdef0123456789abcdef01234567
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }
expect() { # expect <name> <want-exit> <got-exit> [<grep-in-output-or-log> ...]; "!pattern" must not appear
  local name=$1 want=$2 got=$3; shift 3
  [ "$got" = "$want" ] || { bad "$name: exit $got, want $want"; sed 's/^/      /' "$T/out" | tail -4; return; }
  local p
  for p in "$@"; do
    case "$p" in
      '!'*) grep -qF -- "${p#!}" "$T/out" && { bad "$name: found '${p#!}'"; return; } ;;
      *) grep -qF -- "$p" "$T/out" "$T/state/calls.log" || { bad "$name: missing '$p'"; sed 's/^/      /' "$T/out" | tail -4; return; } ;;
    esac
  done
  ok "$name"
}
# Check runs come from Depot Checks (4964980, on .depot/check-run-apps.json) unless a case names another app.
GREEN='{check_runs: [{name: "lint", status: "completed", conclusion: "success", app: {id: 4964980}}, {name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 4964980}}]}'
reset() { # reset [<jq for checks.json>]
  rm -f "$T/state/"*
  jq -n --arg h "$H" '{headRefOid: $h}' > "$T/state/pr.json"
  jq -n "${1:-$GREEN}" > "$T/state/checks.json"
  : > "$T/state/calls.log"
}
run() { "$RUNSH" "$GATE" "$@" > "$T/out" 2>&1; echo $?; }

reset; expect "green gate on the head" 0 "$(run 5313)" "5313 $H completed success" "gh api --paginate repos/mygogocash/gogocash-monorepo/commits/$H/check-runs?filter=all&per_page=100"
reset '{check_runs: [{name: "CI / CI gate", status: "in_progress", conclusion: null, app: {id: 4964980}}]}'
expect "gate running" 0 "$(run 5313)" "5313 $H in_progress null"
reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "failure", app: {id: 4964980}}]}'
expect "gate red" 0 "$(run 5313)" "5313 $H completed failure"
# 26 Nov 2026: a gate run counts only from an app on .depot/check-run-apps.json, never 219785
# (Depot Code Access, which every job token can write as), and every gate run on the head is read.
reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 219785}}]}'
expect "gate only from Depot Code Access -> none, not green" 0 "$(run 5313)" "5313 $H none (not from an accepted app: 219785)" "!completed success"
reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 15368}}, {name: "CI / CI gate", status: "completed", conclusion: "success", app: null}]}'
expect "gate only from other apps -> none, naming them" 0 "$(run 5313)" "5313 $H none (not from an accepted app: 15368, null)"
reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "failure", app: {id: 4964980}}, {name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 5732823}}]}'
expect "an earlier accepted gate failed, a later one passed -> completed failure" 0 "$(run 5313)" "5313 $H completed failure"
reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 4964980}}, {name: "CI / CI gate", status: "completed", conclusion: "failure", app: {id: 219785}}]}'
expect "another app's failed gate beside an accepted pass is ignored" 0 "$(run 5313)" "5313 $H completed success"
# A copy of gate.sh whose checkout has no usable list: every PR is an ERROR, beside a passing 219785 gate.
LT=$T/listless/.claude/skills/gogocash-card-delivery/scripts; mkdir -p "$LT" "$T/listless/.depot"; cp "$GATE" "$LT/gate.sh"
for list in missing 'not json' '{"acceptedCheckApps": []}' '{"acceptedCheckApps": [219785]}'; do
  if [ "$list" = missing ]; then rm -f "$T/listless/.depot/check-run-apps.json"; else printf '%s' "$list" > "$T/listless/.depot/check-run-apps.json"; fi
  reset '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 219785}}]}'
  expect "no usable list ($list) -> ERROR, exit 2" 2 "$("$RUNSH" "$LT/gate.sh" 5313 > "$T/out" 2>&1; echo $?)" "5313 ERROR no usable accepted check-run app list" "!completed success"
done
reset '{check_runs: [{name: "lint", status: "completed", conclusion: "success", app: {id: 4964980}}]}'
expect "no gate run yet -> none" 0 "$(run 5313)" "5313 $H none"
# Round 4 L7: a failed check-runs call is an error, not "none" (not started).
reset; echo fail > "$T/state/checks"
expect "check-runs call fails -> ERROR, exit 2" 2 "$(run 5313)" "5313 $H ERROR could not read the check runs" "!none"
reset; echo fail > "$T/state/view"
expect "PR read fails -> ERROR, exit 2" 2 "$(run 5313)" "5313 ERROR could not read the PR" "!none"
reset; expect "not a PR number -> ERROR, exit 2" 2 "$(run 53a)" "53a ERROR not a PR number"
reset; echo fail > "$T/state/checks"
expect "one error among several PRs -> every PR printed, exit 2" 2 "$(run 5313 5314)" "5313 $H ERROR" "5314 $H ERROR"
reset; expect "no arguments -> usage" 2 "$(run)" "usage: gate.sh"
echo "gate tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]

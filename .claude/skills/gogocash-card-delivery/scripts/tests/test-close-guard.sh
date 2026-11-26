#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# Tests for close-guard.sh with the stub gh. Nothing here talks to GitHub.
# usage: test-close-guard.sh [close-guard.sh]   (needs jq)
# CARD_TEST_SHELL=zsh runs close-guard.sh through zsh (it must hand itself to bash).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
CG=${1:-$HERE/../close-guard.sh}; STUB=$HERE/stub-gh
RUNSH=${CARD_TEST_SHELL:-bash}
T=$(mktemp -d "${TMPDIR:-/tmp}/close-guard-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/state"; cp "$STUB" "$T/bin/gh"; chmod +x "$T/bin/gh"
export PATH="$T/bin:$PATH" STUB_STATE="$T/state"
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }
expect() { # expect <name> <want-exit> <got-exit> [<grep-in-output> ...]; "!pattern" means must not appear
  local name=$1 want=$2 got=$3; shift 3
  [ "$got" = "$want" ] || { bad "$name: exit $got, want $want"; sed 's/^/      /' "$T/out" | tail -8; return; }
  local p
  for p in "$@"; do
    case "$p" in
      '!'*) grep -qF -- "${p#!}" "$T/out" && { bad "$name: found '${p#!}'"; return; } ;;
      *) grep -qF -- "$p" "$T/out" || { bad "$name: missing '$p'"; sed 's/^/      /' "$T/out" | tail -8; return; } ;;
    esac
  done
  # Read only, on every run: the only gh calls are the token and the issue reads.
  local writes; writes=$(grep -vE '^gh (auth token|issue view) ' "$T/state/calls.log")
  [ -z "$writes" ] || { bad "$name: a call that is not a read: $writes"; return; }
  ok "$name"
}
reset() { # a fresh open issue #4365 with a settled status comment
  rm -f "$T/state/"*
  jq -n '{number: 4365, state: "OPEN", labels: [{name: "bug"}],
    comments: [{author: {login: "KunanonJ"}, createdAt: "2026-10-21T09:00:00Z", body: "**Status: fixed in #5313**\r\n- Not done / needs a human: nothing"}]}' > "$T/state/issue.json"
  : > "$T/state/calls.log"
}
edit() { jq "$2" "$T/state/$1" > "$T/state/x.tmp" && mv "$T/state/x.tmp" "$T/state/$1"; }
run() { "$RUNSH" "$CG" "$@" > "$T/out" 2>&1; echo $?; }

# --- usage
reset; expect "no issue -> usage" 2 "$(run)" "usage:"
reset; expect "issue 12a -> usage" 2 "$(run 12a)" "usage:"
reset; expect "empty issue -> usage" 2 "$(run '')" "usage:"
reset; expect "--note without a file -> usage" 2 "$(run --note "$T/missing.md" 4365)" "usage:"
reset; expect "--note and no issue -> usage" 2 "$(run --note "$T/state/issue.json")" "usage:"

# --- one rule with closeout.sh: the function is extracted from it, never copied
[ "$(grep -c '^proof_lines()' "$CG")" = 0 ] && ok "close-guard.sh has no proof_lines copy of its own" \
  || bad "close-guard.sh defines proof_lines; it must extract closeout.sh's"
grep -qF 'closeout.sh' "$CG" && ok "close-guard.sh reads proof_lines from closeout.sh" || bad "close-guard.sh does not name closeout.sh"

# --- verdicts
reset; expect "settled status comment -> OK" 0 "$(run 4365)" "OK    #4365 (OPEN): no person step owed" "!HOLD"
reset; edit issue.json '.labels += [{name: "awaiting-founder-proof"}]'
expect "awaiting-founder-proof label -> HOLD" 1 "$(run 4365)" "HOLD  #4365 (OPEN): label awaiting-founder-proof" "!OK    #4365"
# Founder decision 12 Nov 2026 (option B, #5494): P0 and money tickets are the founder's to close.
for l in p0 cashback ledger P0 Cashback; do
  reset; edit issue.json ".labels += [{name: \"$l\"}]"
  expect "label $l -> HOLD, the founder closes it" 1 "$(run 4365)" "HOLD  #4365 (OPEN): label $l: the founder closes P0 and money tickets" "!OK    #4365"
done
reset; edit issue.json '.labels += [{name: "p1"}, {name: "admin"}]'
expect "labels p1 and admin -> still OK" 0 "$(run 4365)" "OK    #4365 (OPEN)"
reset; edit issue.json '.comments += [{author: {login: "KunanonJ"}, createdAt: "2026-10-31T16:31:00Z", body: "Merged.\nStill open on #3473 (person steps). Ticket stays open."}]'
expect "#5494 wording -> HOLD with author and date" 1 "$(run 4365)" \
  "HOLD  #4365 (OPEN): KunanonJ, 2026-10-31: Still open on #3473 (person steps). Ticket stays open." "!Merged."
reset; edit issue.json '.comments += [{author: {login: "KunanonJ"}, createdAt: "2026-10-21T10:00:00Z", body: "This ticket stays open until the founder step after deploy"},
  {author: {login: "KunanonJ"}, createdAt: "2026-11-01T10:00:00Z", body: "Promoted. All done."}]'
expect "a later 'done' does not settle an earlier 'stays open'" 1 "$(run 4365)" "2026-10-21: This ticket stays open until the founder step"
reset; edit issue.json '.comments += [{body: "- Not done / needs a human: the 1.0.13 store release"}]'
expect "comment without author or date -> HOLD, named unknown" 1 "$(run 4365)" "HOLD  #4365 (OPEN): unknown, undated: - Not done / needs a human: the 1.0.13 store release"
reset; edit issue.json '.state = "CLOSED" | .comments += [{author: {login: "KunanonJ"}, createdAt: "2026-10-26T00:00:00Z", body: "Awaiting founder proof on the Pixel."}]'
expect "a closed issue that owes a step -> HOLD (CLOSED), a reopen candidate" 1 "$(run 4365)" "HOLD  #4365 (CLOSED): KunanonJ, 2026-10-26: Awaiting founder proof on the Pixel."

# --- round 3 of #5494: OK needs the newest comment by a person to say "Not done / needs a
# human: nothing". Free prose that owes a step without matching a pattern then holds anyway.
reset; edit issue.json '.comments += [{author: {login: "ladykirsah"}, createdAt: "2026-11-12T00:00:00Z", body: "Thanks!"}]'
expect "newest comment by a person has no status line -> HOLD" 1 "$(run 4365)" "HOLD  #4365 (OPEN): no comment says nothing is owed" "!OK    #4365"
reset; edit issue.json '.comments += [{author: {login: "linear-code"}, createdAt: "2026-11-12T00:00:00Z", body: "<!-- linear-linkback -->"},
  {author: {login: "cursor[bot]"}, createdAt: "2026-11-12T00:01:00Z", body: "Bugbot review"}]'
expect "bot comments after the status line are skipped -> OK" 0 "$(run 4365)" "OK    #4365 (OPEN)"
reset; edit issue.json '.comments = [{author: {login: "KunanonJ"}, createdAt: "2026-11-10T00:00:00Z", body: "No code path closes another quest. Leaving it with the founder."}]'
expect "free prose with no pattern and no status line -> HOLD" 1 "$(run 4365)" "HOLD  #4365 (OPEN): no comment says nothing is owed"
reset; edit issue.json '.comments = [{author: {login: "KunanonJ"}, createdAt: "2026-11-10T00:00:00Z", body: "Fixed on main."}]'
printf 'Closing: checked on production 12 Nov.\n- Not done / needs a human: nothing\n' > "$T/note.md"
expect "the closing note cannot supply the status line -> HOLD" 1 "$(run --note "$T/note.md" 4365)" "no comment says nothing is owed"
reset; edit issue.json '.comments += [{author: {login: "KunanonJ"}, createdAt: "2026-11-11T00:00:00Z", body: "- Not done / needs a human: the founder sets the switch"}]'
expect "newest status line owes a step -> HOLD, no attestation" 1 "$(run 4365)" "the founder sets the switch" "no comment says nothing is owed"

# Round 4: a quoted, fenced or hidden status line is not the comment's own status.
reset; edit issue.json '.comments += [{author: {login: "ladykirsah"}, createdAt: "2026-11-12T00:00:00Z", body: "> - Not done / needs a human: nothing\n\nWrong, the Pixel check is still mine. Please keep it."}]'
expect "quote-reply of the status line -> HOLD" 1 "$(run 4365)" "no comment says nothing is owed"
reset; edit issue.json '.comments += [{author: {login: "ladykirsah"}, createdAt: "2026-11-12T00:00:00Z", body: "```markdown\n- Not done / needs a human: nothing\n```\nHere it is not: I sign off the copy after the Thai review."}]'
expect "status line inside a code fence -> HOLD" 1 "$(run 4365)" "no comment says nothing is owed"
reset; edit issue.json '.comments += [{author: {login: "ladykirsah"}, createdAt: "2026-11-12T00:00:00Z", body: "Hold this one, I want to try the new flow myself on Friday.\n<!--\n- Not done / needs a human: nothing\n-->"}]'
expect "status line inside an HTML comment -> HOLD" 1 "$(run 4365)" "no comment says nothing is owed"
reset; edit issue.json '.comments += [{author: {login: "KunanonJ"}, createdAt: "2026-11-12T00:00:00Z", body: "<!-- card-closeout pr=6249 -->\n**Merged in #6249**\n- Not done / needs a human: nothing"}]'
expect "a hidden marker beside a real status line -> OK" 0 "$(run 4365)" "OK    #4365 (OPEN)"

# --- the closing comment about to be posted is checked too
reset; printf 'Closing: verified on production.\n- Not done / needs a human: founder check of the Held screen\n' > "$T/note.md"
expect "--note that owes a step -> HOLD" 1 "$(run --note "$T/note.md" 4365)" "HOLD  #4365 (OPEN): closing note: - Not done / needs a human: founder check of the Held screen"
reset; printf 'Closing: checked on production 12 Nov (api /health 200, order 788014920 Confirmed).\n- Not done / needs a human: nothing\n' > "$T/note.md"
expect "--note with nothing owed -> OK" 0 "$(run --note "$T/note.md" 4365)" "OK    #4365 (OPEN)"
# A note that cannot be read is an error, never an empty note. (root reads any file: skipped.)
if [ "$(id -u)" != 0 ]; then
  reset; printf -- '- Not done / needs a human: founder check\n' > "$T/locked.md"; chmod 000 "$T/locked.md"
  expect "unreadable --note -> exit 2, no OK" 2 "$(run --note "$T/locked.md" 4365)" "cannot read" "!OK    #4365"
  chmod 600 "$T/locked.md"
else
  echo "SKIP  unreadable --note (running as root)"
fi

# --- several issues: each gets its verdict; the exit is the worst one
reset; jq -n '{number: 5000, state: "OPEN", labels: [], comments: [{author: {login: "a"}, createdAt: "2026-11-01T00:00:00Z", body: "Ticket stays open."}]}' > "$T/state/issue-5000.json"
expect "one OK and one HOLD -> exit 1, both printed" 1 "$(run 4365 5000)" "OK    #4365 (OPEN)" "HOLD  #5000 (OPEN): a, 2026-11-01: Ticket stays open."

# --- an issue that cannot be read is never OK
reset; echo fail > "$T/state/issueread"
expect "read error -> exit 2, ERROR, no OK" 2 "$(run 4365)" "ERROR #4365" "!OK    #4365"
reset; jq -n '{number: 5000, state: "OPEN", labels: [], comments: [{body: "Ticket stays open."}]}' > "$T/state/issue-5000.json"
echo fail > "$T/state/issueread-4365"
expect "read error beats HOLD in the exit" 2 "$(run 4365 5000)" "ERROR #4365" "HOLD  #5000"

# --- read only: no write call of any kind
reset; edit issue.json '.labels += [{name: "awaiting-founder-proof"}]'; run 4365 >/dev/null
writes=$(grep -E '^gh (issue (edit|comment|close|reopen)|pr |api -X|project )' "$T/state/calls.log")
[ -z "$writes" ] && ok "read only: no write calls" || bad "write calls: $writes"
grep -q 'GH_TOKEN set' "$T/state/calls.log" && ok "the token goes to the gh calls" || bad "gh called without the token"

rm -rf "$T"
echo "close-guard tests: $pass passed, $failn failed"
[ "$failn" = 0 ]

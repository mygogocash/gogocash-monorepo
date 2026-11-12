#!/usr/bin/env bash
# close-guard.sh [--note <file>] <issue>...
#
# Read only. Run it before any agent closes an issue: gogocash-solve-issue step 6, a
# "post batch N" run, a sweep. It says whether a person step is still owed on each issue.
# A step is owed when the issue carries awaiting-founder-proof, or when a line in ANY of
# its comments, or in the closing comment about to be posted (--note), is one that
# closeout.sh's proof_lines prints: "needs a human" other than "nothing", a founder or
# device check, "Ticket stays open.", "Still open on #3473 (person steps)", "the founder
# step". The function is extracted from closeout.sh at run time, so the two close paths
# apply one rule. No comment counts as settled: a later "done" does not clear an earlier
# "stays open". Once the step is done, a human closes the ticket, or the founder names that
# ticket in the batch OK (#5494: 14 tickets were bulk-closed while their notes said "stays
# open").
#
# Output, one verdict per issue (several HOLD lines when several steps are owed):
#   OK    #<n> (<STATE>): no person step owed
#   HOLD  #<n> (<STATE>): label awaiting-founder-proof
#   HOLD  #<n> (<STATE>): <author>, <yyyy-mm-dd>: <the owed line>
#   HOLD  #<n> (<STATE>): closing note: <the owed line>
#   ERROR #<n>: cannot read the issue                     (stderr)
# A CLOSED issue with a HOLD is a reopen candidate.
# Exit: 0 every issue OK, 1 at least one HOLD, 2 usage or a read error. An issue that cannot
#       be read is never OK, and an error beats a HOLD.
# Env: CARD_REPO (mygogocash/gogocash-monorepo), CARD_GH_USER (KunanonJ). Needs gh and jq.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail
usage() { echo "usage: close-guard.sh [--note <file>] <issue>..." >&2; exit 2; }
note=""; note_text=""
if [ "${1:-}" = "--note" ]; then
  [ -n "${2:-}" ] && [ -f "$2" ] || usage
  note=$2; shift 2
  # Read once, up front: a note that cannot be read is an error, never an empty note.
  note_text=$(tr -d '\r' < "$note") || { echo "close-guard: cannot read $note" >&2; exit 2; }
fi
[ "$#" -ge 1 ] || usage
for n in "$@"; do case "$n" in ''|*[!0-9]*) usage ;; esac; done

HERE=$(cd "$(dirname "$0")" && pwd -P)
eval "$(awk '/^proof_lines\(\) \{/,/^\}/' "$HERE/closeout.sh" 2>/dev/null)"
type proof_lines >/dev/null 2>&1 || { echo "close-guard: proof_lines not found in $HERE/closeout.sh" >&2; exit 2; }

R=${CARD_REPO:-mygogocash/gogocash-monorepo}
# The token goes to gh calls only.
TOK=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) || TOK=""
ghk() { if [ -n "$TOK" ]; then GH_TOKEN="$TOK" gh "$@"; else gh "$@"; fi; }

rc=0
for n in "$@"; do
  # gh issue view preloads every comment (it pages past the first 100), as closeout.sh relies on.
  json=$(ghk issue view "$n" --repo "$R" --json state,labels,comments --jq .) \
    && state=$(printf '%s' "$json" | jq -er '.state') \
    || { echo "ERROR #$n: cannot read the issue" >&2; rc=2; continue; }
  held=0
  hold() { echo "HOLD  #$n ($state): $1"; held=1; }
  # grep reads all its input (no -q): under pipefail, a -q exit on the first match can kill
  # jq with SIGPIPE and turn a found label into a miss.
  printf '%s' "$json" | jq -r '.labels[]?.name' | grep -x 'awaiting-founder-proof' >/dev/null \
    && hold "label awaiting-founder-proof"
  count=$(printf '%s' "$json" | jq '.comments | length')
  i=0
  while [ "$i" -lt "$count" ]; do
    who=$(printf '%s' "$json" | jq -r --argjson i "$i" \
      '.comments[$i] | "\(.author.login // "unknown"), \(if .createdAt then .createdAt[0:10] else "undated" end)"')
    body=$(printf '%s' "$json" | jq -r --argjson i "$i" '.comments[$i].body // "" | gsub("\r"; "")')
    while IFS= read -r line; do
      [ -n "$line" ] && hold "$who: $line"
    done <<EOF
$(proof_lines "$body")
EOF
    i=$((i + 1))
  done
  if [ -n "$note" ]; then
    while IFS= read -r line; do
      [ -n "$line" ] && hold "closing note: $line"
    done <<EOF
$(proof_lines "$note_text")
EOF
  fi
  if [ "$held" = 1 ]; then
    [ "$rc" = 2 ] || rc=1
  else
    echo "OK    #$n ($state): no person step owed"
  fi
done
exit "$rc"

#!/usr/bin/env bash
# close-guard.sh [--note <file>] <issue>...
#
# Read only. Run it before any agent closes an issue: gogocash-solve-issue step 6, a
# "post batch N" run, a sweep. It says whether a person step is still owed on each issue.
# OK needs both of these:
#   - no step is owed: no awaiting-founder-proof label, and no line in ANY comment, or in
#     the closing comment about to be posted (--note), that closeout.sh's proof_lines prints
#     ("needs a human" other than "nothing", a founder, owner or device step, "Ticket stays
#     open.", "Still open on #3473 (person steps)", "Left, founder-owned:" and the like). The
#     function is extracted from closeout.sh at run time, so the two close paths apply one
#     rule. No comment counts as settled: a later "done" does not clear an earlier "stays
#     open";
#   - the newest comment by a person (bot comments skipped) says "Not done / needs a human:
#     nothing". No pattern list catches all prose that owes a step, so the ticket must say
#     so in so many words before an agent closes it. The closing note does not count;
#   - no p0, cashback or ledger label: the founder closes P0 and money tickets himself
#     (founder decision 12 Nov 2026, option B, #5494).
# Once a step is done, a human closes the ticket, or the founder names that ticket in the
# batch OK after seeing its HOLD lines (#5494: 14 tickets were bulk-closed while their notes
# said "stays open").
#
# Output, one verdict per issue (several HOLD lines when several steps are owed):
#   OK    #<n> (<STATE>): no person step owed
#   HOLD  #<n> (<STATE>): label awaiting-founder-proof
#   HOLD  #<n> (<STATE>): <author>, <yyyy-mm-dd>: <the owed line>
#   HOLD  #<n> (<STATE>): closing note: <the owed line>
#   HOLD  #<n> (<STATE>): no comment says nothing is owed (...)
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
  # Founder decision 12 Nov 2026 (option B, #5494): an agent never closes a P0 or money
  # ticket. It posts the status and adds awaiting-founder-proof; the founder closes it.
  for l in $(printf '%s' "$json" | jq -r '.labels[]?.name' | grep -ixE 'p0|cashback|ledger'); do
    hold "label $l: the founder closes P0 and money tickets (#5494, option B)"
  done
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
  # The newest comment by a person must say "Not done / needs a human: nothing" (#5494, round
  # 3): prose that owes a step but matches no pattern then holds anyway. Bot comments (a login
  # ending in [bot], Linear's linkback, GitHub Actions) are skipped. The closing note does not
  # count: the status has to be on the ticket before the close.
  newest=$(printf '%s' "$json" | jq -r '[.comments[] | select((.author.login // "") as $a
      | (($a | test("\\[bot\\]$")) or $a == "linear-code" or $a == "linear" or $a == "github-actions"
         or $a == "cursor" or $a == "dependabot" or $a == "vercel") | not)] | last | .body // "" | gsub("\r"; "")')
  # Only the comment's own lines count: quoted lines (>), fenced code and HTML comments are
  # dropped first, so a quote-reply of an agent's "nothing" does not satisfy the check (#5494,
  # round 4). grep reads all its input (no -q), as for the label above.
  printf '%s\n' "$newest" \
    | awk '
        incomment { e = index($0, "-->"); if (!e) next; $0 = substr($0, e + 3); incomment = 0 }
        /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
        fence { next }
        { line = $0
          while ((s = index(line, "<!--")) > 0) {
            rest = substr(line, s + 4); e = index(rest, "-->")
            if (e) line = substr(line, 1, s - 1) substr(rest, e + 3)
            else { line = substr(line, 1, s - 1); incomment = 1; break }
          }
        }
        line ~ /^[[:space:]]*>/ { next }
        { print line }' \
    | grep -Ei '^[-*#[:space:]]*not done[^:]*needs a human[*_:"`'\''[:space:]]*(nothing|none|n/a)[*_."`'\''[:space:]]*$' >/dev/null \
    || hold 'no comment says nothing is owed (the newest comment by a person has no "Not done / needs a human: nothing" line)'
  if [ "$held" = 1 ]; then
    [ "$rc" = 2 ] || rc=1
  else
    echo "OK    #$n ($state): no person step owed"
  fi
done
exit "$rc"

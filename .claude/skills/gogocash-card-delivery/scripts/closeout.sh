#!/usr/bin/env bash
# closeout.sh --reviewer opus|bots [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]
#
# Main session only. Merge a Draft PR whose fresh review PASSED at <reviewed-head> (the
# workflow returns it only for a PASS), then record the merge on the card. --reviewer is the
# result's `reviewer`: opus for the Opus lenses, bots for the CodeRabbit and Greptile gate.
#
# Guards, checked before anything is written:
#   - <pr> and <card> are digits; <reviewed-head> is 7 to 40 hex characters;
#   - the PR targets main from this repo, not a fork;
#   - it cites the card (CITES below, the rule card-check.py uses too): its body says
#     "Part of #<card>" or "Closes", "Fixes" or "Resolves #<card>", or its title ends
#     with "(#<card>)";
#   - the card carries $CARD_CLAIM_LABEL and no other claimed:* label;
#   - the PR head is <reviewed-head>, the PR is not CONFLICTING, and `CI / CI gate` is
#     "completed success" on that head;
#   - with --reviewer bots, bots-verdict.mjs (next to this script) is run here against the
#     freshly fetched origin/main rules and must print PASS for that same head. The gate agent
#     that reported the bots PASS runs on a small model, so its word is never enough (#7344);
#   - merging it does not close the card. GitHub closes a card that the merged PR names with
#     a closing keyword ("Closes", "Fixes" or "Resolves #<card>", in its body, its title or a
#     commit message, which the squash message carries) or links in Development. Such a PR is
#     refused ("use Part of #<card>") unless --close-card is passed, no proof is pending, no
#     other open PR cites the card and the card has no p0, cashback or ledger label (any
#     case; option B, 12 Nov 2026);
#   - merging it does not close any OTHER ticket that close-guard.sh holds or cannot read.
#     GitHub closes every ticket the merged PR names that way, whichever card it cites, and
#     --close-card does not lift this: such a PR is refused with the HOLD lines ("use Part of
#     #N", #5494).
# Merge: mark ready, then squash-merge with --match-head-commit. Once the guards have
# passed, every path that does not end MERGED puts the PR back to Draft (checked, retried
# once), so cursor[bot] cannot merge an unreviewed head. If that fails, it says so loudly
# and exits 7.
# After the merge:
#   - post <note-file> once (@MERGE@ becomes the short merge sha; a hidden marker makes a
#     rerun skip it);
#   - keep the claim while another open PR still cites the card (every open PR is listed and
#     filtered here, since GitHub search lags new PRs); remove it with the last PR, and say
#     how to remove it by hand when none of those PRs is this session's;
#   - --close-card sets Status Done and closes the card, unless a proof is pending (the label
#     awaiting-founder-proof, or a line in this note or in ANY comment on the card, whoever
#     posted it and whenever, is one proof_lines prints: a founder, owner, person or device
#     step, check, call or undated decision, "needs a human" other than "nothing", or a
#     ticket that "stays open", is "still open", or has steps "left" or "still owed") or
#     another open PR cites the card, or the card is labelled p0, cashback or ledger (option B,
#     12 Nov 2026: the founder closes P0 and money tickets himself). Keeping a card open by mistake is
#     cheap and closing it by mistake is not, so no comment counts as settled: once the
#     check is done, a human closes the card;
#   - a card left open gets Status In review, plus awaiting-founder-proof when a proof is
#     pending. If this PR's merge closed it anyway (its latest close event names this PR or
#     its merge commit), it is reopened and the step reports FAILED. A card that someone else
#     closed (a sibling PR's close-out, the founder after the proof, a board workflow) stays
#     closed, with its Status and labels untouched, on a rerun too;
#   - delete the remote branch, and the local one only when it holds nothing past the head.
# A rerun after the merge (this script's note is on the card) skips the claim guard; if
# another session has claimed the card since, it skips the card writes and only cleans up.
# Cleanup: each <run> is a workflow worktree prefix (wf_xxxxxxxx-xxx) or one exact
# agent-<id> worktree. Pass only runs that have returned. A worktree is removed only when
#   - it is clean (an untracked .local/ gh state folder is ignored),
#   - its HEAD is in the merged PR or on a remote branch (no unpushed commits),
#   - it is not locked by a live process outside this session, and no process works in it.
# Only the PR branch, r<k>-fix-<card> and worktree-<name> branches are deleted.
#
# Exit: 0 done, 2 usage, 3 head moved, conflict or gate not green, 4 not merged,
#       5 guard refused, 6 merged but a later step failed (fix it and rerun; done steps skip),
#       7 not merged AND the PR could not be put back to Draft (act now).
# Env: CARD_CLAIM_LABEL (required), CARD_REPO, CARD_PROJECT (17), CARD_PROJECT_OWNER,
#      CARD_GH_USER (KunanonJ), CARD_MAIN (primary checkout; default from the current repo),
#      CARD_CLOSE_SETTLE (5: seconds after the merge before the card's state is read, since
#      GitHub closes a card a few seconds after the merge that closes it).
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail

usage() { echo "usage: closeout.sh --reviewer opus|bots [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]" >&2; exit 2; }
refuse() { echo "REFUSED: $*" >&2; exit 5; }
is_num() { case "$1" in ''|*[!0-9]*) return 1;; esac; }
valid_run() {
  case "$1" in *$'\n'*|*$'\r'*) return 1;; esac
  printf '%s\n' "$1" | grep -Eq '^(wf_[0-9a-f]{8}-[0-9a-f]{3}|agent-[0-9a-f]{6,40})$'
}

close_card=0; reviewer=""
while [ $# -gt 0 ]; do
  case "$1" in
    --close-card) close_card=1; shift ;;
    --reviewer) [ $# -ge 2 ] || usage; reviewer=$2; shift 2 ;;
    --reviewer=*) reviewer=${1#--reviewer=}; shift ;;
    -*) usage ;;
    *) break ;;
  esac
done
case "$reviewer" in opus|bots) ;; *) echo "pass --reviewer opus or --reviewer bots: the review result's reviewer" >&2; exit 2;; esac
[ $# -ge 4 ] || usage
pr=$1; card=$2; reviewed=$3; note=$4; shift 4
is_num "$pr" && is_num "$card" || usage
case "$reviewed" in ''|*[!0-9a-f]*) echo "reviewed-head must be 7 to 40 hex characters" >&2; exit 2;; esac
[ ${#reviewed} -ge 7 ] && [ ${#reviewed} -le 40 ] || { echo "reviewed-head must be 7 to 40 hex characters" >&2; exit 2; }
for run in "$@"; do valid_run "$run" || { echo "bad run '$run': use wf_xxxxxxxx-xxx or agent-<id>" >&2; exit 2; }; done
[ -f "$note" ] || { echo "note file not found: $note" >&2; exit 2; }
CLAIM=${CARD_CLAIM_LABEL:-}
case "$CLAIM" in claimed:?*) ;; *) echo "set CARD_CLAIM_LABEL=claimed:<session>" >&2; exit 2;; esac

R=${CARD_REPO:-mygogocash/gogocash-monorepo}
P=${CARD_PROJECT:-17}
PO=${CARD_PROJECT_OWNER:-${R%%/*}}
settle=${CARD_CLOSE_SETTLE:-5}; is_num "$settle" || settle=5
M=${CARD_MAIN:-}
if [ -z "$M" ]; then
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "run inside the repo or set CARD_MAIN" >&2; exit 2; }
  M=$(dirname "$common")
fi
# The token goes to gh calls only, never into the environment of git or its hooks.
TOK=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) || TOK=""
ghk() { if [ -n "$TOK" ]; then GH_TOKEN="$TOK" gh "$@"; else gh "$@"; fi; }
# CITES: gh --jq test that a PR cites the card, the one rule card-check.py's pr_claims uses
# too (tests/citations.json pins both): the body says "Part of #<card>" or "Closes", "Fixes"
# or "Resolves #<card>" (any case, an optional colon), or the title ends with "(#<card>)".
# Plain mentions, links, branch names and longer numbers do not count. <card> is digits
# only, so it is safe inside the filter. gh's --jq is gojq, whose regular expressions are Go
# RE2: no lookaround, so the number ends with ([^0-9]|$), not a lookahead.
CITES='(((.body // "") | test("(?i)\\b(part of|close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s*#'"$card"'([^0-9]|$)")) or ((.title // "") | test("\\(#'"$card"'\\)\\s*$")))'
# CLOSES: grep -Ei test for a GitHub closing keyword that names the card, as #<card>,
# <repo>#<card> or the card's URL. It errs towards a match: a false match only refuses.
# CLOSES_ANY is the same keyword and reference forms with any number, for closes_held: grep -o
# prints each match, so it ends in the whole number, not in a character after it.
RE_R=$(printf '%s' "$R" | sed 's/[.]/\\./g')
CLOSE_REF="(^|[^[:alnum:]_])(close[sd]?|fix(e[sd])?|resolve[sd]?):?[[:space:]]*(#|$RE_R#|https?://github\\.com/$RE_R/issues/)"
CLOSES="$CLOSE_REF$card([^0-9]|\$)"
CLOSES_ANY="$CLOSE_REF[0-9]+"
MARK="<!-- card-closeout pr=$pr -->"

pr_open=0; merged=0
# back_to_draft: on exit without a merge, make sure the PR is a Draft; retry once, then shout.
back_to_draft() {
  [ "$pr_open" = 1 ] && [ "$merged" = 0 ] || return 0
  local try s
  for try in 1 2 3; do
    s=$(ghk pr view "$pr" --repo "$R" --json state,isDraft --jq '"\(.state) \(.isDraft)"' 2>/dev/null)
    case "$s" in
      "OPEN true") [ "$try" = 1 ] || echo "PR $pr is a Draft again" >&2; return 0 ;;
      MERGED*|CLOSED*) return 0 ;;
    esac
    [ "$try" = 3 ] || ghk pr ready "$pr" --repo "$R" --undo >/dev/null 2>&1
  done
  echo "!!! PR $pr IS STILL READY and not merged: run 'GH_TOKEN=\"\$(gh auth token --user ${CARD_GH_USER:-KunanonJ})\" gh pr ready $pr --repo $R --undo' NOW (cursor[bot] merges green ready PRs)" >&2
  exit 7
}
trap back_to_draft EXIT

view=$(ghk pr view "$pr" --repo "$R" --json headRefOid,headRefName,isDraft,state,baseRefName,isCrossRepository,mergeable \
  --jq '[.headRefOid, .headRefName, (.isDraft|tostring), .state, .baseRefName, (.isCrossRepository|tostring), .mergeable] | @tsv') \
  || { echo "cannot read PR $pr" >&2; exit 2; }
IFS=$'\t' read -r H BR DRAFT STATE BASE CROSS MERGEABLE <<EOF
$view
EOF
[ "$BASE" = "main" ] || refuse "PR $pr targets $BASE, not main"
[ "$CROSS" = "false" ] || refuse "PR $pr comes from a fork"
cites=$(ghk pr view "$pr" --repo "$R" --json title,body --jq "$CITES") || refuse "cannot read PR $pr text"
[ "$cites" = "true" ] || refuse "PR $pr does not cite #$card: its body needs 'Part of #$card' (or Closes, Fixes or Resolves #$card), or its title must end with '(#$card)'"

labels=$(ghk issue view "$card" --repo "$R" --json labels --jq '.labels[].name') || refuse "cannot read #$card"
comments=$(ghk issue view "$card" --repo "$R" --json comments --jq '.comments[].body') || refuse "cannot read #$card comments"
noted=0; printf '%s\n' "$comments" | grep -qF "$MARK" && noted=1
other=$(printf '%s\n' "$labels" | grep '^claimed:' | grep -vxF "$CLAIM" | tr '\n' ' ')
ours=0; printf '%s\n' "$labels" | grep -qxF "$CLAIM" && ours=1
rerun=0; [ "$STATE" = "MERGED" ] && [ "$noted" = 1 ] && rerun=1
card_writes=1
if [ "$rerun" = 1 ]; then
  if [ -n "$other" ]; then card_writes=0; echo "#$card is now claimed by $other: card steps skipped, cleanup only"; fi
else
  [ -z "$other" ] || refuse "#$card is claimed by $other"
  [ "$ours" = 1 ] || refuse "#$card does not carry $CLAIM"
fi

fail=0
failed() { echo "FAILED: $*" >&2; fail=1; }
# proof_lines <text>: print the lines that owe a founder, owner, person or device step, or
# keep the ticket open in so many words. The patterns come from real status notes: the
# tickets bulk-closed on 31 Oct and 1 Nov (#5494), the 1 Nov Ready checks and the 10-12 Nov
# reviews ("Ticket stays open.", "Still open on #3473 (person steps)", "Left, founder-owned:",
# "Not done / needs a founder decision:", "owner decision pending", "This stays open.",
# "Still owed:", "**Who acts next:** Fronk/founder, Dao, Krit", "Leaving open for your
# confirmation", an unchecked "- [ ]" to-do). Two kinds of line, each only from its start, do
# not count: a status whose value is only "nothing", "none", "n/a" or "nobody", such as "Not
# done / needs a human: nothing" (the gogocash-solve-issue template); and a dated record of a
# decision already made ("Founder decision, 30 Oct: ...", "Decision (founder, 27 Oct): ..."),
# unless it says pending, needed, waiting, open or owed. An undated decision still counts
# ("owner decision pending", "Decision needed (founder):"). Keeping a card open by mistake is
# cheap, so the patterns err wide; close-guard.sh also wants an explicit "nothing" status,
# because no pattern list catches all prose. close-guard.sh runs this same function, extracted
# from this file. Each -e is one group of alternatives. The awk has no {n} intervals, which
# older mawk lacks.
proof_lines() {
  printf '%s\n' "$1" \
    | awk '{ l = tolower($0) }
        l ~ /^[-*#>[:space:]]*(not done[^:]*|still (open|left|owed)|left|remaining[a-z ]*|what remains[a-z ]*|who acts next)[*_:"`'\''[:space:]]*(nothing|none|n\/a|nobody|no one)[*_."`'\''[:space:]]*$/ { next }
        l ~ /^[-*#>[:space:]]*((founder|owner)('\''s)? decisions?[^a-z0-9]*([0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]|[0-9][0-9]? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))|decisions? \((founder|owner)[^)]*[0-9])/ && l !~ /pending|needed|waiting|open|owed|to do|todo/ { next }
        { print }' \
    | grep -Ei -e 'needs (a |the )?(human|person|founder|owner)|awaiting[- ](founder|owner|device)|device[- ](check|test|proof)|wait(ing)? (on|for) (an? |the )?(owner|founder|legal|person|human)' \
        -e '(founder|owner|person|human)(('\''|’)s)?([- ][[:alpha:]]+)?[- ](steps?|calls?|checks?|proofs?|sign-?offs?|approvals?|decisions?|go|rulings?|actions?|owned)([^-[:alnum:]]|$)' \
        -e '(the |a )?(founder|owner) (runs|sets|checks|confirms|decides|approves|creates|uploads|records|closes|answers|picks|chooses|reviews|turns|signs|tests|merges|promotes|names|enters|adds|removes|posts|sends)([^[:alnum:]]|$)' \
        -e '[(,][[:space:]]*(founder|owner|human|person)[[:space:]]*[);,]|(^|[^[:alnum:]])(a|the) human([^-[:alnum:]]|$)|(^|[^[:alnum:]])(a|the) person (with|who) ' \
        -e '(this|ticket|card|issue|epic|#[0-9]+) stays open|(card|ticket) stays (ready|in review)|do not close( (this|the) (ticket|card|issue|epic)|[[:space:]]*[.:]|[[:space:]]*$| until)' \
        -e 'leav(e|ing) (it |this |the (ticket|card|issue) )?open|(your|founder('\''|’)?s|owner('\''|’)?s) confirmation|^[[:space:]]*([-*+]|[0-9]+\.)[[:space:]]+\[ \]' \
        -e 'still open( (on|for) (this (ticket|card|issue)|#[0-9]+)|[[:space:]]*[:(]| here| before|\*\*|[[:space:]]*$)|still left( (on|for) |[[:space:]]*[:(])|(is|are) (still )?left([.:]|[[:space:]]*$)|still (needed|needs|owed)[[:space:]]*:' \
        -e '^[-*[:space:]]*(left|still owed|still needs|remaining[a-z ]*|what remains[a-z ]*)[^:]{0,40}:' \
        -e 'who( acts next)?:.*(founder|owner|person|human)|lane:[*_[:space:]]*person'
}
# A proof is pending: the label, or a line in ANY comment on the card or in this note. No
# comment counts as settled.
proof=0
printf '%s\n' "$labels" | grep -qx 'awaiting-founder-proof' && proof=1
owed=$(proof_lines "$comments
$(cat "$note")")
[ -z "$owed" ] || proof=1
# Founder decision 12 Nov 2026 (option B, #5494): an agent never closes a P0 or money ticket.
# With --close-card, a card labelled p0, cashback or ledger stays open with
# awaiting-founder-proof, and the founder closes it himself.
founder_only=$(printf '%s\n' "$labels" | grep -ixE 'p0|cashback|ledger' | tr '\n' ' ')
founder_only=${founder_only% }
# list_others: set others to every other open PR that cites the card. Every open PR is listed
# and filtered here: GitHub search lags new PRs, so a sibling opened a moment ago would be
# missed with --search.
list_others() {
  others=$(ghk pr list --repo "$R" --state open --limit 500 --json number,title,body \
    --jq ".[] | select(.number != $pr) | select($CITES) | .number" | tr '\n' ' ') || return 1
  others=${others% }
}
# closes_card: 0 when merging the PR closes the card (a Development link or closing keyword
# GitHub reports, or a closing keyword in the title, body or a commit message), 1 when it does
# not, 2 when it cannot tell.
closes_card() {
  local refs text
  refs=$(ghk pr view "$pr" --repo "$R" --json closingIssuesReferences --jq '(.closingIssuesReferences // [])[].url') || return 2
  printf '%s\n' "$refs" | grep -qixF "https://github.com/$R/issues/$card" && return 0
  text=$(ghk pr view "$pr" --repo "$R" --json title,body,commits \
    --jq '.title // "", .body // "", ((.commits // [])[] | .messageHeadline // "", .messageBody // "")') || return 2
  printf '%s\n' "$text" | grep -Eiq -- "$CLOSES" && return 0
  return 1
}
# closes_held: refuse (exit 5) when merging the PR would close a ticket other than the card that
# close-guard.sh holds or cannot read (#5494). GitHub closes every ticket the merged PR names with a
# closing keyword or links in Development, whichever card the PR cites: #6249 cited its own card
# with "Part of" and said "closed #5923", so #5923 (its LINE check still owed) closed on merge. The
# tickets are the Development links and the CLOSES_ANY matches in the title, body and commit
# messages, in this repo (a ticket elsewhere is not on this board), minus the card, which
# closes_card judges. Any close-guard.sh exit but 0 refuses, a ticket it cannot read included.
closes_held() {
  local refs text nums out rc here
  refs=$(ghk pr view "$pr" --repo "$R" --json closingIssuesReferences --jq '(.closingIssuesReferences // [])[].url') \
    || refuse "cannot read PR $pr closing references and commit messages"
  text=$(ghk pr view "$pr" --repo "$R" --json title,body,commits \
    --jq '.title // "", .body // "", ((.commits // [])[] | .messageHeadline // "", .messageBody // "")') \
    || refuse "cannot read PR $pr closing references and commit messages"
  nums=$({ printf '%s\n' "$refs" | grep -Eio -- "^https://github\\.com/$RE_R/issues/[0-9]+\$"
           printf '%s\n' "$text" | grep -Eio -- "$CLOSES_ANY"; } | grep -Eo '[0-9]+$' | sort -un | grep -vx "$card")
  [ -n "$nums" ] || return 0
  here=$(cd "$(dirname "$0")" && pwd -P)
  out=$(CARD_REPO="$R" bash "$here/close-guard.sh" $nums 2>&1); rc=$?
  [ "$rc" != 0 ] || return 0
  refuse "PR $pr would close a ticket that close-guard.sh holds or cannot read (a closing keyword in its body, title or a commit message, or a Development link):
$(printf '%s\n' "$out" | grep -v '^OK ')
Use 'Part of #N' for each ticket above (rewording a commit moves the head, so review again)"
}
# closed_by: who closed the card last, from its latest ClosedEvent: "pr <n>", "commit <oid>",
# "none" (by hand, or a script's gh issue close) or the closer's type (ProjectV2: a board
# workflow). Fails when it cannot be read.
closed_by() {
  ghk api graphql -f o="${R%%/*}" -f r="${R#*/}" -F n="$card" \
    -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){issue(number:$n){timelineItems(itemTypes:[CLOSED_EVENT],last:1){nodes{...on ClosedEvent{closer{__typename ...on PullRequest{number} ...on Commit{oid}}}}}}}}' \
    --jq '.data.repository.issue.timelineItems.nodes[0].closer | if . == null then "none" elif .__typename == "PullRequest" then "pr \(.number)" elif .__typename == "Commit" then "commit \(.oid)" else .__typename end'
}

[ "$STATE" = "OPEN" ] && pr_open=1
case "$H" in "$reviewed"*) ;; *) echo "head $H is not the reviewed head $reviewed; review again" >&2; exit 3;; esac

merged_at=""
if [ "$STATE" = "MERGED" ]; then
  echo "PR $pr already merged at the reviewed head $H; closing out"
else
  [ "$STATE" = "OPEN" ] || { echo "PR $pr is $STATE"; exit 4; }
  [ "$MERGEABLE" != "CONFLICTING" ] || { echo "PR $pr conflicts with main; merge main and review again"; exit 3; }
  # The card stays open unless this PR finishes it, so a PR whose merge would close it is
  # refused before it is marked ready.
  closes_card; ac=$?
  [ "$ac" != 2 ] || refuse "cannot read PR $pr closing references and commit messages"
  if [ "$ac" = 0 ]; then
    keep=""
    [ "$close_card" = 1 ] || keep="--close-card was not passed"
    [ "$proof" = 1 ] && keep="${keep:+$keep; }a founder or device proof is pending"
    [ -n "$founder_only" ] && keep="${keep:+$keep; }labelled $founder_only: the founder closes P0 and money tickets (#5494)"
    if [ "$close_card" = 1 ]; then
      list_others || refuse "cannot list open PRs for #$card, so PR $pr may not close it"
      [ -n "$others" ] && keep="${keep:+$keep; }open PRs $others cite it"
    fi
    [ -z "$keep" ] || refuse "PR $pr closes #$card when it merges (a closing keyword in its body, title or a commit message, or a Development link), but the card must stay open: $keep. Change it to 'Part of #$card' (rewording a commit moves the head, so review again)"
    echo "PR $pr closes #$card when it merges: --close-card, no proof pending, no other open PR cites it"
  fi
  # Nor may it close any other ticket that close-guard.sh holds (#5494), --close-card or not.
  closes_held
  # Only gate runs from the apps in .depot/check-run-apps.json count (this checkout's list),
  # never 219785, Depot Code Access, which every job token can write as. Every gate run on
  # the head is read (filter=all, every page), and each from those apps must have passed.
  apps=$(jq -ce '.acceptedCheckApps | select(type == "array" and length > 0 and all(.[]; type == "number" and . == floor and . > 0 and . != 219785))' \
    "$(cd -P "$(dirname "$0")" && pwd)/../../../../.depot/check-run-apps.json" 2>/dev/null) \
    || { echo "no usable accepted check-run app list in .depot/check-run-apps.json; GATE NOT GREEN"; exit 3; }
  G=$(ghk api --paginate "repos/$R/commits/$H/check-runs?filter=all&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | {status, conclusion, app: .app.id} | tojson' \
    | jq -rs --argjson apps "$apps" '[.[] | select(.app as $id | any($apps[]; . == $id))] as $r
      | if ($r | length) > 0
        then (first($r[] | select(.status != "completed" or .conclusion != "success")) // $r[0]) | "\(.status) \(.conclusion)"
        elif length > 0 then "none (not from an accepted app: \([.[].app | tostring] | unique | join(", ")))"
        else "none" end') \
    || { echo "cannot read the CI gate on $H; GATE NOT GREEN"; exit 3; }
  echo "head $H branch $BR gate: $G"
  [ "$G" = "completed success" ] || { echo "GATE NOT GREEN"; exit 3; }
  # A bots PASS is checked here, never taken from the workflow's report (#7344 Greptile).
  # bots-verdict.mjs routes the head again on origin/main's rules and reads every bot thread;
  # anything but PASS on this exact head stops the merge.
  if [ "$reviewer" = bots ]; then
    git -C "$M" fetch -q origin main 2>/dev/null || { echo "cannot fetch origin main for the route rules; BOTS NOT PASSED"; exit 3; }
    BV="$(cd -P "$(dirname "$0")" && pwd)/bots-verdict.mjs"
    if [ -n "$TOK" ]; then bv=$(GH_TOKEN="$TOK" node "$BV" --pr "$pr" --repo "$R" --repo-dir "$M" --ref origin/main); bvx=$?
    else bv=$(node "$BV" --pr "$pr" --repo "$R" --repo-dir "$M" --ref origin/main); bvx=$?; fi
    bvs=$(printf '%s\n' "$bv" | jq -rs 'map(select(type == "object")) | last // {} | "\(.verdict // "none") \(.head // "none")"' 2>/dev/null) || bvs="unreadable"
    echo "bots review: $bvs (exit $bvx)"
    [ "$bvx" = 0 ] && [ "$bvs" = "PASS $H" ] || { echo "BOTS NOT PASSED on $H: wait for the bots, fix what they found, or review with Opus and pass --reviewer opus"; exit 3; }
  fi
  if [ "$reviewer" = opus ]; then
    opus_ok=$(ghk pr view "$pr" --repo "$R" --json comments,reviews --jq '((.comments // []) + (.reviews // [])) | map(.body // "") | join("\n")' 2>/dev/null) \
      || { echo "cannot read PR $pr comments for Opus PASS marker"; exit 7; }
    printf '%s\n' "$opus_ok" | grep -qF "<!-- opus-review: PASS head:$H -->" \
      || { echo "OPUS NOT PASSED on $H (missing <!-- opus-review: PASS head:$H --> marker)"; exit 7; }
  fi
  if [ "$DRAFT" = "true" ]; then ghk pr ready "$pr" --repo "$R" >/dev/null || { echo "could not mark ready"; exit 4; }; fi
  ghk pr merge "$pr" --repo "$R" --squash --match-head-commit "$H" 2>&1 | tail -1
  merged_at=$SECONDS
fi

ST=$(ghk pr view "$pr" --repo "$R" --json state,mergeCommit --jq '"\(.state) \(.mergeCommit.oid)"')
echo "$ST"
case "$ST" in MERGED\ ?*) merged=1;; *) echo "NOT MERGED"; exit 4;; esac
MO=${ST#MERGED }; MS=${MO:0:9}

if [ "$card_writes" = 1 ]; then
  if [ "$noted" = 1 ]; then
    echo "note for PR $pr already on #$card"
  else
    { sed "s/@MERGE@/$MS/g" "$note"; printf '\n%s\n' "$MARK"; } > "$note.final"
    ghk issue comment "$card" --repo "$R" --body-file "$note.final" >/dev/null && echo "note posted on #$card" || failed "note on #$card"
  fi

  list_others || { failed "list open PRs for #$card"; others="(unknown)"; }
  [ -z "$owed" ] || printf '%s\n' "$owed" | head -5 | sed 's/^[[:space:]]*/proof owed: /'

  closing=0
  if [ "$close_card" = 1 ]; then
    keep=""
    [ "$proof" = 1 ] && keep="a founder or device proof is pending"
    [ -n "$founder_only" ] && keep="${keep:+$keep; }labelled $founder_only: the founder closes P0 and money tickets (#5494)"
    [ -n "$others" ] && keep="${keep:+$keep; }open PRs $others"
    if [ -z "$keep" ]; then closing=1; else echo "CARD KEPT OPEN: $keep"; fi
  fi

  setstatus() { ghk project item-edit "$P" --owner "$PO" --url "https://github.com/$R/issues/$card" --field Status --value "$1" >/dev/null \
    && echo "#$card Status $1" || failed "set #$card Status $1"; }
  if [ "$closing" = 1 ]; then
    setstatus "Done"
    state=$(ghk issue view "$card" --repo "$R" --json state --jq .state) || state=unknown
    if [ "$state" = "CLOSED" ]; then echo "#$card already closed"
    else ghk issue close "$card" --repo "$R" --reason completed >/dev/null && echo "#$card closed" || failed "close #$card"; fi
  else
    # The card stays open. This PR's merge closes it anyway when a closing keyword or a
    # Development link got past the guard; GitHub does that a few seconds after the merge, so
    # wait first. Only such a close is undone: a card that someone else closed (a sibling PR's
    # close-out, the founder after the proof, a board workflow) stays closed, and a rerun leaves
    # its Status and labels alone.
    if [ -n "$merged_at" ]; then
      w=$((settle - (SECONDS - merged_at)))
      [ "$w" -le 0 ] || sleep "$w"
    fi
    open=0
    cstate=$(ghk issue view "$card" --repo "$R" --json state --jq .state) || cstate=unknown
    case "$cstate" in
      OPEN) open=1 ;;
      CLOSED)
        by=$(closed_by) || by=""
        case "$by" in
          "pr $pr"|"commit $MO")
            if ghk issue reopen "$card" --repo "$R" >/dev/null; then
              open=1
              failed "#$card was closed by PR $pr's merge (a closing keyword or a Development link) and is reopened: it must stay open. Cite cards with 'Part of #$card'"
            else
              failed "could not reopen #$card, which PR $pr's merge closed: run 'GH_TOKEN=\"\$(gh auth token --user ${CARD_GH_USER:-KunanonJ})\" gh issue reopen $card --repo $R' now"
            fi ;;
          "") failed "#$card is closed and who closed it cannot be read: if PR $pr's merge closed it, run 'GH_TOKEN=\"\$(gh auth token --user ${CARD_GH_USER:-KunanonJ})\" gh issue reopen $card --repo $R', then rerun" ;;
          *) echo "#$card closed by someone else ($by), not by PR $pr's merge: left closed, its Status and labels untouched" ;;
        esac ;;
      *) failed "read the state of #$card (it must stay open)" ;;
    esac
    if [ "$open" = 1 ]; then
      setstatus "In review"
      if { [ "$proof" = 1 ] || { [ "$close_card" = 1 ] && [ -n "$founder_only" ]; }; } \
        && ! printf '%s\n' "$labels" | grep -qx 'awaiting-founder-proof'; then
        ghk issue edit "$card" --repo "$R" --add-label awaiting-founder-proof >/dev/null \
          && echo "#$card labelled awaiting-founder-proof" || failed "label #$card awaiting-founder-proof"
      fi
      [ "$cstate" != OPEN ] || [ "$close_card" = 1 ] || echo "#$card left open (pass --close-card when this PR finishes it)"
    fi
  fi

  # Keep the claim while another open PR cites the card, and until the note is posted.
  if [ "$ours" = 1 ]; then
    if [ -n "$others" ]; then
      echo "claim kept: open PRs $others cite #$card. It comes off with the last of them;"
      echo "  if none of them is this session's, remove $CLAIM from #$card by hand."
    elif [ "$fail" = 0 ]; then ghk issue edit "$card" --repo "$R" --remove-label "$CLAIM" >/dev/null && echo "removed $CLAIM" || failed "remove $CLAIM"
    else echo "claim kept until the failed steps pass"; fi
  fi
fi

# lane <branch>: main, preview and production are never deleted, remote or local.
lane() { case "$1" in main|preview|production) return 0;; esac; return 1; }
if lane "$BR"; then failed "refusing to delete $BR"
elif out=$(ghk api -X DELETE "repos/$R/git/refs/heads/$BR" 2>&1); then echo "deleted remote $BR"
elif printf '%s\n' "$out" | grep -Eq 'HTTP (404|422)'; then echo "remote $BR already gone"
else failed "delete remote $BR: $(printf '%s' "$out" | tail -1)"; fi

# clean_status <worktree>: porcelain lines other than the untracked .local/ gh state dir.
# --untracked-files=all lists .local/ files one by one, so the prefix match covers both
# forms. With pipefail, a failing git status fails the function even though awk succeeds.
clean_status() {
  git -C "$1" status --porcelain --untracked-files=all 2>/dev/null | awk 'NF && index($0, "?? .local/") != 1'
}
# is_ours <pid>: true when <pid> is this script or one of its ancestors (this session).
is_ours() {
  local p=$$
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    [ "$p" = "$1" ] && return 0
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}
# lock_pid <worktree>: the pid named in its lock reason, "none" when it is not locked.
lock_pid() {
  git -C "$M" worktree list --porcelain | awk -v w="$1" '
    $1 == "worktree" { cur = substr($0, 10) }
    $1 == "locked" && cur == w { l = $0; if (match(l, /\(pid [0-9]+/)) print substr(l, RSTART + 5, RLENGTH - 5); else print "unknown"; found = 1 }
    END { if (!found) print "none" }'
}
# in_use <dir>: some live process has its working directory in <dir>. lsof on macOS; /proc
# where there is no lsof (Linux CI). With neither, it cannot tell, so it says "in use".
in_use() {
  local cwds
  if command -v lsof >/dev/null 2>&1; then cwds=$(lsof -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
  elif [ -d /proc/self ]; then cwds=$(for p in /proc/[0-9]*/cwd; do readlink "$p" 2>/dev/null; done)
  else return 0; fi
  printf '%s\n' "$cwds" \
    | awk -v w="$1" 'index($0, w) == 1 && (length($0) == length(w) || substr($0, length(w) + 1, 1) == "/") { f = 1 } END { exit !f }'
}

git -C "$M" fetch -q origin "pull/$pr/head" 2>/dev/null
if [ $# -gt 0 ]; then
  WTD=$M/.claude/worktrees
  for run in "$@"; do
    for w in "$WTD/$run" "$WTD/$run"-*; do
      # agent-<id> names one worktree exactly; a wf_ prefix names its numbered worktrees.
      case "$run:$w" in agent-*:"$WTD/$run") ;; wf_*:"$WTD/$run"-*) ;; *) continue;; esac
      [ -d "$w" ] || continue
      name=${w##*/}
      case "$name" in member-apis|gogocash-wt*|.t3*) echo "never touched: $w"; continue;; esac
      lp=$(lock_pid "$w")
      if [ "$lp" = "unknown" ]; then echo "LOCKED (owner unknown), kept: $w"; continue; fi
      if [ "$lp" != "none" ] && kill -0 "$lp" 2>/dev/null && ! is_ours "$lp"; then
        echo "LOCKED by live pid $lp of another session, kept: $w"; continue
      fi
      if in_use "$w"; then echo "IN USE by a live process, kept: $w"; continue; fi
      if ! left=$(clean_status "$w"); then echo "UNREADABLE, kept: $w"; continue; fi
      if [ -n "$left" ]; then echo "DIRTY, kept: $w"; printf '%s\n' "$left" | head -5; continue; fi
      if ! git -C "$w" merge-base --is-ancestor HEAD "$H" 2>/dev/null \
        && [ -z "$(git -C "$w" branch -r --contains HEAD 2>/dev/null)" ]; then
        echo "UNPUSHED commits, kept: $w"; continue
      fi
      b=$(git -C "$w" branch --show-current 2>/dev/null)
      [ "$lp" != "none" ] && git -C "$M" worktree unlock "$w" 2>/dev/null
      if git -C "$M" worktree remove -f "$w"; then
        echo "removed $w (${b:-detached})"
        if [ -n "$b" ]; then
          if lane "$b"; then
            echo "branch $b kept (a lane branch)"
          elif [ "$b" = "$BR" ] || [ "$b" = "worktree-$name" ] || printf '%s\n' "$b" | grep -Eq "^r[0-9]+-fix-${card}\$"; then
            git -C "$M" branch -D "$b" >/dev/null 2>&1 && echo "deleted branch $b"
          else
            echo "branch $b kept (not this card's)"
          fi
        fi
      else
        failed "remove worktree $w"
      fi
    done
  done
  git -C "$M" worktree prune
fi
if ! lane "$BR" && git -C "$M" rev-parse --verify -q "refs/heads/$BR" >/dev/null; then
  if git -C "$M" merge-base --is-ancestor "refs/heads/$BR" "$H" 2>/dev/null; then
    git -C "$M" branch -D "$BR" >/dev/null 2>&1 && echo "deleted local $BR"
  else
    echo "local $BR kept: it holds commits past the merged head $H"
  fi
fi

if [ "$fail" = 1 ]; then echo "CLOSEOUT INCOMPLETE $pr $card $MS: fix the FAILED steps and rerun"; exit 6; fi
echo "CLOSEOUT DONE $pr $card $MS"

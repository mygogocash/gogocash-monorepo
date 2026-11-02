#!/usr/bin/env bash
# closeout.sh [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]
#
# Main session only. Merge a Draft PR whose fresh review PASSED at <reviewed-head> (the
# workflow returns it only for a PASS), then record the merge on the card.
#
# Guards, checked before anything is written:
#   - <pr> and <card> are digits; <reviewed-head> is 7 to 40 hex characters;
#   - the PR targets main from this repo, not a fork;
#   - it cites the card (CITES below, the rule card-check.py uses too): its body says
#     "Part of #<card>" or "Closes", "Fixes" or "Resolves #<card>", or its title ends
#     with "(#<card>)";
#   - the card carries $CARD_CLAIM_LABEL and no other claimed:* label;
#   - the PR head is <reviewed-head>, the PR is not CONFLICTING, and `CI / CI gate` is
#     "completed success" on that head.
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
#     posted it and whenever, says "needs a human" other than "nothing", or awaits a founder
#     or device check) or another open PR cites the card. Keeping a card open by mistake is
#     cheap and closing it by mistake is not, so no comment counts as settled: once the
#     check is done, a human closes the card;
#   - a card left open gets Status In review, plus awaiting-founder-proof when a proof is
#     pending;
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
#      CARD_GH_USER (KunanonJ), CARD_MAIN (primary checkout; default from the current repo).
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail

usage() { echo "usage: closeout.sh [--close-card] <pr> <card> <reviewed-head> <note-file> [<run>...]" >&2; exit 2; }
refuse() { echo "REFUSED: $*" >&2; exit 5; }
is_num() { case "$1" in ''|*[!0-9]*) return 1;; esac; }
valid_run() {
  case "$1" in *$'\n'*|*$'\r'*) return 1;; esac
  printf '%s\n' "$1" | grep -Eq '^(wf_[0-9a-f]{8}-[0-9a-f]{3}|agent-[0-9a-f]{6,40})$'
}

close_card=0
[ "${1:-}" = "--close-card" ] && { close_card=1; shift; }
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
# only, so it is safe inside the filter.
CITES='(((.body // "") | test("(?i)\\b(part of|close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s*#'"$card"'(?![0-9])")) or ((.title // "") | test("\\(#'"$card"'\\)\\s*$")))'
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
  echo "!!! PR $pr IS STILL READY and not merged: run 'gh pr ready $pr --undo' NOW (cursor[bot] merges green ready PRs)" >&2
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

[ "$STATE" = "OPEN" ] && pr_open=1
case "$H" in "$reviewed"*) ;; *) echo "head $H is not the reviewed head $reviewed; review again" >&2; exit 3;; esac

if [ "$STATE" = "MERGED" ]; then
  echo "PR $pr already merged at the reviewed head $H; closing out"
else
  [ "$STATE" = "OPEN" ] || { echo "PR $pr is $STATE"; exit 4; }
  [ "$MERGEABLE" != "CONFLICTING" ] || { echo "PR $pr conflicts with main; merge main and review again"; exit 3; }
  G=$(ghk api "repos/$R/commits/$H/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | "\(.status) \(.conclusion)"') \
    || { echo "cannot read the CI gate on $H; GATE NOT GREEN"; exit 3; }
  G=$(printf '%s\n' "$G" | head -1)
  echo "head $H branch $BR gate: ${G:-none}"
  [ "$G" = "completed success" ] || { echo "GATE NOT GREEN"; exit 3; }
  if [ "$DRAFT" = "true" ]; then ghk pr ready "$pr" --repo "$R" >/dev/null || { echo "could not mark ready"; exit 4; }; fi
  ghk pr merge "$pr" --repo "$R" --squash --match-head-commit "$H" 2>&1 | tail -1
fi

ST=$(ghk pr view "$pr" --repo "$R" --json state,mergeCommit --jq '"\(.state) \(.mergeCommit.oid)"')
echo "$ST"
case "$ST" in MERGED\ ?*) merged=1;; *) echo "NOT MERGED"; exit 4;; esac
MS=${ST#MERGED }; MS=${MS:0:9}

fail=0
failed() { echo "FAILED: $*" >&2; fail=1; }
# proof_lines <text>: print the lines that owe a founder or device check. A "Not done /
# needs a human: nothing" line (the gogocash-solve-issue template) does not count.
proof_lines() {
  printf '%s\n' "$1" \
    | awk '{ l = tolower($0) } l !~ /not done[[:space:]]*\/[[:space:]]*needs a human[*_:"[:space:]]*(nothing|none|n\/a)[*_."[:space:]]*$/' \
    | grep -Ei 'needs a human|awaiting[- ](founder|device)|device[- ](check|test|proof)|founder[- ](proof|check|sign-?off|approval)'
}

if [ "$card_writes" = 1 ]; then
  if [ "$noted" = 1 ]; then
    echo "note for PR $pr already on #$card"
  else
    { sed "s/@MERGE@/$MS/g" "$note"; printf '\n%s\n' "$MARK"; } > "$note.final"
    ghk issue comment "$card" --repo "$R" --body-file "$note.final" >/dev/null && echo "note posted on #$card" || failed "note on #$card"
  fi

  # Every open PR, filtered here: GitHub search lags new PRs, so a sibling opened a moment
  # ago would be missed with --search.
  if others=$(ghk pr list --repo "$R" --state open --limit 500 --json number,title,body \
      --jq ".[] | select(.number != $pr) | select($CITES) | .number" | tr '\n' ' '); then
    others=${others% }
  else
    failed "list open PRs for #$card"; others="(unknown)"
  fi
  proof=0
  printf '%s\n' "$labels" | grep -qx 'awaiting-founder-proof' && proof=1
  # Every comment on the card, and this note: no comment counts as settled.
  owed=$(proof_lines "$comments
$(cat "$note")")
  if [ -n "$owed" ]; then
    proof=1
    printf '%s\n' "$owed" | head -5 | sed 's/^[[:space:]]*/proof owed: /'
  fi

  closing=0
  if [ "$close_card" = 1 ]; then
    keep=""
    [ "$proof" = 1 ] && keep="a founder or device proof is pending"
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
    setstatus "In review"
    if [ "$proof" = 1 ] && ! printf '%s\n' "$labels" | grep -qx 'awaiting-founder-proof'; then
      ghk issue edit "$card" --repo "$R" --add-label awaiting-founder-proof >/dev/null \
        && echo "#$card labelled awaiting-founder-proof" || failed "label #$card awaiting-founder-proof"
    fi
    [ "$close_card" = 1 ] || echo "#$card left open (pass --close-card when this PR finishes it)"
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

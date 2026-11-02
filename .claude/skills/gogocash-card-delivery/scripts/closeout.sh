#!/usr/bin/env bash
# closeout.sh <pr> <card> <run-prefix|-> <note-file> [reviewed-head]
#
# Main session only. Merge a Draft PR whose fresh review passed, then close the card:
#   1. refuse unless `CI / CI gate` is "completed success" on the PR's current head
#      (and, when [reviewed-head] is given, that head is the one the review passed);
#   2. mark ready and squash-merge with --match-head-commit <head>
#      (a PR that cursor[bot] already merged skips this step);
#   3. post <note-file> on the card, with @MERGE@ replaced by the short merge sha;
#   4. remove $CARD_CLAIM_LABEL, set the board Status to Done, close the card;
#   5. delete the remote branch, then each clean worktree named <run-prefix>-*
#      under $CARD_MAIN/.claude/worktrees and its local branch ("-" skips this).
#      A worktree whose only change is an untracked .local/ (gh state) is clean.
#
# Exit: 0 done, 2 usage, 3 gate not green or head moved, 4 not merged, 5 PR does not name the card.
# Env: CARD_CLAIM_LABEL (required), CARD_REPO, CARD_PROJECT (17), CARD_PROJECT_OWNER,
#      CARD_GH_USER (KunanonJ), CARD_MAIN (primary checkout; default from the current repo).
set -uo pipefail

usage() { echo "usage: closeout.sh <pr> <card> <run-prefix|-> <note-file> [reviewed-head]" >&2; exit 2; }
[ $# -ge 4 ] && [ $# -le 5 ] || usage
pr=$1; card=$2; run=$3; note=$4; reviewed=${5:-}
case "$pr$card" in *[!0-9]*) usage;; esac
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
tok=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) && [ -n "$tok" ] && export GH_TOKEN="$tok"
unset tok

view=$(gh pr view "$pr" --repo "$R" --json headRefOid,headRefName,isDraft,state \
  --jq '[.headRefOid, .headRefName, (.isDraft|tostring), .state] | @tsv') || { echo "cannot read PR $pr" >&2; exit 2; }
IFS=$'\t' read -r H BR DRAFT STATE <<EOF
$view
EOF
# Guard against swapped arguments: the PR must name the card as a whole number.
gh pr view "$pr" --repo "$R" --json title,body --jq '.title + " " + .body' | grep -Eq "#${card}([^0-9]|\$)" \
  || { echo "PR $pr does not mention #$card; refusing" >&2; exit 5; }

if [ -n "$reviewed" ]; then
  case "$H" in "$reviewed"*) ;; *) echo "head $H is not the reviewed head $reviewed; review again" >&2; exit 3;; esac
fi

if [ "$STATE" = "MERGED" ]; then
  echo "PR $pr already merged (head $H); closing out"
else
  [ "$STATE" = "OPEN" ] || { echo "PR $pr is $STATE"; exit 4; }
  G=$(gh api "repos/$R/commits/$H/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | "\(.status) \(.conclusion)"' | head -1)
  echo "head $H branch $BR gate: ${G:-none}"
  [ "$G" = "completed success" ] || { echo "GATE NOT GREEN"; exit 3; }
  if [ "$DRAFT" = "true" ]; then gh pr ready "$pr" --repo "$R" >/dev/null || { echo "could not mark ready"; exit 4; }; fi
  gh pr merge "$pr" --repo "$R" --squash --match-head-commit "$H" 2>&1 | tail -1
fi

ST=$(gh pr view "$pr" --repo "$R" --json state,mergeCommit --jq '"\(.state) \(.mergeCommit.oid)"')
echo "$ST"
case "$ST" in MERGED\ ?*) ;; *) echo "NOT MERGED"; exit 4;; esac
MS=${ST#MERGED }; MS=${MS:0:9}

sed "s/@MERGE@/$MS/g" "$note" > "$note.final"
gh issue comment "$card" --repo "$R" --body-file "$note.final" | tail -1
gh issue edit "$card" --repo "$R" --remove-label "$CLAIM" >/dev/null 2>&1 || echo "claim $CLAIM was not on #$card"
gh project item-edit "$P" --owner "$PO" --url "https://github.com/$R/issues/$card" --field Status --value "Done" 2>&1 | tail -1
gh issue close "$card" --repo "$R" --reason completed 2>&1 | tail -1

# The API delete avoids running the pre-push hook for a branch delete.
gh api -X DELETE "repos/$R/git/refs/heads/$BR" >/dev/null 2>&1 && echo "deleted remote $BR" || echo "remote $BR already gone"

# clean_status <worktree>: porcelain lines other than the untracked .local/ gh state dir.
# --untracked-files=all lists .local/ files one by one, so the prefix match covers both
# forms. With pipefail, a failing git status fails the function even though awk succeeds.
clean_status() {
  git -C "$1" status --porcelain --untracked-files=all 2>/dev/null | awk 'NF && index($0, "?? .local/") != 1'
}
if [ "$run" != "-" ]; then
  for w in "$M"/.claude/worktrees/"$run"-*/; do
    [ -d "$w" ] || continue
    w=${w%/}
    b=$(git -C "$w" branch --show-current 2>/dev/null)
    if ! left=$(clean_status "$w"); then echo "UNREADABLE, kept: $w"; continue; fi
    if [ -z "$left" ]; then
      git -C "$M" worktree remove -f -f "$w" && echo "removed $w (${b:-detached})"
      [ -n "$b" ] && git -C "$M" branch -D "$b" 2>&1 | tail -1
    else
      echo "DIRTY, kept: $w"; printf '%s\n' "$left" | head -5
    fi
  done
fi
git -C "$M" branch -D "$BR" 2>/dev/null | tail -1
git -C "$M" worktree prune
echo "CLOSEOUT DONE $pr $card $MS"

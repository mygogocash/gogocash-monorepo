#!/usr/bin/env bash
# ship.sh <card> <worktree> <branch> [<path>...]
#
# Stage the named paths and commit with the message in $CARD_SCRATCH/<key>.commit
# (key = $CARD_KEY or the card number), run knip, push HEAD to <branch> on origin, and
# confirm the remote head equals HEAD. With no paths it skips the commit and only pushes
# (use this to retry, or to push a fix agent's commit after it returned pushed: false).
#
# <branch> is the PR's branch. The worktree must be on <branch>, or on this card's fix
# branch r<k>-fix-<card> (a fix agent's worktree): then HEAD goes to <branch> and the fix
# branch gets no upstream. A fix-branch name as <branch> is refused: it would create a
# stray remote branch while the PR head stays where it was.
# Refuses main, preview and production, and refuses to push from a tree with changes
# left over (an untracked .local/ gh state folder is ignored): the pre-push gate tests
# the working tree, so it must be the tree of the commit.
# It never waits for the machine load. It pushes at most $CARD_PUSH_TRIES times in total
# (default 3), $CARD_PUSH_WAIT seconds apart (default 120), as gogocash-ship-pr says.
# A gate that fails the same step every time is a real failure: run that step alone.
# git push authenticates through gh's git credential helper (gh auth switch --user
# KunanonJ, then gh auth setup-git); no token is put in the environment of the hooks.
#
# Exit: 0 landed, 1 setup, refusal or commit failed, 2 knip findings, 3 push not confirmed.
# Env: CARD_SCRATCH (required to commit), CARD_KEY, CARD_PUSH_TRIES, CARD_PUSH_WAIT.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail

[ $# -ge 3 ] || { echo "usage: ship.sh <card> <worktree> <branch> [<path>...]" >&2; exit 1; }
n=$1; w=$2; b=$3; shift 3
case "$n" in ''|*[!0-9]*) echo "usage: ship.sh <card> <worktree> <branch> [<path>...]: <card> is the issue number" >&2; exit 1;; esac
case "$b" in main|preview|production|'') echo "#$n refusing to push to '$b'"; exit 1;; esac
if printf '%s\n' "$b" | grep -Eq '^r[0-9]+-fix-'; then
  echo "#$n refusing to push to the fix branch '$b': pass the PR's branch (gh pr view <pr> --json headRefName)"; exit 1
fi
cd "$w" || exit 1
cur=$(git branch --show-current)
if [ "$cur" = "$b" ]; then up=(-u)                                   # the PR branch: track origin/<branch>
elif printf '%s\n' "$cur" | grep -Eq "^r[0-9]+-fix-$n\$"; then up=()  # a fix worktree: no upstream
else echo "#$n WRONG BRANCH $cur (want $b, or r<k>-fix-$n)"; exit 1; fi

if [ $# -gt 0 ]; then
  msg="${CARD_SCRATCH:-}/${CARD_KEY:-$n}.commit"
  [ -n "${CARD_SCRATCH:-}" ] && [ -f "$msg" ] || { echo "#$n set CARD_SCRATCH and write $msg first"; exit 1; }
  git add -- "$@" && git commit -q -F "$msg" || { echo "#$n COMMIT FAILED"; exit 1; }
  echo "#$n committed $(git rev-parse --short HEAD)"
fi

left=$(git status --porcelain --untracked-files=all | awk 'NF && index($0, "?? .local/") != 1') \
  || { echo "#$n cannot read git status"; exit 1; }
if [ -n "$left" ]; then
  echo "#$n REFUSED: changes left in the tree; commit or remove them so the gate tests the commit:"
  printf '%s\n' "$left" | head -10; exit 1
fi

# The pre-push gate refuses unused exports; knip here fails faster than a full gate run.
run_knip() {
  if command -v timeout >/dev/null 2>&1; then timeout 900 npm exec -- knip --no-progress
  else npm exec -- knip --no-progress; fi
}
if ! k=$(run_knip 2>&1); then
  echo "#$n KNIP FINDINGS:"; printf '%s\n' "$k" | head -40; exit 2
fi

tries=${CARD_PUSH_TRIES:-3}; wait_s=${CARD_PUSH_WAIT:-120}; try=1
while :; do
  # An explicit target: with push.default=upstream, a bare "$b" would follow a branch's
  # upstream, which may be main.
  out=$(git push ${up[@]+"${up[@]}"} origin "HEAD:refs/heads/$b" 2>&1)
  printf '%s\n' "$out" | grep -E 'FAILED|all gates|rejected|error|-> ' | tail -5
  if git fetch -q origin "$b" 2>/dev/null && [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$b")" ]; then
    echo "#$n PUSH LANDED $(git rev-parse --short HEAD)"; exit 0
  fi
  # A remote rejection (non-fast-forward, permissions) will not pass on a retry. Only git's
  # own "! [rejected]" or "! [remote rejected]" lines count, not a gate log line.
  printf '%s\n' "$out" | grep -Eq '^[[:space:]]*! \[(remote )?rejected\]' && break
  [ "$try" -ge "$tries" ] && break
  echo "#$n push $try of $tries failed; next try in ${wait_s}s (not waiting for load)"
  try=$((try + 1))
  sleep "$wait_s"
done
echo "#$n PUSH NOT CONFIRMED at $(git rev-parse --short HEAD) after $try tries"; exit 3

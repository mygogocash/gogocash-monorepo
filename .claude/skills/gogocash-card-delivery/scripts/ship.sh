#!/usr/bin/env bash
# ship.sh <card> <worktree> <branch> [<path>...]
#
# Stage the named paths and commit with the message in $CARD_SCRATCH/<key>.commit
# (key = $CARD_KEY or the card number), run knip, push, and confirm the remote head
# equals HEAD. With no paths it skips the commit and only pushes (use this to retry).
#
# It never waits for the machine load. A failed pre-push gate is retried at most
# $CARD_PUSH_RETRIES times (default 3), $CARD_PUSH_WAIT seconds apart (default 120).
# A gate that fails the same step every time is a real failure: run that step alone.
#
# Exit: 0 landed, 1 setup or commit failed, 2 knip findings, 3 push not confirmed.
# Env: CARD_SCRATCH (required to commit), CARD_KEY, CARD_GH_USER (KunanonJ),
#      CARD_PUSH_RETRIES, CARD_PUSH_WAIT.
set -uo pipefail

[ $# -ge 3 ] || { echo "usage: ship.sh <card> <worktree> <branch> [<path>...]" >&2; exit 1; }
n=$1; w=$2; b=$3; shift 3
cd "$w" || exit 1
[ "$(git branch --show-current)" = "$b" ] || { echo "#$n WRONG BRANCH $(git branch --show-current)"; exit 1; }

if [ $# -gt 0 ]; then
  msg="${CARD_SCRATCH:-}/${CARD_KEY:-$n}.commit"
  [ -n "${CARD_SCRATCH:-}" ] && [ -f "$msg" ] || { echo "#$n set CARD_SCRATCH and write $msg first"; exit 1; }
  git add -- "$@" && git commit -q -F "$msg" || { echo "#$n COMMIT FAILED"; exit 1; }
  echo "#$n committed $(git rev-parse --short HEAD); untracked/unstaged left: $(git status --short | wc -l | tr -d ' ')"
fi

# The pre-push gate refuses unused exports; knip here fails faster than a full gate run.
run_knip() {
  if command -v timeout >/dev/null 2>&1; then timeout 900 npm exec -- knip --no-progress
  else npm exec -- knip --no-progress; fi
}
if ! k=$(run_knip 2>&1); then
  echo "#$n KNIP FINDINGS:"; printf '%s\n' "$k" | head -40; exit 2
fi

tok=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) && [ -n "$tok" ] && export GH_TOKEN="$tok"
unset tok
retries=${CARD_PUSH_RETRIES:-3}; wait_s=${CARD_PUSH_WAIT:-120}; try=0
while :; do
  out=$(git push -u origin "$b" 2>&1)
  printf '%s\n' "$out" | grep -E 'FAILED|all gates|rejected|error|-> ' | tail -5
  if git fetch -q origin "$b" 2>/dev/null && [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$b")" ]; then
    echo "#$n PUSH LANDED $(git rev-parse --short HEAD)"; exit 0
  fi
  # A remote rejection (non-fast-forward, permissions) will not pass on a retry.
  printf '%s\n' "$out" | grep -q 'rejected' && break
  [ "$try" -ge "$retries" ] && break
  try=$((try + 1))
  echo "#$n push failed; retry $try of $retries in ${wait_s}s (not waiting for load)"
  sleep "$wait_s"
done
echo "#$n PUSH NOT CONFIRMED at $(git rev-parse --short HEAD)"; exit 3

#!/usr/bin/env bash
# push-coord.sh [--once]
#
# Push coordinator for agents stuck in a load-wait loop: a shell that polls
# `sysctl -n vm.loadavg` and whose working directory is a card worktree. Every
# 60 seconds it handles at most one such agent:
#   - its HEAD already equals its upstream, so the push landed: stop the wait loop (RELEASED);
#   - otherwise, when the 1-minute load is below the limit, push HEAD to the upstream
#     branch (the pre-push gate runs) and stop the wait loop once the push landed.
# A worktree with uncommitted tracked changes is skipped: the gate tests the working tree.
# --once runs a single pass, for a dry look at what it would do.
#
# Env: CARD_MAIN (primary checkout; default from the current repo),
#      CARD_WORKTREES (default $CARD_MAIN/.claude/worktrees/),
#      CARD_PUSH_LOAD_LIMIT (default cores * 10 / 3, which is 60 on 18 cores),
#      CARD_WAIT_PATTERN (pgrep -f pattern, default vm.loadavg), CARD_GH_USER (KunanonJ).
set -uo pipefail

once=0; [ "${1:-}" = "--once" ] && once=1
M=${CARD_MAIN:-}
if [ -z "$M" ]; then
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "run inside the repo or set CARD_MAIN" >&2; exit 2; }
  M=$(dirname "$common")
fi
WT=${CARD_WORKTREES:-$M/.claude/worktrees/}
case "$WT" in */) ;; *) WT="$WT/";; esac
cores=$(sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN)
LIMIT=${CARD_PUSH_LOAD_LIMIT:-$((cores * 10 / 3))}
PAT=${CARD_WAIT_PATTERN:-vm.loadavg}
tok=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) && [ -n "$tok" ] && export GH_TOKEN="$tok"
unset tok

load1() {
  if sysctl -n vm.loadavg >/dev/null 2>&1; then sysctl -n vm.loadavg | awk '{print int($2)}'
  else awk '{print int($1)}' /proc/loadavg; fi
}
landed() { [ "$(git -C "$1" rev-parse HEAD)" = "$(git -C "$1" rev-parse "$2")" ]; }
release() { pkill -P "$1" 2>/dev/null; kill "$1" 2>/dev/null; }

echo "push-coord: worktrees $WT, load limit $LIMIT, pattern '$PAT'"
while :; do
  for p in $(pgrep -f "$PAT"); do
    [ "$p" = "$$" ] && continue
    [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$$" ] && continue
    c=$(lsof -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)
    case "$c" in "$WT"*) ;; *) continue;; esac
    up=$(git -C "$c" rev-parse --abbrev-ref '@{u}' 2>/dev/null) || { echo "SKIP no upstream $c"; continue; }
    rb=${up#origin/}
    git -C "$c" fetch -q origin "$rb" 2>/dev/null
    [ -n "$(git -C "$c" status --porcelain --untracked-files=no)" ] && continue
    if landed "$c" "$up"; then
      release "$p"; echo "RELEASED (already pushed) $rb $(git -C "$c" rev-parse --short HEAD)"; continue
    fi
    l=$(load1)
    [ "$l" -ge "$LIMIT" ] && continue
    echo "PUSHING $rb $(git -C "$c" rev-parse --short HEAD) load=$l"
    out=$(cd "$c" && git push origin "HEAD:$rb" 2>&1 | grep -E 'FAILED|rejected|error' | head -2)
    git -C "$c" fetch -q origin "$rb"
    if landed "$c" "$up"; then
      release "$p"; echo "LANDED $rb $(git -C "$c" rev-parse --short HEAD), wait released"
    else
      echo "PUSH FAILED $rb: $out"
    fi
    break
  done
  [ "$once" = 1 ] && break
  sleep 60
done

#!/usr/bin/env bash
# push-coord.sh [--once] <run>...
#
# Push coordinator for THIS session's agents stuck in a load-wait loop: a shell that polls
# `sysctl -n vm.loadavg`. Each <run> is a workflow worktree prefix (wf_xxxxxxxx-xxx) or one
# exact agent-<id> worktree from this session's run map. A waiting shell whose worktree is
# not one of those is never pushed from and never stopped, so other sessions are untouched.
# Every 60 seconds it handles at most one waiting agent:
#   - skip it unless its branch is not main, preview or production, its upstream is
#     origin/<the same branch name>, HEAD contains that upstream, and the tree is clean
#     (untracked files included; an untracked .local/ gh state folder is ignored);
#   - so it covers only a branch already pushed once to its own name (a build's second
#     and later pushes). It skips a build branch before its first push (no upstream) and
#     every fix branch r<k>-fix-<card> (its PR branch has another name): push those with
#     ship.sh <card> <worktree> <PR branch>, then stop that workflow;
#   - HEAD already equals the upstream: the push landed, so stop the wait loop (RELEASED);
#   - otherwise, when the 1-minute load is below the limit, push the branch to its own name
#     (the pre-push gate runs) and stop the wait loop once the push landed.
# Use it only for agents whose wait is the wait before their push: the checks above show the
# work is committed, but not what the agent meant to do next.
# --once runs a single pass.
#
# Env: CARD_MAIN (primary checkout; default from the current repo),
#      CARD_WORKTREES (default $CARD_MAIN/.claude/worktrees),
#      CARD_PUSH_LOAD_LIMIT (default cores * 10 / 3, which is 60 on 18 cores),
#      CARD_WAIT_PATTERN (pgrep -f pattern, default vm.loadavg).
# git push authenticates through gh's git credential helper; no token is exported here.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail

usage() { echo "usage: push-coord.sh [--once] <wf_xxxxxxxx-xxx|agent-<id>>..." >&2; exit 2; }
valid_run() {
  case "$1" in *$'\n'*|*$'\r'*) return 1;; esac
  printf '%s\n' "$1" | grep -Eq '^(wf_[0-9a-f]{8}-[0-9a-f]{3}|agent-[0-9a-f]{6,40})$'
}
once=0; [ "${1:-}" = "--once" ] && { once=1; shift; }
[ $# -ge 1 ] || usage
for run in "$@"; do valid_run "$run" || { echo "bad run '$run'" >&2; usage; }; done
RUNS=("$@")

M=${CARD_MAIN:-}
if [ -z "$M" ]; then
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "run inside the repo or set CARD_MAIN" >&2; exit 2; }
  M=$(dirname "$common")
fi
WT=$(cd "${CARD_WORKTREES:-$M/.claude/worktrees}" 2>/dev/null && pwd -P) || { echo "no worktrees folder" >&2; exit 2; }
cores=$(sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN)
LIMIT=${CARD_PUSH_LOAD_LIMIT:-$((cores * 10 / 3))}
PAT=${CARD_WAIT_PATTERN:-vm.loadavg}

load1() {
  if sysctl -n vm.loadavg >/dev/null 2>&1; then sysctl -n vm.loadavg | awk '{print int($2)}'
  else awk '{print int($1)}' /proc/loadavg; fi
}
# mine <worktree-root>: the worktree sits in $WT and its name is one of this session's runs.
mine() {
  local name=${1##*/} run
  [ "${1%/*}" = "$WT" ] || return 1
  for run in "${RUNS[@]}"; do
    case "$run:$name" in agent-*:"$run") return 0;; wf_*:"$run"-*) return 0;; esac
  done
  return 1
}
landed() { [ "$(git -C "$1" rev-parse HEAD)" = "$(git -C "$1" rev-parse "$2")" ]; }
release() { pkill -P "$1" 2>/dev/null; kill "$1" 2>/dev/null; }

echo "push-coord (bash ${BASH_VERSION:-none}): runs ${RUNS[*]} in $WT, load limit $LIMIT, pattern '$PAT'"
while :; do
  for p in $(pgrep -f "$PAT"); do
    [ "$p" = "$$" ] && continue
    [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$$" ] && continue
    c=$(lsof -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)
    [ -n "$c" ] || continue
    top=$(git -C "$c" rev-parse --show-toplevel 2>/dev/null) || continue
    mine "$top" || continue
    b=$(git -C "$top" branch --show-current)
    case "$b" in main|preview|production|'') echo "SKIP branch '$b': $top"; continue;; esac
    # A fix branch's PR branch has another name: a same-name branch on origin is a stray push.
    if printf '%s\n' "$b" | grep -Eq '^r[0-9]+-fix-'; then
      echo "SKIP fix branch $b: push it to the PR branch with ship.sh <card> <worktree> <PR branch>: $top"; continue
    fi
    up=$(git -C "$top" rev-parse --abbrev-ref '@{u}' 2>/dev/null) || { echo "SKIP no upstream: $top"; continue; }
    [ "$up" = "origin/$b" ] || { echo "SKIP upstream $up is not origin/$b: $top"; continue; }
    git -C "$top" fetch -q origin "$b" 2>/dev/null
    left=$(git -C "$top" status --porcelain --untracked-files=all | awk 'NF && index($0, "?? .local/") != 1') || continue
    [ -z "$left" ] || { echo "SKIP uncommitted changes: $top"; continue; }
    if landed "$top" "$up"; then
      release "$p"; echo "RELEASED (already pushed) $b $(git -C "$top" rev-parse --short HEAD)"; continue
    fi
    git -C "$top" merge-base --is-ancestor "$up" HEAD || { echo "SKIP $b has diverged from $up: $top"; continue; }
    l=$(load1)
    [ "$l" -ge "$LIMIT" ] && continue
    echo "PUSHING $b $(git -C "$top" rev-parse --short HEAD) load=$l"
    out=$(cd "$top" && git push origin "HEAD:refs/heads/$b" 2>&1 | grep -E 'FAILED|rejected|error' | head -2)
    git -C "$top" fetch -q origin "$b"
    if landed "$top" "$up"; then
      release "$p"; echo "LANDED $b $(git -C "$top" rev-parse --short HEAD), wait released"
    else
      echo "PUSH FAILED $b: $out"
    fi
    break
  done
  [ "$once" = 1 ] && break
  sleep 60
done

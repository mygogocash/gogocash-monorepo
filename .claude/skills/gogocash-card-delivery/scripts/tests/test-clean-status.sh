#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# Tests closeout.sh's clean_status function, extracted verbatim, on a throwaway repo:
# only an untracked .local/ (the gh state folder) counts as clean.
# usage: test-clean-status.sh [closeout.sh]
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
src=${1:-$HERE/../closeout.sh}
T=$(mktemp -d "${TMPDIR:-/tmp}/clean-status-test-XXXXXX")
eval "$(awk '/^clean_status\(\) \{/,/^\}/' "$src")"
type clean_status >/dev/null 2>&1 || { echo "FAIL  clean_status not found in $src"; exit 1; }
g() { git -c user.email=t@t -c user.name=t "$@"; }
cd "$T" && git init -q main && cd main && echo a > f && git add f && g commit -q -m f
git worktree add -q ../wf_test-1 -b wt1
W=$T/wf_test-1
pass=0; failn=0
want() { # want <clean|dirty|unreadable> <name> [dir]
  local got
  if left=$(clean_status "${3:-$W}"); then [ -z "$left" ] && got=clean || got=dirty; else got=unreadable; fi
  if [ "$got" = "$1" ]; then echo "PASS  $2: $got"; pass=$((pass + 1)); else echo "FAIL  $2: $got, want $1"; failn=$((failn + 1)); fi
}
want clean "fresh worktree"
mkdir -p "$W/.local/state/gh" && echo x > "$W/.local/state/gh/state.yml"
want clean "only an untracked .local/ (nested file)"
echo y > "$W/other.txt"; want dirty ".local/ plus an untracked file"; rm "$W/other.txt"
echo b >> "$W/f"; want dirty ".local/ plus a tracked edit"; git -C "$W" checkout -q -- f
mkdir -p "$W/x.local" && echo z > "$W/x.local/a"; want dirty "untracked x.local/"; rm -rf "$W/x.local"
mkdir -p "$W/apps/.local" && echo z > "$W/apps/.local/a"; want dirty "untracked apps/.local/"; rm -rf "$W/apps"
# Round 5 L1: only the .local/ folder is excused, not other dotfiles. A worktree holding an
# untracked .env.local must never be removed with worktree remove -f.
echo s > "$W/.env.local"; want dirty "untracked .env.local"; rm "$W/.env.local"
echo s > "$W/.localrc"; want dirty "untracked .localrc"; rm "$W/.localrc"
mkdir -p "$W/.local-x" && echo z > "$W/.local-x/a"; want dirty "untracked .local-x/"; rm -rf "$W/.local-x"
want clean "back to only .local/"
want unreadable "missing folder" "$T/nope"
echo "clean-status tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]

#!/usr/bin/env bash
# Throwaway-repo tests for push-coord.sh: own runs only, never main, clean trees only.
# usage: test-push-coord.sh [push-coord.sh]
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
PC=${1:-$HERE/../push-coord.sh}
RUNSH=${CARD_TEST_SHELL:-bash}   # zsh: push-coord.sh must hand itself to bash
T=$(mktemp -d "${TMPDIR:-/tmp}/push-coord-test-XXXXXX"); T=$(cd "$T" && pwd -P)
export CARD_MAIN="$T/main" CARD_WAIT_PATTERN="test5307-wait" CARD_PUSH_LOAD_LIMIT=100000
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }
g() { git -c user.email=t@t -c user.name=t "$@"; }
git init -q --bare "$T/origin.git"
git init -q -b main "$T/main" && cd "$T/main" && git config core.hooksPath "$T/nohooks"
g commit -q --allow-empty -m init && git remote add origin "$T/origin.git" && git push -q origin main
W=$T/main/.claude/worktrees; mkdir -p "$W"
# mk <worktree> <branch> <upstream-branch|-> <ahead 0|1>: branch tracking origin/<upstream>.
mk() {
  local w=$W/$1 b=$2 up=$3 ahead=$4
  git push -q origin "main:refs/heads/$up" 2>/dev/null; git fetch -q origin
  git worktree add -q -b "$b" "$w" "origin/main" && git -C "$w" branch -q -u "origin/$up"
  [ "$ahead" = 1 ] && (cd "$w" && g commit -q --allow-empty -m "work $1")
  return 0
}
mk wf_aaaaaaaa-111-1 feat/a-1 feat/a-1 1       # pushable
mk wf_aaaaaaaa-111-2 feat/b-2 main 1           # tracks origin/main: must never push to main
mk wf_aaaaaaaa-111-4 feat/c-4 feat/c-4 1 && echo new > "$W/wf_aaaaaaaa-111-4/new.txt"   # untracked file
mk wf_aaaaaaaa-111-5 feat/d-5 feat/d-5 0       # already pushed
mk wf_bbbbbbbb-222-1 feat/e-1 feat/e-1 1       # another session's run
mk wf_aaaaaaaa-111-6 r2-fix-7 r2-fix-7 0       # a fix branch whose stray same-name branch equals HEAD
mk wf_aaaaaaaa-111-7 feat/f-7 feat/f-7 1       # diverged: origin gets a commit HEAD lacks (below)
c=$(git -C "$T/main" commit-tree -p origin/main -m theirs "origin/main^{tree}") && git -C "$T/main" push -q origin "$c:refs/heads/feat/f-7"
F7=$(git -C "$T/origin.git" rev-parse feat/f-7)
# One of our run names, but outside the worktrees folder.
git push -q origin "main:refs/heads/feat/g-8" && git fetch -q origin
git worktree add -q -b feat/g-8 "$T/elsewhere/wf_aaaaaaaa-111-8" origin/main && git -C "$T/elsewhere/wf_aaaaaaaa-111-8" branch -q -u origin/feat/g-8
(cd "$T/elsewhere/wf_aaaaaaaa-111-8" && g commit -q --allow-empty -m "work elsewhere")
# A worktree on main itself (the primary checkout moves off main to free it).
git worktree add -q --detach "$W/wf_aaaaaaaa-111-3" origin/main
git -C "$T/main" switch -q -c primary-parking
git -C "$W/wf_aaaaaaaa-111-3" checkout -q main && git -C "$W/wf_aaaaaaaa-111-3" branch -q -u origin/main main
(cd "$W/wf_aaaaaaaa-111-3" && g commit -q --allow-empty -m "on main")
MAIN0=$(git -C "$T/origin.git" rev-parse main)
mkdir -p "$W/wf_aaaaaaaa-111-1/sub"
declare -a PIDS
wait_in() { (cd "$1" && exec bash -c ': test5307-wait; while :; do sleep 1; done') & PIDS+=("$!"); }
wait_in "$W/wf_aaaaaaaa-111-1/sub"; P1=${PIDS[0]}   # cwd in a subfolder of the worktree
wait_in "$W/wf_aaaaaaaa-111-2"; P2=${PIDS[1]}
wait_in "$W/wf_aaaaaaaa-111-3"; P3=${PIDS[2]}
wait_in "$W/wf_aaaaaaaa-111-4"; P4=${PIDS[3]}
wait_in "$W/wf_aaaaaaaa-111-5"; P5=${PIDS[4]}
wait_in "$W/wf_bbbbbbbb-222-1"; P6=${PIDS[5]}
wait_in "$W/wf_aaaaaaaa-111-6"; P7=${PIDS[6]}
wait_in "$W/wf_aaaaaaaa-111-7"; P8=${PIDS[7]}
wait_in "$T/elsewhere/wf_aaaaaaaa-111-8"; P9=${PIDS[8]}
sleep 1; cd "$T"
alive() { kill -0 "$1" 2>/dev/null; }

"$RUNSH" "$PC" > "$T/out" 2>&1; [ $? = 2 ] && ok "no run -> usage" || bad "no run should be usage"
"$RUNSH" "$PC" --once member > "$T/out" 2>&1; [ $? = 2 ] && ok "bad run -> usage" || bad "bad run should be usage"
# A load at or over the limit pushes nothing (a limit of 0 is always reached).
CARD_PUSH_LOAD_LIMIT=0 "$RUNSH" "$PC" --once wf_aaaaaaaa-111 > "$T/out0" 2>&1
[ "$(git -C "$T/origin.git" rev-parse feat/a-1)" = "$MAIN0" ] && ok "load at the limit: nothing pushed" || bad "pushed over the load limit"
alive "$P1" && ok "  ...its wait loop alive" || bad "  ...loop 1 released over the load limit"
: > "$T/out"
for i in 1 2 3; do "$RUNSH" "$PC" --once wf_aaaaaaaa-111 >> "$T/out" 2>&1; done
sed 's/^/      /' "$T/out" | grep -E 'PUSHING|LANDED|RELEASED|SKIP|FAILED' | sort | uniq -c
[ "$(grep -c '^push-coord (bash [0-9]' "$T/out")" = 3 ] && ok "every pass ran under bash (started by $RUNSH)" || bad "a pass did not run under bash"
[ "$(git -C "$T/origin.git" rev-parse feat/a-1)" = "$(git -C "$W/wf_aaaaaaaa-111-1" rev-parse HEAD)" ] && ok "own clean branch pushed" || bad "own branch not pushed"
alive "$P1" && bad "its wait loop still runs" || ok "its wait loop released"
[ "$(git -C "$T/origin.git" rev-parse main)" = "$MAIN0" ] && ok "origin main untouched" || bad "origin main moved"
alive "$P2" && ok "branch tracking origin/main: skipped, loop alive" || bad "loop 2 killed"
git -C "$T/origin.git" rev-parse -q --verify refs/heads/feat/b-2 >/dev/null && bad "  ...feat/b-2 was pushed" || ok "  ...feat/b-2 not pushed anywhere"
[ "$(git -C "$T/origin.git" for-each-ref --format='%(refname)' refs/heads | sort | tr '\n' ' ')" = "refs/heads/feat/a-1 refs/heads/feat/c-4 refs/heads/feat/d-5 refs/heads/feat/e-1 refs/heads/feat/f-7 refs/heads/feat/g-8 refs/heads/main refs/heads/r2-fix-7 " ] \
  && ok "  ...origin holds only the expected branches" || bad "  ...unexpected branches on origin: $(git -C "$T/origin.git" for-each-ref --format='%(refname)' refs/heads | tr '\n' ' ')"
alive "$P3" && ok "branch main: skipped, loop alive" || bad "loop 3 killed"
[ "$(git -C "$T/origin.git" rev-parse feat/c-4)" = "$MAIN0" ] && ok "tree with an untracked file not pushed" || bad "dirty tree pushed"
alive "$P4" && ok "  ...its loop alive" || bad "loop 4 killed"
alive "$P5" && bad "already-pushed loop not released" || ok "already-pushed loop released"
[ "$(git -C "$T/origin.git" rev-parse feat/e-1)" = "$MAIN0" ] && ok "another run's branch not pushed" || bad "another run pushed"
alive "$P6" && ok "  ...its loop alive" || bad "another run's loop killed"
# Round 3 M1/L1: a fix branch's PR branch has another name, so a same-name branch on origin is
# a stray push, not the PR: never released, never pushed.
alive "$P7" && ok "fix branch with a stray same-name upstream: loop alive" || bad "fix branch loop released"
grep -q 'SKIP fix branch r2-fix-7' "$T/out" && ok "  ...it says to push it with ship.sh" || bad "  ...no fix-branch SKIP line"
# L2: the guards that had no test.
[ "$(git -C "$T/origin.git" rev-parse feat/f-7)" = "$F7" ] && ok "diverged branch not pushed" || bad "diverged branch pushed"
grep -q 'SKIP feat/f-7 has diverged' "$T/out" && ! grep -q 'PUSHING feat/f-7' "$T/out" && ok "  ...skipped as diverged, no push tried" || bad "  ...diverged branch not skipped"
alive "$P8" && ok "  ...its loop alive" || bad "  ...diverged loop released"
[ "$(git -C "$T/origin.git" rev-parse feat/g-8)" = "$MAIN0" ] && ok "our run name outside the worktrees folder: not pushed" || bad "worktree outside the folder pushed"
alive "$P9" && ok "  ...its loop alive" || bad "  ...outside loop released"
for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null
echo "push-coord tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]

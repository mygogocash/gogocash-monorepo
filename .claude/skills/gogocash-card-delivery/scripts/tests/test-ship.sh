#!/usr/bin/env bash
# Throwaway-repo tests for ship.sh: refusals, clean-tree rule, bounded tries, no token in hooks.
# usage: test-ship.sh [ship.sh]
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
SHIP=${1:-$HERE/../ship.sh}
RUNSH=${CARD_TEST_SHELL:-bash}   # zsh: ship.sh must hand itself to bash
T=$(mktemp -d "${TMPDIR:-/tmp}/ship-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/hooks" "$T/scratch"
# Stubs: gh would hand out a token (ship.sh must not ask for one); npm stands in for knip.
printf '#!/bin/sh\necho stubtoken\n' > "$T/bin/gh"
printf '#!/bin/sh\n[ -f "%s/knip-fails" ] && { echo "Unused exports (1)"; exit 1; }\nexit 0\n' "$T" > "$T/bin/npm"
cat > "$T/hooks/pre-push" <<EOF
#!/bin/sh
echo "hook GH_TOKEN=\${GH_TOKEN:-unset}" >> "$T/hook.log"
[ -f "$T/gate-fails" ] && { echo "[pre-push] FAILED: admin · tests" >&2; exit 1; }
[ -f "$T/gate-fails-rejected" ] && { echo "[pre-push] FAILED: admin · tests (2 snapshots rejected)" >&2; exit 1; }
echo "[pre-push] all gates passed" >&2
EOF
chmod +x "$T/bin/gh" "$T/bin/npm" "$T/hooks/pre-push"
export PATH="$T/bin:$PATH" CARD_PUSH_WAIT=0
unset GH_TOKEN
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }
check() { # check <name> <want-exit> <got-exit> <grep-pattern>
  if [ "$3" = "$2" ] && grep -qF -- "$4" "$T/out"; then echo "PASS  $1"; pass=$((pass + 1))
  else echo "FAIL  $1 (exit $3, want $2)"; sed 's/^/      /' "$T/out" | tail -6; failn=$((failn + 1)); fi
}
g() { git -c user.email=t@t -c user.name=t "$@"; }
git init -q --bare "$T/origin.git"
git init -q -b main "$T/wt" && cd "$T/wt" && git config core.hooksPath "$T/hooks" && git config user.email t@t && git config user.name t
g commit -q --allow-empty -m init && git remote add origin "$T/origin.git"
git push -q --no-verify origin main && git switch -q -c feat/x-4365 && : > "$T/hook.log"
cd "$T"
run() { "$RUNSH" "$SHIP" "$@" > "$T/out" 2>&1; echo $?; }

check "card that is not a number refused" 1 "$(run 43a "$T/wt" feat/x-4365)" "usage"
check "branch main refused" 1 "$(run 4365 "$T/wt" main)" "refusing to push to 'main'"
check "branch production refused" 1 "$(run 4365 "$T/wt" production)" "refusing to push to 'production'"
check "wrong branch refused" 1 "$(run 4365 "$T/wt" feat/other-4365)" "WRONG BRANCH"
echo stray > "$T/wt/stray.txt"
check "push-only with an untracked file refused" 1 "$(run 4365 "$T/wt" feat/x-4365)" "changes left in the tree"
rm "$T/wt/stray.txt"; mkdir -p "$T/wt/.local/state/gh" && echo s > "$T/wt/.local/state/gh/s"
echo work > "$T/wt/a.txt"; printf 'feat(x): a (#4365)\n\nPart of #4365\n' > "$T/scratch/4365.commit"
echo left > "$T/wt/b.txt"
check "commit leaving another change refused before push" 1 "$(CARD_SCRATCH="$T/scratch" run 4365 "$T/wt" feat/x-4365 a.txt)" "changes left in the tree"
rm "$T/wt/b.txt"
touch "$T/knip-fails"
check "knip findings stop the push" 2 "$(run 4365 "$T/wt" feat/x-4365)" "KNIP FINDINGS"
rm "$T/knip-fails"
check "push-only with only .local/ lands" 0 "$(run 4365 "$T/wt" feat/x-4365)" "PUSH LANDED"
grep -q 'hook GH_TOKEN=unset' "$T/hook.log" && ! grep -q 'stubtoken' "$T/hook.log" \
  && { echo "PASS  hooks get no GH_TOKEN"; pass=$((pass + 1)); } || { echo "FAIL  a hook saw GH_TOKEN"; failn=$((failn + 1)); }
[ "$(git -C "$T/wt" rev-parse --abbrev-ref '@{u}')" = "origin/feat/x-4365" ] \
  && { echo "PASS  upstream set to origin/feat/x-4365"; pass=$((pass + 1)); } || { echo "FAIL  upstream not set"; failn=$((failn + 1)); }
# With push.default=upstream and the branch tracking main, the explicit target still wins.
MAIN0=$(git -C "$T/origin.git" rev-parse main)
git -C "$T/wt" config push.default upstream && git -C "$T/wt" config branch.feat/x-4365.merge refs/heads/main
(cd "$T/wt" && g commit -q --allow-empty -m tracked-main)
check "branch tracking main still pushes to its own name" 0 "$(run 4365 "$T/wt" feat/x-4365)" "PUSH LANDED"
[ "$(git -C "$T/origin.git" rev-parse main)" = "$MAIN0" ] && [ "$(git -C "$T/origin.git" rev-parse feat/x-4365)" = "$(git -C "$T/wt" rev-parse HEAD)" ] \
  && { echo "PASS  main untouched, feat/x-4365 updated"; pass=$((pass + 1)); } || { echo "FAIL  push went to main"; failn=$((failn + 1)); }
git -C "$T/wt" config --unset push.default; git -C "$T/wt" config branch.feat/x-4365.merge refs/heads/feat/x-4365
(cd "$T/wt" && g commit -q --allow-empty -m more)
touch "$T/gate-fails"; : > "$T/hook.log"
check "failing gate: at most 3 tries in total" 3 "$(CARD_PUSH_TRIES=3 run 4365 "$T/wt" feat/x-4365)" "after 3 tries"
[ "$(grep -c hook "$T/hook.log")" = 3 ] && { echo "PASS  the gate ran exactly 3 times"; pass=$((pass + 1)); } || { echo "FAIL  gate ran $(grep -c hook "$T/hook.log") times"; failn=$((failn + 1)); }
rm "$T/gate-fails"
# Round 3 L10: a gate log line that says "rejected" is not git's rejection; the tries go on.
touch "$T/gate-fails-rejected"; : > "$T/hook.log"
check "gate output saying 'rejected': still 3 tries" 3 "$(CARD_PUSH_TRIES=3 run 4365 "$T/wt" feat/x-4365)" "after 3 tries"
[ "$(grep -c hook "$T/hook.log")" = 3 ] && ok "  ...the gate ran 3 times" || bad "  ...gate ran $(grep -c hook "$T/hook.log") times"
rm "$T/gate-fails-rejected"
# A remote rejection (non-fast-forward) is not retried.
git clone -q "$T/origin.git" "$T/other" && (cd "$T/other" && git switch -q feat/x-4365 && g commit -q --allow-empty -m theirs && git push -q --no-verify origin feat/x-4365)
: > "$T/hook.log"
check "non-fast-forward is not retried" 3 "$(run 4365 "$T/wt" feat/x-4365)" "after 1 tries"
# --- Round 3 M1: a fix agent's worktree sits on r<k>-fix-<card>; <branch> is the PR's branch.
git -C "$T/wt" fetch -q origin
git -C "$T/wt" switch -q --no-track -c r3-fix-4365 origin/feat/x-4365 && (cd "$T/wt" && g commit -q --allow-empty -m fix)
: > "$T/hook.log"
check "fix branch pushes HEAD to the PR branch" 0 "$(run 4365 "$T/wt" feat/x-4365)" "PUSH LANDED"
[ "$(git -C "$T/origin.git" rev-parse feat/x-4365)" = "$(git -C "$T/wt" rev-parse HEAD)" ] && ok "  ...the PR branch on origin is HEAD" || bad "  ...the PR branch on origin did not move"
git -C "$T/origin.git" rev-parse -q --verify refs/heads/r3-fix-4365 >/dev/null && bad "  ...a stray r3-fix-4365 reached origin" || ok "  ...no stray fix branch on origin"
git -C "$T/wt" rev-parse -q --verify '@{u}' >/dev/null 2>&1 && bad "  ...the fix branch got an upstream" || ok "  ...the fix branch has no upstream"
[ "$(grep -c hook "$T/hook.log")" = 1 ] && ok "  ...the gate ran once" || bad "  ...gate ran $(grep -c hook "$T/hook.log") times"
PR0=$(git -C "$T/origin.git" rev-parse feat/x-4365); (cd "$T/wt" && g commit -q --allow-empty -m fix2)
check "the fix branch's own name as <branch> refused" 1 "$(run 4365 "$T/wt" r3-fix-4365)" "the PR's branch"
check "any fix-branch name as <branch> refused" 1 "$(run 4365 "$T/wt" r12-fix-77)" "the PR's branch"
git -C "$T/origin.git" rev-parse -q --verify refs/heads/r3-fix-4365 >/dev/null && bad "  ...a stray r3-fix-4365 reached origin" || ok "  ...still no stray fix branch"
git -C "$T/wt" switch -q --no-track -c r3-fix-9999
check "a fix branch of another card refused" 1 "$(run 4365 "$T/wt" feat/x-4365)" "WRONG BRANCH"
git -C "$T/wt" switch -q --no-track -c xr3-fix-4365
check "a branch that only contains r3-fix-4365 refused" 1 "$(run 4365 "$T/wt" feat/x-4365)" "WRONG BRANCH"
[ "$(git -C "$T/origin.git" rev-parse feat/x-4365)" = "$PR0" ] && ok "  ...refusals left the PR branch alone" || bad "  ...a refusal moved the PR branch"
echo "ship tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]

#!/usr/bin/env bash
# Throwaway-repo tests for ship.sh: refusals, clean-tree rule, bounded tries, no token in hooks.
# usage: test-ship.sh [ship.sh]
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
SHIP=${1:-$HERE/../ship.sh}
T=$(mktemp -d "${TMPDIR:-/tmp}/ship-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/hooks" "$T/scratch"
# Stubs: gh would hand out a token (ship.sh must not ask for one); npm stands in for knip.
printf '#!/bin/sh\necho stubtoken\n' > "$T/bin/gh"
printf '#!/bin/sh\n[ -f "%s/knip-fails" ] && { echo "Unused exports (1)"; exit 1; }\nexit 0\n' "$T" > "$T/bin/npm"
cat > "$T/hooks/pre-push" <<EOF
#!/bin/sh
echo "hook GH_TOKEN=\${GH_TOKEN:-unset}" >> "$T/hook.log"
[ -f "$T/gate-fails" ] && { echo "[pre-push] FAILED: admin · tests" >&2; exit 1; }
echo "[pre-push] all gates passed" >&2
EOF
chmod +x "$T/bin/gh" "$T/bin/npm" "$T/hooks/pre-push"
export PATH="$T/bin:$PATH" CARD_PUSH_WAIT=0
unset GH_TOKEN
pass=0; failn=0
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
run() { "$SHIP" "$@" > "$T/out" 2>&1; echo $?; }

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
(cd "$T/wt" && g commit -q --allow-empty -m more)
touch "$T/gate-fails"; : > "$T/hook.log"
check "failing gate: at most 3 tries in total" 3 "$(CARD_PUSH_TRIES=3 run 4365 "$T/wt" feat/x-4365)" "after 3 tries"
[ "$(grep -c hook "$T/hook.log")" = 3 ] && { echo "PASS  the gate ran exactly 3 times"; pass=$((pass + 1)); } || { echo "FAIL  gate ran $(grep -c hook "$T/hook.log") times"; failn=$((failn + 1)); }
rm "$T/gate-fails"
# A remote rejection (non-fast-forward) is not retried.
git clone -q "$T/origin.git" "$T/other" && (cd "$T/other" && git switch -q feat/x-4365 && g commit -q --allow-empty -m theirs && git push -q --no-verify origin feat/x-4365)
: > "$T/hook.log"
check "non-fast-forward is not retried" 3 "$(run 4365 "$T/wt" feat/x-4365)" "after 1 tries"
echo "ship tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]

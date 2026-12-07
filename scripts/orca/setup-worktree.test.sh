#!/usr/bin/env bash
# Fixture tests for scripts/orca/setup-worktree.sh: tiny fake checkouts in a temp directory on the
# same volume, no network, no real npm install. Run on macOS/APFS:
#   bash scripts/orca/setup-worktree.test.sh
set -u

HERE=$(cd -P -- "$(dirname -- "$0")" && pwd -P)
SCRIPT=${SCRIPT:-$HERE/setup-worktree.sh}
WORK=$(mktemp -d "${TMPDIR:-/tmp}/orca-setup-test.XXXXXX") || exit 1
case $WORK in /*/orca-setup-test.*) ;; *) echo "unexpected temp dir: $WORK" >&2; exit 1 ;; esac
trap 'rm -rf -- "$WORK"' EXIT

PASS=0
FAIL=0
check() {
  local name=$1
  shift
  if "$@"; then PASS=$((PASS + 1)); echo "ok - $name"; else FAIL=$((FAIL + 1)); echo "not ok - $name"; fi
}
contains() { case $OUT in *"$1"*) return 0 ;; esac; return 1; }
rc_is() { [ "$RC" = "$1" ]; }
same() { [ "$1" = "$2" ]; }

LOCK_V1='{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"}}}'
LOCK_V2='{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"2.0.0"}}}'
HIDDEN_V1='{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"}}}'
HIDDEN_V2='{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"2.0.0"}}}'

make_checkout() { # make_checkout <dir> <lock> [hidden_lock]
  local dir=$1 lock=$2 hidden=${3:-}
  mkdir -p "$dir"
  echo '{"name":"fx","packageManager":"npm@12.0.1"}' > "$dir/package.json"
  echo "$lock" > "$dir/package-lock.json"
  if [ -n "$hidden" ]; then
    mkdir -p "$dir/node_modules/foo"
    echo "$hidden" > "$dir/node_modules/.package-lock.json"
    echo "from $dir" > "$dir/node_modules/foo/index.js"
  fi
}

shim() { # shim <dir> <command> <body>
  mkdir -p "$1"
  printf '#!/bin/bash\n%s\n' "$3" > "$1/$2"
  chmod +x "$1/$2"
}

run_setup() { # run_setup <root> <wt> [VAR=value ...]
  local root=$1 wt=$2
  shift 2
  OUT=$(env ORCA_ROOT_PATH="$root" ORCA_WORKTREE_PATH="$wt" "$@" bash "$SCRIPT" 2>&1)
  RC=$?
}

# 1. Missing env vars -> exit 2.
OUT=$(env -u ORCA_ROOT_PATH -u ORCA_WORKTREE_PATH bash "$SCRIPT" 2>&1)
RC=$?
check 'missing variables: exits 2' rc_is 2

# 2. Primary checkout matches -> clones from primary, never copies .env, never invokes npm.
BASE=$WORK/primary
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V1"
echo 'SECRET=1' > "$BASE/root/.env"
NPM_MARK=$WORK/npm-should-not-run
shim "$WORK/sh-fail-npm" npm "touch \"$NPM_MARK\"; exit 99"
shim "$WORK/sh-fail-npm" npx "touch \"$NPM_MARK\"; exit 99"
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-fail-npm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fail-npm/npx"
check 'primary match: exits 0' rc_is 0
check 'primary match: clones node_modules' test -f "$BASE/wt/node_modules/.package-lock.json"
check 'primary match: does not copy .env' test ! -e "$BASE/wt/.env"
check 'primary match: never calls npm/npx' test ! -e "$NPM_MARK"
check 'primary match: reports copy-on-write clone' contains 'ready via copy-on-write clone'

# 3. Primary checkout is stale, donor matches (via symlink) -> clones from donor.
BASE=$WORK/donor
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/donor-real" "$LOCK_V2" "$HIDDEN_V2"
ln -s "$BASE/donor-real" "$BASE/donor-link"
make_checkout "$BASE/wt" "$LOCK_V2"
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=$BASE/donor-link" \
  "ORCA_SETUP_NPM=$WORK/sh-fail-npm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fail-npm/npx"
check 'donor match: exits 0' rc_is 0
check 'donor match: clones from donor-real' same "$(cat "$BASE/wt/node_modules/foo/index.js")" "from $BASE/donor-real"
check 'donor match: never calls npm/npx' test ! -e "$NPM_MARK"

# 4. Primary and donor stale, sibling git worktree matches -> clones from sibling worktree.
BASE=$WORK/sibling
make_checkout "$BASE/repo" "$LOCK_V1" "$HIDDEN_V1"
git -C "$BASE/repo" init -q -b main
git -C "$BASE/repo" config user.email test@example.com
git -C "$BASE/repo" config user.name test
git -C "$BASE/repo" add package.json package-lock.json
git -C "$BASE/repo" commit -q -m init
git -C "$BASE/repo" worktree add -q -b sib "$BASE/sib"
echo "$LOCK_V2" > "$BASE/sib/package-lock.json"
mkdir -p "$BASE/sib/node_modules/foo"
echo "$HIDDEN_V2" > "$BASE/sib/node_modules/.package-lock.json"
echo 'from sibling' > "$BASE/sib/node_modules/foo/index.js"
git -C "$BASE/repo" worktree add -q -b wt "$BASE/wt"
echo "$LOCK_V2" > "$BASE/wt/package-lock.json"
run_setup "$BASE/repo" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=$BASE/missing-donor" \
  "ORCA_SETUP_NPM=$WORK/sh-fail-npm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fail-npm/npx"
check 'sibling worktree match: exits 0' rc_is 0
check 'sibling worktree match: clones from sibling' same "$(cat "$BASE/wt/node_modules/foo/index.js")" 'from sibling'
check 'sibling worktree match: never calls npm/npx' test ! -e "$NPM_MARK"

# 5. No candidate matches -> falls back to pinned npx npm@12.0.1 ci when host npm version differs.
BASE=$WORK/fallback-npx
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V2"
NPX_ARGS=$WORK/npx-args.txt
shim "$WORK/sh-fb-npx" npm 'if [ "${1:-}" = --version ]; then echo 10.9.0; exit 0; fi; exit 99'
shim "$WORK/sh-fb-npx" npx 'printf "%s\n" "$@" > "'"$NPX_ARGS"'"; mkdir -p node_modules; echo "{\"lockfileVersion\":3,\"packages\":{}}" > node_modules/.package-lock.json; exit 0'
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-fb-npx/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fb-npx/npx"
check 'fallback npx: exits 0' rc_is 0
check 'fallback npx: invokes pinned npm@12.0.1 ci' same "$(tr '\n' ' ' < "$NPX_ARGS")" '--yes npm@12.0.1 ci --no-audit --no-fund '
check 'fallback npx: creates .package-lock.json' test -f "$BASE/wt/node_modules/.package-lock.json"
check 'fallback npx: reports npm ci' contains 'ready via npm ci'

# 6. Host npm already matches pinned npm@12.0.1 -> calls npm ci directly without npx.
BASE=$WORK/fallback-npm
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V2"
NPM_ARGS=$WORK/npm-args.txt
shim "$WORK/sh-fb-npm" npm 'if [ "${1:-}" = --version ]; then echo 12.0.1; exit 0; fi; printf "%s\n" "$@" > "'"$NPM_ARGS"'"; mkdir -p node_modules; echo "{\"lockfileVersion\":3,\"packages\":{}}" > node_modules/.package-lock.json; exit 0'
shim "$WORK/sh-fb-npm" npx 'exit 99'
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-fb-npm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fb-npm/npx"
check 'fallback matching npm: exits 0' rc_is 0
check 'fallback matching npm: invokes npm ci directly' same "$(tr '\n' ' ' < "$NPM_ARGS")" 'ci --no-audit --no-fund '

# 7. Existing node_modules -> untouched and exits 0.
BASE=$WORK/existing
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V1"
mkdir -p "$BASE/wt/node_modules"
echo keep > "$BASE/wt/node_modules/marker"
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-fail-npm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-fail-npm/npx"
check 'existing node_modules: exits 0' rc_is 0
check 'existing node_modules: untouched' same "$(cat "$BASE/wt/node_modules/marker")" keep
check 'existing node_modules: says leaving it alone' contains 'already exists'

# 8. Fallback npm ci failure -> exits 1 with clear FAILED message.
BASE=$WORK/fail-ci
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V2"
shim "$WORK/sh-fail-ci" npm 'if [ "${1:-}" = --version ]; then echo 12.0.1; exit 0; fi; exit 1'
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-fail-ci/npm"
check 'fallback failure: exits 1' rc_is 1
check 'fallback failure: reports FAILED' contains 'FAILED'

# 9. Untrusted packageManager string cannot inject args into npx -> falls back to host npm.
BASE=$WORK/bad-pm
make_checkout "$BASE/root" "$LOCK_V1" "$HIDDEN_V1"
make_checkout "$BASE/wt" "$LOCK_V2"
echo '{"name":"fx","packageManager":"npm@12.0.1 --evil"}' > "$BASE/wt/package.json"
BAD_ARGS=$WORK/bad-pm-args.txt
shim "$WORK/sh-bad-pm" npm 'if [ "${1:-}" = --version ]; then echo 10.9.0; exit 0; fi; printf "%s\n" "$@" > "'"$BAD_ARGS"'"; mkdir -p node_modules; echo "{\"lockfileVersion\":3,\"packages\":{}}" > node_modules/.package-lock.json; exit 0'
shim "$WORK/sh-bad-pm" npx 'exit 99'
run_setup "$BASE/root" "$BASE/wt" \
  "ORCA_SETUP_DONOR_DIR=" \
  "ORCA_SETUP_NPM=$WORK/sh-bad-pm/npm" \
  "ORCA_SETUP_NPX=$WORK/sh-bad-pm/npx"
check 'bad packageManager: exits 0 safely via host npm' rc_is 0
check 'bad packageManager: did not call npx' same "$(tr '\n' ' ' < "$BAD_ARGS")" 'ci --no-audit --no-fund '

echo "# $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]

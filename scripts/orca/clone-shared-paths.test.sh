#!/usr/bin/env bash
# Fixture tests for scripts/orca/clone-shared-paths.sh: tiny fake checkouts in a temp directory on
# the same volume, no network, no npm. Run on macOS/APFS:  bash scripts/orca/clone-shared-paths.test.sh
# SCRIPT=<path> runs the same tests against another copy of the script (used to check the tests
# fail when the script is broken on purpose).
set -u

HERE=$(cd -P -- "$(dirname -- "$0")" && pwd -P)
SCRIPT=${SCRIPT:-$HERE/clone-shared-paths.sh}
WORK=$(mktemp -d "${TMPDIR:-/tmp}/orca-clone-test.XXXXXX") || exit 1
case $WORK in /*/orca-clone-test.*) ;; *) echo "unexpected temp dir: $WORK" >&2; exit 1 ;; esac
trap 'rm -rf -- "$WORK"' EXIT

PASS=0
FAIL=0
check() { # check <name> <command...>: passes when the command succeeds
  local name=$1
  shift
  if "$@"; then PASS=$((PASS + 1)); echo "ok - $name"; else FAIL=$((FAIL + 1)); echo "not ok - $name"; fi
}
contains() { case $OUT in *"$1"*) return 0 ;; esac; return 1; }
rc_is() { [ "$RC" = "$1" ]; }
same() { [ "$1" = "$2" ]; }

# Two fake checkouts. The source has an installed node_modules with workspace links; the worktree has
# the same lockfile and its own (different) workspace packages, as a fresh worktree would.
make_pair() { # make_pair <name> -> sets SRC and WT
  local base=$WORK/$1
  SRC=$base/src
  WT=$base/wt
  mkdir -p "$SRC/node_modules/foo" "$SRC/node_modules/.bin" "$SRC/node_modules/@fx" "$SRC/packages/lib" \
    "$SRC/apps/app/node_modules/bar" "$SRC/apps/app/node_modules/.bin" "$SRC/apps/gone/node_modules/x" \
    "$WT/packages/lib" "$WT/apps/app"
  # The lockfile asks for foo, a workspace link, an optional platform binary (not installed here) and
  # bar under a workspace; npm's record of the install (the hidden lockfile) holds foo and bar.
  echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"node_modules/@fx/lib":{"resolved":"packages/lib","link":true},"packages/lib":{"name":"@fx/lib"},"node_modules/opt-only":{"version":"1.0.0","optional":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}' > "$SRC/package-lock.json"
  cp "$SRC/package-lock.json" "$WT/package-lock.json"
  echo '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"},"node_modules/@fx/lib":{"resolved":"packages/lib","link":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}' > "$SRC/node_modules/.package-lock.json"
  echo 'src foo' > "$SRC/node_modules/foo/index.js"
  echo 'src bar' > "$SRC/apps/app/node_modules/bar/index.js"
  echo 'src lib' > "$SRC/packages/lib/index.js"
  echo 'wt lib' > "$WT/packages/lib/index.js"
  echo 'wt app' > "$WT/apps/app/index.js"
  # local settings files, which must never be copied: only node_modules trees are
  echo 'FIXTURE_ONLY=1' > "$SRC/.env"
  echo 'FIXTURE_ONLY=1' > "$SRC/apps/app/.env.local"
  ln -s ../foo/index.js "$SRC/node_modules/.bin/foo"
  ln -s ../../packages/lib "$SRC/node_modules/@fx/lib"
  ln -s ../apps/app "$SRC/node_modules/fx-app"
  ln -s '../packages/lib/../lib/.' "$SRC/node_modules/dotted"
  ln -s ../bar/index.js "$SRC/apps/app/node_modules/.bin/bar"
  # an old time and a mode, so a clone that forgets them is visible
  chmod 750 "$SRC/node_modules" "$SRC/apps/app/node_modules"
  touch -t 202001020304 "$SRC/node_modules" "$SRC/apps/app/node_modules"
}
hidden_record() { echo "$2" > "$1/node_modules/.package-lock.json"; }
snapshot() { (cd "$1" && find . -exec stat -f '%N|%HT|%z|%m|%Y|%Lp' {} + | LC_ALL=C sort | shasum | cut -d' ' -f1); }
tree_has_nothing_new() { [ ! -e "$WT/node_modules" ] && [ ! -e "$WT/apps/app/node_modules" ] && [ ! -e "$WT/apps/gone" ]; }
run_setup() { # run_setup <src> <wt> [VAR=value ...] -> sets OUT and RC
  local src=$1 wt=$2
  shift 2
  OUT=$(env ORCA_ROOT_PATH="$src" ORCA_WORKTREE_PATH="$wt" "$@" bash "$SCRIPT" 2>&1)
  RC=$?
}
shim() { # shim <dir> <command> <body>: a fake command that wins on PATH
  mkdir -p "$1"
  printf '#!/bin/bash\n%s\n' "$3" > "$1/$2"
  chmod +x "$1/$2"
}
resolves_to() { [ "$(cd -P -- "$1" 2>/dev/null && pwd -P)" = "$(cd -P -- "$2" && pwd -P)" ]; }
# What the worktree holds outside the two trees the happy path clones.
outside_clones() { (cd "$1" && find . \( -path ./node_modules -o -path ./apps/app/node_modules \) -prune -o -print | LC_ALL=C sort); }
# perl -mPOSIX -e "$DEFAULT_SIGNAL" <SIG> <command...> execs the command (same pid) with SIG at its
# default disposition and no signal blocked. perl is already needed here: /usr/bin/shasum is a perl script.
DEFAULT_SIGNAL='$SIG{$ARGV[0]} = "DEFAULT"; shift;
POSIX::sigprocmask(POSIX::SIG_SETMASK(), POSIX::SigSet->new) or die "sigprocmask: $!\n";
exec { $ARGV[0] } @ARGV or die "exec $ARGV[0]: $!\n";'

# 1. Happy path.
make_pair happy
before=$(snapshot "$SRC")
wt_before=$(outside_clones "$WT")
run_setup "$SRC" "$WT"
after=$(snapshot "$SRC")
check 'happy: exits 0' rc_is 0
check 'happy: the source checkout is unchanged' same "$after" "$before"
check 'happy: only the node_modules clones are added; the source .env files are not copied' \
  test "$(outside_clones "$WT")" = "$wt_before" -a -z "$(find "$WT" -name '.env*')"
check 'happy: the clone keeps the source directory mode' same "$(stat -f %Lp "$WT/node_modules")" 750
check 'happy: the clone keeps the source directory time' same "$(stat -f %m "$WT/node_modules")" "$(stat -f %m "$SRC/node_modules")"
check 'happy: a workspace clone keeps its mode and time too' same "$(stat -f '%Lp %m' "$WT/apps/app/node_modules")" "$(stat -f '%Lp %m' "$SRC/apps/app/node_modules")"
check 'happy: says it cloned 2 directories' contains 'cloned 2 node_modules directories'
check 'happy: root node_modules is a real directory, not a link' test -d "$WT/node_modules" -a ! -L "$WT/node_modules"
check 'happy: workspace node_modules is a real directory' test -d "$WT/apps/app/node_modules" -a ! -L "$WT/apps/app/node_modules"
check 'happy: @fx/lib resolves to the worktree package' resolves_to "$WT/node_modules/@fx/lib" "$WT/packages/lib"
check 'happy: @fx/lib shows the worktree package, not the source one' same "$(cat "$WT/node_modules/@fx/lib/index.js")" 'wt lib'
check 'happy: unscoped workspace link resolves to the worktree app' resolves_to "$WT/node_modules/fx-app" "$WT/apps/app"
check 'happy: a link with dots and double dots is accepted' resolves_to "$WT/node_modules/dotted" "$WT/packages/lib"
check 'happy: .bin links are kept' test -L "$WT/node_modules/.bin/foo"
check 'happy: a workspace missing here is not cloned' test ! -e "$WT/apps/gone"
check 'happy: the missing workspace is reported' contains 'not cloning apps/gone/node_modules'
echo 'changed in worktree' > "$WT/node_modules/foo/index.js"
check 'happy: the clone is independent of the source' same "$(cat "$SRC/node_modules/foo/index.js")" 'src foo'
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT"
check 'rerun: skips because node_modules already exists' contains 'node_modules already exists in this worktree'
check 'rerun: exits 0' rc_is 0
check 'rerun: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"

# 2. Lockfile guard.
make_pair lock
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.1.0"}}}' > "$WT/package-lock.json"
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT"
check 'lockfile: exits 0' rc_is 0
check 'lockfile: says why it skipped' contains 'package-lock.json differs'
check 'lockfile: nothing is cloned' tree_has_nothing_new
check 'lockfile: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"

# 2b. The source's install must match the lockfile even when the two lockfile files are equal.
make_pair behind
hidden_record "$SRC" '{"lockfileVersion":3,"packages":{"node_modules/@fx/lib":{"resolved":"packages/lib","link":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}'
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT"
check 'install lacks a locked package: skipped as behind the lockfile' contains 'does not match package-lock.json'
check 'install lacks a locked package: the package is named' contains 'node_modules/foo@1.0.0'
check 'install lacks a locked package: nothing is cloned' tree_has_nothing_new
check 'install lacks a locked package: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
make_pair oldversion
hidden_record "$SRC" '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"0.9.0"},"node_modules/@fx/lib":{"resolved":"packages/lib","link":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}'
run_setup "$SRC" "$WT"
check 'install holds another version: skipped as behind the lockfile' contains 'does not match package-lock.json'
check 'install holds another version: both versions are shown' contains 'installed 0.9.0, locked 1.0.0'
check 'install holds another version: nothing is cloned' tree_has_nothing_new
make_pair linkdrift
hidden_record "$SRC" '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"},"apps/app/node_modules/bar":{"version":"2.0.0"}}}'
run_setup "$SRC" "$WT"
check 'workspace link missing from the install record: skipped' contains 'does not match package-lock.json'
check 'workspace link missing from the install record: the link is named' contains 'node_modules/@fx/lib (link to packages/lib)'
check 'workspace link missing from the install record: nothing is cloned' tree_has_nothing_new
make_pair linkmoved
hidden_record "$SRC" '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"},"node_modules/@fx/lib":{"resolved":"packages/elsewhere","link":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}'
run_setup "$SRC" "$WT"
check 'workspace link points elsewhere in the install record: skipped, both places shown' contains 'links to packages/elsewhere, locked packages/lib'
make_pair dropped
hidden_record "$SRC" '{"lockfileVersion":3,"packages":{"node_modules/foo":{"version":"1.0.0"},"node_modules/dropped":{"version":"3.0.0"},"node_modules/@fx/lib":{"resolved":"packages/lib","link":true},"apps/app/node_modules/bar":{"version":"2.0.0"}}}'
run_setup "$SRC" "$WT"
check 'package installed but no longer locked: skipped' contains 'installed but not in the lockfile'
check 'package installed but no longer locked: the package is named' contains 'node_modules/dropped'
check 'package installed but no longer locked: nothing is cloned' tree_has_nothing_new
make_pair unreadable
echo 'not json' > "$SRC/node_modules/.package-lock.json"
run_setup "$SRC" "$WT"
check 'unreadable install record: skipped, not cloned' contains 'could not compare'
check 'unreadable install record: nothing is cloned' tree_has_nothing_new
make_pair nonode
mkdir -p "$WORK/sh-nonode"
run_setup "$SRC" "$WT" "PATH=$WORK/sh-nonode:/usr/bin:/bin"
check 'no node on PATH: skipped, not cloned' contains 'node is not on PATH'
check 'no node on PATH: nothing is cloned' tree_has_nothing_new

# 3. A link that would leave the worktree.
make_pair absolute
ln -s "$SRC/packages/lib" "$SRC/node_modules/evil-absolute"
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT"
check 'absolute link into the source: exits 0' rc_is 0
check 'absolute link into the source: refused before any write' contains 'would point outside this worktree'
check 'absolute link into the source: the link is named' contains 'evil-absolute'
check 'absolute link into the source: nothing is cloned' tree_has_nothing_new
check 'absolute link into the source: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
make_pair relative
ln -s ../../elsewhere "$SRC/node_modules/evil-relative"
run_setup "$SRC" "$WT"
check 'relative link out of the worktree: refused before any write' contains 'would point outside this worktree'
check 'relative link out of the worktree: the link is named' contains 'evil-relative'
check 'relative link out of the worktree: nothing is cloned' tree_has_nothing_new
make_pair unfaithful
shim "$WORK/sh-unfaithful" cp '/bin/cp "$@"; rc=$?; for last; do :; done
case $last in */node_modules) [ -L "$last/@fx/lib" ] && ln -sfn "$FIXTURE_SRC/packages/lib" "$last/@fx/lib" ;; esac
exit $rc'
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-unfaithful/cp" "FIXTURE_SRC=$SRC"
check 'clone that differs from its source: caught by the second look' contains 'cloned links point outside'
check 'clone that differs from its source: rolled back' tree_has_nothing_new
check 'clone that differs from its source: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
make_pair raced
shim "$WORK/sh-raced" cp 'mkdir -p "$FIXTURE_WT/apps/app/node_modules"; echo keep > "$FIXTURE_WT/apps/app/node_modules/marker"; exec /bin/cp "$@"'
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-raced/cp" "FIXTURE_WT=$WT"
check 'path created mid-run: setup stops and says so' contains 'appeared in this worktree'
check 'path created mid-run: the other directory is never removed' test "$(cat "$WT/apps/app/node_modules/marker")" = keep
check 'path created mid-run: nothing is cloned into it' test ! -e "$WT/apps/app/node_modules/bar"
check 'path created mid-run: the clone made before it is rolled back' test ! -e "$WT/node_modules"

# 4. A failed clone leaves the plain worktree and does not touch the source.
make_pair cpfail
shim "$WORK/sh-cpfail" cp 'for last; do :; done; mkdir -p "$last/partial"; exit 1'
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-cpfail/cp"
check 'cp fails at once: exits 0' rc_is 0
check 'cp fails at once: reports FAILED' contains 'FAILED'
check 'cp fails at once: the partial clone is removed' tree_has_nothing_new
check 'cp fails at once: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
make_pair cpfail2
shim "$WORK/sh-cpfail2" cp 'for last; do :; done
case $last in */apps/app/node_modules) mkdir -p "$last/partial"; exit 1 ;; esac
exec /bin/cp "$@"'
before=$(snapshot "$SRC")
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-cpfail2/cp"
check 'second clone fails: exits 0' rc_is 0
check 'second clone fails: the first clone is rolled back too' tree_has_nothing_new
check 'second clone fails: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
# The first clone takes the source's modes, here ones its owner may not write (the directory itself,
# which step 5 gives it, and one inside it, which cp keeps), before the second clone fails.
make_pair readonly
chmod 555 "$SRC/node_modules/foo" "$SRC/node_modules"
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-cpfail2/cp"
check 'read-only source modes: the clone that took them is rolled back too' tree_has_nothing_new
check 'read-only source modes: the rollback says it finished' contains 'rolled back'
chmod -R u+w "$WORK/readonly" # so the cleanup at exit can remove the fixture
make_pair strange
mkdir -p "$WORK/strange/keep"
echo precious > "$WORK/strange/keep/file"
shim "$WORK/sh-strange" cp 'for last; do :; done; rmdir "$last"; ln -s "$FIXTURE_KEEP" "$last"; exit 1'
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-strange/cp" "FIXTURE_KEEP=$WORK/strange/keep"
check 'rollback never touches what a link points to' test "$(cat "$WORK/strange/keep/file")" = precious
check 'rollback never removes a link, only real directories' test -L "$WT/node_modules"
check 'a rollback that cannot finish says so instead of claiming success' contains 'could not remove'
make_pair vanish
shim "$WORK/sh-vanish" find 'rm -f "$FIXTURE_SRC/node_modules/.package-lock.json"; exec /usr/bin/find "$@"'
run_setup "$SRC" "$WT" "PATH=$WORK/sh-vanish:$PATH" "FIXTURE_SRC=$SRC"
check 'install record vanishes mid-run: rolled back, not reported as cloned' contains 'changed while it was being cloned'
check 'install record vanishes mid-run: nothing is left' tree_has_nothing_new
# A signal while the clone runs: the shim (the script's cp) clones, leaves a mark and runs 2 s more,
# and the signal goes to the script alone. bash runs a trap only once the foreground command returns,
# so here cp is not cut short, and undo must not run before cp returns: the shim writes down whether
# its clone was still in place when it returned. Without the script's own HUP and TERM traps, bash
# would run the EXIT trap at once, while cp still runs, so these checks also pin those traps.
# The script starts with the signal at its default disposition and unblocked, whatever this test
# inherited: nohup and some agent runners start the test with SIGHUP ignored or blocked, children
# inherit both, and bash never traps a signal that was ignored when it started (the script then
# rightly carries on, as nohup asks).
for sig_code in TERM:143 HUP:129; do
  sig=${sig_code%%:*}
  code=${sig_code##*:}
  make_pair "signal$sig"
  mark=$WORK/cloned-$sig
  shim "$WORK/sh-slow-$sig" cp '/bin/cp "$@"; rc=$?; for last; do :; done; touch "$FIXTURE_MARK"; sleep 2
if [ -d "$last" ]; then echo kept; else echo gone; fi > "$FIXTURE_MARK.end"; exit $rc'
  perl -mPOSIX -e "$DEFAULT_SIGNAL" "$sig" env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_CP="$WORK/sh-slow-$sig/cp" FIXTURE_MARK="$mark" bash "$SCRIPT" > "$WORK/signal-$sig.out" 2>&1 &
  pid=$!
  waited=0
  while [ ! -e "$mark" ] && [ "$waited" -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  check "$sig during the clone: a clone existed when the signal was sent" test -e "$WORK/cloned-$sig"
  kill -"$sig" "$pid"
  wait "$pid"
  RC=$?
  waited=0
  while [ ! -e "$mark.end" ] && [ "$waited" -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  check "$sig during the clone: exits $code" rc_is "$code"
  check "$sig during the clone: the clone stays in place until cp returns" same "$(cat "$mark.end" 2>/dev/null)" kept
  check "$sig during the clone: the clone is removed" tree_has_nothing_new
done
make_pair moved
shim "$WORK/sh-moved" cp '/bin/cp "$@"; rc=$?; touch -t 200001010000 "$FIXTURE_SRC/node_modules/.package-lock.json"; exit $rc'
run_setup "$SRC" "$WT" "ORCA_CLONE_CP=$WORK/sh-moved/cp" "FIXTURE_SRC=$SRC"
check 'source changes mid-clone: rolled back' contains 'changed while it was being cloned'
check 'source changes mid-clone: nothing is left' tree_has_nothing_new

# 5. Environments the script must not clone in.
make_pair hostile
MARK=$WORK/hostile-was-called
for tool in cp stat df uname; do shim "$WORK/sh-hostile" "$tool" "touch \"$MARK\"; exit 1"; done
run_setup "$SRC" "$WT" "PATH=$WORK/sh-hostile:$PATH"
check 'tools earlier on PATH are never used: the clone still happens' contains 'cloned 2 node_modules directories'
check 'tools earlier on PATH are never used: none of them was called' test ! -e "$MARK"
make_pair existing
mkdir -p "$WT/node_modules"
echo keep > "$WT/node_modules/marker"
run_setup "$SRC" "$WT"
check 'existing install: left alone' test "$(cat "$WT/node_modules/marker")" = keep
check 'existing install: nothing nested or merged in' test ! -e "$WT/node_modules/foo" -a ! -e "$WT/node_modules/node_modules"
check 'existing install: says so' contains 'already exists'
make_pair linux
shim "$WORK/sh-linux" uname 'echo Linux'
run_setup "$SRC" "$WT" "ORCA_CLONE_UNAME=$WORK/sh-linux/uname"
check 'not macOS: skipped' contains 'need macOS'
check 'not macOS: nothing is cloned' tree_has_nothing_new
make_pair nonapfs
shim "$WORK/sh-nonapfs" df 'exit 0'
run_setup "$SRC" "$WT" "ORCA_CLONE_DF=$WORK/sh-nonapfs/df"
check 'not APFS: skipped' contains 'not on APFS'
check 'not APFS: nothing is cloned' tree_has_nothing_new
make_pair volumes
shim "$WORK/sh-volumes" stat 'if [ "${1:-}" = -f ] && [ "${2:-}" = %d ]; then case ${3:-} in */src/*) echo 1 ;; *) echo 2 ;; esac; exit 0; fi
exec /usr/bin/stat "$@"'
run_setup "$SRC" "$WT" "ORCA_CLONE_STAT=$WORK/sh-volumes/stat"
check 'two volumes: skipped' contains 'not on one volume'
check 'two volumes: nothing is cloned' tree_has_nothing_new
make_pair unfinished
rm "$SRC/node_modules/.package-lock.json"
run_setup "$SRC" "$WT"
check 'unfinished source install: skipped' contains 'is not finished'
check 'unfinished source install: nothing is cloned' tree_has_nothing_new
make_pair nosrcmodules
rm -rf "$SRC/node_modules"
run_setup "$SRC" "$WT"
check 'no source node_modules: skipped' contains 'no real node_modules directory'
make_pair linkfarm
mv "$SRC/node_modules" "$WORK/linkfarm/real-node-modules"
ln -s "$WORK/linkfarm/real-node-modules" "$SRC/node_modules"
run_setup "$SRC" "$WT"
check 'source node_modules is itself a link: skipped' contains 'no real node_modules directory'
check 'source node_modules is itself a link: nothing is cloned' tree_has_nothing_new
make_pair same
run_setup "$SRC" "$SRC"
check 'worktree is the primary checkout: skipped' contains 'primary checkout itself'
OUT=$(env -u ORCA_ROOT_PATH -u ORCA_WORKTREE_PATH bash "$SCRIPT" 2>&1)
RC=$?
check 'missing variables: exits 2' rc_is 2

echo "# $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]

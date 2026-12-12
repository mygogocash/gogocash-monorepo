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
tree_has_nothing_new() { [ ! -e "$WT/node_modules" ] && [ ! -e "$WT/apps/app/node_modules" ] && [ ! -e "$WT/packages/lib/node_modules" ] && [ ! -e "$WT/apps/gone" ]; }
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

# 0. Way A: bun install first, with the clone as the fallback. No network and no real Bun: the fake
# bun is a shim, named by ORCA_CLONE_BUN, that makes (or fails to make) node_modules in its working
# directory. Every fake starts by leaving a mark, so a test can tell that Bun was never called.
lacks() { case $OUT in *"$1"*) return 1 ;; esac; return 0; }
gone() { ! kill -0 "$1" 2> /dev/null; }
GOOD_PACKAGE='{"name":"fx","allowScripts":{"foo@1.0.0":true,"bar":false},"trustedDependencies":["foo"]}'
with_bun_policy() { # with_bun_policy <wt> [package.json text]: the Bun policy, in a lockfile-compatible form
  echo "${2:-$GOOD_PACKAGE}" > "$1/package.json"
  printf '[install]\nsave = false\n' > "$1/bunfig.toml"
}
bun_case() { # bun_case <name> <fake bun body> -> SRC, WT, OUTD, BUNBIN; the worktree carries the Bun policy
  make_pair "$1"
  with_bun_policy "$WT"
  OUTD=$WORK/out-$1
  mkdir -p "$OUTD"
  shim "$WORK/sh-bun-$1" bun "touch \"\$FIXTURE_OUT/called\"
$2"
  BUNBIN=$WORK/sh-bun-$1/bun
}
run_bun_setup() { run_setup "$SRC" "$WT" "ORCA_CLONE_BUN=$BUNBIN" "FIXTURE_OUT=$OUTD" "$@"; }
bun_called() { [ -e "$OUTD/called" ]; }
FAKE_BUN_OK='echo "$PWD" > "$FIXTURE_OUT/cwd"; echo "$*" > "$FIXTURE_OUT/args"
mkdir -p node_modules/foo node_modules/.bin apps/app/node_modules/bar
echo "from bun" > node_modules/foo/index.js'
FAKE_BUN_FAIL='mkdir -p node_modules/partial apps/app/node_modules/partial; echo "boom" >&2; exit 1'

bun_case bunok "$FAKE_BUN_OK"
before=$(snapshot "$SRC")
run_bun_setup
check 'bun first: exits 0' rc_is 0
check 'bun first: says it installed with bun install' contains 'installed with bun install'
check 'bun first: nothing is cloned' lacks 'copy-on-write'
check 'bun first: nothing from the source node_modules is there' test ! -e "$WT/node_modules/fx-app" -a ! -L "$WT/node_modules/.bin/foo"
check 'bun first: bun ran in the worktree' resolves_to "$(cat "$OUTD/cwd")" "$WT"
check 'bun first: bun was asked for a frozen-lockfile install and nothing else' same "$(cat "$OUTD/args")" 'install --frozen-lockfile'
check 'bun first: what bun made is kept, workspaces included' test "$(cat "$WT/node_modules/foo/index.js")" = 'from bun' -a -d "$WT/apps/app/node_modules/bar"
check 'bun first: a workspace slot bun did not need is not left behind as an empty directory' test ! -e "$WT/packages/lib/node_modules"
check 'bun first: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
bun_case bunnosrc "$FAKE_BUN_OK"
rm -rf "$SRC/node_modules"
run_bun_setup
check 'bun first: needs nothing from the primary checkout' contains 'installed with bun install'
check 'bun first: needs nothing from the primary checkout: bun ran' test "$(cat "$WT/node_modules/foo/index.js")" = 'from bun'
# Every node_modules slot bun may fill (the root's and each workspace's) is claimed with mkdir before bun
# starts: what this script removes afterwards is then exactly what it made. The fake bun lists the
# slots that exist when it starts.
bun_case bunclaims 'for d in node_modules apps/app/node_modules packages/lib/node_modules; do
  if [ -d "$d" ]; then echo "$d" >> "$FIXTURE_OUT/slots"; fi
done
mkdir -p node_modules/foo apps/app/node_modules/bar'
run_bun_setup
check 'bun first: the root and every workspace slot are claimed before bun starts' same "$(tr '\n' ' ' < "$OUTD/slots")" 'node_modules apps/app/node_modules packages/lib/node_modules '
check 'bun first: the install goes through with every slot claimed' contains 'installed with bun install'
# A workspace directory that is a link is skipped: mkdir inside it would make a directory outside the
# worktree.
bun_case bunlinkws 'if [ -e "$FIXTURE_TARGET/node_modules" ]; then touch "$FIXTURE_OUT/target-touched"; fi
mkdir -p node_modules/foo apps/app/node_modules/bar'
mkdir -p "$WORK/linkws-target"
ln -s "$WORK/linkws-target" "$WT/packages/linked"
run_bun_setup "FIXTURE_TARGET=$WORK/linkws-target"
check 'a workspace directory that is a link: bun still installs' contains 'installed with bun install'
check 'a workspace directory that is a link: nothing was made inside what it points to while bun ran' test ! -e "$OUTD/target-touched"
check 'a workspace directory that is a link: nor afterwards' test ! -e "$WORK/linkws-target/node_modules"
bun_case bunbadtime "$FAKE_BUN_OK"
run_bun_setup ORCA_SETUP_BUN_TIMEOUT=soon
check 'bun first: a time limit that is not a number falls back to 300 s' contains 'time limit 300s'
# perl reads an alarm of 0, 00 or 000 as no limit at all, so no spelling of zero may reach it.
for limit in 0 00 000 0000000 -5 1.5 1e3 1234567; do
  bun_case "bunlimit$limit" "$FAKE_BUN_OK"
  run_bun_setup "ORCA_SETUP_BUN_TIMEOUT=$limit"
  check "bun first: a time limit of $limit falls back to 300 s" contains 'time limit 300s'
done
bun_case bunlimitpad "$FAKE_BUN_OK"
run_bun_setup ORCA_SETUP_BUN_TIMEOUT=0030
check 'bun first: leading zeros are dropped, 0030 is 30 s' contains 'time limit 30s'
bun_case bunlimitmax "$FAKE_BUN_OK"
run_bun_setup ORCA_SETUP_BUN_TIMEOUT=999999
check 'bun first: the longest time limit, 999999 s, is accepted' contains 'time limit 999999s'

# Where Bun is looked for: ORCA_CLONE_BUN, then PATH, then Bun's own install directories.
bun_case bunpath "$FAKE_BUN_OK"
run_setup "$SRC" "$WT" "PATH=$WORK/sh-bun-bunpath:$PATH" "FIXTURE_OUT=$OUTD"
check 'bun lookup: found on PATH' contains 'installed with bun install'
bun_case bunhome "$FAKE_BUN_OK"
mkdir -p "$WORK/fakehome/.bun/bin" "$WORK/sh-pathnode"
cp "$BUNBIN" "$WORK/fakehome/.bun/bin/bun"
ln -sf "$(command -v node)" "$WORK/sh-pathnode/node"
run_setup "$SRC" "$WT" "HOME=$WORK/fakehome" "PATH=$WORK/sh-pathnode:/usr/bin:/bin" "FIXTURE_OUT=$OUTD"
check 'bun lookup: found in ~/.bun/bin when PATH has no bun' contains 'installed with bun install'
bun_case bunmissing "$FAKE_BUN_OK"
run_setup "$SRC" "$WT" "ORCA_CLONE_BUN=$WORK/no-such-bun" "FIXTURE_OUT=$OUTD"
check 'bun lookup: a missing bun is said so' contains 'bun was not found'
check 'bun lookup: a missing bun falls back to the clone' contains 'cloned 2 node_modules directories'

# When Bun is not used, the clone path runs exactly as before.
bun_case bunclone "$FAKE_BUN_OK"
run_bun_setup ORCA_SETUP_INSTALLER=clone
check 'installer=clone: bun is never called' test ! -e "$OUTD/called"
check 'installer=clone: the clone runs' contains 'cloned 2 node_modules directories'
check 'installer=clone: says why bun was not used' contains 'ORCA_SETUP_INSTALLER=clone'
bun_case bunnopolicy "$FAKE_BUN_OK"
rm "$WT/bunfig.toml"
run_bun_setup
check 'no bunfig.toml (a branch from before the Bun policy): bun is never called' test ! -e "$OUTD/called"
check 'no bunfig.toml: the clone runs' contains 'cloned 2 node_modules directories'
check 'no bunfig.toml: says what is missing' contains 'bun install not used: this worktree has no bunfig.toml'
bun_case bunnopkg "$FAKE_BUN_OK"
rm "$WT/package.json"
run_bun_setup
check 'no package.json: bun is never called' test ! -e "$OUTD/called"
bun_case bunnonode "$FAKE_BUN_OK"
mkdir -p "$WORK/sh-nonode2"
run_bun_setup "PATH=$WORK/sh-nonode2:/usr/bin:/bin"
check 'no node on PATH: bun is never called' test ! -e "$OUTD/called"
check 'no node on PATH: says so' contains 'bun install not used: node is not on PATH'
bun_case bunhasnm "$FAKE_BUN_OK"
mkdir -p "$WT/node_modules"
echo keep > "$WT/node_modules/marker"
run_bun_setup
check 'an install already in the worktree: bun is never called' test ! -e "$OUTD/called"
check 'an install already in the worktree: left alone' test "$(cat "$WT/node_modules/marker")" = keep
check 'an install already in the worktree: says so' contains 'bun install not used: node_modules already exists'
bun_case bunhaswsnm "$FAKE_BUN_OK"
mkdir -p "$WT/apps/app/node_modules"
run_bun_setup
check 'a workspace install already in the worktree: bun is never called' test ! -e "$OUTD/called"
check 'a workspace install already in the worktree: says which' contains 'bun install not used: apps/app/node_modules already exists'
# Bun installs from its own lockfile when there is one, reads npm-shrinkwrap.json before package-lock.json
# (checked with Bun 1.4.5: it migrates the shrinkwrap and ignores package-lock.json), and falls back to a
# yarn or pnpm lockfile when it cannot migrate package-lock.json, while the version check reads
# package-lock.json only. With another lockfile next to package-lock.json, Bun could install (and run the
# install script of) a trusted package at a version nobody approved, so it is not started at all. The fake
# bun runs the install script of foo the way the real one would.
COMPETING_LOCK='{"lockfileVersion":1,"packages":{"foo":["foo@1.1.0"]}}'
for lockname in bun.lock bun.lockb npm-shrinkwrap.json yarn.lock pnpm-lock.yaml; do
  bun_case "compete-$lockname" "touch \"\$FIXTURE_OUT/script-ran\"
$FAKE_BUN_OK"
  echo "$COMPETING_LOCK" > "$WT/$lockname"
  run_bun_setup
  check "$lockname next to package-lock.json: bun is never called" test ! -e "$OUTD/called"
  check "$lockname next to package-lock.json: the install script of the unapproved version does not run" test ! -e "$OUTD/script-ran"
  check "$lockname next to package-lock.json: says which file" contains "bun install not used: this worktree has the lockfile $lockname"
  check "$lockname next to package-lock.json: the clone takes over" contains 'cloned 2 node_modules directories'
  check "$lockname next to package-lock.json: the file is left as it was" same "$(cat "$WT/$lockname")" "$COMPETING_LOCK"
done
bun_case competelink "$FAKE_BUN_OK"
ln -s "$WORK/no-such-lockfile" "$WT/bun.lock"
run_bun_setup
check 'a link named bun.lock counts too, whatever it points to: bun is never called' test ! -e "$OUTD/called"
check 'a link named bun.lock counts too: says so' contains 'bun install not used: this worktree has the lockfile bun.lock'
# The hint after such a refusal stays npm ci: a bun install would read the lockfile that was refused.
bun_case competehint "$FAKE_BUN_OK"
echo "$COMPETING_LOCK" > "$WT/bun.lock"
rm -rf "$SRC/node_modules"
run_bun_setup
check 'a competing lockfile and nothing to clone: bun is never called' test ! -e "$OUTD/called"
check 'a competing lockfile and nothing to clone: the hint says npm ci' contains 'run npm ci here'
check 'a competing lockfile and nothing to clone: the hint does not send the reader to bun install' lacks 'run bun install'
# A link in place of apps or packages: mkdir for a claim follows it and would make node_modules outside the
# worktree, so bun is not started; the clone must not follow it either.
for parent in packages apps; do
  bun_case "linkparent-$parent" "$FAKE_BUN_OK"
  mv "$WT/$parent" "$WORK/outside-$parent"
  ln -s "$WORK/outside-$parent" "$WT/$parent"
  run_bun_setup
  check "$parent is a link: bun is never called" test ! -e "$OUTD/called"
  check "$parent is a link: says so" contains "bun install not used: $parent is a link in this worktree"
  check "$parent is a link: nothing was made outside the worktree" test -z "$(find "$WORK/outside-$parent" -name node_modules)"
done
check 'apps is a link: the clone does not go through it either' contains 'not cloning apps/app/node_modules: it would land outside this worktree'
check 'apps is a link: what can be cloned still is' contains 'cloned 1 node_modules directories'
make_pair linkws
mv "$WT/apps/app" "$WORK/outside-app"
ln -s "$WORK/outside-app" "$WT/apps/app"
run_setup "$SRC" "$WT"
check 'a workspace that is a link here: its clone is skipped, with the reason' contains 'not cloning apps/app/node_modules: it would land outside this worktree'
check 'a workspace that is a link here: nothing is made inside what it points to' test ! -e "$WORK/outside-app/node_modules"
check 'a workspace that is a link here: the root node_modules is still cloned' test -d "$WT/node_modules/foo"
# A node_modules that someone else makes between that look and the claim is never Bun's to fill or to
# undo: the mkdir that claims the root fails and Bun is not started. The fake mkdir makes the
# directory first (only this worktree's root), then runs the real one, which then fails.
bun_case bunraced "$FAKE_BUN_OK"
shim "$WORK/sh-mkdir-raced" mkdir 'for last; do :; done
case $last in
  */bunraced/wt/node_modules) /bin/mkdir -p "$last"; echo keep > "$last/marker" ;;
esac
exec /bin/mkdir "$@"'
run_bun_setup "PATH=$WORK/sh-mkdir-raced:$PATH"
check 'node_modules made by someone else mid-run: bun is never called' test ! -e "$OUTD/called"
check 'node_modules made by someone else mid-run: says so' contains 'bun install not used: node_modules appeared in this worktree'
check 'node_modules made by someone else mid-run: left alone' test "$(cat "$WT/node_modules/marker")" = keep
# The same for a workspace's slot: it is claimed too, so a directory that appears there between the
# look and the claim is never Bun's to fill, and the root claim already made is given back.
bun_case bunraced2 "$FAKE_BUN_OK"
shim "$WORK/sh-mkdir-raced2" mkdir 'for last; do :; done
case $last in
  */bunraced2/wt/apps/app/node_modules) /bin/mkdir -p "$last"; echo keep > "$last/marker" ;;
esac
exec /bin/mkdir "$@"'
run_bun_setup "PATH=$WORK/sh-mkdir-raced2:$PATH"
check 'a workspace node_modules made by someone else mid-run: bun is never called' test ! -e "$OUTD/called"
check 'a workspace node_modules made by someone else mid-run: says which' contains 'bun install not used: apps/app/node_modules appeared in this worktree'
check 'a workspace node_modules made by someone else mid-run: left alone' test "$(cat "$WT/apps/app/node_modules/marker")" = keep
check 'a workspace node_modules made by someone else mid-run: the root claim already made is given back' test ! -e "$WT/node_modules"
# A slot that bun would never be given (here packages/lib's, which the clone does not need) taken after the
# root and apps/app were claimed: both claims are given back at once, or the clone that takes over would
# find them in its way and skip.
bun_case bunraced3 "$FAKE_BUN_OK"
shim "$WORK/sh-mkdir-raced3" mkdir 'for last; do :; done
case $last in
  */bunraced3/wt/packages/lib/node_modules) /bin/mkdir -p "$last"; echo keep > "$last/marker" ;;
esac
exec /bin/mkdir "$@"'
run_bun_setup "PATH=$WORK/sh-mkdir-raced3:$PATH"
check 'a third slot taken mid-run: bun is never called' test ! -e "$OUTD/called"
check 'a third slot taken mid-run: says which' contains 'bun install not used: packages/lib/node_modules appeared in this worktree'
check 'a third slot taken mid-run: the claims already made are given back, so the clone takes over' contains 'cloned 2 node_modules directories'
check 'a third slot taken mid-run: the directory made by someone else is left alone' test "$(cat "$WT/packages/lib/node_modules/marker")" = keep
# Cleanup removes what the script claimed and nothing else: a node_modules in a workspace directory that
# did not exist when the slots were claimed is not this script's to remove, however it got there.
bun_case bunstray 'mkdir -p node_modules/partial apps/app/node_modules/partial packages/newws/node_modules/x
echo boom >&2
exit 1'
run_bun_setup
check 'bun fails: what it made in a claimed slot is removed' test ! -e "$WT/apps/app/node_modules/partial" -a ! -e "$WT/node_modules/partial"
check 'bun fails: a node_modules in a place this script never claimed is not swept up' test -d "$WT/packages/newws/node_modules/x"
check 'bun fails: the clone takes over after that' contains 'cloned 2 node_modules directories'
check 'bun fails: the slot of a workspace bun did not touch is not left behind' test ! -e "$WT/packages/lib/node_modules"
# The hint at the end of a skip names the install that fits the worktree.
bun_case bunhint "$FAKE_BUN_FAIL"
rm -rf "$SRC/node_modules"
run_bun_setup
check 'bun fails and nothing can be cloned: exits 0' rc_is 0
check 'bun fails and nothing can be cloned: the worktree is left as Orca made it' tree_has_nothing_new
check 'bun fails and nothing can be cloned: the hint says the frozen bun install' contains 'run bun install --frozen-lockfile here'
check 'bun fails and nothing can be cloned: the hint never offers a bare bun install, which could resolve past the checked versions' lacks 'run bun install here'
make_pair hintnpm
rm -rf "$SRC/node_modules"
run_setup "$SRC" "$WT"
check 'no Bun policy and nothing to clone: the hint says npm ci' contains 'run npm ci here'
check 'no Bun policy and nothing to clone: the hint does not say bun install' lacks 'run bun install'
# A bare bun install would run exactly the install scripts the trust check just refused.
bun_case hintrefused "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.1.0"}}}' > "$WT/package-lock.json"
rm -rf "$SRC/node_modules"
run_bun_setup
check 'the trust check refused bun and nothing can be cloned: bun is never called' test ! -e "$OUTD/called"
check 'the trust check refused bun and nothing can be cloned: the hint says npm ci' contains 'run npm ci here'
check 'the trust check refused bun and nothing can be cloned: the hint does not send the reader to bun install' lacks 'run bun install'

# Bun runs the install script of every trusted package at whatever version is locked, so the lockfile
# is held to the versions allowScripts approves before it runs.
bun_case trustversion "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.1.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: a locked version allowScripts has not approved stops bun' test ! -e "$OUTD/called"
check 'trust: the package, version and approval are named' contains 'foo@1.1.0 is locked but allowScripts approves only 1.0.0'
bun_case trustnested "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"apps/app/node_modules/foo":{"version":"2.0.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: an unapproved nested copy stops bun too' test ! -e "$OUTD/called"
check 'trust: the nested copy is named' contains 'foo@2.0.0'
bun_case trustalias "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"node_modules/other":{"name":"foo","version":"1.1.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: an npm alias of a trusted package at an unapproved version stops bun' test ! -e "$OUTD/called"
check 'trust: the alias is named by the package it installs' contains 'foo@1.1.0 is locked but allowScripts approves only 1.0.0'
bun_case trustaliasok "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"node_modules/other":{"name":"foo","version":"1.0.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: an npm alias at an approved version passes' contains 'installed with bun install'
bun_case trustname "$FAKE_BUN_OK"
with_bun_policy "$WT" '{"name":"fx","allowScripts":{"foo@1.0.0":true,"bar":false},"trustedDependencies":["foo","bar"]}'
run_bun_setup
check 'trust: a trusted package that allowScripts does not approve stops bun' test ! -e "$OUTD/called"
check 'trust: it is named' contains 'bar is in trustedDependencies but allowScripts does not approve'
bun_case trustnone "$FAKE_BUN_OK"
with_bun_policy "$WT" '{"name":"fx","allowScripts":{"foo@1.0.0":true}}'
run_bun_setup
check 'trust: no trustedDependencies list (Bun would use its own defaults) stops bun' test ! -e "$OUTD/called"
check 'trust: says why' contains 'no trustedDependencies list'
bun_case trustjson "$FAKE_BUN_OK"
echo 'not json' > "$WT/package.json"
run_bun_setup
check 'trust: an unreadable package.json stops bun' test ! -e "$OUTD/called"
check 'trust: says it could not be read' contains 'could not be read'
bun_case trustscoped "$FAKE_BUN_OK"
with_bun_policy "$WT" '{"name":"fx","allowScripts":{"@fx/tool@1.0.0 || 1.1.0":true,"foo@1.0.0":true},"trustedDependencies":["@fx/tool","foo"]}'
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"node_modules/@fx/tool":{"version":"1.1.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: a scoped package with two approved versions passes' contains 'installed with bun install'
bun_case trustworkspace "$FAKE_BUN_OK"
echo '{"lockfileVersion":3,"packages":{"":{"name":"fx"},"node_modules/foo":{"version":"1.0.0"},"packages/foo":{"name":"foo","version":"0.0.0"}}}' > "$WT/package-lock.json"
run_bun_setup
check 'trust: a workspace named like a trusted package is the repository'"'"'s own code and does not stop bun' contains 'installed with bun install'

# A failed install is removed, workspaces included, and the clone takes over.
bun_case bunfail "$FAKE_BUN_FAIL"
before=$(snapshot "$SRC")
run_bun_setup
check 'bun fails: exits 0' rc_is 0
check 'bun fails: says bun failed and how' contains 'bun install exited with status 1'
check 'bun fails: what bun left half-made is removed' test ! -e "$WT/node_modules/partial" -a ! -e "$WT/apps/app/node_modules/partial"
check 'bun fails: the clone takes over' contains 'cloned 2 node_modules directories'
check 'bun fails: the source checkout is unchanged' same "$(snapshot "$SRC")" "$before"
# Whatever a failed install's scripts started is stopped with it, or it could write into node_modules
# after this script has removed it and the clone has filled it again. This one ignores TERM, so only
# the KILL that follows can end it.
bun_case bunfailkid 'mkdir -p node_modules/partial
( trap "" TERM; sleep 3; touch "$FIXTURE_OUT/late-fail"; mkdir -p node_modules/late ) > /dev/null 2>&1 &
echo $! > "$FIXTURE_OUT/kidpid"
echo boom >&2
exit 1'
run_bun_setup
check 'bun fails with a script still running: bun install is reported failed' contains 'bun install exited with status 1'
check 'bun fails with a script still running: the clone takes over' contains 'cloned 2 node_modules directories'
check 'bun fails with a script still running: the process it started is gone' gone "$(cat "$OUTD/kidpid")"
sleep 5
check 'bun fails with a script still running: nothing it started writes afterwards' test ! -e "$OUTD/late-fail" -a ! -e "$WT/node_modules/late"
bun_case bunempty 'exit 0'
run_bun_setup
check 'bun exits 0 but installs nothing: not taken for an install' contains 'left node_modules empty'
check 'bun exits 0 but installs nothing: the clone takes over' contains 'cloned 2 node_modules directories'

# bun exits 0 and leaves node_modules empty: rejected like a failure, and what its scripts started goes
# with it. This one ignores TERM (so only the KILL that follows ends it) and would otherwise write into
# the node_modules the clone makes next.
bun_case bunemptykid '( trap "" TERM; sleep 3; touch "$FIXTURE_OUT/late-empty"; mkdir -p node_modules/late ) > /dev/null 2>&1 &
echo $! > "$FIXTURE_OUT/kidpid"
exit 0'
run_bun_setup
check 'bun exits 0, installs nothing and leaves a script running: not taken for an install' contains 'left node_modules empty'
check 'bun exits 0, installs nothing and leaves a script running: the clone takes over' contains 'cloned 2 node_modules directories'
check 'bun exits 0, installs nothing and leaves a script running: the process it started is gone' gone "$(cat "$OUTD/kidpid")"
sleep 5
check 'bun exits 0, installs nothing and leaves a script running: nothing it started writes afterwards' test ! -e "$OUTD/late-empty" -a ! -e "$WT/node_modules/late"
# A script that answers the stop with a write of its own cannot turn a rejected empty install into an
# accepted one: the watchdog's rejection is final. This one writes inside the grace period before the
# KILL, so the directory is no longer empty by the time the watchdog exits.
bun_case bunemptyterm '( trap "mkdir -p node_modules/partial; touch \"\$FIXTURE_OUT/trapped\"; exit 0" TERM; sleep 3 & wait ) > /dev/null 2>&1 &
echo $! > "$FIXTURE_OUT/kidpid"
exit 0'
run_bun_setup
check 'bun exits 0, installs nothing and a script writes while it is stopped: the stop handler ran' test -e "$OUTD/trapped"
check 'bun exits 0, installs nothing and a script writes while it is stopped: not taken for an install' contains 'left node_modules empty'
check 'bun exits 0, installs nothing and a script writes while it is stopped: says nothing about an install' lacks 'installed with bun install'
check 'bun exits 0, installs nothing and a script writes while it is stopped: the clone takes over' contains 'cloned 2 node_modules directories'
check 'bun exits 0, installs nothing and a script writes while it is stopped: what the stop handler wrote is removed' test ! -e "$WT/node_modules/partial"
check 'bun exits 0, installs nothing and a script writes while it is stopped: the process it started is gone' gone "$(cat "$OUTD/kidpid")"
# The watchdog's verdict is the only one. A script bun left running can change node_modules in the
# moment between that verdict and a second look at it, and judging again would clean up beside a group
# that is still alive. Here the watchdog takes the install (a directory in node_modules, a script left
# running) and the directory is removed right after the watchdog has exited, as that script could. The
# shim runs the real watchdog as its own child and names itself as the parent the watchdog watches.
bun_case bunverdict 'mkdir -p node_modules/last
sleep 30 > /dev/null 2>&1 &
echo $! > "$FIXTURE_OUT/kidpid"
exit 0'
shim "$WORK/sh-verdict-perl" perl 'code=$2; limit=$3; dir=$4; shift 5
/usr/bin/perl -e "$code" "$limit" "$dir" "$$" "$@"
rc=$?
rm -rf "$dir/last"
exit $rc'
run_bun_setup "ORCA_CLONE_PERL=$WORK/sh-verdict-perl/perl"
verdict_kid=$(cat "$OUTD/kidpid")
settled() { contains 'installed with bun install' || gone "$verdict_kid"; }
check 'the watchdog verdict stands: nothing is cleaned up beside a script that is still running' settled
check 'the watchdog verdict stands: the install it took is the one reported' contains 'installed with bun install'
kill "$verdict_kid" 2> /dev/null
# An install that is taken leaves what its scripts started alone, as npm does.
bun_case bunokkid 'mkdir -p node_modules/foo
echo "from bun" > node_modules/foo/index.js
( sleep 3; touch "$FIXTURE_OUT/late-ok" ) > /dev/null 2>&1 &
echo $! > "$FIXTURE_OUT/kidpid"'
run_bun_setup
check 'bun installs and a script is still running: the install is taken' contains 'installed with bun install'
check 'bun installs and a script is still running: the process is left alone' kill -0 "$(cat "$OUTD/kidpid")"
sleep 4
check 'bun installs and a script is still running: it runs to its end' test -e "$OUTD/late-ok"
# bun starts with every stop signal unblocked: the watchdog blocks them until the group exists and must
# give them back before it execs.
cat > "$WORK/maskprobe.pl" <<'EOF'
use POSIX ();
my $old = POSIX::SigSet->new;
POSIX::sigprocmask(POSIX::SIG_BLOCK(), POSIX::SigSet->new, $old);
print join(",", map { $old->ismember($_) } (POSIX::SIGALRM(), POSIX::SIGHUP(), POSIX::SIGINT(), POSIX::SIGTERM())), "\n";
EOF
bun_case bunmask 'perl "$FIXTURE_PROBE" > "$FIXTURE_OUT/mask"
mkdir -p node_modules/foo'
run_bun_setup "FIXTURE_PROBE=$WORK/maskprobe.pl"
check 'bun starts with ALRM, HUP, INT and TERM unblocked' same "$(cat "$OUTD/mask")" '0,0,0,0'

# A hung install is ended after the time limit, together with what it started.
bun_case bunhang 'mkdir -p node_modules/partial apps/app/node_modules/partial
( sleep 4; touch "$FIXTURE_OUT/late" ) &
sleep 30'
started=$SECONDS
run_bun_setup ORCA_SETUP_BUN_TIMEOUT=1
took=$((SECONDS - started))
check 'bun hangs: the time limit ends it long before it would finish' test "$took" -lt 20
check 'bun hangs: says it ran past the limit' contains 'ran past its 1s limit'
check 'bun hangs: what it made is removed' test ! -e "$WT/node_modules/partial" -a ! -e "$WT/apps/app/node_modules/partial"
check 'bun hangs: the clone takes over' contains 'cloned 2 node_modules directories'
sleep 5
check 'bun hangs: a process it started ends with it' test ! -e "$OUTD/late"

# A stop sent to the watchdog ends bun and everything it started, then the clone takes over.
bun_case bunstop 'mkdir -p node_modules/partial
echo $$ > "$FIXTURE_OUT/pid"
echo $PPID > "$FIXTURE_OUT/ppid"
sleep 30'
env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" bash "$SCRIPT" > "$WORK/bunstop.out" 2>&1 &
pid=$!
waited=0
while [ ! -s "$OUTD/ppid" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
kill -TERM "$(cat "$OUTD/ppid")"
wait "$pid"
RC=$?
OUT=$(cat "$WORK/bunstop.out")
check 'stop sent to the watchdog: bun ends' gone "$(cat "$OUTD/pid")"
check 'stop sent to the watchdog: the script reports status 143 and goes on' contains 'bun install exited with status 143'
check 'stop sent to the watchdog: what bun made is removed' test ! -e "$WT/node_modules/partial"
check 'stop sent to the watchdog: the clone takes over' contains 'cloned 2 node_modules directories'

# A signal to the script alone, while bun installs: the script stops the watchdog at once instead of
# waiting for the install to return, so bun and what it started end with it, what bun made is removed
# and the clone path does not start.
bun_case bunsig 'mkdir -p node_modules/foo apps/app/node_modules/bar
echo $$ > "$FIXTURE_OUT/pid"
( sleep 7; touch "$FIXTURE_OUT/late-sig" ) &
touch "$FIXTURE_OUT/made"
sleep 40'
perl -mPOSIX -e "$DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" bash "$SCRIPT" > "$WORK/bunsig.out" 2>&1 &
pid=$!
waited=0
while [ ! -e "$OUTD/made" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
started=$SECONDS
kill -TERM "$pid"
wait "$pid"
RC=$?
took=$((SECONDS - started))
OUT=$(cat "$WORK/bunsig.out")
check 'TERM during bun install: exits 143' rc_is 143
check 'TERM during bun install: it stops at once, not when the install would have ended' test "$took" -lt 10
check 'TERM during bun install: bun is stopped' gone "$(cat "$OUTD/pid")"
check 'TERM during bun install: what bun made is removed, workspaces included' tree_has_nothing_new
check 'TERM during bun install: the clone path does not start' lacks 'copy-on-write'
sleep 8
check 'TERM during bun install: what bun started does not write afterwards' test ! -e "$OUTD/late-sig"

# The same stop delivered to the whole process group of the script, as a runner or a terminal can do:
# it reaches the watchdog as well as the script, and bun and what it started (a group of their own)
# are still ended. The outcome must be the same.
bun_case bungrp 'mkdir -p node_modules/foo apps/app/node_modules/bar
echo $$ > "$FIXTURE_OUT/pid"
( sleep 4; touch "$FIXTURE_OUT/late-grp" ) &
touch "$FIXTURE_OUT/made"
sleep 40'
perl -mPOSIX -e "POSIX::setpgid(0, 0); $DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" bash "$SCRIPT" > "$WORK/bungrp.out" 2>&1 &
pid=$!
waited=0
while [ ! -e "$OUTD/made" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
started=$SECONDS
kill -s TERM -- "-$pid"
wait "$pid"
RC=$?
took=$((SECONDS - started))
OUT=$(cat "$WORK/bungrp.out")
check 'TERM to the whole process group: exits 143' rc_is 143
check 'TERM to the whole process group: it stops at once' test "$took" -lt 10
check 'TERM to the whole process group: bun is stopped' gone "$(cat "$OUTD/pid")"
check 'TERM to the whole process group: what bun made is removed, every claimed slot included' tree_has_nothing_new
check 'TERM to the whole process group: the clone path does not start' lacks 'copy-on-write'
sleep 5
check 'TERM to the whole process group: what bun started does not write afterwards' test ! -e "$OUTD/late-grp"

# A stop while the watchdog is still starting (its perl is slow to appear here, and sends TERM to the
# script as it starts): bun never runs, the claims are given back and the clone path does not start.
bun_case bunearly "$FAKE_BUN_OK"
shim "$WORK/sh-slowperl" perl 'kill -TERM "$PPID"; sleep 2; exec /usr/bin/perl "$@"'
perl -mPOSIX -e "$DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" ORCA_CLONE_PERL="$WORK/sh-slowperl/perl" FIXTURE_OUT="$OUTD" bash "$SCRIPT" > "$WORK/bunearly.out" 2>&1
RC=$?
OUT=$(cat "$WORK/bunearly.out")
check 'TERM while the watchdog starts: exits 143' rc_is 143
check 'TERM while the watchdog starts: bun never runs' test ! -e "$OUTD/called"
check 'TERM while the watchdog starts: every claimed slot is given back' tree_has_nothing_new
check 'TERM while the watchdog starts: the clone path does not start' lacks 'copy-on-write'

# kill -9 of the script cannot be trapped and removes nothing, but the watchdog sees that its parent has
# gone and stops bun and what it started (one that ignores TERM too), so nothing goes on writing into the
# tree. What bun had made stays, and a rerun leaves it alone.
bun_case bunkill9 'mkdir -p node_modules/partial
echo $$ > "$FIXTURE_OUT/pid"
( trap "" TERM; sleep 5; touch "$FIXTURE_OUT/late-kill9" ) > /dev/null 2>&1 &
touch "$FIXTURE_OUT/made"
sleep 40'
env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" bash "$SCRIPT" > "$WORK/bunkill9.out" 2>&1 &
pid=$!
waited=0
while [ ! -e "$OUTD/made" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
kill -KILL "$pid"
wait "$pid" 2> /dev/null
waited=0
while ! gone "$(cat "$OUTD/pid")" && [ "$waited" -lt 50 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
check 'kill -9 of the script: the watchdog stops bun within a few seconds' gone "$(cat "$OUTD/pid")"
sleep 6
check 'kill -9 of the script: what bun started does not write afterwards' test ! -e "$OUTD/late-kill9"
check 'kill -9 of the script: nothing removed what bun made, so it is still there' test -d "$WT/node_modules/partial"
rm -f "$OUTD/called"
run_bun_setup
check 'kill -9 of the script: a rerun leaves that node_modules alone' contains 'node_modules already exists in this worktree'
check 'kill -9 of the script: a rerun does not call bun' test ! -e "$OUTD/called"
check 'kill -9 of the script: what bun made is still there after the rerun' test -d "$WT/node_modules/partial"

# Way A and core.hooksPath. bun install runs the project's prepare script, which points the repository's
# shared git config at .githooks. Setup leaves that setting as it found it: Bun is not used while the
# repository holds another path (it would be replaced), and a setting that was unset is put back to
# unset after a good install, a failed one and a stopped one alike. These worktrees are real git
# repositories and the fake bun plays the prepare script. git runs here without any inherited GIT_*
# variable, as the script and prepare run it: a hook that runs this suite exports GIT_DIR, which would
# send git to the repository that runs the hook. HOME is a fresh directory, so no global git config of
# the person running the suite is read.
fx_git() { ( for name in $(compgen -e); do case $name in GIT_*) unset "$name" ;; esac; done; HOME=$GITHOME; XDG_CONFIG_HOME=$GITHOME/.config; export HOME XDG_CONFIG_HOME; exec git "$@" ); }
PREPARE_DEF='prepare() {
  for name in $(compgen -e); do case $name in GIT_*) unset "$name" ;; esac; done
  git config core.hooksPath .githooks
  git config --get core.hooksPath > "$FIXTURE_OUT/during"
}'
FAKE_PREPARE="$PREPARE_DEF
prepare"
hooks_case() { # hooks_case <name> <fake bun body> [core.hooksPath held before]: bun_case, in a git work tree
  bun_case "$1" "$2"
  GITHOME=$WORK/githome-$1
  mkdir -p "$GITHOME"
  fx_git init -q "$WT"
  if [ -n "${3:-}" ]; then fx_git -C "$WT" config --local core.hooksPath "$3"; fi
}
run_hooks_setup() { run_bun_setup "HOME=$GITHOME" "XDG_CONFIG_HOME=$GITHOME/.config" "$@"; }
hooks_held() { fx_git -C "$WT" config --local --get core.hooksPath; } # prints the value; fails when there is none
hooks_unset() { ! hooks_held > /dev/null; }
hooks_case hooksunset "$FAKE_PREPARE
$FAKE_BUN_OK"
run_hooks_setup
check 'core.hooksPath unset: bun installs' contains 'installed with bun install'
check 'core.hooksPath unset: the prepare script did set .githooks while bun ran' same "$(cat "$OUTD/during")" .githooks
check 'core.hooksPath unset: it is unset again afterwards' hooks_unset
check 'core.hooksPath unset: says it put the setting back' contains 'core.hooksPath put back to unset'
check 'core.hooksPath unset: what bun made is kept' test "$(cat "$WT/node_modules/foo/index.js")" = 'from bun'
hooks_case hooksfail "$FAKE_PREPARE
$FAKE_BUN_FAIL"
run_hooks_setup
check 'core.hooksPath unset, bun fails after the prepare script ran: bun install is reported failed' contains 'bun install exited with status 1'
check 'core.hooksPath unset, bun fails after the prepare script ran: it did set .githooks' same "$(cat "$OUTD/during")" .githooks
check 'core.hooksPath unset, bun fails after the prepare script ran: it is unset again afterwards' hooks_unset
check 'core.hooksPath unset, bun fails after the prepare script ran: the clone takes over' contains 'cloned 2 node_modules directories'
# The setting is back before the clone starts, not only when the whole script ends: the clone can take a
# minute. The fake cp records what the repository holds as the clone begins.
hooks_case hooksbeforeclone "$FAKE_PREPARE
$FAKE_BUN_FAIL"
shim "$WORK/sh-cp-hooks" cp 'if [ ! -e "$FIXTURE_OUT/at-clone" ]; then
  for name in $(compgen -e); do case $name in GIT_*) unset "$name" ;; esac; done
  git -C "$FIXTURE_WT" config --local --get core.hooksPath > "$FIXTURE_OUT/at-clone" 2>&1 || echo unset > "$FIXTURE_OUT/at-clone"
fi
exec /bin/cp "$@"'
run_hooks_setup "ORCA_CLONE_CP=$WORK/sh-cp-hooks/cp" "FIXTURE_WT=$WT"
check 'core.hooksPath unset, bun fails: the clone ran' contains 'cloned 2 node_modules directories'
check 'core.hooksPath unset, bun fails: the setting is already back when the clone starts' same "$(cat "$OUTD/at-clone")" unset
# Another path is the operator's choice and the prepare script would replace it, so Bun is not started.
hooks_case hookscustom "$FAKE_PREPARE
$FAKE_BUN_OK" custom-hooks
run_hooks_setup
check 'core.hooksPath set to another path: bun is never called, so the prepare script never runs' test ! -e "$OUTD/called"
check 'core.hooksPath set to another path: says which path' contains "bun install not used: core.hooksPath is set to 'custom-hooks'"
check 'core.hooksPath set to another path: the setting is untouched' same "$(hooks_held)" custom-hooks
check 'core.hooksPath set to another path: the clone takes over' contains 'cloned 2 node_modules directories'
hooks_case hooksglobal "$FAKE_PREPARE
$FAKE_BUN_OK"
printf '[core]\n\thooksPath = /opt/global-hooks\n' > "$GITHOME/.gitconfig"
run_hooks_setup
check 'core.hooksPath set in the global git config: bun is never called' test ! -e "$OUTD/called"
check 'core.hooksPath set in the global git config: says which path' contains "bun install not used: core.hooksPath is set to '/opt/global-hooks'"
check 'core.hooksPath set in the global git config: nothing is written to the repository' hooks_unset
check 'core.hooksPath set in the global git config: the clone takes over' contains 'cloned 2 node_modules directories'
# The worktree's own config file can hide the repository's value: .githooks there, another path in the
# shared file, which the prepare script would still overwrite.
hooks_case hooksshadowed "$FAKE_PREPARE
$FAKE_BUN_OK" custom-hooks
fx_git -C "$WT" config extensions.worktreeConfig true
fx_git -C "$WT" config --worktree core.hooksPath .githooks
run_hooks_setup
check 'a path in the repository file hidden by .githooks in the worktree file: bun is never called' test ! -e "$OUTD/called"
check 'a path in the repository file hidden by .githooks in the worktree file: says which path' contains "bun install not used: core.hooksPath is set to 'custom-hooks'"
check 'a path in the repository file hidden by .githooks in the worktree file: the repository file is untouched' same "$(hooks_held)" custom-hooks
# .githooks already there, in the repository or only in the global config: Bun runs, and the setting
# ends as it was.
hooks_case hookssame "$FAKE_PREPARE
$FAKE_BUN_OK" .githooks
run_hooks_setup
check 'core.hooksPath already .githooks: bun installs' contains 'installed with bun install'
check 'core.hooksPath already .githooks: the setting stays' same "$(hooks_held)" .githooks
check 'core.hooksPath already .githooks: nothing is said about putting it back' lacks 'put back'
hooks_case hooksglobalsame "$FAKE_PREPARE
$FAKE_BUN_OK"
printf '[core]\n\thooksPath = .githooks\n' > "$GITHOME/.gitconfig"
run_hooks_setup
check 'core.hooksPath .githooks in the global config only: bun installs' contains 'installed with bun install'
check 'core.hooksPath .githooks in the global config only: the repository'"'"'s own file holds none again' hooks_unset
check 'core.hooksPath .githooks in the global config only: the global config is untouched' same "$(cat "$GITHOME/.gitconfig")" "$(printf '[core]\n\thooksPath = .githooks')"
# Only a value that still reads .githooks is taken back: another one is somebody else's.
hooks_case hookschanged "$FAKE_PREPARE"'
git config core.hooksPath other-hooks
'"$FAKE_BUN_OK"
run_hooks_setup
check 'core.hooksPath changed again while bun ran: bun installs' contains 'installed with bun install'
check 'core.hooksPath changed again while bun ran: the value someone else set is not undone' same "$(hooks_held)" other-hooks
# git as the prepare script runs it: in the worktree, whatever GIT_DIR the environment carries.
hooks_case hooksenv "$FAKE_PREPARE
$FAKE_BUN_OK"
fx_git init -q "$WORK/hooksenv/decoy"
fx_git -C "$WORK/hooksenv/decoy" config core.hooksPath decoy-hooks
run_hooks_setup "GIT_DIR=$WORK/hooksenv/decoy/.git"
check 'GIT_DIR in the environment: git is still read in the worktree, so bun installs' contains 'installed with bun install'
check 'GIT_DIR in the environment: the worktree setting is unset again' hooks_unset
check 'GIT_DIR in the environment: the other repository is untouched' same "$(fx_git -C "$WORK/hooksenv/decoy" config --get core.hooksPath)" decoy-hooks
# What git cannot say is not guessed: Bun is not used. Where git does not work at all the prepare script
# writes nothing either, so Bun is used.
hooks_case hooksunreadable "$FAKE_PREPARE
$FAKE_BUN_OK"
shim "$WORK/sh-git-unreadable" git 'case $* in *rev-parse*) echo true ;; *) exit 128 ;; esac'
run_hooks_setup "PATH=$WORK/sh-git-unreadable:$PATH"
check 'git cannot report core.hooksPath: bun is never called' test ! -e "$OUTD/called"
check 'git cannot report core.hooksPath: says so' contains 'bun install not used: git could not report core.hooksPath'
check 'git cannot report core.hooksPath: the clone takes over' contains 'cloned 2 node_modules directories'
hooks_case hooksnogit "$FAKE_PREPARE
$FAKE_BUN_OK"
shim "$WORK/sh-git-none" git 'exit 127'
run_hooks_setup "PATH=$WORK/sh-git-none:$PATH"
check 'git does not work here: bun installs, as the prepare script would find no git work tree either' contains 'installed with bun install'
check 'git does not work here: no setting was changed' hooks_unset
# The shared file of a linked worktree is the primary checkout's, which is where the setting is read back.
bun_case hookslinked "$FAKE_PREPARE
$FAKE_BUN_OK"
GITHOME=$WORK/githome-hookslinked
mkdir -p "$GITHOME"
fx_git init -q "$WORK/hookslinked/primary"
fx_git -C "$WORK/hookslinked/primary" -c user.name=fixture -c user.email=fixture@example.com commit -q --allow-empty -m fixture
mv "$WT" "$WT.files"
fx_git -C "$WORK/hookslinked/primary" worktree add -q "$WT" -b linked
cp -R "$WT.files/." "$WT/"
primary_unset() { ! fx_git -C "$WORK/hookslinked/primary" config --get core.hooksPath > /dev/null; }
run_hooks_setup
check 'a linked worktree: bun installs' contains 'installed with bun install'
check 'a linked worktree: the prepare script did set .githooks in the shared file' same "$(cat "$OUTD/during")" .githooks
check 'a linked worktree: the primary checkout reads no core.hooksPath afterwards' primary_unset
# A stop signal, at any point: the setting goes back after bun and what it started have been stopped. The
# first one stops bun before the prepare script would run, the second has a stop handler that sets it
# while bun is being stopped.
hooks_case hooksterm "$FAKE_PREPARE"'
touch "$FIXTURE_OUT/made"
sleep 40'
perl -mPOSIX -e "$DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" HOME="$GITHOME" XDG_CONFIG_HOME="$GITHOME/.config" bash "$SCRIPT" > "$WORK/hooksterm.out" 2>&1 &
pid=$!
waited=0
while [ ! -e "$OUTD/made" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
kill -TERM "$pid"
wait "$pid"
RC=$?
OUT=$(cat "$WORK/hooksterm.out")
check 'TERM during bun install, after the prepare script ran: exits 143' rc_is 143
check 'TERM during bun install, after the prepare script ran: the setting is unset again' hooks_unset
check 'TERM during bun install, after the prepare script ran: what bun made is removed' tree_has_nothing_new
hooks_case hookstermwrite "$PREPARE_DEF"'
stopped() { prepare; exit 0; }
trap stopped TERM
touch "$FIXTURE_OUT/made"
sleep 40 & wait'
perl -mPOSIX -e "$DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" FIXTURE_OUT="$OUTD" HOME="$GITHOME" XDG_CONFIG_HOME="$GITHOME/.config" bash "$SCRIPT" > "$WORK/hookstermwrite.out" 2>&1 &
pid=$!
waited=0
while [ ! -e "$OUTD/made" ] && [ "$waited" -lt 100 ]; do
  sleep 0.1
  waited=$((waited + 1))
done
kill -TERM "$pid"
wait "$pid"
RC=$?
OUT=$(cat "$WORK/hookstermwrite.out")
check 'TERM during bun install, a stop handler sets the path while bun is stopped: the handler ran' test -e "$OUTD/during"
check 'TERM during bun install, a stop handler sets the path while bun is stopped: exits 143' rc_is 143
check 'TERM during bun install, a stop handler sets the path while bun is stopped: it is unset again, after bun is gone' hooks_unset
# A stop that arrives while the unused workspace claims are given back must not take the accepted install
# away: the install is marked taken before they are given back. An empty claimed directory left behind
# would be harmless. The fake rmdir sends the stop to the script once, as the first claim is given back.
hooks_case hooksrelease "$FAKE_PREPARE
$FAKE_BUN_OK"
shim "$WORK/sh-rmdir-term" rmdir 'if [ ! -e "$FIXTURE_OUT/termsent" ]; then touch "$FIXTURE_OUT/termsent"; kill -TERM "$PPID"; sleep 1; fi
exec /bin/rmdir "$@"'
perl -mPOSIX -e "$DEFAULT_SIGNAL" TERM env ORCA_ROOT_PATH="$SRC" ORCA_WORKTREE_PATH="$WT" ORCA_CLONE_BUN="$BUNBIN" PATH="$WORK/sh-rmdir-term:$PATH" FIXTURE_OUT="$OUTD" HOME="$GITHOME" XDG_CONFIG_HOME="$GITHOME/.config" bash "$SCRIPT" > "$WORK/hooksrelease.out" 2>&1
RC=$?
OUT=$(cat "$WORK/hooksrelease.out")
check 'TERM while the unused claims are given back: the stop reached the script' test -e "$OUTD/termsent"
check 'TERM while the unused claims are given back: exits 143' rc_is 143
check 'TERM while the unused claims are given back: the install that was accepted is kept' test "$(cat "$WT/node_modules/foo/index.js")" = 'from bun' -a -d "$WT/apps/app/node_modules/bar"
check 'TERM while the unused claims are given back: the setting is unset again' hooks_unset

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

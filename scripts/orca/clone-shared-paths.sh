#!/usr/bin/env bash
# Orca worktree setup (orca.yaml, scripts.setup): give a new worktree its node_modules, so it can
# typecheck and test at once. Two ways, tried in this order:
#
#   A. bun install, when Bun is found, the worktree carries the Bun policy (bunfig.toml, and a
#      trustedDependencies list in package.json that allowScripts approves) and nothing is installed
#      in it yet. It installs what this worktree's own package-lock.json says, and nothing else: it
#      runs with --frozen-lockfile, so a package.json that is ahead of the lockfile fails instead of
#      being re-resolved past the versions that were checked, and it is not used at all when another
#      lockfile (bun.lock, bun.lockb, npm-shrinkwrap.json, yarn.lock, pnpm-lock.yaml) sits next to
#      package-lock.json, because Bun may install from that one and the version check never read it.
#      It was the faster and smaller of the two when measured (a warm cache: about 6 s and 0.1 GiB,
#      against about 50 s and 0.5 GiB for B). It is cut off after ORCA_SETUP_BUN_TIMEOUT seconds
#      (default 300). When it fails, times out or leaves node_modules empty, whatever it and its
#      install scripts started is stopped, what it made is removed and B runs. A TERM, HUP or INT sent
#      to this script stops the install at once and removes what it made, also when it arrives while
#      the watchdog is starting.
#      The install runs the project's prepare script, which sets core.hooksPath to .githooks in the
#      repository's shared git config (the primary checkout's, for every worktree). Setup leaves that
#      setting as it found it. A is not used while any other core.hooksPath is in force (in the
#      repository's file, the global or system config or the worktree's own file: the prepare script
#      would replace the path somebody chose, and B never touches it), and nothing is written then.
#      When the repository's own file held none, A puts it back to unset after the install, whether
#      the install was taken, failed, timed out or was stopped, and only while it still reads
#      .githooks: a value somebody else set meanwhile is theirs. A checkout that had no git hooks
#      wired therefore still has none after setup; git config core.hooksPath .githooks turns them on.
#      A kill -9 of this script cannot be caught, removes nothing and cannot put the setting back,
#      but the watchdog sees that its parent has gone and stops bun and what it started within a few
#      seconds (TERM first, KILL two seconds later for anything that ignores it); a rerun finds the
#      node_modules that is left and leaves it alone.
#   B. APFS clones of the primary checkout's node_modules, with no install at all (the steps below).
#
# ORCA_SETUP_INSTALLER=clone skips A. A downloads packages and runs the install scripts of the
# packages in trustedDependencies, and the project's own postinstall and prepare; B runs no code.
# Start no other install in the worktree while setup runs: A claims its directories with mkdir, which
# keeps out an install that is already there, not one that starts later (npm ci clears them), and a
# failed A removes its directories by path.
#
# Orca sets two variables for setup hooks:
#   ORCA_ROOT_PATH      the primary checkout. Only ever read by this script.
#   ORCA_WORKTREE_PATH  the new worktree. The only place this script writes, except for the one setting
#                       described above, which lives in the repository's shared git config. A's bun
#                       install also fills Bun's own download cache, and the project's prepare script
#                       sets core.hooksPath in that config, which setup then puts back as it was.
#
# B clones: node_modules, apps/*/node_modules, packages/*/node_modules.
#
# Why clones and not symlinks: a symlinked node_modules resolves its workspace links (@gogocash/*,
# gogocash-api) back into the primary checkout. A clone keeps those links relative, so they resolve
# to this worktree's own packages. The script checks the link text on every run instead of assuming.
#
# Why the explicit APFS test: `cp -c` clones when it can and silently makes a full physical copy
# when it cannot (checked on an ExFAT volume), which would cost gigabytes instead of metadata.
#
# B, in order. Everything before step 5 is a skip that writes nothing:
#   1. macOS, one volume for both checkouts, APFS, and a finished npm install in the source.
#   2. package-lock.json is byte-identical in both checkouts (mkwt's rule), and the source's install
#      matches it. Equal lockfile files cannot show a primary that was pulled but never reinstalled,
#      so npm's own record of the install (node_modules/.package-lock.json) is compared with the
#      lockfile: every non-optional package present at the locked version, every workspace link
#      present, and nothing installed that the lockfile does not list.
#   3. The worktree has none of the target directories yet (an install already there wins).
#   4. No symlink in the source trees would point outside the worktree once copied (by link text).
#   5. Claim each target with mkdir (atomic, so it can only ever be ours), clone into it, restore its
#      mode and time, look at the result again, and undo everything if anything looks wrong.
# A skip or a failure of both ways leaves the worktree exactly as Orca made it and exits 0, so an
# agent that waits for setup is never blocked by an optimisation. Misuse (variables unset) exits 2.
# This script itself never writes outside ORCA_WORKTREE_PATH, except that it takes core.hooksPath back
# out of the repository's shared git config (a file inside the primary checkout's .git when this is a
# linked worktree) where the install put it, and it changes nothing else in ORCA_ROOT_PATH; what the
# install it starts writes is described above.
set -u

# The system tools that decide whether a clone is real, by absolute path. A GNU coreutils earlier on
# PATH has no `cp -c` clone and no BSD `stat -f` or `df -T`, and would silently copy gigabytes. The
# tests point these at fakes through the ORCA_CLONE_* variables.
CP=${ORCA_CLONE_CP:-/bin/cp}
STAT=${ORCA_CLONE_STAT:-/usr/bin/stat}
DF=${ORCA_CLONE_DF:-/bin/df}
UNAME=${ORCA_CLONE_UNAME:-/usr/bin/uname}
PERL=${ORCA_CLONE_PERL:-/usr/bin/perl}
# ORCA_CLONE_BUN, when set, is the only bun binary considered (a path that is not an executable file
# means no Bun). Without it, bun is looked up as find_bun says.
BUN_PATH=${ORCA_CLONE_BUN:-}

# Way A. The time limit is whole seconds, 1 to 999999; anything else falls back to 300. Leading zeros
# are dropped first, because perl reads an alarm of 0, 00 or 000 as no limit at all, and a spelling of
# zero must never reach it. A number too long for alarm to take is refused for the same reason.
INSTALLER=${ORCA_SETUP_INSTALLER:-bun}
BUN_TIMEOUT=${ORCA_SETUP_BUN_TIMEOUT:-300}
case $BUN_TIMEOUT in '' | *[!0-9]*) BUN_TIMEOUT=300 ;; esac
BUN_TIMEOUT=${BUN_TIMEOUT#"${BUN_TIMEOUT%%[!0]*}"}
case $BUN_TIMEOUT in '' | ???????*) BUN_TIMEOUT=300 ;; esac

TAG='[orca-setup]'
say() { printf '%s %s\n' "$TAG" "$*"; }
warn() { printf '%s %s\n' "$TAG" "$*" >&2; }

if [ -z "${ORCA_ROOT_PATH:-}" ] || [ -z "${ORCA_WORKTREE_PATH:-}" ]; then
  warn 'ORCA_ROOT_PATH and ORCA_WORKTREE_PATH must be set (Orca sets both for setup hooks).'
  exit 2
fi

WT=''      # the worktree, as a physical path; undo() removes nothing until it is set
PLACED=''  # targets this run created, one per line: exactly what undo() may remove
LEFT=''    # targets undo() could not remove
DONE=0
WATCHDOG_PID='' # the running way A watchdog, so a signal to this script can stop it first
HOLD=0          # 1 while the watchdog is being started and its pid is not known yet
SIGNALLED=''    # the exit status of a stop signal that arrived during that time
HOOKS_UNSET=0   # 1 when the repository's own git config held no core.hooksPath before way A
HOOKS_RESTORE=0 # 1 from just before bun starts until core.hooksPath has been put back to unset

# Way A: end the watchdog (it stops bun and everything bun started) and wait until it has gone. Nothing
# below removes a directory before this has run, so no install script is left writing into one.
stop_watchdog() {
  local pid=$WATCHDOG_PID
  [ -n "$pid" ] || return 0
  WATCHDOG_PID=''
  kill -TERM "$pid" 2> /dev/null
  wait "$pid" 2> /dev/null
}

# Remove what this run created. Only a real directory inside the worktree is ever removed, never a
# link, and only a path this script made with mkdir: both ways claim every target that way before they
# write to it, so a directory another installer makes meanwhile is never touched. No here-string: bash
# 3.2 backs one with a temp file, which cannot be created on a full disk, the likeliest reason a clone
# fails.
undo() {
  [ "$DONE" = 1 ] && return 0
  stop_watchdog
  [ -n "$WT" ] || return 0
  local rel old_ifs=$IFS
  set -f
  IFS=$'\n'
  for rel in $PLACED; do
    [ -n "$rel" ] || continue
    if [ -d "$WT/$rel" ] && [ ! -L "$WT/$rel" ]; then
      # rm -rf cannot empty a directory its owner may not write: step 5 gives the claimed directory
      # the source's mode, and cp keeps the modes inside it. So when it fails, give the owner rwx
      # throughout and try once more. chmod -R follows no symbolic link inside the tree; the directory
      # itself was checked above not to be one, and macOS chmod -R (-P) would not follow it anyway.
      if ! rm -rf -- "${WT:?}/$rel" 2> /dev/null; then
        chmod -R u+rwx "$WT/$rel" 2> /dev/null
        rm -rf -- "${WT:?}/$rel"
      fi
    fi
    if [ -e "$WT/$rel" ] || [ -L "$WT/$rel" ]; then LEFT=$LEFT$rel$'\n'; fi
  done
  IFS=$old_ifs
  set +f
  PLACED=''
}

# Way A: git as the project's prepare script (scripts/setup-git-hooks.mjs) runs it: in the worktree and
# with every GIT_* variable taken out of the environment (a git hook exports GIT_DIR, which would send
# git to the repository that runs the hook). Setup then reads the same repository and the same
# settings that the prepare script is about to change.
hooks_git() {
  (
    IFS=$' \t\n'
    for name in $(compgen -e); do
      case $name in GIT_*) unset "$name" ;; esac
    done
    exec git -C "$WT" "$@"
  )
}

# Way A: put core.hooksPath back to unset, once bun and what it started have been stopped or have ended
# (the prepare script runs while bun is alive, so doing this earlier could be undone by it). Only
# while it still reads .githooks: any other value is somebody else's. Safe to call again: it does
# nothing unless way A armed it, and it disarms itself once it has looked, so an exit path that runs
# it a second time finds nothing to do. A signal that interrupts the first call lets the second one
# finish the job.
restore_hooks_path() {
  [ "$HOOKS_RESTORE" = 1 ] || return 0
  local now
  if now=$(hooks_git config --local --get core.hooksPath 2> /dev/null) && [ "$now" = .githooks ]; then
    if hooks_git config --local --unset core.hooksPath 2> /dev/null; then
      say "core.hooksPath put back to unset (the prepare script had set it to .githooks); git config core.hooksPath .githooks turns the repository's git hooks on."
    else
      warn 'could not put core.hooksPath back to unset, it is still .githooks; git config --local --unset core.hooksPath does it by hand.'
    fi
  fi
  HOOKS_RESTORE=0
}

# A stop signal ends the script (and undo runs) at once, except while the watchdog is being started:
# a stop that lands between starting it and learning its pid would leave nothing for undo to stop, so
# run_bun keeps it until the pid is known and then acts on it.
on_stop() { # on_stop <exit status>
  if [ "$HOLD" = 1 ]; then SIGNALLED=$1; else exit "$1"; fi
}
trap 'undo; restore_hooks_path' EXIT
trap 'on_stop 129' HUP
trap 'on_stop 130' INT
trap 'on_stop 143' TERM

NEXT_STEP='worktree left as Orca created it; run npm ci here if you need dependencies.'
skip() { say "skipped: $*"; say "$NEXT_STEP"; exit 0; }
fail() {
  undo
  warn "FAILED: $*"
  if [ -n "$LEFT" ]; then
    warn "could not remove, remove by hand: $(printf '%s' "$LEFT" | tr '\n' ' ')"
  else
    warn "rolled back; $NEXT_STEP"
  fi
  exit 0
}

# Collapse "." and ".." textually, without touching the filesystem (a link's target may not exist).
normalize_path() {
  local rest=${1#/} stack='' seg
  while [ -n "$rest" ]; do
    seg=${rest%%/*}
    case $rest in */*) rest=${rest#*/} ;; *) rest='' ;; esac
    case $seg in
      '' | .) ;;
      ..) stack=${stack%/*} ;;
      *) stack=$stack/$seg ;;
    esac
  done
  printf '%s\n' "${stack:-/}"
}

# Print every symlink under $1 whose target would not stay inside the worktree once the tree sits at
# $2 (a clone keeps each link's text, so its final place is $2 plus the link's path inside $1).
# Judged by the link's text; npm's links are plain "../..." paths, so this is exact for them.
escaping_links() {
  local tree=$1 final_root=$2 link target final resolved
  while IFS= read -r -d '' link; do
    final=$final_root${link#"$tree"}
    if ! target=$(readlink "$link"); then
      printf '%s -> (unreadable)\n' "${final#"$WT"/}"
      continue
    fi
    case $target in
      /*) resolved=$target ;;
      *) resolved=${final%/*}/$target ;;
    esac
    resolved=$(normalize_path "$resolved")
    case $resolved in
      "$WT" | "$WT"/*) ;;
      *) printf '%s -> %s\n' "${final#"$WT"/}" "$target" ;;
    esac
  done < <(find "$tree" -type l -print0 2>/dev/null)
}

on_apfs() { "$DF" -T apfs "$1" 2>/dev/null | grep -q '^/dev/'; }
device_of() { "$STAT" -f %d "$1" 2>/dev/null; }

# Compare the worktree's lockfile with what the source's install says it holds. Prints one line.
# Returns 1 when the install does not match the lockfile, 2 when either file cannot be read.
# Optional entries (platform binaries) may be absent; every other entry must be present, same version.
installed_vs_lockfile() {
  node - "$1" "$2" <<'JS'
const fs = require('fs');
const path = require('path');
const [src, wt] = process.argv.slice(2);
let lock;
let installed;
try {
  lock = JSON.parse(fs.readFileSync(path.join(wt, 'package-lock.json'), 'utf8')).packages;
  installed = JSON.parse(fs.readFileSync(path.join(src, 'node_modules', '.package-lock.json'), 'utf8')).packages;
  if (!lock || !installed) throw new Error('a lockfile has no packages section');
} catch (error) {
  console.log(error.message);
  process.exit(2);
}
const missing = [];
const other = [];
const extra = [];
for (const [key, entry] of Object.entries(lock)) {
  if (!key.includes('node_modules/')) continue;
  const have = installed[key];
  if (entry.link) {
    if (!have) missing.push(`${key} (link to ${entry.resolved})`);
    else if (have.resolved !== entry.resolved) other.push(`${key} links to ${have.resolved}, locked ${entry.resolved}`);
    continue;
  }
  if (!have) {
    if (!entry.optional) missing.push(`${key}@${entry.version}`);
    continue;
  }
  if (have.version !== entry.version) other.push(`${key} installed ${have.version}, locked ${entry.version}`);
}
for (const key of Object.keys(installed)) {
  if (key.includes('node_modules/') && !lock[key]) extra.push(key);
}
const parts = [];
if (missing.length) parts.push(`${missing.length} missing (e.g. ${missing.slice(0, 3).join(', ')})`);
if (other.length) parts.push(`${other.length} at another version (e.g. ${other.slice(0, 2).join('; ')})`);
if (extra.length) parts.push(`${extra.length} installed but not in the lockfile (e.g. ${extra.slice(0, 2).join(', ')})`);
if (parts.length) {
  console.log(parts.join(', '));
  process.exit(1);
}
JS
}

# Way A: print the bun binary to use, or fail. Without ORCA_CLONE_BUN, PATH first, then where Bun's
# own installers put it (Orca can start this script with a shorter PATH than a terminal has).
find_bun() {
  local candidate
  if [ -n "$BUN_PATH" ]; then
    { [ -f "$BUN_PATH" ] && [ -x "$BUN_PATH" ]; } || return 1
    printf '%s\n' "$BUN_PATH"
    return 0
  fi
  if candidate=$(command -v bun 2> /dev/null) && [ -n "$candidate" ]; then
    printf '%s\n' "$candidate"
    return 0
  fi
  for candidate in "${HOME:-/nonexistent}/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

# Way A: say why Bun must not install here, and return 1; print nothing and return 0 when it may;
# return 2 when the two files cannot be read. Bun runs the install script of every package named in
# trustedDependencies at whatever version the lockfile holds, because it trusts by name; npm's
# allowScripts approves exact versions. So the lockfile is held to those versions before Bun runs.
# Only package-lock.json is read here, which is why bun_first first refuses a worktree that carries
# any other lockfile: Bun installs from its own lockfile when there is one, otherwise migrates the
# first of npm-shrinkwrap.json, package-lock.json, yarn.lock and pnpm-lock.yaml that it can (so a
# shrinkwrap wins over package-lock.json, and a yarn or pnpm file is used when package-lock.json
# cannot be migrated), and the versions in any of those were never checked.
bun_trust_problem() {
  node - "$1" <<'JS'
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
let pkg;
let lock;
try {
  pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  if (!lock) throw new Error('package-lock.json has no packages section');
} catch (error) {
  console.log(`package.json and package-lock.json could not be read (${error.message})`);
  process.exit(2);
}
if (!Array.isArray(pkg.trustedDependencies)) {
  console.log('package.json has no trustedDependencies list, so Bun would run the install scripts of its own default list of packages');
  process.exit(1);
}
const approved = new Map();
for (const [key, value] of Object.entries(pkg.allowScripts || {})) {
  const at = key.indexOf('@', 1);
  if (value !== true || at < 0) continue;
  const name = key.slice(0, at);
  const versions = approved.get(name) || new Set();
  for (const version of key.slice(at + 1).split('||')) versions.add(version.trim());
  approved.set(name, versions);
}
const problems = [];
for (const name of pkg.trustedDependencies) {
  const versions = approved.get(name);
  if (!versions) {
    problems.push(`${name} is in trustedDependencies but allowScripts does not approve a version of it`);
    continue;
  }
  for (const [key, entry] of Object.entries(lock)) {
    if (entry.link || !key.includes('node_modules/')) continue;
    // Trusted by the folder an entry sits in or, for an npm alias, by the real name it carries.
    const folder = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (folder !== name && entry.name !== name) continue;
    if (!versions.has(entry.version)) {
      problems.push(`${name}@${entry.version} is locked but allowScripts approves only ${[...versions].join(' || ')}`);
    }
  }
}
if (problems.length) {
  console.log(`${problems.length} install-script package(s) would run unapproved (e.g. ${problems.slice(0, 2).join('; ')})`);
  process.exit(1);
}
JS
}

# Way A: "bun install" in the worktree, in a process group of its own that ends after BUN_TIMEOUT
# seconds, when the watchdog itself is told to stop or finds its parent (this script) gone, and that
# is also stopped when the install is rejected: bun exited with an error, or exited 0 and left the
# directory $dir empty. The exit status is the only verdict the caller reads: bun's own; 124 for the
# time limit; 125 for an install that left the directory empty; 128+n when stopped by signal n. The
# caller never looks at the directory again: a script bun left running can write or remove files in
# between, and a second verdict that disagreed would clean up beside a group that is still alive.
# Stopping only bun would leave the install scripts it started running inside a tree this script is
# about to remove. perl does the waiting because macOS has no
# timeout command. The stop signals are blocked until the group exists and $pid is set, and bun gets
# them unblocked again, so a stop at any moment either ends the watchdog before bun exists or stops
# the whole group. The code has no single quote in it, so it can sit in one.
BUN_WATCHDOG='use POSIX ();
my ($limit, $dir, $parent, @cmd) = @ARGV;
my $pid;
my $old = POSIX::SigSet->new;
sub stop_all {
  my ($code) = @_;
  if ($pid) {
    kill "TERM", -$pid;
    for (1 .. 20) {
      last if waitpid($pid, POSIX::WNOHANG()) == $pid;
      select(undef, undef, undef, 0.1);
    }
    kill "KILL", -$pid;
    waitpid($pid, 0);
  }
  exit $code;
}
POSIX::sigprocmask(POSIX::SIG_BLOCK(), POSIX::SigSet->new(POSIX::SIGALRM(), POSIX::SIGHUP(), POSIX::SIGINT(), POSIX::SIGTERM()), $old);
$SIG{ALRM} = sub { stop_all(124) };
$SIG{TERM} = sub { stop_all(143) };
$SIG{HUP} = sub { stop_all(129) };
$SIG{INT} = sub { stop_all(130) };
alarm $limit;
$pid = fork();
defined $pid or die "fork: $!\n";
if (!$pid) {
  POSIX::setpgid(0, 0);
  POSIX::sigprocmask(POSIX::SIG_SETMASK(), $old);
  exec { $cmd[0] } @cmd;
  print STDERR "exec $cmd[0]: $!\n";
  POSIX::_exit(127);
}
POSIX::setpgid($pid, $pid);
POSIX::sigprocmask(POSIX::SIG_SETMASK(), $old);
my $status;
while (1) {
  my $got = waitpid($pid, POSIX::WNOHANG());
  if ($got) {
    $status = $got == $pid ? $? : 255 << 8;
    last;
  }
  stop_all(129) if getppid() != $parent;
  select(undef, undef, undef, 0.1);
}
alarm 0;
my $reject = $status != 0;
my $empty = 0;
if (!$reject) {
  $reject = $empty = 1;
  if (opendir(my $dh, $dir)) {
    while (defined(my $name = readdir($dh))) {
      next if $name eq "." || $name eq "..";
      $reject = $empty = 0;
      last;
    }
    closedir($dh);
  }
}
if ($reject && kill(0, -$pid)) {
  kill "TERM", -$pid;
  for (1 .. 10) {
    last unless kill(0, -$pid);
    select(undef, undef, undef, 0.1);
  }
  kill "KILL", -$pid;
}
exit 125 if $empty;
exit(($status & 127) ? 128 + ($status & 127) : $status >> 8);'
# Started in the background and waited for with the wait builtin, which a trapped signal interrupts
# at once; a foreground wait would delay the trap until the install had ended. The subshell execs
# perl, so $! is the watchdog's own pid and WATCHDOG_PID can stop it. A stop signal that arrives
# before $! is read is kept (see on_stop) and acted on right after, when WATCHDOG_PID is set. The
# directory the watchdog inspects is the root node_modules, and $$ (this script, also inside the
# subshell) is the parent whose disappearance stops the install.
run_bun() { # run_bun <bun>: leaves the watchdog's pid in WATCHDOG_PID
  HOLD=1
  ( cd "$WT" && exec "$PERL" -e "$BUN_WATCHDOG" "$BUN_TIMEOUT" "$WT/node_modules" "$$" "$1" install --frozen-lockfile < /dev/null ) &
  WATCHDOG_PID=$!
  HOLD=0
  if [ -n "$SIGNALLED" ]; then exit "$SIGNALLED"; fi
}

# Way A: claim the root node_modules and the node_modules slot of every workspace (apps/* and
# packages/*, the repository's workspaces) with mkdir before bun starts, as way B claims its targets:
# mkdir fails when anything is there, so a directory this script made is exactly one it may remove, and
# one another installer makes in the meantime is never swept into the cleanup. Returns 1, with every
# claim released, when any slot is already taken.
claim_bun_targets() {
  local dir slot
  for dir in "$WT" "$WT"/apps/*/ "$WT"/packages/*/; do
    dir=${dir%/}
    { [ -d "$dir" ] && [ ! -L "$dir" ]; } || continue
    slot=$dir/node_modules
    if mkdir -- "$slot" 2> /dev/null; then
      PLACED=$PLACED${slot#"$WT"/}$'\n'
    else
      say "bun install not used: ${slot#"$WT"/} appeared in this worktree while setup was running."
      undo
      return 1
    fi
  done
}

# Way A: the project's prepare script, which bun install runs, replaces core.hooksPath with .githooks in
# the repository's shared git config. Print why that rules Bun out and return 1, or return 0 with
# HOOKS_UNSET saying whether the repository's own file holds no core.hooksPath (so it is put back to
# unset afterwards). Any value other than .githooks counts, wherever git finds it (the repository's
# file, the global or system config, or the worktree's own file): it is somebody's choice, and the
# clone never writes it. Where git finds no work tree here, or does not run at all, the prepare script
# writes nothing either. What git cannot report is not guessed at: Bun is not used.
hooks_path_guard() {
  local inside effective eff_rc shared shared_rc custom
  HOOKS_UNSET=0
  inside=$(hooks_git rev-parse --is-inside-work-tree 2> /dev/null) || return 0
  [ "$inside" = true ] || return 0
  effective=$(hooks_git config --get core.hooksPath 2> /dev/null)
  eff_rc=$?
  shared=$(hooks_git config --local --get core.hooksPath 2> /dev/null)
  shared_rc=$?
  case $eff_rc$shared_rc in
    00 | 01 | 10 | 11) ;;
    *)
      say 'bun install not used: git could not report core.hooksPath for this worktree.'
      return 1
      ;;
  esac
  if [ "$eff_rc" = 0 ] && [ "$effective" != .githooks ]; then
    custom=$effective
  elif [ "$shared_rc" = 0 ] && [ "$shared" != .githooks ]; then
    custom=$shared
  else
    if [ "$shared_rc" = 1 ]; then HOOKS_UNSET=1; fi
    return 0
  fi
  say "bun install not used: core.hooksPath is set to '$custom', which the project's prepare script (run by bun install) would replace with .githooks."
  return 1
}

# Way A, once bun has installed: a workspace slot bun did not need is still the empty directory this
# script claimed. rmdir takes away only an empty directory, so nothing bun wrote is touched.
release_unused_claims() {
  local rel old_ifs=$IFS
  set -f
  IFS=$'\n'
  for rel in $PLACED; do
    if [ -n "$rel" ] && [ "$rel" != node_modules ]; then rmdir -- "$WT/$rel" 2> /dev/null; fi
  done
  IFS=$old_ifs
  set +f
  PLACED=''
}

# Way A. Returns 0 when Bun installed everything (DONE is set and the caller exits), 1 when way B
# should go on. Every reason for returning 1 leaves the worktree as it was found.
bun_first() {
  local bun rel dir problem rc why start
  [ "$INSTALLER" != clone ] || { say 'bun install not used: ORCA_SETUP_INSTALLER=clone.'; return 1; }
  bun=$(find_bun) || { say 'bun install not used: bun was not found.'; return 1; }
  for rel in package.json package-lock.json bunfig.toml; do
    [ -f "$WT/$rel" ] || { say "bun install not used: this worktree has no $rel."; return 1; }
  done
  # The version check below reads package-lock.json only. Bun installs from its own lockfile when
  # there is one, reads npm-shrinkwrap.json before package-lock.json, and falls back to a yarn or pnpm
  # one when it cannot migrate package-lock.json, so with any of them here it could pick versions that
  # were never checked. Such a worktree is left to the clone (or to npm ci).
  for rel in bun.lock bun.lockb npm-shrinkwrap.json yarn.lock pnpm-lock.yaml; do
    if [ -e "$WT/$rel" ] || [ -L "$WT/$rel" ]; then
      say "bun install not used: this worktree has the lockfile $rel, which Bun could install from instead of package-lock.json."
      return 1
    fi
  done
  # A link in place of apps or packages would put the workspace slots claimed below outside the worktree.
  for rel in apps packages; do
    if [ -L "$WT/$rel" ]; then
      say "bun install not used: $rel is a link in this worktree, so the workspaces under it may not be inside it."
      return 1
    fi
  done
  command -v node > /dev/null 2>&1 || { say 'bun install not used: node is not on PATH, which the install scripts and the lockfile check need.'; return 1; }
  problem=$(bun_trust_problem "$WT") || { say "bun install not used: ${problem:-the lockfile check failed}."; return 1; }
  # A worktree that carries the Bun policy and passed the checks above is told to run the same frozen
  # install by hand. When a check refused, it stays npm ci: a bare bun install could resolve past the
  # versions that were checked and run what was just refused.
  NEXT_STEP='worktree left as Orca created it; run bun install --frozen-lockfile here (npm ci also works) if you need dependencies.'
  for dir in "$WT/node_modules" "$WT"/apps/*/node_modules "$WT"/packages/*/node_modules; do
    if [ -e "$dir" ] || [ -L "$dir" ]; then
      say "bun install not used: ${dir#"$WT"/} already exists in this worktree, so it is left alone."
      return 1
    fi
  done
  # Read right before the claims and armed right after them, so the setting is only ever put back by a
  # run that was about to start bun.
  hooks_path_guard || return 1
  claim_bun_targets || return 1
  HOOKS_RESTORE=$HOOKS_UNSET
  say "running bun install (time limit ${BUN_TIMEOUT}s)."
  start=$SECONDS
  run_bun "$bun"
  wait "$WATCHDOG_PID"
  rc=$?
  WATCHDOG_PID=''
  if [ "$rc" = 0 ]; then
    # DONE first: a stop that lands while the unused claims are given back must not take the accepted
    # install away with it. An empty slot left behind by such a stop is harmless.
    DONE=1
    release_unused_claims
    restore_hooks_path
    say "installed with bun install in $((SECONDS - start))s (nothing cloned, no npm install)."
    return 0
  fi
  case $rc in
    124) why="ran past its ${BUN_TIMEOUT}s limit" ;;
    125) why='finished but left node_modules empty' ;;
    *) why="exited with status $rc" ;;
  esac
  undo
  restore_hooks_path
  warn "bun install $why; removed what it made, so the clone path takes over."
  if [ -n "$LEFT" ]; then warn "could not remove, remove by hand: $(printf '%s' "$LEFT" | tr '\n' ' ')"; fi
  return 1
}

# 1. Environment.
SRC=$(cd -P -- "$ORCA_ROOT_PATH" 2>/dev/null && pwd -P) || skip "ORCA_ROOT_PATH is not a directory: $ORCA_ROOT_PATH"
WT=$(cd -P -- "$ORCA_WORKTREE_PATH" 2>/dev/null && pwd -P) || skip "ORCA_WORKTREE_PATH is not a directory: $ORCA_WORKTREE_PATH"
[ "$SRC" != "$WT" ] || skip 'this worktree is the primary checkout itself.'
# Way A goes first and needs nothing from the primary checkout. Way B takes over when it does not
# finish the job, and its own checks start here.
if bun_first; then exit 0; fi
[ "$("$UNAME" -s)" = Darwin ] || skip 'APFS clones need macOS.'
[ -d "$SRC/node_modules" ] && [ ! -L "$SRC/node_modules" ] ||
  skip "$SRC has no real node_modules directory (run npm ci there once)."
[ -f "$SRC/node_modules/.package-lock.json" ] ||
  skip "the install in $SRC/node_modules is not finished (no .package-lock.json)."
# npm writes this record last and an npm ci deletes it first, so its time says whether the install
# changed while this script ran. Read it now, before anything slow, and insist it is there.
install_stamp=$("$STAT" -f %m "$SRC/node_modules/.package-lock.json" 2>/dev/null)
[ -n "$install_stamp" ] || skip "could not read the time of $SRC/node_modules/.package-lock.json."
src_dev=$(device_of "$SRC/node_modules")
wt_dev=$(device_of "$WT")
{ [ -n "$src_dev" ] && [ "$src_dev" = "$wt_dev" ]; } ||
  skip 'the two checkouts are not on one volume, and a clone cannot cross volumes.'
on_apfs "$WT" || skip 'the worktree is not on APFS, where cp -c would make a full copy.'

# 2. Lockfile guard: the files must match (mkwt's rule) and so must the install.
{ [ -f "$SRC/package-lock.json" ] && [ -f "$WT/package-lock.json" ]; } ||
  skip 'package-lock.json is missing from one of the two checkouts.'
if ! cmp -s "$SRC/package-lock.json" "$WT/package-lock.json"; then
  skip "package-lock.json differs between $SRC ($(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo '?')) and this worktree ($(git -C "$WT" rev-parse --short HEAD 2>/dev/null || echo '?')), so cloned packages would be stale."
fi
command -v node > /dev/null 2>&1 || skip "node is not on PATH, so the install in $SRC cannot be checked against the lockfile."
behind=$(installed_vs_lockfile "$SRC" "$WT")
verdict=$?
case $verdict in
  0) ;;
  1) skip "the install in $SRC/node_modules does not match package-lock.json: $behind. Run npm ci in $SRC once so new worktrees can clone it." ;;
  *) skip "could not compare the install in $SRC/node_modules with package-lock.json: $behind." ;;
esac

# 3. Targets: the root node_modules plus each workspace's, where the workspace exists here too.
TARGETS='node_modules'$'\n'
for dir in "$SRC"/apps/*/node_modules "$SRC"/packages/*/node_modules; do
  { [ -d "$dir" ] && [ ! -L "$dir" ]; } || continue
  rel=${dir#"$SRC"/}
  # mkdir and cp follow a link, so a workspace that is a link here, or sits under apps or packages
  # when that is a link, would get its clone outside the worktree.
  if [ -L "$WT/${rel%%/*}" ] || [ -L "$WT/${rel%/node_modules}" ]; then
    say "not cloning $rel: it would land outside this worktree, because a link is on its path."
  elif [ -d "$WT/${rel%/node_modules}" ]; then
    TARGETS=$TARGETS$rel$'\n'
  else
    say "not cloning $rel: that workspace does not exist in this worktree."
  fi
done
# The targets become the positional parameters, so the loops below need no here-string.
old_ifs=$IFS
IFS=$'\n'
set -f
# shellcheck disable=SC2086
set -- $TARGETS
set +f
IFS=$old_ifs
for rel in "$@"; do
  if [ -e "$WT/$rel" ] || [ -L "$WT/$rel" ]; then
    skip "$rel already exists in this worktree, so it is left alone."
  fi
done

# 4. No link may leave the worktree. Checked on the source, which writes nothing.
leaving=''
for rel in "$@"; do
  found=$(escaping_links "$SRC/$rel" "$WT/$rel")
  [ -z "$found" ] || leaving=$leaving$found$'\n'
done
[ -z "$leaving" ] || skip "these links would point outside this worktree: $(printf '%s' "$leaving" | head -n 5 | tr '\n' ';')"

# 5. Clone, then look at the result itself.
START=$SECONDS
for rel in "$@"; do
  # mkdir fails if anything is already there (an install an agent started since step 3), so the
  # path is recorded as ours only when this call made it, and cp never copies into someone else's.
  mkdir -- "$WT/$rel" 2> /dev/null || fail "$rel appeared in this worktree while setup was running."
  PLACED=$PLACED$rel$'\n'
  "$CP" -c -R "$SRC/$rel/" "$WT/$rel" || fail "cp -c could not clone $rel."
  # The claimed directory is new; give it the source directory's own mode and time. This is only for
  # fidelity: cp keeps file times but gives every subdirectory the current time (checked).
  { touch -r "$SRC/$rel" "$WT/$rel" && chmod "$("$STAT" -f %Lp "$SRC/$rel")" "$WT/$rel"; } ||
    fail "could not copy the mode and time of $rel."
done
now_stamp=$("$STAT" -f %m "$SRC/node_modules/.package-lock.json" 2>/dev/null)
{ [ -n "$now_stamp" ] && [ "$now_stamp" = "$install_stamp" ]; } ||
  fail "$SRC/node_modules changed while it was being cloned."
leaving=''
for rel in "$@"; do
  { [ -d "$WT/$rel" ] && [ ! -L "$WT/$rel" ]; } || fail "$rel is not a real directory after cloning."
  found=$(escaping_links "$WT/$rel" "$WT/$rel")
  [ -z "$found" ] || leaving=$leaving$found$'\n'
done
[ -z "$leaving" ] || fail "these cloned links point outside this worktree: $(printf '%s' "$leaving" | head -n 5 | tr '\n' ';')"

DONE=1
say "cloned $# node_modules directories from $SRC in $((SECONDS - START))s (copy-on-write, no npm install)."
say 'no symlink in them points outside this worktree (judged by the link text).'
exit 0

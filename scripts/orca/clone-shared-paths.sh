#!/usr/bin/env bash
# Orca worktree setup (orca.yaml, scripts.setup): give a new worktree the primary checkout's
# node_modules as APFS clones, so it can typecheck and test with no npm install.
#
# Orca sets two variables for setup hooks:
#   ORCA_ROOT_PATH      the primary checkout. Only ever read.
#   ORCA_WORKTREE_PATH  the new worktree. The only place this script writes.
#
# Cloned: node_modules, apps/*/node_modules, packages/*/node_modules.
#
# Why clones and not symlinks: a symlinked node_modules resolves its workspace links (@gogocash/*,
# gogocash-api) back into the primary checkout. A clone keeps those links relative, so they resolve
# to this worktree's own packages. The script checks the link text on every run instead of assuming.
#
# Why the explicit APFS test: `cp -c` clones when it can and silently makes a full physical copy
# when it cannot (checked on an ExFAT volume), which would cost gigabytes instead of metadata.
#
# In order. Everything before step 5 is a skip that writes nothing:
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
# A skip or a failure leaves the worktree exactly as Orca made it and exits 0, so an agent that
# waits for setup is never blocked by an optimisation. Misuse (variables unset) exits 2.
# It never writes outside ORCA_WORKTREE_PATH and never changes ORCA_ROOT_PATH.
set -u

# The system tools that decide whether a clone is real, by absolute path. A GNU coreutils earlier on
# PATH has no `cp -c` clone and no BSD `stat -f` or `df -T`, and would silently copy gigabytes. The
# tests point these at fakes through the ORCA_CLONE_* variables.
CP=${ORCA_CLONE_CP:-/bin/cp}
STAT=${ORCA_CLONE_STAT:-/usr/bin/stat}
DF=${ORCA_CLONE_DF:-/bin/df}
UNAME=${ORCA_CLONE_UNAME:-/usr/bin/uname}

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

# Remove what this run created. Only a real directory inside the worktree is ever removed, never a
# link, and only a path this script made with mkdir. No here-string: bash 3.2 backs one with a temp
# file, which cannot be created on a full disk, the likeliest reason a clone fails.
undo() {
  [ "$DONE" = 1 ] && return 0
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
trap undo EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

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

# 1. Environment.
[ "$("$UNAME" -s)" = Darwin ] || skip 'APFS clones need macOS.'
SRC=$(cd -P -- "$ORCA_ROOT_PATH" 2>/dev/null && pwd -P) || skip "ORCA_ROOT_PATH is not a directory: $ORCA_ROOT_PATH"
WT=$(cd -P -- "$ORCA_WORKTREE_PATH" 2>/dev/null && pwd -P) || skip "ORCA_WORKTREE_PATH is not a directory: $ORCA_WORKTREE_PATH"
[ "$SRC" != "$WT" ] || skip 'this worktree is the primary checkout itself.'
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
  if [ -d "$WT/${rel%/node_modules}" ]; then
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

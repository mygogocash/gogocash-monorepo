#!/usr/bin/env bash
# Orca worktree setup (orca.yaml, scripts.setup): prepare node_modules in a new worktree.
#
# Orca sets two variables for setup hooks:
#   ORCA_ROOT_PATH      the primary checkout. Only ever read.
#   ORCA_WORKTREE_PATH  the new worktree. The only place this script writes.
#
# Strategy (fast, disk-safe, never copies .env files):
#   1. If node_modules already exists in the worktree, leave it alone and exit 0.
#   2. On macOS, try APFS copy-on-write cloning via scripts/orca/clone-shared-paths.sh from the
#      first candidate whose package-lock.json is byte-identical to this worktree's:
#        a) ORCA_ROOT_PATH (the primary checkout)
#        b) the local nm donor (~/.cache/gogocash-nm-donor/main-current, if present)
#        c) another git worktree in the same repository (capped at 3 clone attempts)
#      clone-shared-paths.sh enforces APFS, same-volume, lockfile/install parity, symlink-escape
#      checks, and atomic rollback, and never copies .env* files.
#   3. If no candidate qualifies (e.g. a PR changing dependencies, or non-macOS), fall back to
#      `npm ci --no-audit --no-fund` using the npm version pinned in package.json `packageManager`
#      so `allowScripts` is enforced.
#
# Exit codes: 0 when node_modules is ready, 1 when fallback npm ci fails, 2 on invalid arguments.
set -u

HERE=$(cd -P -- "$(dirname -- "$0")" 2> /dev/null && pwd -P) || exit 2
CLONE_SCRIPT=${ORCA_SETUP_CLONE_SCRIPT:-$HERE/clone-shared-paths.sh}
UNAME=${ORCA_SETUP_UNAME:-/usr/bin/uname}
NPM=${ORCA_SETUP_NPM:-npm}
NPX=${ORCA_SETUP_NPX:-npx}
NODE=${ORCA_SETUP_NODE:-node}
MAX_CLONE_TRIES=${ORCA_SETUP_MAX_CLONE_TRIES:-3}
if [ "${ORCA_SETUP_DONOR_DIR+x}" = x ]; then
  DONOR_DIR=$ORCA_SETUP_DONOR_DIR
else
  DONOR_DIR=${HOME:-}/.cache/gogocash-nm-donor/main-current
fi

TAG='[orca-setup]'
say() { printf '%s %s\n' "$TAG" "$*"; }
warn() { printf '%s %s\n' "$TAG" "$*" >&2; }

if [ -z "${ORCA_ROOT_PATH:-}" ] || [ -z "${ORCA_WORKTREE_PATH:-}" ]; then
  warn 'ORCA_ROOT_PATH and ORCA_WORKTREE_PATH must be set (Orca sets both for setup hooks).'
  exit 2
fi

# An inherited GIT_DIR or GIT_WORK_TREE would point git worktree discovery at another checkout.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR

WT=$(cd -P -- "$ORCA_WORKTREE_PATH" 2> /dev/null && pwd -P) || {
  warn "ORCA_WORKTREE_PATH is not a directory: $ORCA_WORKTREE_PATH"
  exit 2
}
ROOT=$(cd -P -- "$ORCA_ROOT_PATH" 2> /dev/null && pwd -P) || ROOT=''

if [ -e "$WT/node_modules" ] || [ -L "$WT/node_modules" ]; then
  say 'node_modules already exists in this worktree; leaving it alone.'
  exit 0
fi

if [ ! -f "$WT/package.json" ] || [ ! -f "$WT/package-lock.json" ]; then
  say 'skipped: package.json or package-lock.json is missing from this worktree.'
  exit 0
fi

START=$SECONDS
TRIED=''
TRIES=0

has_usable_install() {
  [ -d "$WT/node_modules" ] && [ ! -L "$WT/node_modules" ] && [ -f "$WT/node_modules/.package-lock.json" ]
}

try_clone_from() {
  local raw=$1 cand
  [ -n "$raw" ] || return 1
  cand=$(cd -P -- "$raw" 2> /dev/null && pwd -P) || return 1
  [ "$cand" != "$WT" ] || return 1
  case $'\n'"$TRIED"$'\n' in
    *$'\n'"$cand"$'\n'*) return 1 ;;
  esac
  TRIED=$TRIED$cand$'\n'

  # Cheap pre-check before invoking clone-shared-paths.sh (which verifies everything again).
  {
    [ -d "$cand/node_modules" ] &&
    [ ! -L "$cand/node_modules" ] &&
    [ -f "$cand/node_modules/.package-lock.json" ] &&
    [ -f "$cand/package-lock.json" ] &&
    cmp -s "$cand/package-lock.json" "$WT/package-lock.json"
  } || return 1

  say "trying copy-on-write clone from $cand..."
  ORCA_ROOT_PATH=$cand ORCA_WORKTREE_PATH=$WT bash "$CLONE_SCRIPT" < /dev/null
  if has_usable_install; then
    return 0
  fi
  TRIES=$((TRIES + 1))
  return 1
}

clone_from_candidates() {
  [ "$("$UNAME" -s)" = Darwin ] || return 1
  [ -f "$CLONE_SCRIPT" ] || return 1

  if [ -n "$ROOT" ] && try_clone_from "$ROOT"; then
    return 0
  fi
  if [ "$TRIES" -lt "$MAX_CLONE_TRIES" ] && [ -n "$DONOR_DIR" ] && try_clone_from "$DONOR_DIR"; then
    return 0
  fi

  local wt_cand
  while IFS= read -r wt_cand; do
    [ "$TRIES" -lt "$MAX_CLONE_TRIES" ] || break
    if try_clone_from "$wt_cand"; then
      return 0
    fi
  done < <(git -C "$WT" worktree list --porcelain 2> /dev/null | sed -n 's/^worktree //p')

  return 1
}

install_with_npm_ci() {
  local current pinned raw_pm
  current=$("$NPM" --version 2> /dev/null) || {
    warn 'FAILED: npm is not on PATH.'
    return 1
  }
  raw_pm=$("$NODE" -e '
    const fs = require("fs");
    try {
      const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(typeof pkg.packageManager === "string" ? pkg.packageManager : "");
    } catch {}
  ' "$WT/package.json" 2> /dev/null)
  raw_pm=${raw_pm%%+*} # drop optional corepack hash suffix
  case $raw_pm in
    npm@[0-9]*)
      if printf '%s' "$raw_pm" | grep -Eq '^npm@[0-9]+(\.[0-9]+)*(-[0-9A-Za-z.-]+)?$'; then
        pinned=$raw_pm
      else
        pinned=npm@$current
      fi
      ;;
    *) pinned=npm@$current ;;
  esac

  if [ "$pinned" = "npm@$current" ]; then
    say "no lockfile-matching clone source found; running npm ci (npm $current)..."
    (cd "$WT" && "$NPM" ci --no-audit --no-fund) || return 1
  else
    say "no lockfile-matching clone source found; running npm ci with pinned $pinned (host has npm $current)..."
    (cd "$WT" && "$NPX" --yes "$pinned" ci --no-audit --no-fund) || return 1
  fi
}

if clone_from_candidates; then
  say "ready via copy-on-write clone in $((SECONDS - START))s."
  exit 0
fi

if ! install_with_npm_ci; then
  warn 'FAILED: fallback npm ci did not finish.'
  exit 1
fi

if ! has_usable_install; then
  warn 'FAILED: node_modules has no .package-lock.json after npm ci.'
  exit 1
fi

say "ready via npm ci in $((SECONDS - START))s."
exit 0

#!/usr/bin/env bash
#
# promote.sh — walk a commit up the GoGoCash promote chain with `git merge --ff-only`.
#
#   main -> preview -> production
#
# The fast-forward is the whole safety model: it is impossible to fast-forward
# a branch that has commits of its own, so a direct commit to `preview` or
# `production` makes the promote FAIL rather than silently rewriting the money
# branch. This script surfaces that failure readably instead of leaving a bare
# "fatal: Not possible to fast-forward, aborting." on the terminal.
#
# WHAT IT WILL NOT DO
#   - It never pushes. Promotion pushes are a human decision; the script prints
#     the exact push command and stops.
#   - It never forces, resets, rebases, or picks a merge strategy. If the
#     fast-forward is impossible the answer is to reconcile by hand.
#   - It never moves a local branch that has drifted from its remote.
#
# USAGE
#   ./scripts/promote.sh <preview|production|all> [--dry-run] \
#   npm run promote:preview
#   npm run promote:production
#   npm run promote:check                  # both lanes, read-only
#   npm run promote:preview -- --dry-run   # one lane, read-only
#
# EXIT CODES
#   0  promoted, or (in --dry-run) the lane is promotable
#   1  NOT promotable — branch, required checks, or trusted review blocked
#   2  usage error or unmet precondition (dirty tree, drifted local branch)
#
# See knowledge/delivery/deploy-lanes.md.
#
set -euo pipefail

REMOTE="${PROMOTE_REMOTE:-origin}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat <<'EOF'
Usage: ./scripts/promote.sh <lane> [options]

Lanes (the promote chain is main -> preview -> production):
  preview       fast-forward preview    to main
  production    fast-forward production to preview
  all           check every lane (requires --dry-run)

Options:
  --dry-run, --check   report promotability, merge nothing
  -h, --help           this message

This script never pushes and never forces. New commits require release-readiness
evidence; see docs/release-readiness.md.
EOF
}

# ── argument parsing ────────────────────────────────────────────────────────
LANE=""
DRY_RUN=0
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    preview | production | all)
      if [[ -n "$LANE" ]]; then
        echo "ERROR: multiple lanes given ('$LANE' and '$1')." >&2
        exit 2
      fi
      LANE="$1"
      shift
      ;;
    --dry-run | --check)
      DRY_RUN=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: unknown argument '$1'." >&2
      echo >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$LANE" ]]; then
  echo "ERROR: no lane given." >&2
  echo >&2
  usage >&2
  exit 2
fi

if [[ "$LANE" == "all" && "$DRY_RUN" -eq 0 ]]; then
  echo "ERROR: 'all' is a read-only check. Re-run with --dry-run, then promote" >&2
  echo "       one lane at a time so each fast-forward is a deliberate step." >&2
  exit 2
fi

# ── repo resolution ─────────────────────────────────────────────────────────
if ! ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"; then
  echo "ERROR: not inside a git repository." >&2
  exit 2
fi

g() { git -C "$ROOT" "$@"; }

source_for_lane() {
  case "$1" in
    preview) echo "main" ;;
    production) echo "preview" ;;
    *)
      echo "ERROR: no source branch defined for lane '$1'." >&2
      exit 2
      ;;
  esac
}

require_remote_branch() {
  local branch="$1"
  if ! g rev-parse --verify --quiet "refs/remotes/$REMOTE/$branch" >/dev/null; then
    echo "ERROR: $REMOTE/$branch does not exist." >&2
    echo "       The promote chain expects main, preview, and production on $REMOTE." >&2
    exit 2
  fi
}

check_release_readiness() {
  local source="$1"
  local commit
  commit="$(g rev-parse "$REMOTE/$source")"

  local readiness_args=(
    "$SCRIPT_DIR/release-readiness.mjs"
    --commit "$commit"
    --remote "$REMOTE"
  )
  echo
  echo "   checking release readiness for $commit ..."
  if ! node "${readiness_args[@]}"; then
    echo
    echo "   NOT PROMOTABLE: release-readiness evidence did not pass."
    return 1
  fi
  return 0
}

# Prints the lane report. Returns 0 if promotable, 1 if not.
check_lane() {
  local target="$1"
  local source
  source="$(source_for_lane "$target")"

  require_remote_branch "$source"
  require_remote_branch "$target"

  local counts target_only source_only
  counts="$(g rev-list --left-right --count "$REMOTE/$target...$REMOTE/$source")"
  target_only="$(echo "$counts" | cut -f1)"
  source_only="$(echo "$counts" | cut -f2)"

  echo "-- lane $source -> $target"
  printf '   %-24s %s\n' "$REMOTE/$source" "$(g rev-parse --short "$REMOTE/$source")"
  printf '   %-24s %s\n' "$REMOTE/$target" "$(g rev-parse --short "$REMOTE/$target")"

  if [[ "$target_only" -ne 0 ]]; then
    echo
    echo "   NOT PROMOTABLE: $REMOTE/$target is not an ancestor of $REMOTE/$source."
    echo "   $REMOTE/$target has $target_only commit(s) that $REMOTE/$source does not."
    echo "   $REMOTE/$source has $source_only commit(s) that $REMOTE/$target does not."
    echo
    echo "   'git merge --ff-only' will refuse this, by design. Someone committed"
    echo "   directly to $target instead of branching."
    echo
    echo "   Reconcile by hand: land those $target_only commit(s) back into main via a"
    echo "   normal PR, promote main -> preview, then re-run this lane. Do not"
    echo "   overwrite $target — those commits are only on $target."
    return 1
  fi

  if [[ "$source_only" -eq 0 ]]; then
    echo "   PROMOTABLE: already up to date — $target matches $source."
  else
    check_release_readiness "$source" || return 1
    echo
    echo "   PROMOTABLE: fast-forward of $source_only commit(s), $target -> $source."
  fi
  return 0
}

do_merge() {
  local target="$1"
  local source
  source="$(source_for_lane "$target")"

  local start_branch
  start_branch="$(g rev-parse --abbrev-ref HEAD)"

  # A local branch that has drifted from its remote would fast-forward to the
  # wrong base, so refuse instead of resetting it.
  if g rev-parse --verify --quiet "refs/heads/$target" >/dev/null; then
    if [[ "$(g rev-parse "refs/heads/$target")" != "$(g rev-parse "refs/remotes/$REMOTE/$target")" ]]; then
      echo "ERROR: local '$target' differs from $REMOTE/$target." >&2
      echo "       Reconcile it yourself; this script will not move a drifted branch." >&2
      exit 2
    fi
  else
    g branch --quiet --track "$target" "$REMOTE/$target"
  fi

  echo
  echo "   checking out $target ..."
  g checkout --quiet "$target"
  # shellcheck disable=SC2064  # start_branch is intentionally expanded now.
  trap "git -C '$ROOT' checkout --quiet '$start_branch'" EXIT

  g merge --ff-only "$REMOTE/$source"

  echo
  echo "== promoted =="
  echo "   local '$target' now points at $(g rev-parse --short "$target")."
  echo "   Nothing was pushed. To publish the promote, run:"
  echo
  echo "       git push $REMOTE $target"
  echo
}

# ── main ────────────────────────────────────────────────────────────────────
echo "== GoGoCash promote =="
echo "   remote=$REMOTE lane=$LANE dry_run=$DRY_RUN"

if [[ "$DRY_RUN" -eq 0 ]]; then
  if [[ -n "$(g status --porcelain)" ]]; then
    echo "ERROR: working tree is not clean — commit or stash first." >&2
    echo "       A promote checks out '$LANE'; uncommitted changes would follow it there." >&2
    exit 2
  fi
fi

echo "   fetching $REMOTE ..."
g fetch --quiet --prune "$REMOTE"
echo

failed=0
if [[ "$LANE" == "all" ]]; then
  for lane in preview production; do
    check_lane "$lane" || failed=1
    echo
  done
else
  check_lane "$LANE" || failed=1
fi

if [[ "$failed" -ne 0 ]]; then
  echo "== promote blocked ==" >&2
  exit 1
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo
  echo "(dry run — nothing was merged and nothing was pushed)"
  exit 0
fi

do_merge "$LANE"

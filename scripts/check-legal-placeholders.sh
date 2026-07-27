#!/usr/bin/env sh
# Block unresolved Thai-legal drafting markers (‹‹…››) in shippable paths.
# Drafts under docs/legal/thai-alignment/ may keep placeholders until counsel fills.
#
# Usage:
#   scripts/check-legal-placeholders.sh              # scan staged apps/ + packages/
#   scripts/check-legal-placeholders.sh --paths PATH # scan given paths (tests)
set -eu

MARKER='‹‹'
fail=0

scan_file() {
  path=$1
  case "$path" in
    apps/*|packages/*) ;;
    *) return 0 ;;
  esac

  if [ ! -f "$path" ] && ! git cat-file -e ":$path" 2>/dev/null; then
    return 0
  fi

  if git cat-file -e ":$path" 2>/dev/null; then
    content=$(git show ":$path")
  else
    content=$(cat "$path")
  fi

  if printf '%s\n' "$content" | grep -q "$MARKER"; then
    printf '[check-legal-placeholders] BLOCKED: unresolved ‹‹…›› in %s\n' "$path" >&2
    fail=1
  fi
}

if [ "${1:-}" = "--paths" ]; then
  shift
  for path in "$@"; do
    scan_file "$path"
  done
else
  # Staged shippable files only (fast; matches pre-commit intent).
  # shellcheck disable=SC2039
  files=$(git diff --cached --name-only --diff-filter=ACMR -z | tr '\0' '\n')
  for path in $files; do
    [ -n "$path" ] || continue
    scan_file "$path"
  done
fi

if [ "$fail" -ne 0 ]; then
  printf '\033[31m[check-legal-placeholders] unresolved drafting placeholders — commit blocked.\033[0m\n' >&2
  printf '[check-legal-placeholders] Fill or remove ‹‹…›› before staging apps/ or packages/ files.\n' >&2
  printf '[check-legal-placeholders] Counsel drafts under docs/legal/thai-alignment/ are exempt.\n' >&2
  exit 1
fi

exit 0

#!/usr/bin/env bash
# One run of the restart test (#6342): the writer in the background, the
# restarter in the foreground, then SIGTERM to the writer and the checker.
#
#   NEON_PROJECT_ID=<spike project id> NEON_ENDPOINT_ID=<ep-...> \
#   NEON_API_KEY_FILE=<file> NEON_DATABASE_URL_FILE=<file> \
#   ./run.sh <label> [--restarts <n>]
#
# The key and the connection string are read from the two files, each into
# the environment of the one process that needs it, never onto a command line.
# The logs and run files go to out/ (ignored by git). Nothing here prints them.
set -euo pipefail
set +x

label="${1:?usage: run.sh <label> [--restarts <n>]}"
shift
cd "$(dirname "$0")"
mkdir -p out
: "${NEON_PROJECT_ID:?}" "${NEON_ENDPOINT_ID:?}" "${NEON_API_KEY_FILE:?}" "${NEON_DATABASE_URL_FILE:?}"
export NEON_PROJECT_ID NEON_ENDPOINT_ID

# On a Mac, keep the machine awake while this script runs: an idle sleep
# during the first pooled run stalled the writer for 44 s (RESULTS.md).
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -is -w "$$" &
fi

NEON_DATABASE_URL="$(cat "$NEON_DATABASE_URL_FILE")" \
  node writer.mjs --label "$label" >"out/$label-writer.log" 2>&1 &
writer=$!
sleep 10
if ! kill -0 "$writer" 2>/dev/null; then
  echo "writer exited during setup; see out/$label-writer.log" >&2
  exit 1
fi

restarter_exit=0
NEON_API_KEY="$(cat "$NEON_API_KEY_FILE")" \
  node restarter.mjs --label "$label" "$@" >"out/$label-restarter.log" 2>&1 || restarter_exit=$?

kill -TERM "$writer"
writer_exit=0
wait "$writer" || writer_exit=$?

checker_exit=0
NEON_DATABASE_URL="$(cat "$NEON_DATABASE_URL_FILE")" \
  node checker.mjs --label "$label" >"out/$label-checker.log" 2>&1 || checker_exit=$?

echo "restarter=$restarter_exit writer=$writer_exit checker=$checker_exit"
[ "$restarter_exit" -eq 0 ] && [ "$writer_exit" -eq 0 ] && [ "$checker_exit" -eq 0 ]

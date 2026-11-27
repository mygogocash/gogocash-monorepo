#!/usr/bin/env bash
# gate.sh <pr>...  Print each PR's head sha and the state of its `CI / CI gate`
# check run on that exact head: "completed success", "in_progress null",
# "completed failure", or "none" when the gate has not started. A gh call that
# fails prints "ERROR ..." for that PR instead, never "none".
# Only gate runs from the apps in .depot/check-run-apps.json count (this
# checkout's list), never 219785, Depot Code Access, which every job token can
# write as. Gate runs from other apps only print "none (not from an accepted
# app: <ids>)". Every gate run on the head is read: one from an accepted app
# that failed or is still running is the one printed. A list that cannot be
# read or used prints ERROR for every PR.
#
# Exit: 0 when every PR was read, 2 on a usage error or when any PR or its check
# runs could not be read.
# Env: CARD_REPO (default mygogocash/gogocash-monorepo), CARD_GH_USER (default KunanonJ).
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"   # zsh and sh: rerun under bash
set -uo pipefail

[ $# -ge 1 ] || { echo "usage: gate.sh <pr>..." >&2; exit 2; }
R=${CARD_REPO:-mygogocash/gogocash-monorepo}
# The token goes to gh calls only, never into the environment.
TOK=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) || TOK=""
ghk() { if [ -n "$TOK" ]; then GH_TOKEN="$TOK" gh "$@"; else gh "$@"; fi; }
ROOT=$(cd -P "$(dirname "$0")" && pwd)/../../../..
APPS=$(jq -ce '.acceptedCheckApps | select(type == "array" and length > 0 and all(.[]; type == "number" and . == floor and . > 0 and . != 219785))' \
  "$ROOT/.depot/check-run-apps.json" 2>/dev/null) || APPS=""

rc=0
for pr in "$@"; do
  case "$pr" in ''|*[!0-9]*) echo "$pr ERROR not a PR number"; rc=2; continue;; esac
  [ -n "$APPS" ] || { echo "$pr ERROR no usable accepted check-run app list in .depot/check-run-apps.json"; rc=2; continue; }
  H=$(ghk pr view "$pr" --repo "$R" --json headRefOid --jq .headRefOid) || { echo "$pr ERROR could not read the PR"; rc=2; continue; }
  # filter=all and every page: a re-run does not hide an earlier gate run.
  G=$(ghk api --paginate "repos/$R/commits/$H/check-runs?filter=all&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | {status, conclusion, app: .app.id} | tojson' \
    | jq -rs --argjson apps "$APPS" '[.[] | select(.app as $id | any($apps[]; . == $id))] as $r
      | if ($r | length) > 0
        then (first($r[] | select(.status != "completed" or .conclusion != "success")) // $r[0]) | "\(.status) \(.conclusion)"
        elif length > 0 then "none (not from an accepted app: \([.[].app | tostring] | unique | join(", ")))"
        else "none" end') \
    || { echo "$pr $H ERROR could not read the check runs"; rc=2; continue; }
  echo "$pr $H $G"
done
exit "$rc"

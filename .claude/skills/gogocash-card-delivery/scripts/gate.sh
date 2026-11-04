#!/usr/bin/env bash
# gate.sh <pr>...  Print each PR's head sha and the state of its `CI / CI gate`
# check run on that exact head: "completed success", "in_progress null",
# "completed failure", or "none" when the gate has not started. A gh call that
# fails prints "ERROR ..." for that PR instead, never "none".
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

rc=0
for pr in "$@"; do
  case "$pr" in ''|*[!0-9]*) echo "$pr ERROR not a PR number"; rc=2; continue;; esac
  H=$(ghk pr view "$pr" --repo "$R" --json headRefOid --jq .headRefOid) || { echo "$pr ERROR could not read the PR"; rc=2; continue; }
  # filter=latest drops superseded reruns; per_page=100 keeps the gate on page 1.
  G=$(ghk api "repos/$R/commits/$H/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | "\(.status) \(.conclusion)"') \
    || { echo "$pr $H ERROR could not read the check runs"; rc=2; continue; }
  G=$(printf '%s\n' "$G" | head -1)
  echo "$pr $H ${G:-none}"
done
exit "$rc"

#!/usr/bin/env bash
# gate.sh <pr>...  Print each PR's head sha and the state of its `CI / CI gate`
# check run on that exact head: "completed success", "in_progress null",
# "completed failure", or "none" when the gate has not started.
#
# Env: CARD_REPO (default mygogocash/gogocash-monorepo), CARD_GH_USER (default KunanonJ).
set -uo pipefail

[ $# -ge 1 ] || { echo "usage: gate.sh <pr>..." >&2; exit 2; }
R=${CARD_REPO:-mygogocash/gogocash-monorepo}
tok=$(gh auth token --user "${CARD_GH_USER:-KunanonJ}" 2>/dev/null) && [ -n "$tok" ] && export GH_TOKEN="$tok"
unset tok

for pr in "$@"; do
  H=$(gh pr view "$pr" --repo "$R" --json headRefOid --jq .headRefOid) || { echo "$pr ERROR could not read the PR"; continue; }
  # filter=latest drops superseded reruns; per_page=100 keeps the gate on page 1.
  G=$(gh api "repos/$R/commits/$H/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | select(.name=="CI / CI gate") | "\(.status) \(.conclusion)"' | head -1)
  echo "$pr $H ${G:-none}"
done

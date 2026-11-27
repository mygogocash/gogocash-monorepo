---
name: gogocash-depot-ci
description: >
  Run, debug, and trust GoGoCash CI. Use when CI is red, a check is queued,
  someone mentions GitHub Actions, Depot workflows, pre-push, CI gate, or
  "rerun the workflow". Native Depot CI in .depot/workflows is the scheduler;
  GitHub Actions product jobs are retired.
---

# Native Depot CI (not GitHub Actions)

Canonical: [knowledge/delivery/ci-workflows.md](../../../knowledge/delivery/ci-workflows.md),
[docs/depot.md](../../../docs/depot.md).

## Source of truth

- Workflows: `.depot/workflows/*.yml` (project `8jr212srbj`, org `rf185j2sr5`).
- Active `.github/workflows/*.yml` live under `_retired/`. Do not add product
  jobs there.
- Branch protection does **not** enforce required checks (GitHub Free private).
  `.githooks/pre-commit` and `.githooks/pre-push` are load-bearing.

## Merge gate

The check that must exist and **pass on the PR head SHA** is **`CI / CI gate`**
from an app in `.depot/check-run-apps.json`. A run of that name from any other
app does not count: any Depot job token can post one as app 219785.
"Every listed check is green" is not enough if the gate never started.

```bash
gh pr view <n> --json headRefOid,mergeable,mergeStateStatus
.claude/skills/gogocash-card-delivery/scripts/gate.sh <n>
```

Read the gate with the pinned reader `gate.sh`, never by name from
`statusCheckRollup` or `check-runs?filter=latest`. It prints
`<n> <head-sha> <status> <conclusion>` for the gate on that exact head. It
reads every gate run there from the REST check runs (`filter=all`, every page),
counts only the apps in that list, and prints an accepted run that failed or
is still running. `none` means the gate has not started, or only another app
posted one; `ERROR` means the read failed, never a pass. It reads the list in
the checkout that holds the script: for a PR that changes the list, run it from
a checkout of `main`.

`gh run list` is mostly Dependabot `dynamic` runs. Depot jobs report as GitHub
**check runs**, not classic Actions runs. Debug with:

```bash
depot ci workflow list --org rf185j2sr5 --repo mygogocash/gogocash-monorepo --sha <prefix> -o json
depot ci logs <attempt-id> --org rf185j2sr5
depot ci diagnose --org rf185j2sr5 --workflow <workflow_id>
```

SKIPPED path-filtered jobs are success-equivalent. FAILURE, ERROR, CANCELLED,
TIMED_OUT, STARTUP_FAILURE, STALE are not.

## CI did not start

Some pushes start no CI at all. On 16 Nov 2026, #6620, #6628, #6643 and #6647
each had 0 check runs on their head an hour after the push. Waiting does not
help, and there is no run to re-run. Check before you wait:

```bash
gh api "repos/mygogocash/gogocash-monorepo/commits/<sha>/check-runs" --jq .total_count
```

If it prints `0` a few minutes after the push, push a new head. Either run
`gh pr update-branch <n>` (GitHub merges `main` into the branch), or push the
merge of `origin/main` the PR needs anyway (`gogocash-ship-pr` section 4).
Each time this happened, the new head's CI started.

## What each workflow is for

| File | When | Role |
| --- | --- | --- |
| `ci.yml` | PR/`main` | Path-filtered typecheck/lint/tests. One `ci-gate`. |
| `devsecops.yml` | PR + deploy branches | Gitleaks/Semgrep/Trivy + release-readiness aggregate. |
| `images.yml` | push `preview`/`production` | Bake → Trivy exact digest → GHCR lane tags + preview app repin. |
| `pre-deploy-verify.yml` | push `preview`/`production` | Railway identity + acceptance smoke. |
| `perf-budgets.yml` | push `preview`; PR that changes `package-lock.json` or the budgets | Builds customer web + admin, fails a size over `perf-budgets.json` (#3359). Not a release gate. |
| `promote.yml` | `main` push / dispatch | Auto preview; human production. |
| `posthog-control-plane.yml` | manual | Plan/apply analytics. Personal keys never go to Railway. |
| `e2e-preview.yml` | push `preview` / daily / manual | **Advisory** Playwright against `preview.gogocash.co`. A red or warning run never blocks merge or promotion. |

PR `ci.yml` does **not** run `next build`, `expo export`, Mongo e2e, or EAS.

## Local equivalent

`.githooks/pre-push` mirrors the PR gate (path-filtered). Bypass only with
`--no-verify` when the founder explicitly accepts it. Contract tests:
`node --test scripts/ci-workflows.test.mjs`.

## Secrets on Depot

GHCR publish needs Depot secret `GHCR_TOKEN` (PAT `write:packages`).
`GITHUB_TOKEN` cannot auth to ghcr.io on Depot CI. Promote/automerge pushes
use `GH_AUTOMATION_PAT`, never the app token (app-token merges can suppress
downstream workflows).

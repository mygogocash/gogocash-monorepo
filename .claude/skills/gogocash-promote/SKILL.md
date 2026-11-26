---
name: gogocash-promote
description: >
  Merge a green PR and walk it main → preview → production on
  mygogocash/gogocash-monorepo. Use when the user says merge, promote, ship
  to preview, ship to production, or "if CI pass merge then promote". Encodes
  the ff-only lane chain, Depot Promote dispatch, and what promote:status
  SLEEPING actually means.
---

# Promote chain: main → preview → production

Canonical policy: [knowledge/delivery/deploy-lanes.md](../../../knowledge/delivery/deploy-lanes.md).
This skill is the **procedure**. Do not force-push `preview` or `production`.

## Merge a PR

The PR is a Draft until this step, and its branch must contain `origin/main`.
Run the stale-base check in `gogocash-ship-pr` section 4 **before** you wait
for the gate: if the branch is behind, merge `origin/main` and push first, so
the gate you wait for runs on the new head.

Wait until **`CI / CI gate` is SUCCESS** on the **exact head SHA**: poll
`.claude/skills/gogocash-card-delivery/scripts/gate.sh <n>` until it prints
`completed success`. It counts only gate runs from the apps in
`.depot/check-run-apps.json` and prints an accepted run that failed or is still
running. A run of that name from any other app does not count (any Depot job
token can post one as app 219785), and `none` or `ERROR` is never a pass.
SKIPPED siblings are fine. FAILURE/ERROR/CANCELLED/TIMED_OUT are not. Do not
merge while the gate is QUEUED or IN_PROGRESS.

Run the stale-base check again right before `gh pr ready <n>` (chained with
`&&`, as in ship-pr section 4), then merge, and `gh pr ready <n> --undo` if the
merge does not land.

House merge is **squash**, bound to the checked SHA:

```bash
gh pr merge <n> --squash --match-head-commit <40-hex-head>
```

If the worktree is dirty with unrelated files, merge via the API instead of
`gh pr merge` (that command may check out `main` and clash with local WIP):

```bash
gh api -X PUT repos/mygogocash/gogocash-monorepo/pulls/<n>/merge \
  -f merge_method=squash \
  -f sha=<40-hex-head>
```

**Interim rule (26 Nov 2026; revisit this paragraph after probe 6):** no
`automerge` label until Fronk's Depot step and probe 6 are both done
(`.depot/workflows/README.md`, "Secrets (Depot CI settings)"). Until then, keep
the PR a Draft and merge it through the Rule 30 routine (rule 30 in
`.claude/skills/gogocash-founder-decisions/SKILL.md`: a PR merges once its
reviews are clean and the full routine passes). Automerge stays a feature.
Label `automerge` is the standing "squash when green" instruction
(`.depot/workflows/automerge.yml`). Since 26 Nov 2026 (#7077) a pull request no
longer starts it: `main`'s copy sweeps every open labelled PR every 30 minutes
(and on a manual dispatch on `main`), so the merge comes up to about half an
hour after the gate passes. It skips drafts until they are marked ready, and
checks only the head, not the base. So, once the label is allowed again:
stale-base check, `gh pr ready`, then the label.
Do not also push the feature branch onto `preview`.

Squash-merging a **lane-reconcile** PR that must restore orphan commits is
the exception — that needs a true merge commit. See deploy-lanes
"Squash merges and promote ancestry".

## Preview (automatic, hourly)

`Promote / Auto-promote main to preview` runs on a schedule, **not** on main
pushes (batched hourly since 11 Nov 2026 to cut Depot cost): cron
`17 * * * *` in `.depot/workflows/promote.yml`, which is UTC, so 17 minutes
past every hour in ICT too. Each run walks main's first-parent line (newest
30) and fast-forwards `preview` to the newest commit that passes
`node scripts/release-readiness.mjs --strict`. A commit whose CI is still
running is passed over until the next run. So preview can lag main by up to
about an hour, and the production job below accepts only a SHA that is
already on preview.

When the founder wants it sooner (his word: it is a promote), run the job's
check for main's tip by hand, away from :17. Unlike the job, this tries only
the tip: if the tip is not release-ready, stop and let the hourly run pick
the newest ready commit. Push from a worktree whose HEAD is that main commit,
so `.githooks/pre-push` finds nothing changed against main and skips; never
`--no-verify`. Keep the braces in `"${SHA}:refs/..."`: in zsh `$SHA:r` is a
history modifier and eats the `r`.

Run it as one bash script so the first failed step stops it (`set -e`): a
failed readiness or ancestor check must never reach the push.

```bash
set -euo pipefail
git fetch origin main preview
SHA=$(git rev-parse origin/main)
node scripts/release-readiness.mjs --strict --commit "$SHA"   # RELEASE READY, or stop
git merge-base --is-ancestor origin/preview "$SHA"            # fast-forward only, or stop
git worktree add --detach "/tmp/promote-${SHA}" "$SHA"
trap 'git worktree remove "/tmp/promote-${SHA}"' EXIT            # also on a failed push
git -C "/tmp/promote-${SHA}" push origin "${SHA}:refs/heads/preview"
git ls-remote origin refs/heads/preview                        # proof: equals SHA
```

Then wait for `Pre-deploy verify / Verify deploy is healthy` to succeed on
that SHA. It runs on every push to preview (no path filter), and the
production job refuses a SHA without a successful run. Read it in preview's
block of `npm run promote:status`: its `Pre-deploy verify` line must read
`success` (`absent` means it has not run yet). That script and the production
job count only runs from the apps in `.depot/check-run-apps.json`; a run of
that name from any other app does not count. A later preview push
cancels a run in progress. Do **not** push while the scheduled run is working
(around :17): both are fast-forwards, but the race wastes a lane chain.

Local fallback (prints push; does **not** push):

```bash
npm run promote:preview   # git merge --ff-only; then a human git push
```

## Production (always human-triggered)

After `origin/preview` is the SHA you reviewed **and**
`Pre-deploy verify / Verify deploy is healthy` is SUCCESS on that SHA, read
from the accepted apps only, as in the preview section (`npm run promote:status`):

```bash
depot ci dispatch --org rf185j2sr5 \
  --repo mygogocash/gogocash-monorepo \
  --workflow promote.yml --ref main \
  --input production_from_preview_sha=<40-hex-preview-sha> \
  -o json
```

The job re-checks: preview still at that SHA, production is an ancestor,
`--strict` release-readiness, a successful Pre-deploy verify run on that SHA,
then pushes `refs/remotes/origin/preview` to `refs/heads/production`: a
fast-forward, never forced.

Before dispatching, list what production gains
(`gh api repos/mygogocash/gogocash-monorepo/compare/<production>...<preview>`)
and name it to the founder, including other people's merges.

After dispatching, prove each step yourself:

1. Watch `depot ci status <run_id> --org rf185j2sr5 -o json` until it finishes,
   and confirm `git ls-remote origin refs/heads/production` equals the preview
   SHA. A finished job is not proof; the branch is.
2. Wait for the production push's own workflows on that SHA (`images.yml`,
   `pre-deploy-verify.yml`, `production-smoke.yml`, `devsecops.yml`) to finish
   with no failures. Count only check runs from the apps in
   `.depot/check-run-apps.json`; production's block of `npm run promote:status`
   reads the checks it lists that way.
3. Outside in: `https://api.gogocash.co/health` is 200;
   `https://app.gogocash.co/env-manifest.json` `commit` is the new SHA; public
   offer lists carry no raw partner links; a direct `POST /admin/login` is
   refused with `ADMIN_FORWARDER_REQUIRED`. Admin's manifest sits behind
   Cloudflare Access (302 from outside).
4. Cron services build from `production` too. Railway MCP `describe-service`
   (variable names only, never `list-variables`) shows each one's
   `latestDeployment` after the push; `mongo-backup` runs at 00:00 ICT.

`npm run promote:production` is the local equivalent and also **does not push**.

## What actually deploys

| Push | Effect |
| --- | --- |
| `preview` | GitHub-sourced `gogocash-api-preview` / `gogocash-admin-preview`. App preview moves only when Images **repins** the scanned GHCR digest. |
| `production` | Railway production API/admin/mobile watch branch `production`. |

There is **no `staging` branch**. Staging hostnames are the `preview` git branch.

`GET https://api.gogocash.co/offer/deployment-proof` is **503 on production by
design**. Use `/health` plus `env-manifest.json` `commit`.

## Status

```bash
npm run promote:status
npm run railway:lane-check:all
```

- **SLEEPING** on a preview service is Railway idle, not a failed deploy.
- `images.yml` is path-filtered: read its `on.push.paths` (the apps,
  `packages`, the root `package.json` and lockfile, the bake and deployment
  files, among others) before calling an absent Images run legitimate; a
  lockfile-only SHA does get one. `pre-deploy-verify.yml` is **not** filtered: it
  runs on every push to preview and production, and the production promote
  refuses a SHA without a successful run. Required on every tip: `CI gate` and
  `Release readiness · DevSecOps`, from the apps in `.depot/check-run-apps.json`
  only (`npm run promote:status` and `release-readiness.mjs --strict` read them
  that way); a run of either name from any other app does not count.
- API/admin staying on an older Railway commit after an **app-only** SHA is
  expected (no source change for those services).

If `promote:check` is NOT PROMOTABLE, reconcile **through `main`**. Never
force-overwrite a money-path branch.

## Rollback

Nothing in the promote chain rewinds a lane, and a rollback is a production
change: the founder's word first.

1. **Roll forward (default).** Revert the bad commit on `main` through a PR
   (review, `CI / CI gate` read with `gate.sh <n>` as in "Merge a PR"), then
   promote it through preview to production as above. Both lanes keep moving
   by fast-forward.
2. **Contain fast.** Restore the recorded previous app-web image digest, or
   redeploy the previous known-good deployment of the affected Railway service
   ([depot-railway-image-cutover](../../../docs/depot-railway-image-cutover.md),
   "Rollback (production)"). The `production` branch does not move, so step 1
   still follows.

Do **not** rewind the `production` branch. It is a force push, which
`deploy-lanes.md` and the rule above ("never force-overwrite a money-path
branch") forbid, and it fixes nothing: the bad commit is still on `main` and
`preview`, so the next promote ships it again. Containment is step 2; the fix
is step 1.

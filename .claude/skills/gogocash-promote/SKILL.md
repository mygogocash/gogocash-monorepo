---
name: gogocash-promote
description: >
  Merge a green PR, walk it main → preview → production on
  mygogocash/gogocash-monorepo, and run a production release on Cloudflare
  (Workers and Containers, Neon PostgreSQL). Use when the user says merge,
  promote, ship to preview, ship to production, release, deploy the API or the
  worker, or "if CI pass merge then promote". Encodes the ff-only lane chain,
  what a push deploys and what only a manual dispatch deploys, the
  founder-gated production release order, and how to prove which commit each
  part of production runs.
---

# Promote chain: main → preview → production

Canonical policy: [knowledge/delivery/deploy-lanes.md](../../../knowledge/delivery/deploy-lanes.md)
(parts of it still describe the Railway era; the live stack is in
[production-cutover-status](../../../knowledge/delivery/production-cutover-status.md)).
This skill is the **procedure**. Do not force-push `preview` or `production`.

Since the 9-10 Dec 2026 cutover, production runs on Cloudflare Workers and
Containers with Neon PostgreSQL 19, and the Railway API services are deleted.
An instruction that names Railway in an old ticket is history: see the last
section, and do not follow it.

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
merge while the gate is QUEUED or IN_PROGRESS. The gate is not the only thing a
merge waits for: CodeRabbit on that head and `Release readiness · DevSecOps` are
in `gogocash-ship-pr` section 4, "Wait only for the checks a merge needs".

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
`automerge` label until the founder's Depot step and probe 6 are both done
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
the exception, because that needs a true merge commit. See deploy-lanes
"Squash merges and promote ancestry".

## What a push deploys, and what only a dispatch deploys

A push moves part of the stack. The rest moves only when someone dispatches a
workflow. Read this before you tell anyone something "is on preview" or "is on
production".

| Lane | Web | Admin | API | Cloudflare Workers |
| --- | --- | --- | --- | --- |
| preview | `preview.gogocash.co` | `admin-preview.gogocash.co` | `api-preview.gogocash.co` | `gogocash-customer-web-preview`, `gogocash-admin-preview`, `gogocash-api-preview` |
| production | `app.gogocash.co` | `admin.gogocash.co` | `api.gogocash.co` | `gogocash-customer-web`, `gogocash-admin`, `gogocash-api`, and `gogocash-worker` (the crons, no public HTTP) |

| Event | Effect |
| --- | --- |
| Push to `preview` or `production` | `cloudflare-workers.yml` redeploys the **web and admin Workers**, and only when the push touches their paths (the `on.push.paths` list in that file; its plan job narrows it to admin or web). `pre-deploy-verify.yml` runs on **every** push. `images.yml` and the migration workflow run only for their own paths. |
| Push to `preview` | Also applies pending **preview** migrations (`postgres-migrate.yml`, when migration files changed). |
| Push to `production` | Same Workers. Migrations: a **drift check only**, and only when the push changes a migration path (the migrations folder, the migration scripts or the workflow file). It applies nothing, and fails when migrations in the branch are not yet applied to the database. A push that changes none of those paths starts no check, so it says nothing about pending migrations. |
| Dispatch `cloudflare-api-container.yml` | The only thing that deploys a container: the API (`lane=preview` or `lane=production`) or the worker (`lane=worker`). A push never does. |
| Dispatch `postgres-migrate.yml` from `main` | A production migration: `mode=dry-run`, then `mode=apply`. |
| Dispatch `promote.yml` | Runs only the production job: it moves the `production` branch to a preview SHA. It deploys nothing by itself. |

Consequences:

- A green push to `preview` says nothing about the API. The preview API
  container runs whatever was last dispatched, which can be many merges old.
  The same holds for the production API and the worker.
- `images.yml` still builds and scans GHCR images (`gogocash-app-web`,
  `gogocash-api`) and moves lane tags. The Cloudflare lanes do not run them:
  the container workflow builds its own image from `apps/api/Dockerfile` and
  pushes it to the Cloudflare registry.
- A Worker serving an older commit than the lane tip is normal after a push
  that touched none of its paths ("Prove what runs"). A value set on a Worker
  reaches its container only if its name is on the forwarded list ("Container
  environment").

## Preview (automatic, hourly)

`Promote / Auto-promote main to preview` runs on a schedule, **not** on main
pushes (batched hourly since 11 Nov 2026 to cut Depot cost): cron
`17 * * * *` in `.depot/workflows/promote.yml`, which is UTC, so 17 minutes
past every hour in ICT too. Each run walks main's first-parent line (newest
30) and fast-forwards `preview` to the newest commit that passes
`node scripts/release-readiness.mjs --strict`. A commit whose CI is still
running is passed over until the next run. So preview can lag main by up to
about an hour, and the production job below accepts only a SHA that is
already on preview. The preview job runs only on the schedule; a dispatch of
`promote.yml` runs only the production job.

A push to `preview`, by the job or by hand, redeploys the preview web and admin
Workers when their paths changed, and applies preview migrations when migration
files changed. It does **not** deploy the preview API container: that is step 1
of the production release below.

When the founder asks for preview sooner (that is a promote), run the job's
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
production job refuses a SHA without a successful run. Count only runs from the
apps in `.depot/check-run-apps.json`; a run of that name from any other app
does not count. Read it with the check-run reader in "Status". A newer push
does **not** cancel an older SHA's run: the concurrency group includes the SHA.
Do **not** push while the scheduled run is working (around :17): both are
fast-forwards, but the race wastes a lane chain.

`images.yml` fails with `preview SHA must exactly match origin/main` when a
preview push is not main's tip any more when its Resolve step runs. A merge to
`main` from about :12 past the hour until that hour's Images run has resolved
does it: the scheduled run either passes the new tip over (its CI is still
running) or main moves after the push. It heals at the next hourly run, and
nothing in it deploys the API. Keep `main` quiet in that window when a release
is in flight.

Local fallback (prints push; does **not** push):

```bash
npm run promote:preview   # git merge --ff-only; then a human git push
```

## Production release (Cloudflare)

A production release is several separate actions, and every one of them
changes preview or production. **Each step below needs the founder's explicit
go, asked for that step, with the exact SHA and the exact command.** A go for
one step is not a go for the next, and a bare "yes" to a list of options is no
go. Do not dispatch anything on a stale go: if the SHA, the lane, or the state
you described changed, ask again.

### Before step 1

1. **Positions.** `git fetch origin main preview production`, then
   `git rev-parse origin/main origin/preview origin/production` and
   `git rev-list --left-right --count origin/production...origin/preview`
   (the first number must be 0, the second is what the release adds). List what
   production gains
   (`gh api repos/mygogocash/gogocash-monorepo/compare/<production>...<preview>`)
   and name it to the founder, other people's merges included.
2. **Which parts move.** `git diff --name-only origin/production..<preview-sha>`.
   A change under `apps/api/**`, `packages/**`, the root `package.json` or
   `package-lock.json`, or `.npmrc` (Pre-deploy verify's own API filter) changes
   the image, so both containers need a deploy. A new file under
   `apps/api/src/data-access/postgres/migrations/` means step 2 will have
   something to apply. Step 2 runs on every release even when this diff shows no
   such file: a migration an earlier release left pending is not in this diff.
   The web and admin Workers follow the push by themselves, when their paths
   changed.
3. **Quiet main.** Step 4 needs `origin/main` to equal `origin/production`, and
   the hourly promote moves preview at :17. Ask for no merges to `main` during
   the window.

### Order

**Step 1 (needs the founder's go). Deploy the preview API from `preview`, and
check it.**

```bash
depot ci dispatch --org rf185j2sr5 \
  --repo mygogocash/gogocash-monorepo \
  --workflow cloudflare-api-container.yml --ref preview \
  --input lane=preview \
  -o json
```

Do this only when `origin/preview` is the SHA you mean to release; the run
deploys the tip of the ref it runs on. Confirm the run's SHA (see "Dispatching
container deploys"). The workflow tests and builds the image, deploys, and
checks the live preview API; on a failed check it rolls back to the previous
Worker version by itself. Then prove it yourself:
`https://api-preview.gogocash.co/health` must answer `200`, and its header
`x-gogocash-container-worker-commit` and `revision` in
`https://api-cf-preview.gogocash.co/offer/deployment-proof` (the commit the API
process started with) must both equal the full `origin/preview` SHA ("Prove what
runs"), and the `postgres-migrate.yml` run on the preview push, if one ran, is
green. This is the proof that the API runs the commit. Pre-deploy verify is not.

**Step 2 (needs the founder's go, and a second go when something is pending).
Check the production migrations with a dry run, and apply what it lists as
pending.** Run this on **every** release, before Promote, so the new Workers
never run ahead of the schema. A release that adds no migration file can still
meet a pending one: a migration an earlier release left behind is not in this
release's diff, and the push to `production` starts the drift check only when it
changes a migration path. The dry run is the one check that always runs.
Migrations stay compatible with the code that is still running (expand, then
contract), because the old API keeps serving until step 4.

The workflow runs from `main` and applies every migration that is pending in
`main`'s tree when the run starts. It compares only the database target with
`confirm_target`, never the commit or the list of files, and an applied
migration is not undone. So this procedure, not the workflow, binds the apply to
the release you described:

1. **`main` holds no migration the release lacks.** This must print nothing. A
   file listed here would reach production although it is not in the release:

   ```bash
   git fetch origin main
   git diff --name-only <preview-sha> origin/main -- apps/api/src/data-access/postgres/migrations
   ```

   If it prints a file, stop and tell the founder: those commits either go
   through preview first (restart from step 1) or the release waits.
2. **Dry run, on every release.** Note `git rev-parse origin/main` as
   `<main-sha>`, then:

   ```bash
   depot ci dispatch --org rf185j2sr5 \
     --repo mygogocash/gogocash-monorepo \
     --workflow postgres-migrate.yml --ref main \
     --input lane=production --input mode=dry-run \
     -o json
   ```

   The dry run reads production with the owner credential, so it needs its own
   go. Confirm the run is on `<main-sha>` ("Dispatching container deploys").
   Read its log: it prints the `target` (`<host>/<database>`), every migration
   file with its status (`applied`, `pending` or `changed`) and the counts. It
   fails on any changed or missing record but **passes with files pending**, so
   a green run does not mean there is nothing to apply: read `pending`. Show the
   founder the target and the pending files, or that none are pending.
3. **Compare what is pending with the release.** List the migration files the
   release adds:

   ```bash
   git diff --name-only origin/production..<preview-sha> -- apps/api/src/data-access/postgres/migrations
   ```

   - Nothing pending: there is nothing to apply, even when the release adds a
     file (it shows as `applied` when it was run by hand, for example). Report
     the dry run as PASS with its counts and go on to Promote.
   - Every pending file is one that command printed: go on to the apply. A file
     it printed that is not pending was applied already.
   - A pending file that command did not print, an earlier release's migration
     that never reached production: stop and tell the founder, naming the files.
     The apply would run them too, because it runs everything pending in
     `main`'s tree. Whether to apply them now or hold the release is the
     founder's call.
4. **Apply**, only when the dry run listed pending files, on a go that names that
   exact target and those files. The check is chained to the dispatch, so the
   apply cannot run on a `main` that moved after the dry run:

   ```bash
   git fetch origin main \
     && test "$(git rev-parse origin/main)" = <main-sha> \
     && depot ci dispatch --org rf185j2sr5 \
          --repo mygogocash/gogocash-monorepo \
          --workflow postgres-migrate.yml --ref main \
          --input lane=production --input mode=apply \
          --input confirm_target=<host>/<database-from-the-dry-run> \
          -o json
   ```

   If the test fails, nothing is dispatched: the dry run no longer describes
   what an apply would do, so go back to 1. Confirm the apply run is on
   `<main-sha>`, and when it finishes check that its log applied exactly the
   files the dry run listed.

The workflow runs only from `main`, refuses `apply` when `confirm_target` is not
the dry run's target, and re-runs the dry run after applying: pending, changed
and missing must all read 0. Each file runs in one transaction with its record
row, under the runner's advisory lock
(`apps/api/src/data-access/postgres/migration-runner.ts`).

- **Credential check.** The production lane needs the Depot secret
  `POSTGRES_PRODUCTION_MIGRATE_URL` (the unpooled owner connection string,
  scoped to `postgres-migrate.yml`). On 12 Dec 2026 it did not exist, so the
  dry run fails in its first step with `Missing Depot secret
  POSTGRES_PRODUCTION_MIGRATE_URL ...`. That failure is the check: do not list
  Depot secrets to look. Adding the secret is a credential change and is the
  founder's. While it is missing no dry run can run, so production's migration
  state is **unchecked**, for a release that adds a migration file and for one
  that does not. Tell the founder, report the check as SKIPPED, never PASS, and
  leave the choice to them: add the secret, read
  `SELECT name, sha256 FROM public.schema_migrations ORDER BY name` themselves
  and compare both columns with the migration files at `<preview-sha>`, the
  commit this release promotes, or accept an unchecked state for this release.
  Read those files from git, not from a local checkout that may be behind: a
  checkout that lacks a migration preview added would show it as neither
  pending nor changed.

  ```bash
  git ls-tree -r --name-only <preview-sha> -- apps/api/src/data-access/postgres/migrations
  git show <preview-sha>:<path of one file> | shasum -a 256
  ```

  The runner records the SHA-256 hex of each file's bytes, so that hash is the
  value to match: a name with another hash is a changed file, a file with no row
  is pending, a row with no file is missing. Names alone miss a file edited
  after it was applied, so without the hash comparison the check stays SKIPPED.
- **By hand (only on the founder's explicit choice for this release).** The
  founder used it on 12 Dec 2026 for migration 0067. One transaction on the
  production Neon database, with the statements in this order:
  `SELECT pg_advisory_xact_lock(7449918508075475316)` (the runner's key, so a
  runner and a hand run exclude each other), `SET LOCAL ROLE gogocash_migrator`
  (that role owns the production tables, so the file must run as it; the
  project owner role may switch to it), `SELECT set_config('search_path',
  'public', true)`, the file's statements unchanged, then
  `INSERT INTO public.schema_migrations (name, sha256) VALUES ('<NNNN_slug.sql>', '<sha-256 hex of the file>')`.
  Before: check that only that file is pending, and that the SHA-256 matches
  preview's record of the same file. After: check the record count, the
  columns it adds, and the owner of any index it adds. This path skips the
  runner's guards, so state the file, the target and the hash to the founder
  before running it.

**Step 3 (needs the founder's go). Promote.** Dispatch the production job of
`promote.yml` with the preview SHA you tested in step 1:

```bash
depot ci dispatch --org rf185j2sr5 \
  --repo mygogocash/gogocash-monorepo \
  --workflow promote.yml --ref main \
  --input production_from_preview_sha=<40-hex-preview-sha> \
  -o json
```

The job re-checks: the value is 40 hex characters, preview is still at that SHA
(it refuses a SHA preview has moved past: the hourly promote can do that, so
restart from step 1 for the new tip or ask the founder), production is an
ancestor, `--strict` release-readiness, and every `Pre-deploy verify` check run
on that SHA from the accepted apps is completed and successful, all attempts
included, with at least one present. A run still in progress blocks it, and so
does one failed attempt. Then it pushes `refs/remotes/origin/preview` to
`refs/heads/production`: a fast-forward, never forced. If production already
equals the SHA it exits 0 straight after the preview check, before the
ancestor, readiness and Pre-deploy verify checks, so that green run proves none
of them. Run `node scripts/release-readiness.mjs --strict --commit <sha>` and
read the Pre-deploy verify rows yourself ("Status") before step 4.

After dispatching, prove each step yourself:

1. Watch `depot ci status <run_id> --org rf185j2sr5 -o json` until it finishes,
   and confirm `git ls-remote origin refs/heads/production` equals the preview
   SHA. A finished job is not proof; the branch is.
2. Wait for the production push's own workflows on that SHA to finish with no
   failures: `pre-deploy-verify.yml`, `production-smoke.yml`, `devsecops.yml`,
   and `cloudflare-workers.yml`, `images.yml` and `postgres-migrate.yml` when
   their paths changed. Count only check runs from the apps in
   `.depot/check-run-apps.json`. The SHA now has a `Pre-deploy verify` run from
   the preview push and one from the production push: wait for both, as
   "Status" explains. A migration drift check that fails here means step 2 was
   skipped or did not finish. An absent one proves nothing: it starts only for a
   push that changes a migration path, and step 2's dry run is the check that
   always runs.
3. If the promoted range touched web or admin paths, confirm a
   `cloudflare-workers.yml` run exists for the production SHA. How Depot
   evaluates `on.push.paths` for a multi-commit fast-forward is not documented
   in this repo, so an absent run is a finding to report, not something to
   assume away. Its manual dispatch (`lane=production`, `target=...`) runs from
   `main` or `production` and needs the founder's go.

`npm run promote:production` is the local equivalent and also **does not push**.

**Step 4 (needs the founder's go, once per container). Deploy the production
API container, then the worker container.** Two dispatches, each with its own
go. Both run from `main` (why: "Watch-outs"), and the workflow checks only the
name of the ref: a run on `main` deploys whatever `main` holds when it starts.
So each dispatch is chained to a check that `main` still equals `production`, in
one command, so that no merge can land between the check and the dispatch. Ask
for no merges to `main` until both deploys are proved.

The API first:

```bash
git fetch origin main production \
  && test "$(git rev-parse origin/main)" = "$(git rev-parse origin/production)" \
  && depot ci dispatch --org rf185j2sr5 \
       --repo mygogocash/gogocash-monorepo \
       --workflow cloudflare-api-container.yml --ref main \
       --input lane=production --input keep_warm=true \
       -o json
```

If the test fails, nothing is dispatched: `--ref main` would ship commits nobody
promoted. Stop and tell the founder. After a dispatch, confirm the run's SHA as
"Dispatching container deploys" describes.

`keep_warm=true` is required. Without it the deploy empties the 4-minute
keep-warm cron and the API container goes cold.

Then, only after that run has finished, its checks and your proof pass, and the
founder has given the second go, the worker, chained to the same check:

```bash
git fetch origin main production \
  && test "$(git rev-parse origin/main)" = "$(git rev-parse origin/production)" \
  && depot ci dispatch --org rf185j2sr5 \
       --repo mygogocash/gogocash-monorepo \
       --workflow cloudflare-api-container.yml --ref main \
       --input lane=worker --input enable_crons=true \
       -o json
```

`enable_crons=true` is required. Without it the deploy pins `CRON_ENABLED=false`
and every production cron stops. The worker is always keep-warm.

**Deploying the worker moves money.** It runs the production crons, among them
scheduled reward payouts and scheduled admin point grants (every minute) and,
since #9046, the rewarded-ad settlement sweep (every 10 minutes). Say so when
you ask for that go.

**Step 5. Health and smoke checks (read-only, no go needed).** Run the commands
in "Prove what runs" for the API, the worker (after its first keep-warm tick) and
the web Worker, and read the result of Pre-deploy verify and
`production-smoke.yml` on the production SHA. The API and the web Worker pass
only with HTTP `200` as well as the SHA in the header: the API controller answers
`503` with the same header when it cannot start the container.
Report each check as PASS, FAIL or SKIPPED, with the command, as in the repo's
handoff format. The worker status read proves the Worker version and a started
container, not worker health or the process version. Report worker health as
SKIPPED, with that reason, unless the founder supplies the Worker log evidence
described in "Prove what runs", and the process version and the scheduler
liveness as SKIPPED unless the founder supplies the heartbeat reads described
there. Never PASS any of them from the status alone, and never PASS health or a
cron job's success from the heartbeat.

### Dispatching container deploys

The one workflow, `cloudflare-api-container.yml`, covers all three lanes.

| Input | Values | Notes |
| --- | --- | --- |
| `lane` | `preview`, `production`, `worker` | Default `preview`. Picks the Worker and its container: `gogocash-api-preview`, `gogocash-api`, `gogocash-worker`. |
| `keep_warm` | `true` or `false` | Default `false`. `true` for the production API (step 4); the worker is always keep-warm. |
| `enable_crons` | `true` or `false` | Default `false`. `true` for `lane=worker` (step 4); no effect on other lanes. |

- **Ref.** Lane `worker` runs from `main` or `production`; the other lanes run
  from `main` or the lane's own branch. Runs of one lane share a concurrency
  group and never cancel each other. The deploy builds the tip of the ref it
  runs on at dispatch time.
- **Confirm the run's SHA right after dispatch** (the same read works for a
  migration run). `cloudflare-api-container.yml` and `postgres-migrate.yml`
  check the name of the ref, never the commit it points at, so this read is a
  safeguard and not a guard. The dispatch prints a run id. Then
  `depot ci run list --org rf185j2sr5 --repo mygogocash/gogocash-monorepo --trigger workflow_dispatch --sha <first 12 hex of the approved SHA> --status queued --status running --status finished --status failed --status cancelled -o json`
  must list that run. Name every status: the default shows only queued and
  running runs, so a run that has already ended would be missing and look like
  a run on another commit. If the run shows up only without `--sha` (the same
  command with that flag dropped), it is on another commit: cancel it at once if
  it is still queued or running
  (`depot ci cancel <run_id> --org rf185j2sr5`) and tell the founder. The deploy
  (or the SQL) starts only after the tests, the image build or the dependency
  install, so an early cancel stops it before anything changes. A run that was
  already past that point may have deployed: read "Prove what runs" and report
  what is live.
- **What it does.** Tests `@gogocash/api-container`, builds
  `apps/api/Dockerfile` on Depot, pushes the image to the Cloudflare registry,
  records the previous Worker version and deploys. Then it checks the live
  host: the commit (status endpoint and response header), `/health`,
  `/health/ready` (`postgres` up), `/legal-documents/readiness`, and
  `/offer/deployment-proof` (200 on preview, 503 on production). The worker
  must report `role: worker` and `running: true`, and refuse public HTTP with
  `404 WORKER_HTTP_DISABLED`. A failed check rolls back to the recorded version
  (only when one existed). The worker check reads only those fields, so it can
  pass before the old worker process is replaced, and for a worker whose
  process is not healthy ("Prove what runs").
- **A missing secret** stops the first step with `Missing required Cloudflare
  secret: ... (scoped to cloudflare-api-container.yml)`. It is a Depot setting
  and the founder's: do not work around it.

### Container environment

- Every container deploy pins `CRON_ENABLED` (`true` only for the worker with
  `enable_crons=true`, otherwise `false`), `TELEGRAM_POLLER_ENABLED=false` on
  every container including the worker (`enable_crons` does not change it, and
  which service should own the poller is an open decision, see the root
  `README.md`), `SCHEDULER_LOCK_ENABLED=1`, the container role, and
  `WORKER_COMMIT` (the commit being deployed). Change those in the workflow, not
  by hand.
- Other values: the container receives only the names on
  `CONTAINER_FORWARDED_ENV_KEYS` in
  [`packages/api-container/src/config.ts`](../../../packages/api-container/src/config.ts),
  and only when the value is a non-empty string. One secret is forwarded
  outside that list: the withdrawal signing key named in
  `API_ONLY_PAYOUT_SIGNING_KEYS` in the same file. It goes to the `api` role
  only, never to the worker, and not while the forwarded `WITHDRAWALS_ENABLED`
  or `WITHDRAWAL_SETTLEMENTS_ENABLED` reads `false`. Any other name that is not
  on the list never arrives, whatever you set on the Worker; adding a name is a
  code change that takes effect with the next container deploy. The controller
  fingerprints the whole forwarded environment, that key included, and restarts
  a running container when it changes, so a new value for an already forwarded
  secret takes effect without a deploy
  ([postgres-access-and-rotation](../../../docs/runbooks/postgres-access-and-rotation.md)).
  Runtime secrets live on the Worker (`wrangler secret put`), never in Depot.

## Prove what runs

Prove each part of production separately. Run the checks yourself; a finished
workflow is not proof, the live response is. `<sha>` is the full 40-hex SHA.

| Part | Read | Expect |
| --- | --- | --- |
| Production API container | the status line and the header `x-gogocash-container-worker-commit` on `https://api.gogocash.co/health` | `200` and `<sha>` (a `503` carries the same header, below) |
| Preview API container | the status line and the same header on `https://api-preview.gogocash.co/health`, and `revision` on `https://api-cf-preview.gogocash.co/offer/deployment-proof` | `200` with the preview SHA in the header, and the preview SHA in `revision`, after step 1 |
| Worker container | `GET https://worker-cf-prod.gogocash.co/__container/status`, read after the first keep-warm tick that follows the deploy (below) | `role` `worker`, `running` true and `workerCommit` `<sha>`: a started container on the deployed Worker version, not proof of health or of the process (below) |
| Customer web Worker | the status line and the header `x-gogocash-worker-commit` on `https://app.gogocash.co/`, and `commit` in `/env-manifest.json` | `200` and the tip, or an older commit with no watched path changed (the Worker adds the header to error responses too) |
| Admin Worker | `commit` in `/env-manifest.json`; from outside it is a 302 to Cloudflare Access | read it from the `cloudflare-workers.yml` run, which checks it with the Access service token |

```bash
curl -sS -D - -o /dev/null https://api.gogocash.co/health | grep -iE '^(HTTP/|x-gogocash-container-worker-commit:)'
curl -sS "https://worker-cf-prod.gogocash.co/__container/status?cb=$(date -u +%s)" | jq '{role, running, workerCommit, bootCount, lastStartedAt}'
curl -sS -D - -o /dev/null https://app.gogocash.co/ | grep -iE '^(HTTP/|x-gogocash-worker-commit:)'
curl -sS https://app.gogocash.co/env-manifest.json | jq -r .commit
```

- **What the commit proof shows.** The header and `workerCommit` both come from
  the `WORKER_COMMIT` the deploy set on the Worker, so they name the deployed
  Worker version, not the process inside the container. The controller
  (`packages/api-container/src/container-controller.ts`) decides when the
  process catches up:
  - A request proxied to the API container (`/health`, any API route) first runs
    `ensureReady`. It compares the container's fingerprint (image digest,
    commit and forwarded env) with the new one, and destroys and restarts a
    stale container before the request is served. So a `200` with the header on
    a proxied read after the deploy comes from a current process. If
    `ensureReady` fails, or the container's environment is incomplete, the
    controller answers `503` (`CONTAINER_UNAVAILABLE`, or
    `CONTAINER_ENV_INCOMPLETE` with the missing keys) and still sets the same
    header, so a header without a `200` proves only the Worker version: report
    the API check as FAIL. The deploy pins `API_CONTAINER_POOL_SIZE` to 1, so
    there is one API instance to reach.
  - `GET /__container/status` never starts or replaces a container, and the
    worker container refuses public HTTP, so only its keep-warm tick (every 4
    minutes) runs `ensureReady`. That is where a stale worker process is
    replaced: the controller compares the fingerprint it stored in the Durable
    Object's storage, which survives a restart of the controller, with the new
    one, and destroys and restarts the container when they differ. After one
    successful tick the process matches the deploy. The status shows little of
    that. `bootCount` and `lastStartedAt` live in the controller's memory, so
    they read 0 and null again after any restart of the controller, which can
    come after the tick. And `running` only says a container exists:
    `ensureReady` records `lastStartedAt` and stores the fingerprint before it
    waits for the health probe, and a probe that times out leaves the container
    running and is tried again on the next tick. So until the first tick after
    the deploy the status can read `running: true` with the new `workerCommit`
    while the old process still runs, and it reads the same for a worker that
    never became healthy. The deploy workflow's own check reads only `role`,
    `running` and `workerCommit` (and the refusal of public HTTP), so it passes
    in both cases. Wait for the next tick and a minute to boot, then read the
    status again:
    - `role` `worker`, `running` true and `workerCommit` `<sha>` prove the
      Worker version and a started container, nothing more: not that the
      process is healthy, and not that it is the new one.
    - A `lastStartedAt` later than the end of the run's deploy step proves the
      process was replaced after the deploy, still not that it is healthy. A
      null or older value proves nothing either way and is not a failed
      release.
    - The process version and whether the scheduler that runs the crons is
      alive, read from something other than the controller, come from the
      worker's own heartbeat. While it owns the crons the worker upserts one row
      of the Postgres table `scheduler_heartbeats` every 30 seconds
      (`apps/api/src/ops-alert/scheduler-heartbeat.writer.ts`): `id` is the
      service name of the process that wrote it (`gogocash-worker` for the
      production worker), `beat_at` the last beat and `boot_at` when this
      process started. The production worker runs with the scheduler lock on,
      so a new process beats only once it holds the lock (a 60 second lease):
      allow two minutes after it boots. It is a read of production data, so ask
      the founder to run it, read-only, as two statements. The worker's row:
      `SELECT id, boot_at, beat_at, now() AS read_at FROM public.scheduler_heartbeats WHERE id = 'gogocash-worker'`
      and every other row:
      `SELECT id, boot_at, beat_at, now() AS read_at FROM public.scheduler_heartbeats WHERE id <> 'gogocash-worker' ORDER BY beat_at DESC`
      One read shows only the last beat: the writer never deletes its row, so a
      process that stopped just after a beat still leaves a recent one, under
      the worker's `id` or any other. Ask for both statements twice, at least a
      minute apart. A worker row whose `beat_at` advanced between the two reads
      (it moves every 30 seconds), with the same `boot_at` later than the end of
      the deploy step, shows a replaced process that owns the crons and reaches
      Postgres. No worker row, or a `beat_at` that is older than two minutes or
      did not advance between the reads (once the process has had two minutes to
      boot), is a FAIL for the scheduler. With one read only, report the
      scheduler liveness as SKIPPED. A row under another `id` whose `beat_at`
      advanced between the two reads is a second service running the crons:
      report it, and never count it as evidence for the worker. A row that did
      not advance is what a stopped service leaves behind, not a finding. A row
      that appears only in the second read has no earlier `beat_at` to compare:
      take a third read at least a minute after the second and apply the same
      test, and until then report the check for that row as SKIPPED. With one
      read only, report the check for a second service as SKIPPED, and name any
      row under another `id` whose `beat_at` is within two minutes of
      `read_at`.
    - **The heartbeat is not worker health, and not job success.** The writer
      checks that this process owns the crons and writes to Postgres. It never
      calls the container's `/health` listener, so a worker whose listener hangs
      can keep beating. It takes no result from any cron job either, so a rising
      `beat_at` shows a live scheduler, not that a job ran or succeeded. The
      listener is reached by the controller's own probe: every keep-warm tick
      (the cron runs every 4 minutes) and every restart waits for `GET /health`
      to answer 2xx within the 60 second ready timeout, and a tick
      where that fails ends with the error `Scheduled warmup failed (...)`. So
      the evidence for the listener is Cloudflare's logs of the `gogocash-worker`
      Worker: at least one tick after the deploy, and none of them failed. The
      deploy workflow sets `observability.enabled` in the Worker's generated
      config, so Workers Logs list each cron run under its schedule, and
      `wrangler tail gogocash-worker` streams the Worker's console and exception
      logs live. The repo does not show how a failed tick prints, so the founder
      reads what the logs show; the founder owns that read.
    - Cloudflare's own record of the application's instances
      (`wrangler containers instances <application id>`, or the dashboard) is a
      second source for "started after the deploy" and says nothing about
      health. The repo does not say which fields it carries, so read what it
      prints.
    - Report worker health PASS only with that log evidence. Without it, report
      it as SKIPPED, with that reason, never PASS from the heartbeat or the
      status. Report the scheduler liveness PASS only with two worker-row reads
      that show `beat_at` advancing, SKIPPED without them, and never as proof
      that a cron job ran or succeeded. The process version needs the worker
      row's `boot_at`, a `lastStartedAt` later than the deploy step, or the
      Cloudflare record; with none of them it is SKIPPED too.
    - Redeploying a commit that is already live replaces nothing, so there
      `lastStartedAt` may stay as it was.
  - `revision` in `/offer/deployment-proof` is the commit the API process was
    started with, so it is process-level proof. The API serves it on preview
    only: production answers 503 by design, so production has the header read
    above and nothing finer.
- `GET https://api.gogocash.co/offer/deployment-proof` is **503 on production by
  design**. The preview API answers 200 with `gogocash.deployment-revision.v1`.
  The container direct hosts, `https://api-cf-prod.gogocash.co` and
  `https://api-cf-preview.gogocash.co`, serve the same status and header.
- **Workers and the path filter.** A web or admin Worker that serves an older
  commit than the tip is correct when nothing it watches changed. It proves the
  Worker is current when this exits 0 and prints no path, with `<served>` the
  commit it reports (the manifest gives 12 characters; git accepts them):

  ```bash
  git cat-file -e "<served>^{commit}" \
    && git diff --name-only <served>..<tip> -- apps/admin apps/app packages \
      scripts/deployment/common.mjs scripts/deployment/public-build-config.mjs \
      scripts/worker-deploy-gate.mjs scripts/setup-git-hooks.mjs \
      package.json package-lock.json .npmrc .depot/workflows/cloudflare-workers.yml
  echo "exit=$?"
  ```

  A non-zero exit means the check did not run, and its empty output is not a
  pass: `git` prints the error to stderr and lists nothing. The usual cause is a
  checkout that lacks the served commit, typically a shallow one
  (`git rev-parse --is-shallow-repository` prints `true`). Fetch the history
  (`git fetch --unshallow origin main`, or `git fetch origin main` in a full
  clone) and run it again. This is the union of the admin and web lists; if it
  prints a path, read the narrower per-Worker filters in the plan job of
  `cloudflare-workers.yml` before you call a Worker stale.
- Also outside in: public offer lists carry no raw partner links, and
  `POST /admin/login` made directly is refused with `ADMIN_FORWARDER_REQUIRED`.
  The acceptance step of Pre-deploy verify probes the refusal on every push, so
  read its result instead of posting to production by hand.

### What Pre-deploy verify checks, and what it does not

`Pre-deploy verify / Verify deploy is healthy` runs on every push to preview
and production. It checks that the lane is **healthy**, not that it runs the
pushed commit.

- Checks: `/health` returns 200 with `status: ok`, no Railway header, and the
  container commit header **present**; `/health/ready` reports `postgres: up`;
  production `/offer/deployment-proof` is 503; `/legal-documents/readiness` is
  ready; the read-only acceptance smoke (`scripts/railway-acceptance.sh`, a
  file name kept from the Railway era; it probes the Cloudflare hosts); on
  production, the public source-map gate; and the customer web Worker commit
  (`scripts/worker-deploy-gate.mjs --verify-live`) **only when** the Depot
  variable `WORKER_PREVIEW_URL` or `WORKER_PRODUCTION_URL` is set. Otherwise the
  step logs `WORKER_ORIGIN_URL not set; skipping` and passes. Read that step's
  log to see which happened.
- Does not check: that the API header **equals** the pushed SHA (a container
  deployed weeks ago passes); that the worker container is up or on that commit;
  the admin Worker's commit; or that a container was deployed at all. Its
  "Verify changed Cloudflare surfaces" step only prints which surfaces the
  push changed.
- So a preview Pre-deploy verify that goes green seconds after a push says
  nothing about the API. Step 1 is the proof.

## Watch-outs

- **Never dispatch `pre-deploy-verify.yml` by hand on a commit you mean to
  promote.** Promote reads every Pre-deploy verify run on the SHA, all attempts,
  and refuses when any failed. A manual run must use `--ref main` (any other
  ref fails at once), takes `expected_sha`, always checks the preview lane, and
  waits up to about nine minutes for the preview web app's manifest commit to
  equal the SHA, which never happens when the push did not rebuild the web
  Worker. So one hand-dispatched run can block a SHA for good. On 12 Dec 2026 a
  hand run with `--ref preview` failed at once and cost that hour's build. The
  step 1 deploy already proves the API runs the commit.
- **Container deploys run from `main`, and only while `main` equals
  `production`.** The workflow's own guard allows `--ref production`, and that is
  the safe ref: `production` moves only by Promote, so a run on it can only build
  a promoted commit. It failed on 12 Dec 2026 at its first step (run
  `fszhr4t3g2`), because the Depot secret variant that holds
  `CLOUDFLARE_CONTAINERS_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for this workflow
  was scoped to `main` and `preview` (the workflows README says `main`,
  `preview` and `production`). The 11 Dec release also deployed the API from
  `main`. Until the founder widens that scope, a run on `main` is the only
  option, and nothing in the workflow checks that `main` is promoted: it
  compares the name of the ref, never the commit. The chained check in step 4,
  the run-SHA read after the dispatch and a quiet `main` are then the only
  guards, so ask the founder to widen the scope. Do not change Depot settings
  yourself.
- **Hourly promote.** `promote.yml` moves preview at :17 UTC. Promote refuses a
  SHA preview has moved past: restart from step 1 for the new tip, or ask the
  founder. Keep `main` quiet from about :12 past the hour until that run's
  Images step has resolved (see "Preview").
- **No ALL GREEN from `promote:status` today.** See "Status".
- **Telegram poller.** It is pinned off on every container deploy, the worker
  included. Do not "fix" that in a release.
- **Admin sits behind Cloudflare Access.** A 302 to `cloudflareaccess.com` from
  outside is correct. Do not try to bypass it.
- **Credentials.** Never list or read Depot, GitHub, Cloudflare or Expo secrets,
  names included. A missing credential is reported, never created: that is a
  credential change and the founder's.

## Status

`npm run promote:status` and `npm run railway:lane-check:all` read Railway
service rows through `scripts/railway-lane-check.mjs`. The services are
deleted, so those rows cannot read: from the code (not run when this was
written), the script then reports ATTENTION and exits 1, and cannot print ALL
GREEN until it is changed. Its lane-gap lines, its `app serves commit ...` line
(STALE is expected when no web path changed) and its check lines are still
meaningful. Do not run `railway:lane-check*`. Take the verdict from direct
reads:

```bash
git fetch origin main preview production
git rev-parse origin/main origin/preview origin/production
git rev-list --left-right --count origin/production...origin/preview
node scripts/release-readiness.mjs --strict --commit <sha>
gh api "repos/mygogocash/gogocash-monorepo/commits/<sha>/check-runs?filter=all" --paginate \
  --jq '.check_runs[] | select(.name | test("Pre-deploy verify|CI gate|Release readiness")) | [.id, .app.id, .name, .status, .conclusion, .started_at, .details_url] | @tsv'
```

`filter=all` keeps an earlier failed attempt visible; `latest` hides it. Keep
only rows whose app id is in `.depot/check-run-apps.json`.

**A row does not say which push made it.** A SHA that went to `preview` and then
to `production` has a `Pre-deploy verify` run from each push, with the same name
from the same app. A passing preview run is no evidence about the production
push, and a running production run beside a passing one is still running. So
count runs, not names: after a Promote, production evidence needs at least two
`Pre-deploy verify` rows on the SHA, none queued or in progress, all
successful. To see which run is which, list them:

```bash
depot ci run list --org rf185j2sr5 --repo mygogocash/gogocash-monorepo \
  --sha <first 12 hex> --trigger push \
  --status queued --status running --status finished --status failed -o json
```

The JSON gives each run's trigger, ref and status
([lesson](../../../docs/agents/lessons/CI/2026-11-26-recount-a-lane-from-depot-ci-run-list.md)).
Note the id of the run whose ref is `production` and read that run with
`depot ci status <run_id> --org rf185j2sr5 -o json`.

- `images.yml` is path-filtered: read its `on.push.paths` before calling an
  absent Images run legitimate; a lockfile-only SHA does get one.
  `pre-deploy-verify.yml` is **not** filtered, and the production promote
  refuses a SHA without a successful run. Required on every tip: `CI gate` and
  `Release readiness · DevSecOps`, from the apps in `.depot/check-run-apps.json`
  only (`release-readiness.mjs --strict` reads them that way); a run of either
  name from any other app does not count.
- If a lane is NOT PROMOTABLE (`npm run promote:check`), reconcile **through
  `main`**. Never force-overwrite a money-path branch.

## Rollback

Nothing in the promote chain rewinds a lane, and a rollback is a production
change: the founder's word first.

1. **Roll forward (default).** Revert the bad commit on `main` through a PR
   (review, `CI / CI gate` read with `gate.sh <n>` as in "Merge a PR"), then
   promote it through preview to production as above, and redeploy the
   containers (step 4) when the revert touches API code. Both lanes keep moving
   by fast-forward.
2. **Contain fast.** Cloudflare keeps earlier Worker versions, and
   `wrangler rollback` returns a Worker (web, admin, API or worker) to its
   previous version at once
   ([production-cutover-status](../../../knowledge/delivery/production-cutover-status.md)).
   It needs Cloudflare credentials: ask the founder to run it, and name the
   Worker. The container workflow already does this by itself when its
   live verification fails. A rollback moves no branch and no schema, so step 1
   still follows. A migration is not rolled back; migrations go forward only.

Do **not** rewind the `production` branch. It is a force push, which
`deploy-lanes.md` and the rule above ("never force-overwrite a money-path
branch") forbid, and it fixes nothing: the bad commit is still on `main` and
`preview`, so the next promote ships it again. Containment is step 2; the fix
is step 1.

## History: the Railway era (before 9-10 Dec 2026)

Until the cutover, API, admin and web ran as Railway services that redeployed
from pushes to `preview` and `production`, were proved with Railway reads or
`railway ssh`, and were contained by redeploying an earlier Railway deployment
or app-web image digest. Those services are deleted. If an old ticket mentions
`SLEEPING`, `railway:lane-check`, Railway cron services or "redeploy the
previous deployment", it describes that stack and none of it applies. The
record is in [docs/railway-exit-register.md](../../../docs/railway-exit-register.md)
and [docs/depot-railway-image-cutover.md](../../../docs/depot-railway-image-cutover.md).

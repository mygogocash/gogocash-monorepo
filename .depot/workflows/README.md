# Depot CI — canonical gates

Native Depot CI is the **sole** scheduled CI/CD engine for this private repo.
GitHub Actions workflow files under `.github/workflows/` are retired (see that
directory's README). Project: `8jr212srbj` (`depot.json`).

## Workflows

| File | Trigger | What it does | Secrets |
| --- | --- | --- | --- |
| `ci.yml` | PR → `main`, push → `main` | Path-filtered FAST gate on sized Depot runners. Push runs bind `CI gate` to the exact merge SHA and are never cancelled (concurrency keys on the SHA); a newer PR push cancels its older run. A push whose tree and first parent equal those of the merge commit the pull request's last passing CI run tested, when that run started at most 24 hours before, reuses that result: every job but `Detect changed areas` and the cache writer skips, and `CI gate` passes on the exact SHA, naming the reused run (#7020 cut 2, `scripts/ci/main-push-reuse.mjs`). Any other push runs every job. Advisory jobs outside `CI gate`: `risk-tier`, and `mutation` (#6454: StrykerJS on the lines a pull request adds to `apps/api/src/{audit,withdraw,point}`; score table in the job summary, reports as an artifact). | none |
| `devsecops.yml` | PR → `main`, push → `main` / `preview` / `production`, weekly | Gitleaks `HEAD` baseline, Semgrep `1.171.0`, Trivy vulnerability + misconfiguration scan, zizmor `1.33.1` on every active workflow file and local composite action (a step of the Gitleaks job: after the secret scan, and before the job's one step that runs code from the checkout; a High finding from its offline audits fails it, #7439), and blocking `Release readiness · DevSecOps`. Lane pushes reuse the main scan of the same SHA (scanners only; hidden-code and provenance always run). A `main` push reuses the merged pull request's Semgrep result only when GitHub's records show the same tree (#7020 cut 4: one merged pull request by commit association, a one-commit non-forced push, `main`'s parent an ancestor of the pull request head with the same tree, every Semgrep run on that head passed and the latest started within 24 h, no force push or deletion of `main` since the pull request's head was made or the pull request was opened, whichever is earlier, and in the past week at least); any doubt scans. Gitleaks with its zizmor step, Trivy, hidden code and provenance run on every `main` push. | none |
| `public-sourcemap-probe.yml` | weekly (cron `0 4 * * 1`) + manual | The weekly public source-map exposure probe (`scripts/probe-public-sourcemaps.mjs`), which left `devsecops.yml` on 26 Nov 2026 so that no workflow a pull request starts names a secret. Fails when the Access pair does not reach it, since the probe would otherwise skip the admin host and still pass. Keeps its receipt as `public-sourcemaps-<sha>` for 30 days. | `CLOUDFLARE_ACCESS_CLIENT_ID` / `CLOUDFLARE_ACCESS_CLIENT_SECRET` |
| `automerge.yml` | cron `7,37 * * * *` (every 30 minutes) + manual, `main` only; never a pull request (since 26 Nov 2026) | Sweeps every open PR into `main` labelled `automerge`: skips drafts and other bases, refuses a conflicting PR, runs `main`'s `scripts/risk-tier.mjs --founder-locked` (one refusal comment per PR), and squash-merges once a `CI gate` from an app in `.depot/check-run-apps.json` passes on the exact head. A pull request run receives `GH_AUTOMATION_PAT` (probe 5), so only `main`'s copy runs. | `GH_AUTOMATION_PAT` (the merge only) |
| `docker-cache.yml` | Dockerfile / bake / lockfile on PR + `main` | A pull request validates the image inputs only. A push to `main` scans the commit for hidden code, then `depot/bake-action` warms the cache into Depot Registry. No pull request bakes: `images.yml` builds in the same Depot project, and any build there can write its cache (#7011 item 3). That guard covers this file's build steps only: the bake authenticates with the `DEPOT_TOKEN` Depot CI injects into every job, not with OIDC, and pull-request jobs hold that token too (#7026 review L1 and O1). | none (Depot CI's injected `DEPOT_TOKEN`) |
| `images.yml` | push → `preview` / `production` | Build immutable candidates, inject/upload private PostHog web maps, publish map-free GHCR images only after exact-digest Trivy scans. The bake runs with `no-cache: true` because any build in project `8jr212srbj` can write its cache, and a pull-request job has built there (#7026 open item O1). So a candidate reuses no build-step layer from that cache: every `RUN`, and every later step in its stage, re-runs. Each stage's base image, the two `# syntax` frontend images and the `WORKDIR` before each stage's first `RUN` can still come from that cache. Any build in the project can edit or plant those entries (Depot's security page), and BuildKit saves cache entries it imports into the builder's own cache. The bake also still writes its layers there. Only the Depot-side control, which is Fronk's, closes this: keeping pull-request jobs from building there, which no workflow change can make (#7011). Only `publish` holds `id-token: write` (the bake's OIDC fallback) and `packages: write`; `repin-preview` takes the workflow's `contents: read` (#7439). | `GHCR_TOKEN`; branch-scoped `POSTHOG_CLI_*`; lane-scoped `*_PUBLIC_BUILD_CONFIG_JSON` |
| `cloudflare-workers.yml` | push → `preview` / `production` (path-filtered) + manual (`main` or target lane) | Automated Cloudflare Workers CD for the edge surfaces: builds and deploys `gogocash-admin-preview` / `gogocash-admin` (OpenNext) and `gogocash-customer-web-preview` / `gogocash-customer-web` (Expo web export + Worker proxy) using ephemeral `$RUNNER_TEMP` wrangler configs (checked-in `wrangler.jsonc` files stay route-free and placeholder-safe), runs `scripts/worker-deploy-gate.mjs --pre-deploy` and `--verify-live`, and verifies Access-gated admin `/api/health`, `/signin`, and `/env-manifest.json`. Never triggered on PRs. | workflow/branch-scoped `CLOUDFLARE_WORKERS_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_CLIENT_ID`/`SECRET`, `*_PUBLIC_BUILD_CONFIG_JSON` |
| `cloudflare-api-container.yml` | manual (`main`, `preview`, or `production`) | Automated Cloudflare Containers CD for the NestJS API (`gogocash-api-preview` → `https://api-cf-preview.gogocash.co` / `api-preview.gogocash.co`; `gogocash-api` → `https://api-cf-prod.gogocash.co`): runs `@gogocash/api-container` typecheck/lint/test, builds `apps/api/Dockerfile` (`linux/amd64`, `--no-cache`) on Depot and pushes to `registry.cloudflare.com` with a 15-minute managed-registry JWT, records the prior Worker version for automatic `wrangler rollback` on failure, pins single-owner scheduler brakes (`CRON_ENABLED=false`, `TELEGRAM_POLLER_ENABLED=false`, `SCHEDULER_LOCK_ENABLED=1`), deploys via ephemeral `$RUNNER_TEMP` config, and verifies live `/__container/status`, `/offer/deployment-proof` (200 on preview, 503 fail-closed on production), `/health`, `/health/ready`, and `/legal-documents/readiness`. Never triggered on PRs. | workflow/branch-scoped `CLOUDFLARE_CONTAINERS_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| `postgres-migrate.yml` | push → `preview` / `production` (migration paths) + manual (`main` only) | Guarded Neon PostgreSQL 19 migration lane for `apps/api/src/data-access/postgres/migrations/**`. Auto-applies pending migrations on `preview` pushes; runs a dry-run drift gate on `production` pushes (failing if pending > 0, never auto-mutating prod DDL); supports explicit `main`-only manual `apply` with exact `confirm_target=<host>/<database>`. Never triggered on PRs. | workflow/branch-scoped `POSTGRES_PREVIEW_MIGRATE_URL`, `POSTGRES_PRODUCTION_MIGRATE_URL` |
| `postgres-specs.yml` | cron `0 18 * * *` (01:00 Asia/Bangkok, `full`) + manual (`affected` / `full`) | Sharded apps/api PostgreSQL 19 spec suite (`npm run test:pg -w gogocash-api`) on `depot-ubuntu-24.04-8`. Installs fingerprint-verified PGDG `postgresql-19` on runners when absent, uploads per-shard Jest JSON reports, and joins them in a summary job. | none |
| `postgres-backup.yml` | daily (cron `0 17 * * *`, 00:00 Asia/Bangkok) + manual | Offsite encrypted Neon PostgreSQL 19 backup producer on Depot CI (replaces the Railway `postgres-backup` cron service). Installs fingerprint-verified PGDG `postgresql-client-19` and SHA-256-verified `aws-cli 2.22.35` (R2-safe), then runs `scripts/backup/postgres-r2-backup.sh --dump` to upload AES-256-GCM encrypted dumps + `.sha256` + `.meta.json` sidecars to private R2. Never triggered on PRs. | workflow-scoped `POSTGRES_BACKUP_URI`, `POSTGRES_BACKUP_KEY`, `POSTGRES_BACKUP_R2_WRITE_*`, `POSTGRES_BACKUP_R2_{ACCOUNT_ID,BUCKET}`; optional `POSTGRES_BACKUP_DEADMAN_URL` |
| `postgres-restore-drill.yml` | weekly (cron `30 5 * * 1`, Monday 05:30 UTC) + exact-key manual | Independent proof that the private Neon Postgres backup producer creates decryptable, fresh, restorable AES-256-GCM Neon PostgreSQL 19 dumps in Cloudflare R2. Installs PGDG `postgresql-19`, restores into a throwaway loopback server via `scripts/backup/postgres-restore-drill.mjs --drill-offline`, verifies core table row floors, and shreds the downloaded PII archive. Never receives live Neon credentials. | read-only `POSTGRES_BACKUP_R2_*`, `POSTGRES_BACKUP_KEY`; optional `POSTGRES_RESTORE_DRILL_DEADMAN_URL` |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Prove exact Railway deployment identity for API/admin/app and production backup, assert `/legal-documents/readiness` on the target API, then run acceptance smoke. A fresh database has no legal revisions and nothing in CI seeds them, so a first promotion fails readiness with no code fault — run `npm run seed:legal-documents` (dry run) then `seed:legal-documents:apply` from `apps/api` against that database. Each run keys its concurrency group on its lane and commit, so a newer push never cancels an older push's run; an older run whose service a newer push redeploys before the run sees its own commit ends red, by design (#5677). | environment-scoped Railway read token |
| `mongo-restore-drill.yml` | weekly + exact-key manual | Verify Railway archive digest, restore with oplog replay, and assert collection/schema floors in throwaway Mongo. | read-only `MONGO_BACKUP_R2_*` + `RESTORE_DRILL_DEADMAN_URL` |
| `mongo-recorded-nightly.yml` | cron `0 19 * * *` (02:00 Asia/Bangkok) + manual | Every real-MongoDB recorded spec (`npm run test:mongo -w gogocash-api`, no paths) on a loopback replica set. A failure lists suite names in the job summary. Not on pull requests or pushes, and not part of `CI gate`. | none |
| `mongo-specs.yml` | manual only (`workflow_dispatch`) | The real-MongoDB specs in shard jobs (#6768 step a), each `npm run test:mongo -w gogocash-api -- <its files>` with the MongoDB build heavy1 uses. `mode`: `affected` (default; the specs the branch can change against `origin/main`, or the full list, with the reason, when a change can reach every spec; rule in the header) or `full`; `shards`: default 4. Each shard uploads a per-suite JSON report, and a summary job gives the wall time, the shard minutes, the plan minutes (an estimate; `depot ci metrics` is the billing source), the slowest shard and any failed suite. Restores and saves no cache. Not on pull requests or pushes, and not part of `CI gate`. | none |
| `posthog-control-plane.yml` | manual | Read-only plan, or protected main-only plan/apply/re-plan. | environment-scoped PostHog personal keys |
| `railway-config-drift.yml` | manual (main only) | Compare Railway service config drift. Each service's latest deployment is compared with the file it deploys from: production with `railway.json`, preview with `railway.preview.json` (asleep only where that file sets `sleepApplication: true`), and `gogocash-app-preview` with the digest of the `ghcr.io/mygogocash/gogocash-app-web:preview` lane tag instead of its build fields. An unread digest fails closed. | environment-scoped Railway token; the drift job's own `packages: read` for the preview leg's GHCR read |
| `native-android.yml` | manual | `eas build --local` Android on `depot-ubuntu-24.04-8` (#1131 Phase 3). EAS still owns credentials/versioning. No profile uses a shared cache: no sccache, the Gradle build cache off, a blank `DEPOT_TOKEN`, no EAS ccache (#7011 item 4). That includes `preview`, whose build step holds `EXPO_TOKEN` too (#7026 review O4). | `EXPO_TOKEN` |
| `native-ios.yml` | manual | EAS **cloud** iOS build; the runner only submits the job, because a local iOS build needs macOS/Xcode that Linux cannot host. Optional opt-in App Store Connect submit. | `EXPO_TOKEN` |
| `production-smoke.yml` | cron `0 2,14 * * *` + push → `production` + manual | External uptime + `scripts/railway-acceptance.sh` foreign-host guard on canonical prod hosts. Restores the retired Actions production smoke on Depot. | `CLOUDFLARE_ACCESS_CLIENT_ID` / `CLOUDFLARE_ACCESS_CLIENT_SECRET` |
| `staging-smoke.yml` | cron `0 2,14 * * *` + manual | Health + foreign-host guard of the preview environment, which is staging, through its own custom domains (`preview`, `admin-preview`, `api-preview`; since 25 Nov 2026). Optional Involve postback when `INVOLVE_POSTBACK_TEST_TOKEN` is set. | Access token pair; optional `INVOLVE_POSTBACK_TEST_TOKEN` |
| `e2e-preview.yml` | push → `preview` + cron `30 3 * * *` + manual (`main`/`preview` refs only) | **Advisory** customer-app Playwright run against `https://preview.gogocash.co`. Waits for the `env-manifest.json` release marker when the push rebuilds the app image, refuses any build whose manifest is not the preview build, runs only the reviewed `PREVIEW_SAFE_SPECS` on Chromium + WebKit, and uploads the HTML report and traces on failure. The Playwright step is `continue-on-error`; no release gate reads this check. | optional `E2E_PREVIEW_CUSTOMER_USER_ID` + `E2E_PREVIEW_CUSTOMER_TOKEN` (customer JWT specs skip without them) |
| `perf-budgets.yml` | push → `preview` (only the app the push changed) + PR → `main` that changes `package-lock.json`, `perf-budgets.json`, `scripts/perf-budgets.mjs` or this file + manual | Builds the customer web (`export:web`) and the admin (`build:standalone`) with production's flags, measures first-visit JavaScript with `scripts/perf-budgets.mjs`, and fails a number over its budget in `perf-budgets.json` (#3359, founder decision A). Prints the size table to the log and the job summary. Not part of `CI gate` or any release gate; `ci.yml` stays free of builds. | none |
| `branch-hidden-code-scan.yml` | cron `23 * * * *` + manual (main) | Sweep every branch and tag tip with `scripts/check-hidden-code.mjs --each-ref` (trees read from the object store; nothing checked out, installed or built). A hit opens or comments on one alert issue. | none (`issues: write` app token) |
| `ci-reviewer.yml` | manual from `main` only (`pr`, exact `head`) | One Claude review of an eligible pull request at one head. Every job runs `main`'s code, and the pull request is read through the API: no job checks one out or runs its code. Not part of `CI gate`. Budgets, credit dates and the federation ids live in `scripts/ci-reviewer/accounts.json`. A paid run requires `CI_REVIEWER_PAID` = `on`. Keyless: only the `review` job has `id-token: write`, and it cannot write to the pull request; the `post` job writes the comment after `main`'s own re-check, and has no `id-token`. The federation rule matches this file by its base name on `main`, so do not rename or move it. | none (OIDC → Claude API, workload identity federation) |

Every third-party action is pinned to a full commit SHA. Downloaded scanner and
native-tool archives are verified against their official release SHA-256 values
before extraction; npm-distributed CLIs stay inside the repository's seven-day
release-age window.

## Runner sizing

| Job class                                                    | Label                  |
| ------------------------------------------------------------ | ---------------------- |
| Heavy (app test shards / admin-test / mutation, advisory / real-Mongo spec shards) | `depot-ubuntu-24.04-8` |
| Medium (api typecheck / app typecheck + lint / api test shards + join / delivery + delivery-2 + delivery-api-shards / semgrep / bake; perf budgets; real-Mongo recorded nightly) | `depot-ubuntu-24.04-4` |
| Light, installed (api lint / admin typecheck + lint / mcp / packages / repo-wide / gototrack / cache writer / gitleaks / trivy; E2E preview), since #7020 cut 3 | `depot-ubuntu-24.04`   |
| Light (changes / workflows / ci-gate / knowledge / secrets; pre-deploy verify, smokes, Railway drift; real-Mongo spec plan and summary) | `depot-ubuntu-24.04`   |

## CI gate speedups

- **App tests** run as three shard processes on one `-8` runner. Each shard sets
  `VITEST_COVERAGE_SHARD=1` and `--shard`, which skips the coverage thresholds. The merge step
  (`--merge-reports`, no shard env) enforces the same floors as pre-push. The
  `tsc` and oxlint run beside the shards in their own job, `app-checks`, on a `-4`
  runner (GGC-2237); `CI gate` needs both jobs.
- **API tests** run as three shard jobs on `-4` runners, each `npm run test:ci` (4 workers)
  with jest's `--shard=<i>/3`, which skips only the coverage thresholds. The join job keeps the
  `api · tests` name: it fails unless every shard passed, checks that every spec file jest lists
  ran exactly once, and enforces the thresholds on the merged coverage
  (`scripts/ci/api-test-shards.mjs`). Local `npm run test` keeps 2 workers. The tests that pin
  the split and the join to jest (`npm run test:api-test-shards`) run jest for real, so they
  run alone in the `delivery-api-shards` job, not in the delivery suite's parallel run, where
  their load timed out a signal test (#6994).
- **Admin** runs as three parallel jobs: typecheck, `lint:ci`, tests.
- **Delivery guards** run as two jobs, `delivery` and `delivery-2`, each half of the
  `test:delivery-scripts` files through `scripts/ci/delivery-suite.mjs --shard <i>/2`
  (node's `--test-shard`, which must come before the file names). The one run took
  about 7.5 minutes on 4 vCPU and finished last in every CI run it was in (GGC-2237).
  Local `npm run test:delivery-scripts` and pre-push still run the whole suite.
- **Knowledge** runs with plain `node` and no install. Its imports are Node
  built-ins and repo-local modules only; keep it that way or restore the install.
- **Promote** runs hourly (Depot cost cut, 2026-11-11) and fast-forwards preview to
  the newest main commit that already passes strict readiness. It never waits on
  CI, so it cannot stall on a superseded commit. Preview can lag main by up to
  about an hour.
- **npm cache:** no `ci.yml` job restores a cache entry: every job, on a pull
  request and on a push, runs `npm ci` from a clean tree with an empty `.turbo`
  (#7020 cut 2), so a pull request run is the same check a push runs. The setup
  composite restores only for a caller that passes `cache-restore: "true"`
  (`perf-budgets.yml` alone), only in a pull request run (#7011 item 5), and
  the npm download store only on a `node_modules` cache miss. Jobs that install
  nothing set `package-manager-cache: false`.
- **Main's `node_modules` for pull requests (off):** when the Depot CI variable
  `CI_PR_MAIN_NM_CACHE` is `on`, a `ci.yml` pull request job restores the exact
  `nm-main-` entry `cache-writer` saves on `main` (after its hidden-code scan)
  and skips `npm ci` on a hit, about 1 to 2 minutes a job (GGC-2237). It stays
  off until Depot confirms that a pull request job cannot save an entry another
  run restores (#7011, probe #7012). A pull request run with it on writes a
  different line in `CI gate`'s summary, so no `main` push reuses that run; those
  pushes run every job.

## Secrets (Depot CI settings)

**What a pull request run can read.** Probe 5 (Draft #7072, 26 Nov 2026) ran
a new workflow file from a branch of this repository on a pull request event
and tested only whether each of the 29 secret names main's workflows name was
present; no value was read. 13 were present: `ACCEPTANCE_ADMIN_EMAIL`,
`ACCEPTANCE_ADMIN_PASSWORD`, `EXPO_TOKEN`, `GHCR_TOKEN`, `GHCR_USERNAME`,
`GH_AUTOMATION_PAT`, `INVOLVE_POSTBACK_TEST_TOKEN`, the four
`MONGO_BACKUP_R2_*`, `MONGO_BACKUP_URI` and `RESTORE_DRILL_DEADMAN_URL`. So
Depot does hold a secret named `MONGO_BACKUP_URI`, although only retired
workflows name it, and the restore drill's R2 values are not limited to
`mongo-restore-drill.yml`. No workflow a pull request can start names a secret
(`scripts/ci-workflows.test.mjs`). Limiting each secret in Depot to the
branches its jobs run on is Fronk's step; probe 6 then checks it.

No active workflow produces a dump: Railway's `mongo-backup` service does. The
restore workflow names four
`MONGO_BACKUP_R2_{ACCOUNT_ID,ACCESS_KEY_ID,SECRET_ACCESS_KEY,BUCKET}` values
for the private bucket, meant to be read-only. Never reuse app `R2_*` (public
media). The producer publishes a SHA-256 sidecar beside each archive; the
drill requires an exact digest match before restoring into an authenticated
Mongo container exposed only on runner loopback.

Image publish: set `GHCR_TOKEN` (PAT with `write:packages`) if the default
`GITHUB_TOKEN` cannot publish to the `mygogocash` GHCR namespace.

Native Android (`native-android.yml`): set `EXPO_TOKEN` (EAS access token) so
`eas build --local` can fetch signing credentials. No profile reads Depot
Cache: the build step's `DEPOT_TOKEN` is blank, `org.gradle.caching=false` is
set in `GRADLE_USER_HOME`, and no Depot secret is needed (#7011 item 4, #7026
review O4). Never name a
client env `EXPO_PUBLIC_DEPOT_*` — that prefix is inlined into the JS bundle.

PostHog control plane: create Depot environments named `posthog-preview-plan`,
`posthog-production-plan`, `posthog-preview-apply`, and
`posthog-production-apply`, and scope each key to its environment
(`depot ci secrets set ... --env posthog-production-apply`). Set
`POSTHOG_PROJECT_ID` as an environment variable; the reviewed workflow pins
GoGoCash to PostHog US so a personal key cannot be redirected. Use a read-only
personal key for plan and a scoped write key for apply. Never copy either
personal key into Railway runtime variables.

**These environments are secret scopes, not approval gates.** Depot CI lists
`jobs.<job_id>.environment` ("Deployment environments") as unsupported, so it
matches the name to pick a secret variant and enforces nothing else; GitHub
deployment protection rules are unavailable on this org's free plan for a
private repo. A reviewer approval on the apply environments cannot be turned
on today — do not document one (#2718). The apply gate is instead
`confirm_plan_digest`: `plan` prints a digest of the diff it showed, and
`apply` recomputes it against live state in-process and refuses to write
unless the operator hands the same digest back.

Web source maps: set branch-scoped variants of `POSTHOG_CLI_API_KEY`,
`POSTHOG_CLI_PROJECT_ID`, and `POSTHOG_CLI_HOST`, restricted to this repository
and `images.yml`. Preview and production must target distinct PostHog projects.
The API key needs only `error_tracking:write` and `organization:read`. BuildKit
mounts it into deploy targets; never convert it to a Docker build argument.
Set `PREVIEW_PUBLIC_BUILD_CONFIG_JSON` and
`PRODUCTION_PUBLIC_BUILD_CONFIG_JSON` under the same repo/workflow/branch
boundaries (`images.yml` and `cloudflare-workers.yml`). They contain only
browser-public auth/analytics identifiers; `scripts/deployment/public-build-config.mjs`
rejects private or unknown fields and emits only a value-free fingerprint.

Cloudflare Workers CD (`cloudflare-workers.yml`): scope `CLOUDFLARE_WORKERS_API_TOKEN`
(least-privilege `Workers Scripts Write` + `Workers Scripts Read` + `Account Settings Read`)
and `CLOUDFLARE_ACCOUNT_ID` strictly to `cloudflare-workers.yml` on `main`, `preview`,
and `production`. Scope `CLOUDFLARE_ACCESS_CLIENT_ID` / `CLOUDFLARE_ACCESS_CLIENT_SECRET`
(Access service token `depot-ci-smoke`) to `cloudflare-workers.yml`, `staging-smoke.yml`,
`production-smoke.yml`, `public-sourcemap-probe.yml`, and production `pre-deploy-verify.yml`.
Set lane-specific Depot CI variables `CLOUDFLARE_ACCESS_AUD_PREVIEW` and
`CLOUDFLARE_ACCESS_AUD_PRODUCTION` (matching each lane's Cloudflare Access application AUD)
scoped to `cloudflare-workers.yml`. Before a fresh admin Worker's first deployment, provision
its Cloudflare Worker runtime secrets (`NEXTAUTH_SECRET`, `ADMIN_FORWARDER_SECRET`,
`ADMIN_ACCESS_SSO_SECRET`) via `wrangler secret put` matching the lane's API service; Depot's
deploy token and Access service token never supply Worker runtime secrets.

Cloudflare API Container CD (`cloudflare-api-container.yml`): scope
`CLOUDFLARE_CONTAINERS_API_TOKEN` (least-privilege `Workers Scripts Write` +
`Workers Scripts Read` + `Account Settings Read` + `Workers Containers Write` +
`Workers Containers Read` + `Cloudchamber Write` + `Cloudchamber Read`) and
`CLOUDFLARE_ACCOUNT_ID` strictly to `cloudflare-api-container.yml` on `main`,
`preview`, and `production`. Worker runtime secrets (`POSTGRES_URL`, `JWT_SECRET`,
`POSTGRES_PRODUCTION_ENABLED`, etc.) live only on the target Cloudflare Worker
via `wrangler secret put` and never enter Depot CI.

Neon Postgres CI/CD (`postgres-migrate.yml`, `postgres-backup.yml`, `postgres-restore-drill.yml`): scope
unpooled owner URIs `POSTGRES_PREVIEW_MIGRATE_URL` / `POSTGRES_PRODUCTION_MIGRATE_URL`
strictly to `postgres-migrate.yml`. Scope write-capable backup producer secrets
(`POSTGRES_BACKUP_URI`, `POSTGRES_BACKUP_KEY`, `POSTGRES_BACKUP_R2_WRITE_ACCESS_KEY_ID`,
`POSTGRES_BACKUP_R2_WRITE_SECRET_ACCESS_KEY`, `POSTGRES_BACKUP_R2_{ACCOUNT_ID,BUCKET}`,
optional `POSTGRES_BACKUP_DEADMAN_URL`) strictly to `postgres-backup.yml`. Scope read-only
`POSTGRES_BACKUP_R2_*`, `POSTGRES_BACKUP_KEY`, and optional `POSTGRES_RESTORE_DRILL_DEADMAN_URL`
strictly to `postgres-restore-drill.yml`; never give the restore drill workflow live Neon credentials.
Manual dispatches of `postgres-restore-drill.yml` accept an optional exact `archive_key`
(`postgres/neon-<UTC timestamp>.dump.enc`, allowing historical archives up to one year old)
or default to the newest archive within 36 hours.

Import from GitHub once: `depot ci migrate secrets-and-vars`.

## Contract

`scripts/ci-workflows.test.mjs` (pre-push + workflows job) keeps this tree lean,
Depot-only, and secret-safe. Promotion separately requires the `CI gate` and
`Release readiness · DevSecOps` checks; see
[`docs/release-readiness.md`](../../docs/release-readiness.md).

## Related

[`docs/depot.md`](../../docs/depot.md),
[`docs/depot-railway-image-cutover.md`](../../docs/depot-railway-image-cutover.md),
[`knowledge/delivery/ci-workflows.md`](../../knowledge/delivery/ci-workflows.md).

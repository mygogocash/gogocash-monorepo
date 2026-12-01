# Railway exit dependency register (S1)

> **Phase 1 of the GoGoCash Railway exit. Docs only.** This register records what depends on Railway today. It changes nothing: no migration, deploy, provisioning, console action or code change sits behind it, and it asks for no production change.
>
> - **Snapshot:** the Railway inventory of 25 Nov 2026, as given to this task. It was not re-read from a console. Each line is checked against the repository and marked (see Legend).
> - **Repository state checked:** `origin/main` at `8135e515a`, 28 Nov 2026.
> - **Names only.** No variable value, credential, `.env*` file, production data or secret-store listing is recorded here. Names come from code, Dockerfiles, scripts, docs and workflow files.
> - **Pending, not decided here:** the API and admin runtime, the database destination and the write-freeze. See [section 8](#8-pending).

## Legend

| Mark            | Meaning                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------- |
| `VERIFIED`      | The repository shows it. The evidence path is given.                                     |
| `SNAPSHOT ONLY` | A console fact. Nothing in the repository confirms or denies it.                         |
| `CONFLICT`      | The repository says something different, or two repository sources disagree.             |
| `PENDING`       | An open decision or a later step. Not decided or done by this register.                  |

## 1. At a glance

Railway project `GoGoCash`, environments `production` and `preview`, source repository `mygogocash/gogocash-monorepo` (`VERIFIED`: `scripts/railway-lane-check.mjs`). See [section 9](#9-snapshot-check) for the evidence behind the Singapore region and one-replica snapshot.

| Env        | Railway service          | Kind                | What deploys it                          | Repo config                                                        | Build                                                                                 |
| ---------- | ------------------------ | ------------------- | ---------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| production | `gogocash-api`           | web, NestJS         | GitHub branch `production`               | `apps/api/railway.json`                                            | `apps/api/Dockerfile`                                                                 |
| production | `gogocash-worker`        | worker, no HTTP     | GitHub branch `production`               | `apps/api/railway.worker.json`                                     | `apps/api/Dockerfile`                                                                 |
| production | `gogocash-admin`         | web, Next.js        | GitHub branch `production`               | `apps/admin/railway.json`                                          | `apps/admin/Dockerfile`                                                               |
| production | `@gogocash/mobile`       | web, nginx static   | GitHub branch `production`               | `apps/app/railway.json`                                            | `apps/app/Dockerfile.web.railway`                                                     |
| production | `mongo-backup`           | cron                | GitHub branch `production`               | `scripts/backup/railway.json`                                      | `scripts/backup/Dockerfile`                                                           |
| production | `MongoDB`                | database, volume    | not config as code                       | none                                                               | Docker image service (see 2.6)                                                        |
| preview    | `gogocash-api-preview`   | web, NestJS         | GitHub branch `preview`                  | `apps/api/railway.preview.json`                                    | `apps/api/Dockerfile`                                                                 |
| preview    | `gogocash-admin-preview` | web, Next.js        | GitHub branch `preview`                  | `apps/admin/railway.preview.json`                                  | `apps/admin/Dockerfile`                                                               |
| preview    | `gogocash-app-preview`   | web, nginx static   | GHCR image by digest, no GitHub trigger  | `apps/app/railway.preview.json` (not applied to an image deploy)   | `apps/app/Dockerfile.web.depot` through `docker-bake.hcl`, published by `images.yml`  |
| preview    | `mongo-preview`          | database, volume    | not config as code                       | none                                                               | Docker image service (see 2.10)                                                       |

Evidence: the service lists in `scripts/railway-lane-check.mjs` (`expectedProductionLane`, `expectedPreviewLane`) and `scripts/railway-config-drift.mjs` (`SERVICE_CONTRACTS`) match this table. Only `gogocash-app-preview` is image-sourced. The two databases are in neither list, because they have no config file.

Outside Railway but tied to it: two Cloudflare Workers, `gogocash-admin-mcp` (preview, calls the Railway-hosted preview API) and `gogocash-customer-web` (built, not deployed). See 2.11 and section 3.

## 2. Service entries

Each entry gives: start command, Dockerfile, Railway or wrangler config, docs, CI paths, variable names and the Railway features the service relies on. Full variable-name lists are in [Appendix A](#appendix-a-variable-names-by-service-names-only).

Owner, where the repository states one: Railway variables and dashboard settings are the founder's (`docs/railway-execution-runbook.md` tags them `[USER-ONLY]`; `docs/railway-env-matrix.md` says the configuration "is the founder's, not a code change"). Branch movement is automated in `.depot/workflows/promote.yml`, which moves the two branches Railway deploys from: an hourly run fast-forwards `preview` to the newest `main` commit that passes strict release readiness, and `production` moves only when the workflow is dispatched by hand with the exact `preview` SHA the founder reviewed. The promote scripts never push: they print the `git push` for a deliberate founder action (`knowledge/delivery/deploy-lanes.md`).

### 2.1 `gogocash-api` (production)

| Field            | Entry                                                                                                                                                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role             | NestJS HTTP API and the money path. Host `api.gogocash.co`. Inbound partner callbacks and webhooks land here.                                                                                                                                                          |
| Start command    | `node -r /app/apps/api/dist/analytics/tracing.bootstrap.js /app/apps/api/dist/main` (`apps/api/railway.json`). The image `CMD` runs the same entry from `/app/apps/api`.                                                                                                 |
| Dockerfile       | `apps/api/Dockerfile`: Node 26.5.1 alpine pinned by digest, `EXPOSE 8080`, runs as `node`. No `ARG`.                                                                                                                                                                  |
| Railway config   | `apps/api/railway.json`: builder `DOCKERFILE`, `numReplicas` 1, `sleepApplication` false, health check `/health` (timeout 120 s), restart on failure (3 tries), `drainingSeconds` 30. Watch patterns: `apps/api/**`, `packages/**`, root manifests, `.npmrc`.             |
| Docs             | `docs/railway-env-matrix.md` (API sections), `docs/railway-execution-runbook.md` (sections 0 to 8), `knowledge/delivery/kill-switches.md`, `knowledge/delivery/deploy-lanes.md`, `knowledge/delivery/production-cutover-status.md`, `docs/RECOVERY.md`.                  |
| CI paths         | Area `apps/api/**` starts `api · typecheck`, `api · lint` and `api · tests` (3 shards) in `.depot/workflows/ci.yml`. A push to `preview` or `production` touching it starts `images.yml` and `pre-deploy-verify.yml`. `railway-config-drift.yml` and `production-smoke.yml` read it. |
| Variable names   | Railway-injected: `PORT`, `RAILWAY_ENVIRONMENT`, `RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_GIT_COMMIT_SHA`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_NAME`. Boot-critical: `MONGO_URI` (a Railway reference to the database service); on Railway or in production also `ADMIN_FORWARDER_SECRET`. Owner flags: `CRON_ENABLED`, `TELEGRAM_POLLER_ENABLED`. Full list: Appendix A.1. |
| Relies on        | Private network and reference variables (database, admin hop), GitHub trigger on `production`, health check and draining, custom domain and TLS, injected `RAILWAY_*` markers (section 4).                                                                              |
| Status           | `PENDING`: runtime decision D8 (section 8).                                                                                                                                                                                                                            |

### 2.2 `gogocash-worker` (production)

| Field            | Entry                                                                                                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role             | The same `AppModule` as the API, booted as an application context with no HTTP listener (`apps/api/src/worker.ts`). Which single-owner jobs it holds (crons, Telegram poller, quest and withdrawal jobs) is decided by environment variables alone.                |
| Start command    | `node -r /app/apps/api/dist/analytics/tracing.bootstrap.js /app/apps/api/dist/worker` (`apps/api/railway.worker.json`).                                                                                                                                       |
| Dockerfile       | `apps/api/Dockerfile`, the same image as the API. The image `CMD` is `dist/main`; the Railway start command overrides it.                                                                                                                                       |
| Railway config   | `apps/api/railway.worker.json`: `numReplicas` 1, `sleepApplication` false, no health check (no port), restart on failure (3 tries), `drainingSeconds` 30.                                                                                                      |
| Docs             | `docs/railway-env-matrix.md` (Legacy cron gate, Withdrawal brake, Referral switches), `docs/railway-execution-runbook.md` section 4, `knowledge/delivery/kill-switches.md`, `docs/migration/stage-0-evidence.md` (S0.10: switches per service).                    |
| CI paths         | Same `apps/api/**` area as the API. `scripts/railway-config-drift.mjs` and `scripts/railway-lane-check.mjs` list it. `pre-deploy-verify.yml` waits for it. `scripts/railway-apply-secrets.sh` targets it.                                                        |
| Variable names   | The API's name set (same module graph), `TELEGRAM_POLLER_ENABLED` included: the worker boots the same `AppModule`, which reads it with `TELEGRAM_BOT_TOKEN` to decide whether the Telegram poller loads (`apps/api/src/app.module.ts`, `apps/api/src/common/telegram-poller-gate.ts`). Exactly one service may own the poller, so `railway-apply-secrets.sh` never writes this name to the worker; the worker's value is set by hand (`docs/railway-env-matrix.md`, Legacy cron gate). Heartbeat identity needs `RAILWAY_SERVICE_NAME` (section 4). |
| Relies on        | Same as the API, plus: replicas must stay at 1, because the in-process money crons run without an enabled lock (the scheduler lock of #6357 is opt-in, on only when `SCHEDULER_LOCK_ENABLED` is exactly `1` (`apps/api/src/common/legacy-cron-gate.ts`), and it was off in production on 15 Nov: section 5), and a database URI switch must stop its crons first (`docs/agents/lessons/CI/2026-11-14-apply-secrets-redeploys-worker-after-api.md`). |
| Status           | `PENDING`: runtime decision D8; write-freeze (section 8).                                                                                                                                                                                                       |

### 2.3 `gogocash-admin` (production)

| Field            | Entry                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Role             | Next.js admin and its backend-for-frontend (BFF) to the API. Host `admin.gogocash.co`, behind Cloudflare Access.                                                                                                                                                                                       |
| Start command    | `node /app/apps/admin/server.js` (`apps/admin/railway.json`). The image `CMD` is `node apps/admin/server.js`.                                                                                                                                                                                           |
| Dockerfile       | `apps/admin/Dockerfile`: Node 26.5.1 slim, two stages, Next standalone output, `EXPOSE 8080`, runs as `nextjs`. `apps/admin/Dockerfile.legacy-firebase` is a legacy file that no Railway config points at.                                                                                              |
| Railway config   | `apps/admin/railway.json`: `numReplicas` 1, `sleepApplication` false, health check `/api/health` (timeout 120 s), restart on failure (3 tries). No `drainingSeconds`.                                                                                                                                   |
| Docs             | `docs/railway-env-matrix.md` (`gogocash-admin`), `docs/railway-execution-runbook.md` sections 8 and 9 (build reuse, Access and certificate renewal), `knowledge/admin/admin-mcp.md`, `knowledge/delivery/admin-session-origin.md`.                                                                       |
| CI paths         | Area `apps/admin/**` starts `admin · typecheck`, `admin · lint:ci` and `admin · tests`. `images.yml`, `pre-deploy-verify.yml` and `railway-config-drift.yml` as for the API.                                                                                                                              |
| Variable names   | Build time (Dockerfile `ARG`): `NEXT_PUBLIC_ADMIN_DESIGN_MIX`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_ENABLE_CREDIT_SCORE`, `NEXT_PUBLIC_ENABLE_GOGOPASS`, `NEXT_PUBLIC_ENABLE_WEBMCP`, `NEXT_PUBLIC_QUEST_STEPPER_ENABLED`, `RAILWAY_GIT_COMMIT_SHA`. Runtime: `API_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ADMIN_FORWARDER_SECRET`, `PORT`. Full list: Appendix A.2. |
| Relies on        | Private hostname to the API (`*.railway.internal`), Railway markers for the Access gate, the upstream rule and the forwarder-secret health check, Railway's `X-Real-IP` as the client IP it forwards to the API, build-time inlining with Skipped Builds off, ACME challenge path reaching Railway, health check `/api/health` as the one Access-free path (section 4). |
| Status           | `PENDING`: runtime decision D8.                                                                                                                                                                                                                                                                        |

### 2.4 `@gogocash/mobile` (production; the docs call it `app-web`)

| Field            | Entry                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Role             | The customer web export, served by nginx. Host `app.gogocash.co`; the apex and `www` also serve it (`knowledge/delivery/environments.md`).                                                                                                                                                              |
| Start command    | None in config (`"startCommand": null` in `apps/app/railway.json`). The `nginx:alpine` default `CMD` runs the envsubst entrypoint, then nginx. `PORT` comes from Railway; the image sets `EXPOSE 8080`.                                                                                               |
| Dockerfile       | `apps/app/Dockerfile.web.railway`: Node 26.5.1 slim build stage, then `nginx:alpine`. It runs as root on purpose (its comment: Railway's runtime rejected the non-root path). Template: `apps/app/nginx.conf.template`. `Dockerfile.web` is the Cloud Run rollback file, not a Railway one. `Dockerfile.web.depot` builds the preview image.            |
| Railway config   | `apps/app/railway.json`: `numReplicas` 1, `sleepApplication` false, health check `/` (timeout 120 s), restart on failure (3 tries), `drainingSeconds` 30.                                                                                                                                               |
| Docs             | `docs/railway-env-matrix.md` (`app-web`), `docs/railway-execution-runbook.md` section 8, `docs/depot-railway-image-cutover.md`, `docs/migration/customer-web-on-workers.md`.                                                                                                                              |
| CI paths         | Area `apps/app/**` starts `app · typecheck + tests`. Area `.depot/**`, `apps/app/nginx.conf.template` and others start `workflow contract · drift guard`. `images.yml`, `pre-deploy-verify.yml`, `perf-budgets.yml` and `public-sourcemap-probe.yml` read it.                                              |
| Variable names   | Build time only: the `EXPO_PUBLIC_*` `ARG` set and `RAILWAY_GIT_COMMIT_SHA`. Runtime: `PORT`. Full list: Appendix A.3.                                                                                                                                                                                 |
| Relies on        | Railway forwards a service variable as a build argument only when the Dockerfile declares the `ARG`. Skipped Builds must stay off, or another environment's cached bundle can be served (runbook section 8).                                                                                            |
| Status           | `PENDING`: runtime decision D8. A replacement is already being built: see 3.1.                                                                                                                                                                                                                         |

### 2.5 `mongo-backup` (production cron)

| Field            | Entry                                                                                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role             | Nightly offsite backup: `mongodump --oplog` streamed to a private Cloudflare R2 bucket, a SHA-256 sidecar, then a BetterStack dead-man ping. Railway is the only dump producer. Depot only restores (drill) and never produces a dump (`knowledge/delivery/deploy-lanes.md`).             |
| Schedule         | `0 17 * * *`, which is UTC, so midnight Bangkok (UTC+7). `VERIFIED`: `scripts/backup/railway.json`; `scripts/backup/README.md` states that Railway cron is UTC.                                                                                                                              |
| Start command    | `/usr/local/bin/mongo-r2-backup` (`scripts/backup/railway.json`; the image `CMD` is the same).                                                                                                                                                                                            |
| Dockerfile       | `scripts/backup/Dockerfile`: `debian:bookworm-slim`, MongoDB Database Tools 100.17.0 and AWS CLI 2.22.35 (build args), runs as `mongobackup`. The build context is the repository root.                                                                                                     |
| Railway config   | `scripts/backup/railway.json`: restart policy `NEVER`, `numReplicas` 1, the cron above, watch pattern `scripts/backup/**`. The README warns that config as code does not write back to dashboard settings, so the dashboard carries the same expression.                                     |
| Docs             | `scripts/backup/README.md` (setup runbook), `scripts/backup/ISSUE-1088-CLOSURE.md`, `knowledge/platform/backups.md`.                                                                                                                                                                       |
| CI paths         | Area `scripts/**` starts `delivery scripts · guards`, which includes `scripts/backup/mongo-r2-backup.test.mjs`. `images.yml` builds it on pushes touching `scripts/backup/**`. `mongo-restore-drill.yml` (weekly) restores from the bucket. `railway-config-drift.yml` runs at 19:30 UTC, after the backup window. |
| Variable names   | `MONGO_BACKUP_URI`, `MONGO_BACKUP_R2_ACCOUNT_ID`, `MONGO_BACKUP_R2_ACCESS_KEY_ID`, `MONGO_BACKUP_R2_SECRET_ACCESS_KEY`, `MONGO_BACKUP_R2_BUCKET`, `BACKUP_LABEL`, `BACKUP_RETRY_BASE_SECONDS`, `BACKUP_SIDECAR`, `BACKUP_RETENTION_DAYS`, `BACKUP_RETENTION_MIN_KEEP`, `BACKUP_RETENTION_KEEP_KEYS`, `BACKUP_DEADMAN_URL`. |
| Relies on        | A Railway reference to the database service (or a dedicated user with MongoDB's built-in `backup` role) for `MONGO_BACKUP_URI`, Railway cron (a service that runs and exits), the private network to `mongodb.railway.internal`.                                                              |
| Status           | `PENDING`: database destination. The producer has to follow the database. See 3.2.                                                                                                                                                                                                        |

### 2.6 `MongoDB` (production database)

| Field            | Entry                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role             | The live database of the money path: one internal replica set `rs0`, one node. Internal host `mongodb.railway.internal` (`scripts/backup/README.md`).                                                                                                                                                                  |
| Version          | MongoDB 8.3.7. `VERIFIED` for 15 Nov 2026: `docs/migration/stage-0-evidence.md`, S0.10 (database `gogocash`, 193 collections). `CONFLICT` with older docs: the runbook (section 3) pins `mongo:8.0.4`, and `docs/railway-mongo-replica-set.md` gives 8.0.4 (dev) and 8.3.4 (staging) as of 20 Jul.                       |
| Image and volume | Per the replica-set runbook: a custom Docker service on a pinned MongoDB 8.x image, persistent volume at `/data/db`, started with the `GLIBC_TUNABLES` setting that runbook specifies (Railway hosts on kernel 6.19 or later hit SERVER-121912) and an internal-authentication key file. The volume name `mongodb-volume` is `SNAPSHOT ONLY`: no repository file names it. |
| Config as code   | None. The service is in neither the lane contract nor the drift contract.                                                                                                                                                                                                                                              |
| Docs             | `docs/railway-mongo-replica-set.md`, `docs/railway-migration.md` (sections 1 and 5), `knowledge/platform/mongo-ops.md`, `knowledge/platform/backups.md`, `docs/RECOVERY.md`, `docs/migration/stage-0-evidence.md`.                                                                                                       |
| CI paths         | Nothing deploys it. `mongo-restore-drill.yml` restores its offsite archive weekly. `mongo-recorded-nightly.yml` runs against a throwaway local replica set, not this service.                                                                                                                                          |
| Variable names   | Service side: `GLIBC_TUNABLES`. The Railway reference other services use: `MongoDB.MONGO_URL`. Consumers: `MONGO_URI` (API, worker) and `MONGO_BACKUP_URI` (backup).                                                                                                                                                    |
| Backups          | Railway volume snapshots, Railway native backups (daily and weekly, verified 2026-07-26 in `knowledge/platform/backups.md`) and the offsite R2 copy from 2.5.                                                                                                                                                           |
| Status           | `PENDING`: database destination and write-freeze (section 8).                                                                                                                                                                                                                                                          |

### 2.7 `gogocash-api-preview` (preview)

| Field          | Entry                                                                                                                                                                                                                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role           | Preview NestJS API. Host `api-preview.gogocash.co`, plus the alias `api-staging.gogocash.co`, a custom domain on this service (its retirement is #7013, not started).                                                                                                                                                       |
| Start, build   | As production: `node -r /app/apps/api/dist/analytics/tracing.bootstrap.js /app/apps/api/dist/main`, `apps/api/Dockerfile`.                                                                                                                                                                                                   |
| Railway config | `apps/api/railway.preview.json`: the same as production except `sleepApplication` is true. Source: GitHub branch `preview`.                                                                                                                                                                                                  |
| Docs           | `docs/railway-preview-service-split.md`, `knowledge/delivery/environments.md`.                                                                                                                                                                                                                                                |
| CI paths       | `pre-deploy-verify.yml` waits for it on pushes to `preview`. `staging-smoke.yml` (twice daily) and `e2e-preview.yml` (daily, advisory) test it through the preview hosts. `railway-config-drift.yml` compares it with `apps/api/railway.preview.json`.                                                                       |
| Variable names | The same name set as the API (Appendix A.1). Environment identity comes from `RAILWAY_ENVIRONMENT_NAME`; an unknown or missing name under a production `NODE_ENV` fails closed as production (`docs/agents/lessons/api/2026-11-16-unknown-deployment-env-fails-closed-as-production.md`). `MONGO_URI` carries no database path.   |
| Status         | `PENDING`: runtime decision D8.                                                                                                                                                                                                                                                                                              |

### 2.8 `gogocash-admin-preview` (preview)

| Field          | Entry                                                                                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Role           | Preview admin. Host `admin-preview.gogocash.co`, behind Cloudflare Access with its own Access application.                                                                                                              |
| Start, build   | As production: `node /app/apps/admin/server.js`, `apps/admin/Dockerfile`.                                                                                                                                                |
| Railway config | `apps/admin/railway.preview.json`: as production except `sleepApplication` is true. Source: GitHub branch `preview`.                                                                                                       |
| Docs           | `docs/railway-preview-service-split.md`, `docs/railway-execution-runbook.md` section 9, `docs/railway-env-matrix.md` (the runtime guard: no `RESEND_API_KEY` or `POSTHOG_PERSONAL_API_KEY` on either admin service).        |
| CI paths       | As 2.3. Without the Cloudflare Access service-token pair, the admin checks in `pre-deploy-verify.yml` and the Staging smoke warn or skip (`docs/agents/lessons/CI/2026-11-25-staging-smoke-tests-preview-through-its-own-hosts.md`). |
| Variable names | The admin set (Appendix A.2). `CF_ACCESS_AUD` differs from production because it names this host's Access application.                                                                                                    |
| Status         | `PENDING`: runtime decision D8.                                                                                                                                                                                          |

### 2.9 `gogocash-app-preview` (preview, image from GHCR)

| Field          | Entry                                                                                                                                                                                                                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role           | Preview customer web at `preview.gogocash.co`.                                                                                                                                                                                                                                                                                 |
| What deploys it | The exact scanned image `ghcr.io/mygogocash/gogocash-app-web@sha256:<digest>`, no GitHub trigger (a repository trigger beside an image source fails the lane check). Railway holds a GHCR pull credential scoped to `read:packages`; without it the deploy fails at `CREATE_CONTAINER`. CI cannot use its own job token for GHCR, so `images.yml` uses `GHCR_USERNAME` and `GHCR_TOKEN`. |
| Repin          | The `repin-preview` job in `.depot/workflows/images.yml` (through `scripts/railway-repin-preview-app.mjs`) writes the digest with the Railway API, redeploys and proves the running deployment serves it. It uses `RAILWAY_PREVIEW_WRITE_TOKEN`. Production is never written by CI.                                           |
| Build          | `apps/app/Dockerfile.web.depot` through `docker-bake.hcl` target `app-web-preview`, tagged under the `ghcr.io/mygogocash` prefix.                                                                                                                                                                                              |
| Config         | `apps/app/railway.preview.json` declares one replica and sleep enabled. Railway runs this service from the pinned image. The drift check compares the file's deploy fields with the latest deployment manifest and checks the pinned image digest. One replica and sleep enabled are `SNAPSHOT ONLY` for this service (25 Nov service settings, section 9). |
| Rollback       | The previous exact digest; otherwise flip Source back to the repository and the Dockerfile path of `apps/app/railway.json` (`docs/depot-railway-image-cutover.md`).                                                                                                                                                              |
| Docs           | `docs/depot-railway-image-cutover.md`, `docs/railway-preview-service-split.md`, `.claude/skills/gogocash-app-web-images/SKILL.md`.                                                                                                                                                                                              |
| CI paths       | `images.yml`, `pre-deploy-verify.yml` (needs `RAILWAY_EXPECTED_PREVIEW_APP_IMAGE`), `railway-config-drift.yml`, `staging-smoke.yml`.                                                                                                                                                                                            |
| Variable names | Build time, through Depot: `PREVIEW_PUBLIC_BUILD_CONFIG_JSON`, the `EXPO_PUBLIC_*` bake variables, `GHCR_USERNAME`, `GHCR_TOKEN`. Runtime: `PORT`. Full list: Appendix A.3 and A.6.                                                                                                                                              |
| Status         | `PENDING`: runtime decision D8. See 3.1.                                                                                                                                                                                                                                                                                         |

### 2.10 `mongo-preview` (preview database)

| Field            | Entry                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role             | The preview database. Dedicated: never the production volume (`docs/railway-preview-service-split.md`). The database inside it is named `test`, not `gogocash`, because the preview `MONGO_URI` has no database path (`knowledge/delivery/environments.md`, checked 2026-08-09: 108 collections, 27 MB).                                                                                  |
| Version          | Not recorded in the repository for this service. Staging ran 8.3.4 as of 20 Jul (`docs/railway-mongo-replica-set.md`). `SNAPSHOT ONLY`.                                                                                                                                                                                                                                                  |
| Name and volume  | The lane docs and `scripts/railway-lane-check.mjs` say `mongo-preview`. `docs/railway-mongo-replica-set.md` and `docs/railway-migration.md` still say `mongo-staging` (for example the host `mongo-staging.railway.internal`), and the repository does not say whether the internal hostname changed with the name. The volume name `mongo-staging-volume` is `SNAPSHOT ONLY`.                 |
| Config as code   | None.                                                                                                                                                                                                                                                                                                                                                                                    |
| Trap             | A freshly provisioned preview database holds no legal documents. `/legal-documents/readiness` then returns 503, the pre-deploy gate fails, and nothing in CI seeds them (`docs/depot-railway-image-cutover.md`).                                                                                                                                                                          |
| Status           | `PENDING`: database destination.                                                                                                                                                                                                                                                                                                                                                         |

### 2.11 Cloudflare Workers that touch Railway

| Worker                   | Config                                          | State                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gogocash-admin-mcp`     | `packages/admin-mcp/wrangler.jsonc`             | Deployed on preview only (custom domain `mcp-admin-preview.gogocash.co`, `workers_dev` off). Its `GOGOCASH_API_URL` var names the Railway-hosted preview API, and it posts an Access token to the API's `/admin/session/mcp/exchange`. The preview API hostname must keep answering. Deploy and Access secrets are founder-owned (`knowledge/admin/admin-mcp.md`). Names: `GOGOCASH_API_URL`, `MCP_PUBLIC_ORIGIN`, `ACCESS_AUTHORIZATION_URL`, `ACCESS_CLIENT_ID`, `ACCESS_CLIENT_SECRET`, `ACCESS_JWKS_URL`, `ACCESS_TOKEN_URL`, `GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION`, `GOGOCASH_ADMIN_MCP_WRITES`; bindings `OAUTH_KV`, `OAUTH_PROVIDER`. |
| `gogocash-customer-web`  | `packages/customer-web-worker/wrangler.jsonc`   | Built, not deployed. No routes, no custom domain, no secret and no account id in the file. See 3.1.                                                                                                                                                                                                                                                |

## 3. Starting points

Three places in the repository are where an exit starts. None is changed by this register.

### 3.1 `packages/customer-web-worker`

A Cloudflare Worker that serves the customer web export with the routes and headers of `apps/app/nginx.conf.template`. It would replace the nginx runtime of `apps/app/Dockerfile.web.railway` (and with it the `@gogocash/mobile` and `gogocash-app-preview` services). It is built and tested locally, and not deployed.

| Item                     | State                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package                  | `@gogocash/customer-web-worker` 0.1.0, private. Worker name `gogocash-customer-web`.                                                                                                                                                                                                                                           |
| Config                   | `packages/customer-web-worker/wrangler.jsonc`: assets from `../../apps/app/dist` (the Expo web export), single-page-application fallback, `workers_dev` and `preview_urls` off. No routes, no custom domain, no secret and no account id, so nothing in it can reach a Cloudflare account. `main`, the `ASSETS` binding and `run_worker_first` are left for the deploy step (W.2, #6449). |
| Variable names           | `vars`: `FIREBASE_HELPER_HOST`, `SHARE_API_HOST` (both placeholders on a `.invalid` host, so a Worker deployed without the real ones fails closed with 502). Binding: `ASSETS`. The nginx template uses the same two names plus `PORT`.                                                                                  |
| Code                     | `src/worker.ts` (request handler, decision order follows nginx), `src/routes.ts`, `src/headers.ts`, `src/proxy.ts`, `src/parseNginxConf.ts`, each with a test file next to it.                                                                                                                                                  |
| Tracking                 | Epic #6394 (customer web on Workers, W.1 to W.6); W.1 is #6448; the preview deploy is W.2 (#6449); the production DNS switch is W.5 (#6452), a founder step. Status as of the epic body of 15 Nov; this register does not track it.                                                                                              |
| CI gap                   | `.depot/workflows/ci.yml` job `packages · typecheck + tests` runs `@gogocash/analytics-schema` and `@gogocash/brand-shell` only. The Worker's typecheck and tests run in `.githooks/pre-push`, whose comment says wiring them into CI is a `.depot/` change the founder merges. `VERIFIED`.                                       |
| Conflict to resolve at W.2 | `knowledge/delivery/environments.md` says a Cloudflare Worker route on `preview.gogocash.co/*` "must not exist" because it bypasses Railway (stale build, no `x-railway-request-id`). Deploying this Worker on preview is that route. The two have to be reconciled when W.2 starts. `CONFLICT` (in waiting).               |
| Status                   | `PENDING`. The card is held by the Neon lane; this register leaves it alone.                                                                                                                                                                                                                                                     |

### 3.2 `scripts/backup`

The only Railway cron and the only producer of the offsite copy. It is tied to Railway twice: it runs as a Railway cron service, and it reads the database through a Railway reference or a private hostname.

| Item                | State                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files               | `Dockerfile`, `railway.json`, `mongo-r2-backup.sh`, `mongo-r2-backup.test.mjs`, `local-restore-proof.sh`, `README.md`, `ISSUE-1088-CLOSURE.md`.                                                                                                                                                                                                                  |
| Commands            | `npm run test:mongo-r2-backup`, `npm run backup:restore-proof:local` (restores the immutable archive into MongoDB 8.3.7 with Tools 100.17.0), `npm run depot:build:backup`.                                                                                                                                                                                       |
| What the exit decides | The dump tool is MongoDB's. Once the database destination is decided, the producer, its credential and its restore drill have to follow it. Not decided here.                                                                                                                                                                                                   |
| Left open in the README | The retention gate in `scripts/backup/README.md` requires keeping `BACKUP_RETENTION_DAYS` unset until historical archives are fingerprinted (G0-a, #3038) and the 28 Jul archive decision is settled. It requires `BACKUP_DEADMAN_URL` before offsite backup closure. The script enables pruning and the success heartbeat only when their respective variables are nonempty. Check presence on `mongo-backup` in the console (section 11). |
| Archive label       | The producer names each archive `mongo/<label>-<UTC stamp>.archive.gz`, with `BACKUP_LABEL` defaulting to `railway` (`scripts/backup/mongo-r2-backup.sh`). The weekly drill pins `BACKUP_LABEL: railway` and lists only `mongo/railway-*` keys (`.depot/workflows/mongo-restore-drill.yml`), so a producer moved under a new label leaves the drill on the old archives until its freshness check fails. Changing the drill's label is a `.depot/` change. |
| Status              | `PENDING`: database destination.                                                                                                                                                                                                                                                                                                                               |

### 3.3 `docs/railway-*.md` and the docs around them

| Doc                                                                  | What it is                                                                                                             | Where it is stale or overlaps                                                                                                                                                  |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [railway-env-matrix.md](./railway-env-matrix.md)                     | Per-service variable matrix with `railway variables --set` commands. The source for what each variable does.            | Names the production web service `app-web` (and once `gogocash-app`); the tooling calls it `@gogocash/mobile`. Cites `.github/workflows/deploy-*-staging.yml`, which no longer exist. |
| [railway-execution-runbook.md](./railway-execution-runbook.md)       | The production cutover runbook (Cloud Run to Railway), with section 8 (build reuse) and section 9 (certificate renewal). | Section 3 still pins `mongo:8.0.4`. Section 8 cites `.github/workflows/{staging,production}-smoke.yml`; those workflows are in `.depot/workflows/`. Appendix A describes the `app-staging` and `admin-staging` hosts that were retired on 25 Nov.        |
| [railway-migration.md](./railway-migration.md)                       | The staging runbook for the same move.                                                                                  | Written for "staging", which is now the preview environment.                                                                                                                    |
| [railway-mongo-replica-set.md](./railway-mongo-replica-set.md)       | How a Railway MongoDB service becomes a single-node replica set. Status dated 20 Jul, production note 28 Jul.           | Versions (8.0.4, 8.3.4) are older than the 8.3.7 recorded on 15 Nov. Uses `mongo-staging` in its examples.                                                              |
| [railway-preview-service-split.md](./railway-preview-service-split.md) | The preview topology and the provisioning checklist (issue #1087). Updated for the 25 Nov staging retirement.          | Updated 25 Nov 2026. No conflict found.                                                                                                                                         |
| [depot-railway-image-cutover.md](./depot-railway-image-cutover.md)   | The GHCR image lane for the preview app, with the production cutover (R0) held for an explicit go.                       | No conflict found. Names the fresh-preview-database trap (2.10).                                                                                                                |

Around them: `knowledge/delivery/deploy-lanes.md`, `knowledge/delivery/environments.md`, `knowledge/delivery/production-cutover-status.md`, `knowledge/delivery/kill-switches.md`, `knowledge/delivery/legacy-gcp.md`, `knowledge/platform/backups.md`, `knowledge/platform/mongo-ops.md`, `knowledge/platform/neon.md`, `docs/RECOVERY.md`, `docs/depot.md`.

## 4. Code that assumes Railway

Application code reads Railway-injected names and decides behaviour from them. No code is changed by this register. The first row matters most: there is no platform-neutral deployment identity on `main`.

| Where                                                                                                                                                                                 | Names                                                                                     | What it does on Railway                                                                                                                                                                                                | What changes off Railway                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deployment identity, in `apps/api/src`: `config/data-store.config.ts`, `offer/deployment-proof.ts`, `offer/isolation-attestation.ts`, `analytics/*`, `policy/*`, `customer-billing/revenuecat-deployment-environment.ts` and others (about 20 files) | `RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_GIT_COMMIT_SHA`                                      | Names the environment and the release for telemetry labels, `/offer/deployment-proof`, the RevenueCat environment and QA guards. A production `NODE_ENV` counts as production unless the name is on a non-production allowlist. | `DEPLOY_ENV` is read only as a fallback in two operator tools (`missing-orders.cli.ts`, `missing-orders.seed.ts`). #3469 and #3471 added a neutral identity, but they merged on 14 Oct, before the 16 Oct reset, and are not on `main`. `VERIFIED`. |
| Admin Access gate: `apps/admin/src/lib/cloudflareAccess.ts`                                                                                                                            | `RAILWAY_ENVIRONMENT`, `RAILWAY_SERVICE_NAME`, `RAILWAY_PROJECT_ID`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | With neither Access variable set, the gate is misconfigured and answers 503 on Railway.                                                                                                                                | With neither variable set and no Railway marker, the gate mode is `off`: the origin would accept requests that did not pass Cloudflare Access. Both variables must be set on any new host. Security-relevant.                                      |
| Admin BFF upstream: `apps/admin/src/lib/adminUpstreamSafety.ts`, used by the `/api/backend/*` proxy (`apps/admin/src/lib/backendProxy.ts`)                                            | same three markers, `API_URL`, `NEXT_PUBLIC_API_URL`                                      | The proxy requires `API_URL` and answers 503 `ADMIN_UPSTREAM_MISSING` without it. On Railway or off, an `API_URL` on a public Railway host (`*.railway.app`, which covers `*.up.railway.app`) or on `api.gogocash.co`, `api-staging.gogocash.co`, `api-beta.gogocash.co` or `api-dev.gogocash.co` is refused with 503 `ADMIN_UPSTREAM_UNSAFE_PUBLIC`; any other host passes, `localhost` and `*.railway.internal` included. The server-side sign-in call (`POST /admin/login`) skips this check, on Railway too: it goes to `API_URL`, else `NEXT_PUBLIC_API_URL` (`resolveAdminRuntimeApiUrl` in `backendProxy.ts`). | The check reads `API_URL` only. With no marker and no `API_URL`, the proxy falls back to `NEXT_PUBLIC_API_URL` with no host check. The image refuses to build without `NEXT_PUBLIC_API_URL` (`apps/admin/Dockerfile`), and its production value is `https://api.gogocash.co` (`docs/railway-env-matrix.md`), so an admin moved without `API_URL` sends every BFF call and the sign-in call, forwarder header included, over the public edge, and nothing fails or logs it. A new runtime must set `API_URL` to a private path to the API, or the rule must change to fail closed off Railway too. A new public API host that is not on the list passes everywhere. |
| Admin forwarder, API side: `apps/api/src/auth/admin-forwarder.guard.ts`                                                                                                               | `ADMIN_FORWARDER_SECRET`, the four `RAILWAY_*` markers, `NODE_ENV`                         | The secret is required under a production `NODE_ENV`, or when any of the four markers is set. Without it `/health` answers 503 and the four pre-auth admin routes answer 403 `ADMIN_FORWARDER_REQUIRED`.                        | The runtime stage of the API image sets `NODE_ENV=production`, so for the API the requirement and the `/health` 503 stay, unless a new runtime overrides `NODE_ENV`. The markers only extend it to non-production Railway environments. The admin's half of the check is Railway-only (next row). |
| Admin forwarder, admin side: `apps/admin/src/lib/adminForwarder.ts`, `apps/admin/src/app/api/health/route.ts`                                                                         | `ADMIN_FORWARDER_SECRET`, the admin's three markers, request header `x-real-ip`           | With any of the three markers set and the secret unset or blank, `/api/health` answers 503, so the deployment fails its health check and never replaces the one serving. With the secret set, the BFF proxy and the server-side sign-in call send it as `x-admin-forwarder`, and send the request's `x-real-ip` as `x-admin-client-ip` when it looks like an IP address. The file calls `x-real-ip` Railway's `X-Real-IP`, "the peer its edge accepted the connection from". | With no marker the check is off ("Railway only, not NODE_ENV"), although the admin image also sets a production `NODE_ENV`. Without the secret, `/api/health` stays at 200 while the API answers 403 `ADMIN_FORWARDER_REQUIRED` on `POST /admin/login`, `/admin/accept-invite`, `/admin/forgot-password` and `/admin/reset-password`, so nobody can sign in, accept an invite or reset a password, and the admin's health check stays green. A new runtime needs a forwarder check that does not depend on Railway markers, or a manual check before cutover. `x-real-ip` then carries whatever the new edge sends: unless the edge overwrites it with the connection peer, a caller chooses the client IP the API rate-limits by. Security-relevant. |
| Scheduler heartbeat: `apps/api/src/ops-alert/scheduler-heartbeat.writer.ts`                                                                                                            | `RAILWAY_SERVICE_NAME`                                                                    | The heartbeat key is the Railway service name; a stale heartbeat of the cron owner emails `OPS_ALERT_EMAIL`.                                                                                                           | Without the name the writer logs "Liveness attestation is Railway-only" and writes no beat. The matrix says an owner that has never beaten is deliberately never alerted, so a dead cron owner would go unreported.                                   |
| Client IP: `apps/api/src/auth/rate-limit.guard.ts`                                                                                                                                     | `CF_EDGE_HEADER`, `CF_EDGE_SECRET`, `ADMIN_FORWARDER_SECRET`                              | Trusts Cloudflare's client IP only when the edge secret matches. For the admin hop it trusts `x-admin-client-ip`, "the peer Railway's edge observed", sent over the private network; the admin copies it from the request's `x-real-ip` (`apps/admin/src/lib/adminForwarder.ts`). | A new network path changes what that peer is. The logic has to be re-proved for the new path (see the admin-side forwarder row).                                                                                                                       |
| CORS: `apps/api/src/common/cors-origins.ts`, allow-set built in `apps/api/src/main.ts`                                                                                                 | `CORS_EXTRA_ORIGINS`                                                                      | Exact match only: no wildcard, suffix or substring match. The built-in list holds the two Railway preview custom domains (`preview.gogocash.co`, `admin-preview.gogocash.co`), seven staging origins (five under `gogocash.co`, one Firebase Hosting, one Firebase App Hosting), the four production origins (`app`, `admin`, apex, `www`) and, outside a production deployment, five `localhost` origins. It holds no `*.up.railway.app` origin: a Railway-generated origin can be allowed only through `CORS_EXTRA_ORIGINS` (comma-separated exact origins). The file's header names the Railway preview hosts as an example of that variable's use. | `CORS_EXTRA_ORIGINS` moves only if its value is copied, and any `*.up.railway.app` origin in it then stays allowed after the Railway service is gone: read it first (section 11). Production comes from `RAILWAY_ENVIRONMENT_NAME` when set, else `NODE_ENV`, so off Railway the API image's production `NODE_ENV` keeps the `localhost` origins out. The staging origins remain. Security code: review before removing. |
| Web origin: `apps/app/src/auth/canonicalWebOrigin.ts`                                                                                                                                  | (the suffix `.up.railway.app`)                                                            | Folds a Railway-generated host back to the canonical origin for provider sign-in.                                                                                                                                      | Not needed after the exit, but sign-in redirect rules mention it.                                                                                                                                                                                     |
| Release marker: `apps/app/scripts/webEnvManifest.mjs`, `apps/admin/scripts/envManifest.mjs` | `RAILWAY_GIT_COMMIT_SHA` (a build `ARG` in `apps/admin/Dockerfile`, `Dockerfile.web.railway` and `Dockerfile.web.depot`), `GITHUB_SHA`, `GIT_COMMIT_SHA` | Writes the `commit` field of `env-manifest.json` from `RAILWAY_GIT_COMMIT_SHA`, then `GITHUB_SHA`, then `GIT_COMMIT_SHA`. The deploy gate and the acceptance script compare that field with the expected SHA. The Depot bake already passes its own `COMMIT_SHA` in as `RAILWAY_GIT_COMMIT_SHA`. | A mild coupling: both scripts have fallbacks, so another builder can supply `GITHUB_SHA` or `GIT_COMMIT_SHA`. The API is the real one: it reads `RAILWAY_GIT_COMMIT_SHA` at runtime in the files of row 1. |

## 5. Railway platform features in use

| Feature                              | Where it is used                                                                                                                                                  | Evidence                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Private network (`*.railway.internal`) | Admin to API (`API_URL`); API, worker and backup to the database (`mongodb.railway.internal`).                                                                   | `docs/railway-env-matrix.md`, `apps/admin/src/lib/adminUpstreamSafety.ts`, `scripts/backup/README.md`.                    |
| Reference variables                  | `${{MongoDB.MONGO_URL}}` for `MONGO_URI` and `MONGO_BACKUP_URI`; seven catalogue-publisher names copied from API to worker with `${{gogocash-api.NAME}}`; the Shared Variable `shared.WITHDRAWALS_ENABLED` for the withdrawal brake. Whether the shared variable is set is `SNAPSHOT ONLY`. | `docs/railway-env-matrix.md` (Legacy cron gate, Withdrawal brake).                                                        |
| Cron service                         | `mongo-backup`.                                                                                                                                                   | `scripts/backup/railway.json`.                                                                                            |
| Always-on, replica pin, sleep        | Repo-sourced app services declare `numReplicas: 1` and `sleepApplication: false` in production, `true` in preview. For the GHCR-sourced `gogocash-app-preview`, one replica and sleep enabled are `SNAPSHOT ONLY` (section 9). The in-process money crons need one replica because `SCHEDULER_LOCK_ENABLED` was off in production on 15 Nov (S0.10). | `apps/*/railway*.json`, `docs/railway-execution-runbook.md` section 0 and the recorded preview service settings in section 9. |
| Health check, restart, draining      | `/health` (API), `/api/health` (admin), `/` (customer web); restart on failure, 3 tries; `drainingSeconds` 30 (API, worker, customer web). A failing health check keeps the previous deployment serving, which the admin Access gate and the forwarder secret use as a deploy gate. Off Railway only the API half of the forwarder gate remains: the API's `/health` still answers 503 without the secret under its production `NODE_ENV`, but the admin's `/api/health` checks the secret, and the absence of both Access variables, only when a Railway marker is set (section 4). A half-set or malformed Access pair still fails it anywhere. | `apps/*/railway*.json`; `docs/railway-env-matrix.md`; `apps/api/src/app.controller.ts`, `apps/admin/src/app/api/health/route.ts`. |
| GitHub triggers and watch patterns   | Branches `production` and `preview` of `mygogocash/gogocash-monorepo`; per-service `watchPatterns`. Skipped Builds must be off for the two build-time-inlined front-ends. | `scripts/railway-lane-check.mjs`; `docs/railway-execution-runbook.md` section 8.                                          |
| Dockerfile builds with build args    | A service variable reaches the build only when the Dockerfile declares an `ARG`. `RAILWAY_GIT_COMMIT_SHA` is such an `ARG`.                                          | `apps/admin/Dockerfile`, `apps/app/Dockerfile.web.railway`, `docs/railway-env-matrix.md`.                                 |
| Image source with registry credential | `gogocash-app-preview` only.                                                                                                                                     | `docs/depot-railway-image-cutover.md`.                                                                                    |
| Custom domains and TLS               | Railway issues and renews each domain's certificate over HTTP-01. The Cloudflare zone is on SSL Full (strict), so a failed renewal is a 526. Admin hosts need an Access bypass for `/.well-known/acme-challenge/*`. | `docs/railway-execution-runbook.md` section 9.                                                                            |
| Volumes, snapshots, native backups   | The two Mongo services.                                                                                                                                           | `knowledge/platform/backups.md`.                                                                                          |
| CLI, GraphQL API, `ssh`, logs, TCP proxy | `railway` CLI (`scripts/railway-apply-secrets.sh`, `railway up`, `railway ssh`, `railway logs`); the Railway GraphQL API from CI with three tokens (section 6); the MongoDB public TCP proxy, the operator path to the database from off the platform for dump, restore and one-off scripts (one script composes the URI from `RAILWAY_TCP_PROXY_DOMAIN` and `RAILWAY_TCP_PROXY_PORT`). | `scripts/railway-apply-secrets.sh`, `.depot/workflows/pre-deploy-verify.yml`, `docs/depot-railway-image-cutover.md`. TCP proxy: `docs/railway-migration.md` section 5, `docs/railway-mongo-replica-set.md` section 7, `docs/railway-execution-runbook.md` (media migration), `scripts/involve-partner-row-contamination-audit.cjs`. |
| Response headers as proof            | `x-railway-request-id` and `x-railway-*` prove a request reached Railway; the ACME check and the production deploy check read them.                                  | `docs/railway-execution-runbook.md` section 9, `knowledge/delivery/deploy-lanes.md`.                                      |
| Region and replicas                  | The snapshot reports Singapore and one replica each.                                                                                                               | See section 9, rows 8–9, for the evidence by service.                                                                     |

## 6. CI, scripts and tokens that touch Railway

Names below are read from the workflow and script files. No secret store was listed (`docs/agents/lessons/agents/2026-11-27-never-list-secret-store-names-in-briefs.md`). The owner of each secret is not recorded in the repository unless a doc says so.

### 6.1 Workflows (`.depot/workflows/`)

| Workflow                      | When                                                                          | Railway or GHCR dependency                                                                                                                                  | Secret and variable names it references                                                                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `images.yml`                  | Push to `preview` or `production` touching app, package, backup or bake paths; manual | Builds and scans the candidate images, publishes GHCR tags. Job `repin-preview` writes the preview app digest to Railway through the Railway API.            | `GHCR_USERNAME`, `GHCR_TOKEN`, `RAILWAY_PREVIEW_WRITE_TOKEN`, `PREVIEW_PUBLIC_BUILD_CONFIG_JSON`, `PRODUCTION_PUBLIC_BUILD_CONFIG_JSON`, `POSTHOG_CLI_API_KEY`, `POSTHOG_CLI_HOST`, `POSTHOG_CLI_PROJECT_ID` |
| `pre-deploy-verify.yml`       | Push to `preview` or `production`; manual with `expected_sha` and `app_image_ref` | Reads Railway deployments through the Railway GraphQL API and requires each redeployed service's newest deployment to be `SUCCESS` on the SHA. Then runs acceptance. | `RAILWAY_PREVIEW_READ_TOKEN`, `RAILWAY_PRODUCTION_READ_TOKEN`, variable `RAILWAY_PROJECT_ID`, `CLOUDFLARE_ACCESS_CLIENT_ID`, `CLOUDFLARE_ACCESS_CLIENT_SECRET`, `ACCEPTANCE_ADMIN_EMAIL`, `ACCEPTANCE_ADMIN_PASSWORD` |
| `railway-config-drift.yml`    | Daily 19:30 UTC; manual                                                       | Read-only: compares each service's latest deployment with the config file it deploys from.                                                                  | `RAILWAY_PREVIEW_READ_TOKEN`, `RAILWAY_PRODUCTION_READ_TOKEN`, variable `RAILWAY_PROJECT_ID`; input `RAILWAY_EXPECTED_PREVIEW_APP_IMAGE`                                                              |
| `production-smoke.yml`        | 02:00 and 14:00 UTC; push to `production`; manual                              | `scripts/railway-acceptance.sh` against the canonical hosts.                                                                                                | `CLOUDFLARE_ACCESS_CLIENT_ID`, `CLOUDFLARE_ACCESS_CLIENT_SECRET`                                                                                                                                      |
| `staging-smoke.yml`           | 02:00 and 14:00 UTC; manual                                                    | The same script against the preview hosts (`preview`, `admin-preview`, `api-preview`).                                                                      | `CLOUDFLARE_ACCESS_CLIENT_ID`, `CLOUDFLARE_ACCESS_CLIENT_SECRET`, `INVOLVE_POSTBACK_TEST_TOKEN`                                                                                                        |
| `mongo-restore-drill.yml`     | Mondays 05:00 UTC; manual                                                      | Restores the offsite archive made by `mongo-backup`. Never produces a dump. Pins `BACKUP_LABEL: railway`, the producer's default label (3.2).                | `MONGO_BACKUP_R2_ACCESS_KEY_ID`, `MONGO_BACKUP_R2_ACCOUNT_ID`, `MONGO_BACKUP_R2_BUCKET`, `MONGO_BACKUP_R2_SECRET_ACCESS_KEY`, `RESTORE_DRILL_DEADMAN_URL`                                              |
| `promote.yml`                 | Hourly for `preview`; production by manual dispatch                            | Moves the two branches Railway watches. Railway deploys on the branch push; CI does not call Railway to deploy.                                             | `GH_AUTOMATION_PAT`                                                                                                                                                                                   |
| `e2e-preview.yml`             | Daily 03:30 UTC (advisory)                                                     | Tests the preview environment.                                                                                                                              | `E2E_PREVIEW_CUSTOMER_TOKEN`, `E2E_PREVIEW_CUSTOMER_USER_ID`                                                                                                                                          |
| `public-sourcemap-probe.yml`  | Mondays 04:00 UTC                                                              | Probes public bundles.                                                                                                                                      | `CLOUDFLARE_ACCESS_CLIENT_ID`, `CLOUDFLARE_ACCESS_CLIENT_SECRET`                                                                                                                                      |

`ci.yml` makes no Railway call. `scripts/ci-workflows.test.mjs` and the `scripts/railway-*.test.mjs` suites pin these workflows and scripts, so changing one moves a pinned test. `.depot/**` and `scripts/risk-tier.*` are founder-locked for automerge (`knowledge/delivery/deploy-lanes.md`): an exit change there is a founder merge. `.github/workflows/` holds `_retired/`, `native-ios-macos.yml` and a README.

Railway file names also sit in CI and setup files. `.depot/workflows/docker-cache.yml` runs `docker-bake.hcl`'s `cache-warm` group on matching pushes to `main`. The group bakes `api`, `admin`, `app-web` and `backup`. The `app-web` target uses `apps/app/Dockerfile.web.depot`. The workflow references `apps/app/Dockerfile.web.railway` in its pull request and push path filters. `.depot/workflows/perf-budgets.yml` sets `RAILWAY_GIT_COMMIT_SHA` in its customer web and admin jobs. The `ci.yml` path filters name `scripts/railway-apply-secrets*`, `scripts/railway-acceptance*`, `.env.railway.production.example` and `apps/app/Dockerfile.web.railway`, and `.env.railway.production.example` is the template for the apply-secrets values file. Renaming or retiring `Dockerfile.web.railway` touches the `docker-cache.yml` and `ci.yml` path filters and comments in `perf-budgets.yml`.

### 6.2 Scripts and npm commands

| Script                                                                                       | What it does with Railway                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/railway-apply-secrets.sh`                                                           | Pushes runtime variables through the Railway CLI to the API, worker and admin. Pins the project, environment and service UUIDs, reads a gitignored values file, refuses build-time front-end variables, redeploys each changed service once. |
| `scripts/railway-config-drift.mjs`, `scripts/railway-lane-check.mjs`                         | Read the Railway project through its API and compare it with the service contracts and branch triggers above.                                                                                  |
| `scripts/railway-deployment-identity.mjs`, `scripts/railway-repin-preview-app.mjs`           | Check a deployment against its SHA or digest; repin the preview app image.                                                                                                                     |
| `scripts/promote.sh`, `scripts/promote-status.mjs`, `scripts/deployment/release-envelope.mjs` | Move and report on the `main`, `preview`, `production` chain; join build, deploy and acceptance evidence.                                                                                      |
| `scripts/railway-acceptance.sh`                                                              | Read-only HTTP probes; its default hosts are Railway-generated `*.up.railway.app` addresses; doubles as a CI gate.                                                                              |
| Legacy: `scripts/railway-cutover-app-staging.sh`, `scripts/railway-rebuild-frontends.sh`, `scripts/selective-sync-beta-db.sh` | Target the retired `app-staging` host, print rebuild steps, and refresh a beta Railway Mongo from Atlas.                                                                                       |
| `scripts/migration/prod-switches.cjs`                                                        | Reports which service runs the scheduled jobs (Neon move, Stage 0). Names the service from `RAILWAY_SERVICE_NAME`: `gogocash-api`, `gogocash-worker` or `gogocash-api-preview`, else `other` or `unset`. |
| `.claude/skills/gogocash-preview-check/scripts/preview-check-lib.mjs`                        | Lists the two Railway-generated production hosts (admin and API) among the production hosts a preview check refuses as its base and aborts any request to. A new runtime's origin hosts would need adding. |

npm commands: `railway:lane-check`, `railway:lane-check:preview`, `railway:lane-check:all`, `promote:preview`, `promote:production`, `promote:check`, `promote:status`.

### 6.3 Names that carry Railway access

`RAILWAY_TOKEN` is the job-level variable the scripts read. It is filled from `RAILWAY_PREVIEW_WRITE_TOKEN` (the repin job), or from `RAILWAY_PRODUCTION_READ_TOKEN` or `RAILWAY_PREVIEW_READ_TOKEN` by lane (verify and drift). CI never holds a production write token. Also: variable `RAILWAY_PROJECT_ID`; inputs `RAILWAY_EXPECTED_PREVIEW_APP_IMAGE` and `RAILWAY_EXPECTED_DEPLOYMENT_IDENTITY`. Owner: not recorded in the repository.

## 7. Edge, DNS and hostnames

Cloudflare holds DNS, the edge, Access and R2. Railway custom domains are records that point at Railway targets (not copied here).

| Host                                                          | Served by                                  | Note                                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api.gogocash.co`                                             | `gogocash-api`                             | Partner postback URLs name this host, so a DNS-level switch keeps them (the cutover runbook relied on it: API last, host unchanged, so the Involve postback URL was unaffected). |
| `admin.gogocash.co`                                           | `gogocash-admin`                           | Behind Cloudflare Access. Needs the ACME-challenge bypass (runbook section 9).                                                                               |
| `app.gogocash.co`, apex `gogocash.co`, `www`                  | `@gogocash/mobile`                         |                                                                                                                                                              |
| `api-beta.gogocash.co`                                        | `gogocash-api` (alias)                     | Kept for installed old clients per `knowledge/delivery/production-cutover-status.md`. See section 10, item 4.                                                |
| `api-preview.gogocash.co`, `api-staging.gogocash.co`          | `gogocash-api-preview`                     | `api-staging` is an alias. Retirement is #7013, not started.                                                                                                  |
| `admin-preview.gogocash.co`                                   | `gogocash-admin-preview`                   | Own Access application.                                                                                                                                      |
| `preview.gogocash.co`                                         | `gogocash-app-preview`                     |                                                                                                                                                              |
| `mcp-admin-preview.gogocash.co`                               | Cloudflare Worker `gogocash-admin-mcp`     | Not Railway.                                                                                                                                                 |
| `app-staging.gogocash.co`, `admin-staging.gogocash.co`        | no Railway service                         | Retired 25 Nov. Their DNS records still exist; #7013 removes them last.                                                                                       |
| `admin.dev.gogocash.co`, `app.dev.gogocash.co`               | dangling CNAMEs to `*.up.railway.app`      | A subdomain-takeover surface until deleted (`knowledge/delivery/environments.md`, Dev). These are the only two the doc lists.                                  |

The Cloudflare rule that adds the edge secret header (`CF_EDGE_HEADER`, `CF_EDGE_SECRET`) and the Access applications are Cloudflare-side settings: `SNAPSHOT ONLY`.

## 8. Pending

These three are open. This register marks them and does not decide them.

### 8.1 API and admin runtime: `PENDING`

Decision D8, card #6446 ("Neon S5.5: the host decision: where compute runs after the switch"): with a real invoice, Fronk decides whether the API and the worker stay on Railway. As of the card's body of 15 Nov it is not started and not decided, and it says that nothing moves under it: a move would be a new epic. The three Railway-retirement tests of #6354 are its input (the spike is built and not deployed). The card names the API and the worker. This register also marks the admin runtime pending, because the admin reaches the API over the Railway private network and deploys from the same Railway project; no card in the sources read decides it. The customer web has its own track (3.1).

What this register adds to that decision is the list of what a new runtime has to replace: the deployment identity names (section 4, row 1), the private network and its upstream rule, the Access gate, health, draining and always-on behaviour, cron and single-owner flags, certificates and the ACME bypass, and the CI tokens (sections 5 and 6).

### 8.2 Database destination: `PENDING`

`knowledge/platform/neon.md` (17 Nov) records that on 14 Nov 2026 the founder decided the database moves to Neon Postgres in Singapore, that nothing has moved, that production still runs on Railway MongoDB `rs0`, and that every production step keeps its own go from the founder. This register neither re-decides nor touches that. Until the move is done, the two database services, the `mongo-backup` cron and the `MongoDB.MONGO_URL` references stay on Railway, and so does anything that connects to that Mongo, such as the freeze runner and the read-only drill.

### 8.3 Write-freeze: `PENDING`

The repository holds the pieces and none is run by this register:

- the API maintenance gate: with `MAINTENANCE_WRITES_FROZEN_ENABLED` exactly `1`, every non-read request answers 503 (`apps/api/src/common/maintenance-gate.ts`, #6406, shipped off), and the app notice in `apps/app/src/maintenance/`;
- the MongoDB step: `scripts/migration/freeze-runner.mjs` (a held step-down proved by a refused write; names `FREEZE_MONGO_URI`, `FREEZE_HOLD_SECONDS`) and `scripts/migration/mongo-readonly-drill.mjs`. Its use in production belongs to a later stage and needs the founder's go (#6427).

Railway-specific points a freeze has to respect: stop the `gogocash-worker` crons before any database URI switch, because `scripts/railway-apply-secrets.sh` redeploys the worker last (`docs/agents/lessons/CI/2026-11-14-apply-secrets-redeploys-worker-after-api.md`); the runner's `--confirm-target` must name a host, never the set name `rs0` (`docs/agents/lessons/testing/2026-11-16-a-freeze-confirm-target-is-the-host-not-the-set-name.md`); switches that hold a cut-over instant, such as `PAID_ONLY_WITHDRAW_FROM`, must be copied exactly and never unset and set again (`docs/agents/lessons/money/2026-11-14-never-rearm-paid-only-withdraw-from-after-cutover.md`).

### 8.4 Left alone

`docs/migration/**`, the Neon Stage 1 files, card #6354 and the Neon lane, `spikes/**` (including `spikes/neon-timing/railway.json`, a temporary Railway service, and `spikes/cf-container-tests`), `.depot/**`, `.github/**` and `scripts/risk-tier.*` are not changed by this PR. The migration docs and card #6354 were read for status only.

## 9. Snapshot check

The 25 Nov snapshot, checked against `origin/main` at `8135e515a`.

| #  | Claim as given                                                                 | Repository evidence                                                                                                                                                                                                                  | Result                                                                                                                       |
| -- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1  | Production: `gogocash-api`, `gogocash-worker`, `gogocash-admin`, `@gogocash/mobile` | `scripts/railway-config-drift.mjs` and `scripts/railway-lane-check.mjs` list these four plus `mongo-backup`.                                                                                                                          | `VERIFIED` (names). That each exists in the console today is `SNAPSHOT ONLY`.                                                |
| 2  | `mongo-backup` cron `0 17 * * *` = midnight ICT                                | `scripts/backup/railway.json` `cronSchedule`; `scripts/backup/README.md`: Railway cron is UTC, and midnight Bangkok (UTC+7) is 17:00 UTC.                                                                                              | `VERIFIED`                                                                                                                   |
| 3  | MongoDB 8.3.7                                                                  | `docs/migration/stage-0-evidence.md` S0.10 (15 Nov): "MongoDB 8.3.7". `scripts/backup/README.md`: the restore proof runs 8.3.7.                                                                                                        | `VERIFIED` as of 15 Nov. That it is unchanged on 25 Nov is `SNAPSHOT ONLY`. The runbook and replica-set doc are older: `CONFLICT` (section 10, item 1). |
| 4  | MongoDB volume `mongodb-volume`                                                | No repository file names it.                                                                                                                                                                                                           | `SNAPSHOT ONLY`                                                                                                              |
| 5  | Preview: `gogocash-api-preview`, `gogocash-admin-preview`, `gogocash-app-preview` on GHCR | The same two scripts list them; `expectedPreviewLane.imageSources` requires `ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>` for the app; `.depot/workflows/images.yml` publishes it.                                            | `VERIFIED`                                                                                                                   |
| 6  | `mongo-preview`                                                                | Named in `docs/railway-preview-service-split.md`, `knowledge/delivery/environments.md` and `scripts/railway-lane-check.mjs`.                                                                                                          | `VERIFIED` (name). Older docs say `mongo-staging` (2.10).                                                                    |
| 7  | `mongo-preview` on `mongo-staging-volume`                                      | No repository file names the volume.                                                                                                                                                                                                   | `SNAPSHOT ONLY`                                                                                                              |
| 8  | Singapore                                                                      | `docs/migration/stage-0-evidence.md` S0.2b: region `asia-southeast1-eqsg3a` (Singapore), "every API, worker and admin service runs in that region", read from `railway status` on 15 Nov. No `region` key in any `railway*.json`. | `VERIFIED` for the API, worker and admin services as of 15 Nov. `SNAPSHOT ONLY` for the customer web, the backup cron and both databases. |
| 9  | One replica each                                                               | `numReplicas: 1` in all eight config files. The seven repo-sourced services use their files. For the GHCR-sourced `gogocash-app-preview`, `scripts/fixtures/railway-config-drift/preview-recorded-2026-11-25.json` records one replica and sleep enabled in the 25 Nov service settings. The two databases have no config file. | `VERIFIED` for the seven repo-sourced config declarations. `SNAPSHOT ONLY` for the preview web replica count, its sleep setting and the two database replica counts. `knowledge/delivery/environments.md` says admin has no `numReplicas` key: `CONFLICT` (stale doc). |
| 10 | The production web service is named `@gogocash/mobile`                         | The two scripts use that name. The env matrix and runbook also say `app-web`.                                                                                                                                                          | `VERIFIED` (the Railway name). Docs naming: `CONFLICT`.                                                                      |

## 10. Drift between repository sources

Nothing here is changed by this register. Each item is for the owner of that file.

1. **MongoDB version.** Runbook section 3 pins `mongo:8.0.4`; `docs/railway-mongo-replica-set.md` gives 8.0.4 (dev) and 8.3.4 (staging) as of 20 Jul; S0.10 records 8.3.7 for production on 15 Nov.
2. **Service name.** The env matrix and runbook say `app-web` (and once `gogocash-app`); `railway-config-drift.mjs` and `railway-lane-check.mjs` use `@gogocash/mobile`.
3. **Admin replicas.** `knowledge/delivery/environments.md` says `apps/admin/railway.json` has no `numReplicas` key; the file sets `"numReplicas": 1`.
4. **The `*-beta` aliases.** `knowledge/delivery/environments.md` calls them fully retired; `knowledge/delivery/production-cutover-status.md` and `docs/railway-preview-service-split.md` keep `api-beta` as a live alias for installed clients. Settle this before any DNS work.
5. **Stale workflow paths in docs.** The env matrix cites `.github/workflows/deploy-*-staging.yml`, and runbook section 8 cites `.github/workflows/{staging,production}-smoke.yml`. The first set no longer exists and the second is in `.depot/workflows/`. Runbook Appendix A still describes the retired staging hosts.
6. **`MEDIA_UPLOAD_SIGNING_SECRET`.** `scripts/railway-apply-secrets.sh` lists it in `API_KEYS` and `ROTATION_PRESEED_KEYS`, and `docs/secret-rotation-539.md` names it, but no non-test code in `apps/api` reads it (static scan). Confirm whether it is still used before an exit copies it.
7. **Neutral deployment identity.** PRs #3469 and #3471 added `DEPLOY_ENV` and `DEPLOY_REVISION` handling, but they merged on 14 Oct, before the 16 Oct reset of `main`, and are not on it. No neutral identity exists on `main` (section 4, row 1).

## 11. Console checks left for the owner

The repository cannot answer these. They are readings for the founder, or for an agent he authorises, and none is done by this PR:

- the volume names and sizes of both Mongo services, and their replica counts;
- the current replica count and sleep setting of `gogocash-app-preview` (section 9);
- the region of `@gogocash/mobile`, `mongo-backup`, `MongoDB`, `mongo-preview` and the three preview services;
- the MongoDB image tag on both databases and the `GLIBC_TUNABLES` setting;
- whether the Shared Variable `WITHDRAWALS_ENABLED` exists and which services reference it;
- presence of `BACKUP_RETENTION_DAYS` and `BACKUP_DEADMAN_URL` on `mongo-backup` (section 3.2), and whether the dashboard cron expression equals the file;
- that Skipped Builds is off for `gogocash-admin` and `@gogocash/mobile`;
- which custom domains are attached to which service, including `api-beta` and `api-staging`;
- the `CORS_EXTRA_ORIGINS` value on `gogocash-api` and `gogocash-api-preview`, for Railway-generated `*.up.railway.app` origins (section 4, CORS row);
- the Cloudflare rule that adds the edge secret header, and the Access applications and their ACME bypass.

## 12. Method and limits

- **Read:** the files cited. Workflow files under `.depot/` and `.github/` were read and not changed. GitHub cards #6446, #6394, #6427, #7013 and #6354 were read for their status. No Railway, Cloudflare, Depot or Neon console, CLI or API was used, no secret store was listed, and no deployment, migration or provisioning was run.
- **Variable names (Appendix A):** for the API image, the union of `process.env.NAME`, `env.NAME`, `env['NAME']` and `*_ENV = 'NAME'` constants in non-test `apps/api/src` and `apps/api/scripts`; names the env matrix documents that appear as quoted literals in that code; the key arrays of `scripts/railway-apply-secrets.sh`; and the four `PARTNER_ARCHIVE_R2_*` names read through a helper. For the admin: the same patterns in non-test `apps/admin` plus the Dockerfile `ARG` and `ENV` names. For the customer web: the Dockerfile `ARG` names, the `docker-bake.hcl` variables and the apply-secrets list.
- **Limits:** a name built at run time, or passed through a helper not listed above, is not found. A name here is one the code reads, not one that is set on Railway; the authoritative list is each Railway service's own variables, which this register does not read. Grouping by kind (credential, switch, endpoint) is by name only.

## Appendix A. Variable names by service (names only)

A name here is one the code reads, not one known to be set on Railway (section 12). Groups are by name only.

### A.1 API image: `gogocash-api`, `gogocash-worker`, `gogocash-api-preview`

One name set, because all three boot the same `AppModule` (`apps/api/src/worker.ts`, `apps/api/src/main.ts`). Which service owns a single-owner job is decided by values, not names: `CRON_ENABLED`, `TELEGRAM_BOT_TOKEN` with `TELEGRAM_POLLER_ENABLED`, the `QUEST_*` names and the `WITHDRAWAL*` names. `scripts/railway-apply-secrets.sh` writes its 36 API keys to the worker too, except `TELEGRAM_POLLER_ENABLED`. The runtime stage of the image sets `NODE_ENV=production`; `NODE_OPTIONS` is set in the build stage only (`apps/api/Dockerfile`). The Railway-coupled names are explained in section 4.

Switches that hold a cut-over instant (`PAID_ONLY_WITHDRAW_FROM`, `MAX_CAP_ENFORCE_FROM`, `UPSIZE_MAX_CAP_ENFORCE_FROM`) must be carried exactly and never unset and set again (`docs/agents/lessons/money/2026-11-14-never-rearm-paid-only-withdraw-from-after-cutover.md`). Fail-closed secrets (`INVOLVE_POSTBACK_SECRET`, `OPTIMISE_POSTBACK_SECRET`, `ACCESSTRADE_POSTBACK_SECRET`, `INVOLVE_AI_API_KEY`) reject every request when empty.

<details>
<summary>Platform and Railway-injected (12)</summary>

```text
APP_ENV FONTCONFIG_FILE NODE_ENV NODE_TLS_REJECT_UNAUTHORIZED OTEL_SERVICE_NAME PANGOCAIRO_BACKEND
PORT RAILWAY_ENVIRONMENT RAILWAY_ENVIRONMENT_NAME RAILWAY_GIT_COMMIT_SHA RAILWAY_PROJECT_ID
RAILWAY_SERVICE_NAME
```

</details>

<details>
<summary>Data stores, and the switches of the database move (9)</summary>

```text
DATA_STORE MONGO_URI PAYOUT_RECORD_DUAL_WRITE_ENABLED POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS
POSTGRES_POOL_SIZE POSTGRES_PRODUCTION_ENABLED POSTGRES_STATEMENT_TIMEOUT_MS POSTGRES_URL
USER_IDENTITIES_READ_PRIMARY
```

</details>

<details>
<summary>Credentials (secret by name, heuristic) (52)</summary>

```text
ACCESSTRADE_PASSWORD ACCESSTRADE_POSTBACK_SECRET ADMIN_FORWARDER_SECRET ANALYTICS_ACTOR_HMAC_SECRET
BOT_FX_API_KEY CF_EDGE_SECRET CF_PURGE_API_TOKEN FACEBOOK_MESSENGER_APP_SECRET
FACEBOOK_MESSENGER_VERIFY_TOKEN FACEBOOK_PAGE_ACCESS_TOKEN FIREBASE_API_KEY
FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON FIREBASE_SERVICE_ACCOUNT_JSON GA4_API_SECRET
GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CLIENT_SECRET GOOGLE_REFRESH_TOKEN IMPACT_ACCOUNT_SID
IMPACT_AUTH_TOKEN INVOLVE_AI_API_KEY INVOLVE_POSTBACK_SECRET INVOLVE_SECRET JWT_ADMIN_SECRET
JWT_SECRET LINE_MESSAGING_CHANNEL_SECRET LINE_MESSAGING_CHANNEL_TOKEN MEDIA_UPLOAD_SIGNING_SECRET
OPTIMISE_API_KEY OPTIMISE_POSTBACK_SECRET PARTNER_ARCHIVE_R2_ACCESS_KEY_ID
PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY PARTNER_SIGNING_KEK PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON
POSTHOG_KEY POSTHOG_PERSONAL_API_KEY PRIVATE_KEY_WITHDRAW R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
RESEND_API_KEY RESEND_WEBHOOK_SECRET REVENUECAT_SECRET_API_KEY REVENUECAT_WEBHOOK_AUTHORIZATION
REVENUECAT_WEBHOOK_HMAC_SECRET SALT_EDGE_SECRET SPONSOR_PARTNER_BEARER_TOKEN
SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX SPONSOR_PARTNER_HMAC_SECRET SPONSOR_PARTNER_HMAC_SECRET_SANDBOX
STRIPE_COMMERCE_WEBHOOK_SECRET STRIPE_SECRET_KEY TELEGRAM_BOT_TOKEN TELEGRAM_LOGIN_BOT_TOKEN
```

</details>

<details>
<summary>Switches (on and off, modes, cut-over instants) (135)</summary>

```text
ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED ACCOUNT_CLOSURE_PAYOUT_ENABLED ADD_SIGN_IN_STEP_UP_ENABLED
ADMIN_PARTNER_REFRESH_APPLY_ENABLED ADMIN_POINT_GRANT_SCHEDULE_ENABLED ANALYTICS_OUTBOX_ENABLED
AUTO_BRAND_CARD_TAGS_ENABLED BACKUP_PARTNER_ENABLED BOT_FX_ENABLED BRAND_AFFILIATE_INDEXES_READY
BRAND_TERMS_HISTORY_FROM CAMPAIGN_INBOX_ENABLED CASHBACK_LOCK_ENABLED CATALOGUE_AUTO_RETURN_ENABLED
CATALOGUE_DAILY_RUN_ENABLED CATALOGUE_VISIBILITY_EMAILS_ENABLED COMPARE_ENABLED
CONVERSION_SAVE_FAILURE_ALERT_ENABLED CONVERSION_UPDATE_GUARD_ENABLED CRON_ENABLED
DAILY_CHECKIN_ENABLED DAILY_POINTS_FENCE_ENABLED E2E_DISABLE_RATE_LIMIT
EMAIL_UNDELIVERABLE_SKIP_ENABLED ENABLE_ACCESSTRADE_CONVERSION_INGESTION ENABLE_API_DOCS
ENABLE_IMPACT_CONVERSION_INGESTION ENABLE_OPTIMISE_CONVERSION_INGESTION FLASH_SALE_ENABLED
FLOATING_WIDGET_ENABLED GA4_MEASUREMENT_PROTOCOL_ENABLED GCS_MEDIA_UPLOAD_DISABLED
GOGOPASS_BILLING_LEDGER_ENABLED GOGOTRACK_ENABLED GOLINK_PREVIEW_REQUIRE_SIGNIN GOTOTRACK_ENABLED
HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED HOME_FEED_ENABLED IMPACT_ACTIVE_CONTRACT_GATE
IMPACT_CATALOGUE_REFRESH_ENABLED INVOLVE_NOTICE_SILENCE_ALERT_ENABLED
INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED INVOLVE_RECONCILIATION_ENABLED
INVOLVE_REREAD_UNTIL_PAID_ENABLED LINE_NOTIFY_ENABLED LINE_REPLY_ACK_ENABLED
MAINTENANCE_WRITES_FROZEN_ENABLED MAIN_LINK_AUTO_PICK_ENABLED MAX_CAP_ENFORCE_FROM
MEDIA_UPLOAD_DISABLED MEMBER_MERGE_ENABLED MEMBER_RATE_CEILING_REFUSE_ENABLED
MEMBER_SIGN_IN_LOG_ENABLED MINIPAY_ENABLED MINT_LEDGER_RETENTION_ENABLED
MISSING_ORDER_EVIDENCE_ENABLED MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED
MULTI_LINK_RATE_REFRESH_ENABLED MYCASHBACK_ADJUDICATION_ENABLED MYCASHBACK_CLAIM_ENABLED
NOTIFICATION_CAMPAIGNS_ENABLED OPS_DAILY_REPORT_ENABLED OVERDUE_CONFIRMATION_ALERT_ENABLED
PAID_ONLY_WITHDRAW_FROM PARTNER_ARCHIVE_UPLOAD_ENABLED PARTNER_MINIPAY_ENABLED
PARTNER_REREAD_BY_STATUS_ENABLED PARTNER_REREAD_OTHER_NETWORKS_ENABLED PARTNER_REVERSAL_LINE_ENABLED
PAYOUT_DETAILS_EXPIRY_ENABLED PERSON_PROFILE_SYNC_ENABLED PHONE_ADD_STEP_UP_ENABLED
PLAY_INTEGRITY_MODE POSTHOG_ENABLED POSTHOG_LOGS_ENABLED POSTHOG_TRACING_ENABLED
PRODUCTION_CLOSED_TEST_MODE PROGRAMME_AUTO_LIVE_ENABLED PROGRAMME_INTAKE_RULES_ENABLED
PROGRAMME_NO_CASHBACK_HOLD_ENABLED PROGRAMME_RULES_ALERT_ENABLED PROGRAM_CAP_CURRENCY_GUARD_ENABLED
PROGRAM_MANUAL_FEE_ENABLED PROMO_UPDATES_CONSENT_MODE PROMO_UPDATES_ENABLED
PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED PURCHASE_PAYOUT_REPAIR PUSH_ENABLED QUEST_AUTO_CLOSE_ENABLED
QUEST_MEDIA_QA_ENABLED QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED QUEST_PROVISIONAL_SCORE_MODE
QUEST_REVISION_PUBLISH_READY QUEST_TASK_V2_ENABLED QUEST_WINNER_GENERATOR_ENABLED
REFERRAL_BONUS_CLAWBACK_ENABLED REFERRAL_BONUS_ENABLED REFERRAL_BONUS_SETTLE_ENABLED
REFERRAL_RECONCILE_APPLY REFERRAL_REPAIR_JOIN_POINTS_ENABLED REFERRAL_V2_ENABLED
REFERRAL_VIEW_TRACKING_ENABLED RESEND_WEBHOOK_ENABLED REVENUECAT_ENTITLEMENTS_ENABLED
REWARDED_ADS_DOUBLE_ENABLED REWARDED_ADS_ENABLED REWARD_BATCH_ENABLED
REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED REWARD_SCHEDULE_ENABLED SCHEDULER_LOCK_ENABLED
SCHEDULER_WATCHDOG_ENABLED SERVER_ANALYTICS_CONSENT_GATE SHOP_LINKS_MEMBER_ENABLED
SHOP_NOW_PAGE_MINT_ENABLED SHOP_ORDERS_WATCH_ENABLED SPONSOR_KILL_ALL SPONSOR_MVP_S_ENABLED
SPONSOR_PARTNER_EVENTS_API STRIPE_BILLING_ENABLED STUCK_RESERVATION_AUTOCLEAR_ENABLED
SUPPORT_CHAT_ENABLED SUPPORT_RETENTION_SWEEP_ENABLED SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED
TAPS_VS_CONVERSIONS_WEEKLY_ENABLED TELEGRAM_INSECURE_LOGIN_PAGES TELEGRAM_MOCK_AUTH_ENABLED
TELEGRAM_POLLER_ENABLED TRACKING_LIVENESS_PROBES_ENABLED TRACKING_TAP_ID_SLOT_ENABLED
UNTAGGED_ORDER_ALERT_ENABLED UPSIZE_MAX_CAP_ENFORCE_FROM WELCOME_EMAIL_ENABLED WITHDRAWALS_ENABLED
WITHDRAWAL_REQUESTS_ENABLED WITHDRAWAL_SETTLEMENTS_ENABLED
```

</details>

<details>
<summary>Endpoints, hosts and identifiers (60)</summary>

```text
ACCESSTRADE_API_BASE ACCESSTRADE_MARKET ACCESSTRADE_SITE_ID ACCESSTRADE_TRACKING_HOSTS
ACCESSTRADE_USERNAME ADMIN_APP_URL API_BASE_URL CF_EDGE_HEADER CF_PURGE_ZONE_ID
CHAIN_ID_WITHDRAW_BNB CHAIN_ID_WITHDRAW_CELO CHAIN_ID_WITHDRAW_POLYGON CHAIN_ID_WITHDRAW_SONIC
CONTRACT_WITHDRAW_ADDRESS_BNB CONTRACT_WITHDRAW_ADDRESS_CELO CONTRACT_WITHDRAW_ADDRESS_POLYGON
CONTRACT_WITHDRAW_ADDRESS_SONIC CORS_EXTRA_ORIGINS CUSTOMER_APP_URL CUSTOMER_FRONTEND_URL
EMAIL_LOGO_URL EXPO_PUBLIC_FRONTEND_URL FIREBASE_PROJECT_ID FIREBASE_SECONDARY_PROJECT_ID
GA4_MEASUREMENT_ID GOOGLE_CLIENT_ID GOOGLE_REDIRECT_URI IMPACT_TRACKING_HOSTS INVOLVE_MARKET
INVOLVE_TRACKING_HOSTS INVOLVE_XTRA_MARKETS LINE_CHANNEL_ID LINE_NATIVE_CHANNEL_ID MAIL_FROM
MONGO_BACKUP_R2_BUCKET OPS_HEARTBEAT_PING_URL OPTIMISE_AGENCY_ID OPTIMISE_API_BASE
OPTIMISE_CONTACT_ID OPTIMISE_MARKET OPTIMISE_TRACKING_HOSTS PARTNER_ARCHIVE_R2_ACCOUNT_ID
PARTNER_ARCHIVE_R2_BUCKET PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER PLAY_INTEGRITY_GCP_PROJECT_ID
POSTHOG_HOST POSTHOG_PROJECT_ID PUSH_ENABLED_MARKETS R2_BUCKET R2_ENDPOINT R2_PUBLIC_BASE_URL
R2_REGION R2_TRUSTED_EXTRA_ORIGINS RPC_URL_BNB RPC_URL_CELO RPC_URL_POLYGON RPC_URL_SONIC
SALT_EDGE_APP_ID SIWE_EXPECTED_DOMAIN WEB_APP_URL
```

</details>

<details>
<summary>Limits, schedules and other tunables (46)</summary>

```text
ADMOB_REWARDED_AD_UNIT_IDS DAILY_CHECKIN_SCHEDULE GA4_BATCH_WINDOW_MS GCS_LOCAL_STORAGE_DIR
GCS_MAX_UPLOAD_BYTES INVOLVE_MINT_QUOTA_CAP INVOLVE_MINT_QUOTA_FLOOR_NEW_PCT
INVOLVE_MINT_QUOTA_FLOOR_REGULAR_PCT INVOLVE_MINT_QUOTA_FLOOR_TOP_PCT
INVOLVE_MINT_QUOTA_HIGH_WATER_PCT INVOLVE_MINT_QUOTA_WARN_PCT INVOLVE_MINT_QUOTA_WINDOW_DAYS
LEGACY_REWARD_CRON_TIMEOUT_MS MEDIA_LOCAL_STORAGE_DIR MEDIA_MAX_UPLOAD_BYTES MULTER_UPLOAD_DIR
OPS_ALERT_EMAIL PLAY_INTEGRITY_BLOCK_SIGNALS PLAY_INTEGRITY_CERT_SHA256
PLAY_INTEGRITY_DECODE_TIMEOUT_MS POSTHOG_DEBUG POSTHOG_LOGS_INCLUDE_DEBUG POSTHOG_TRACING_DEBUG
POSTHOG_TRACING_SAMPLE_RATE PROMO_PUSH_DAILY_CAP PROMO_QUIET_HOURS PUSH_INTERNAL_USER_IDS
QUEST_PROVISIONAL_SCORE_QUEST_IDS REVENUECAT_ACCEPTED_ENVIRONMENT REVENUECAT_ENTITLEMENT_ID
REVENUECAT_GOGOPASS_PILOT_USER_IDS REVENUECAT_GOGOPASS_PRODUCT_IDS
REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT REVENUECAT_GOGOPASS_TIER_ID REVENUECAT_RESTORE_BEHAVIOR
REWARDED_ADS_DAILY_CAP REWARDED_ADS_DOUBLE_MAX_POINTS REWARDED_ADS_POINTS SPEND_ALLOWLIST_USER_IDS
SPONSOR_HOMEPAGE_CTA SPONSOR_QUEST_BOARD_PLACEMENT SUPPORT_HOURS_JSON
TELEGRAM_INITDATA_MAX_AGE_SECONDS UNTAGGED_ORDER_WEEKLY_THRESHOLD WITHDRAW_APPROVAL_ACCOUNTANT_ONLY
WITHDRAW_PAYOUT_VALIDATION
```

</details>

<details>
<summary>Read only by operator scripts (`apps/api/scripts`, `*.cli.ts`, `*.seed.ts`) (43)</summary>

```text
ADMIN_JWT API_URL APPROVED_EVIDENCE_PLAN_HASH APPROVED_TARGET_FINGERPRINT AUDIT_RUN_ID
CONFIRM_REPAIR_WRITE DATABASE_URL DEPLOY_ENV E2E_ADMIN_URL E2E_API_URL E2E_APP_URL E2E_SEED_OUT
EMAIL GOGOCASH_ADMIN_JWT GOGOCASH_API_URL GOTOTRACK_PROBE_INSIDE GOTOTRACK_PROBE_ONLY LABEL
LAUNCHED_MARKETS LEGAL_SEED_ENVIRONMENT LEGAL_SEED_TARGET MONGODB_URI MYCASHBACK_BUYER_ID_HASH_KEY
POISON_REPAIR_BATCH_SIZE POISON_REPAIR_MODE POLICY_CATEGORY_INTEGRITY_APPLY
POLICY_CATEGORY_INTEGRITY_CANDIDATE_SHA POLICY_CATEGORY_INTEGRITY_CONFIRM
POLICY_CATEGORY_INTEGRITY_ENVIRONMENT POLICY_CATEGORY_INTEGRITY_PRODUCTION_AUTHORIZE
POLICY_CATEGORY_INTEGRITY_TARGET_FINGERPRINT POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_CONFIRM
POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE
POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_SHA256 QA_EXPECTED_DATABASE QA_SEED_ENVIRONMENT
QA_STAGING_CONFIRMATION QA_USER_ID QA_USERNAME QUEST_MEDIA_QA_TOKEN REPAIR_AUTHORIZATION SAMPLE_N
USER_ID
```

</details>

Total runtime names in A.1: 314. Operator-script-only names: 43.

### A.2 Admin: `gogocash-admin`, `gogocash-admin-preview`

Build time (Dockerfile `ARG`, so a Railway build variable reaches it): `NEXT_PUBLIC_ADMIN_DESIGN_MIX`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_ENABLE_CREDIT_SCORE`, `NEXT_PUBLIC_ENABLE_GOGOPASS`, `NEXT_PUBLIC_ENABLE_WEBMCP`, `NEXT_PUBLIC_QUEST_STEPPER_ENABLED`, `RAILWAY_GIT_COMMIT_SHA`.

Set in the image (`ENV`): the runner stage sets `NODE_ENV`, `NEXT_TELEMETRY_DISABLED` and `PORT`; `STANDALONE` is set in the build stage only.

Runtime, set on the service: `API_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ADMIN_FORWARDER_SECRET`. Also read at runtime: `GOGOPASS_BILLING_LEDGER_ENABLED`. Railway markers read: `RAILWAY_ENVIRONMENT`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_NAME`; the release SHA comes from `RAILWAY_GIT_COMMIT_SHA`, then `GITHUB_SHA`, then `GIT_COMMIT_SHA`. The matrix says not to provision `RESEND_API_KEY` or `POSTHOG_PERSONAL_API_KEY` here.

Read by code but not declared as a Dockerfile `ARG`, so a Railway variable of that name does not reach the build (development, mock or build-tool use; the matrix says not to set `ALLOW_MOCK_ADMIN_PASSWORD`, `BUILD_FOR_FIREBASE` or `NEXT_PUBLIC_FIREBASE_STATIC` on Railway):

```text
ALLOW_MOCK_ADMIN_PASSWORD ANALYZE BUILD_FOR_FIREBASE NEXT_PUBLIC_ADMIN_GRID_V2
NEXT_PUBLIC_ADMIN_V2_MOCK NEXT_PUBLIC_ASSET_PREFIX NEXT_PUBLIC_BASE_PATH NEXT_PUBLIC_FIREBASE_STATIC
NEXT_PUBLIC_IMAGE_OPT_HOSTS NEXT_PUBLIC_MOCK_QUEST_REVISION_WORKFLOW_ENABLED
NEXT_PUBLIC_MOCK_QUEST_TASK_V2_ENABLED NEXT_PUBLIC_SHOW_MOCK_OTP_HINT
```

Test harness only: `ADMIN_PLAYWRIGHT_NO_SERVER`, `CI`, `E2E_ADMIN_URL`, `E2E_API_URL`, `E2E_APP_URL`, `E2E_REUSE_ADMIN_STORAGE_STATE`, `MOTION_HARNESS_PORT`, `MOTION_HARNESS_URL`, `WIDTH_HARNESS_PORT`, `WIDTH_HARNESS_URL`, `WIDTH_HARNESS_WORKERS`.

### A.3 Customer web: `@gogocash/mobile`, `gogocash-app-preview`

Build time only. `apps/app/Dockerfile.web.railway` declares 43 `ARG` names, and `scripts/railway-apply-secrets.sh` refuses every one of its `EXPO_PUBLIC_*` names (a plain redeploy cannot rewrite a built bundle). The runtime reads `PORT` only. The nginx stage sets `PORT` and `NGINX_ENVSUBST_FILTER`; `EXPO_PUBLIC_WEB_BUILD_HOSTED` and `NODE_OPTIONS` are set in the build stage only.

<details>
<summary>Dockerfile.web.railway ARG names (43)</summary>

```text
EXPO_PUBLIC_ACCOUNT_DATA_SOURCE EXPO_PUBLIC_API_URL EXPO_PUBLIC_APP_ENV EXPO_PUBLIC_DESIGN_MIX
EXPO_PUBLIC_EAS_PROJECT_ID EXPO_PUBLIC_ENABLE_CHAT_HUB EXPO_PUBLIC_ENABLE_COMPARE
EXPO_PUBLIC_ENABLE_CREDIT_SCORE EXPO_PUBLIC_ENABLE_DAILY_CHECKIN EXPO_PUBLIC_ENABLE_FLASH_SALE
EXPO_PUBLIC_ENABLE_FLOATING_WIDGET EXPO_PUBLIC_ENABLE_GOGOPASS EXPO_PUBLIC_ENABLE_GOLINK
EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER EXPO_PUBLIC_ENABLE_GOTOTRACK
EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED EXPO_PUBLIC_ENABLE_HOME_WIDGETS
EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY
EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS EXPO_PUBLIC_ENABLE_REFERRAL_REWARD
EXPO_PUBLIC_ENABLE_REWARDED_ADS EXPO_PUBLIC_ENABLE_SPEND EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E
EXPO_PUBLIC_ENABLE_SUPPORT_CHAT EXPO_PUBLIC_ENABLE_WEBMCP EXPO_PUBLIC_FIREBASE_API_KEY
EXPO_PUBLIC_FIREBASE_APP_ID EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN EXPO_PUBLIC_FIREBASE_PROJECT_ID
EXPO_PUBLIC_FRONTEND_URL EXPO_PUBLIC_GA4_MEASUREMENT_ID EXPO_PUBLIC_GOLINK_COMING_SOON
EXPO_PUBLIC_LIFF_ID EXPO_PUBLIC_LIFF_PROOF_ID EXPO_PUBLIC_POSTHOG_HOST EXPO_PUBLIC_POSTHOG_KEY
EXPO_PUBLIC_REVENUECAT_WEB_API_KEY EXPO_PUBLIC_SENTRY_DSN EXPO_PUBLIC_TELEGRAM_BOT_ID
EXPO_PUBLIC_TELEGRAM_BOT_USERNAME EXPO_PUBLIC_VAPID_PUBLIC_KEY RAILWAY_GIT_COMMIT_SHA
```

</details>

`apps/app/Dockerfile.web.depot` (the preview image) declares the same names plus `POSTHOG_SOURCEMAP_CACHE_BUST` and `REQUIRE_POSTHOG_SOURCEMAPS`. `docker-bake.hcl` also defines `COMMIT_SHA` and `GHCR_PREFIX`. `images.yml` runs `scripts/deployment/public-build-config.mjs`, which builds the `EXPO_PUBLIC_*` configuration from the lane's Depot secret (`PREVIEW_PUBLIC_BUILD_CONFIG_JSON` or `PRODUCTION_PUBLIC_BUILD_CONFIG_JSON`) and per-lane defaults.

These 12 `EXPO_PUBLIC_*` `ARG` names do not appear in `docker-bake.hcl`, so the Depot-built preview image takes the Dockerfile's own value for them (a default, or empty):

```text
EXPO_PUBLIC_ENABLE_CHAT_HUB EXPO_PUBLIC_ENABLE_DAILY_CHECKIN EXPO_PUBLIC_ENABLE_FLASH_SALE
EXPO_PUBLIC_ENABLE_FLOATING_WIDGET EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED
EXPO_PUBLIC_ENABLE_HOME_WIDGETS EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY
EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS EXPO_PUBLIC_ENABLE_REFERRAL_REWARD
EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E EXPO_PUBLIC_ENABLE_SUPPORT_CHAT EXPO_PUBLIC_VAPID_PUBLIC_KEY
```

### A.4 Backup: `mongo-backup`

The runtime inputs documented for the service in `scripts/backup/README.md` are `MONGO_BACKUP_URI`, `MONGO_BACKUP_R2_ACCOUNT_ID`, `MONGO_BACKUP_R2_ACCESS_KEY_ID`, `MONGO_BACKUP_R2_SECRET_ACCESS_KEY`, `MONGO_BACKUP_R2_BUCKET`, `BACKUP_LABEL`, `BACKUP_RETRY_BASE_SECONDS`, `BACKUP_SIDECAR`, `BACKUP_RETENTION_DAYS`, `BACKUP_RETENTION_MIN_KEEP`, `BACKUP_RETENTION_KEEP_KEYS`, `BACKUP_DEADMAN_URL`. Presence of `BACKUP_RETENTION_DAYS` and `BACKUP_DEADMAN_URL` requires the console check in section 11. The script sets `AWS_MAX_ATTEMPTS`, `AWS_RETRY_MODE` and `TMPDIR`. The image build takes `AWSCLI_VERSION` and `MONGO_TOOLS_VERSION`.

### A.5 Cloudflare Workers

`gogocash-admin-mcp`: `GOGOCASH_API_URL`, `MCP_PUBLIC_ORIGIN` (both in `wrangler.jsonc` `vars`), `ACCESS_AUTHORIZATION_URL`, `ACCESS_CLIENT_ID`, `ACCESS_CLIENT_SECRET`, `ACCESS_JWKS_URL`, `ACCESS_TOKEN_URL`, `GOGOCASH_ADMIN_MCP_ALLOW_PRODUCTION`, `GOGOCASH_ADMIN_MCP_WRITES`; bindings `OAUTH_KV`, `OAUTH_PROVIDER`.

`gogocash-customer-web`: `FIREBASE_HELPER_HOST`, `SHARE_API_HOST`; binding `ASSETS`.

### A.6 CI and image-lane names (Railway, GHCR, Cloudflare Access)

The union of secret, variable and input names in the nine workflows of 6.1 that touch Railway, GHCR or Cloudflare Access.

```text
ACCEPTANCE_ADMIN_EMAIL ACCEPTANCE_ADMIN_PASSWORD CLOUDFLARE_ACCESS_CLIENT_ID
CLOUDFLARE_ACCESS_CLIENT_SECRET E2E_PREVIEW_CUSTOMER_TOKEN E2E_PREVIEW_CUSTOMER_USER_ID GHCR_TOKEN
GHCR_USERNAME GH_AUTOMATION_PAT INVOLVE_POSTBACK_TEST_TOKEN MONGO_BACKUP_R2_ACCESS_KEY_ID
MONGO_BACKUP_R2_ACCOUNT_ID MONGO_BACKUP_R2_BUCKET MONGO_BACKUP_R2_SECRET_ACCESS_KEY
POSTHOG_CLI_API_KEY POSTHOG_CLI_HOST POSTHOG_CLI_PROJECT_ID PREVIEW_PUBLIC_BUILD_CONFIG_JSON
PRODUCTION_PUBLIC_BUILD_CONFIG_JSON RAILWAY_EXPECTED_DEPLOYMENT_IDENTITY
RAILWAY_EXPECTED_PREVIEW_APP_IMAGE RAILWAY_PREVIEW_READ_TOKEN RAILWAY_PREVIEW_WRITE_TOKEN
RAILWAY_PRODUCTION_READ_TOKEN RAILWAY_PROJECT_ID RAILWAY_TOKEN RESTORE_DRILL_DEADMAN_URL
```

### A.7 Railway-owned names

Injected by Railway: `PORT`, `RAILWAY_ENVIRONMENT`, `RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_GIT_COMMIT_SHA`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_NAME`.

Reference variables (a service reading another service's or the shared value): `MongoDB.MONGO_URL`; `gogocash-api.ACCESSTRADE_USERNAME`, `gogocash-api.ACCESSTRADE_PASSWORD`, `gogocash-api.ACCESSTRADE_SITE_ID`, `gogocash-api.ACCESSTRADE_API_BASE`, `gogocash-api.OPTIMISE_CONTACT_ID`, `gogocash-api.OPTIMISE_AGENCY_ID`, `gogocash-api.OPTIMISE_API_BASE`; `shared.WITHDRAWALS_ENABLED`.

Set on the database service: `GLIBC_TUNABLES`.

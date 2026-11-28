# Railway Production Execution Runbook

> Operator runbook for cutting GoGoCash over to Railway (project **GoGoCash**, id `9b10473a-2831-4115-a69d-091e41f0511f`, environment **production**). Synthesizes phases 2a (secrets), 2b (Mongo replica set + data), 2c (Cloudflare R2), 3 (cron/always-on), 4 (cutover/cleanup).
>
> **Tag legend** — each step is one of: `[CLAUDE-CAN-DO]` automatable via authed `railway` CLI or a repo change · `[USER-ONLY: secret]` real secret value · `[USER-ONLY: DNS]` · `[USER-ONLY: GCP]` · `[USER-ONLY: dashboard]` Railway service-config the CLI can't set · `[USER-ONLY: data]` live DB shell / real auth token / funded test user · `[USER-ONLY: account-token]` Railway account API token (dashboard → Account → Tokens).
>
> **Services:** `gogocash-api` (912b6753), `gogocash-admin` (d51b463c), `@gogocash/mobile` (app-web, eb0903f8), `MongoDB` (d545beca).
> **Companion docs:** [railway-env-matrix.md](railway-env-matrix.md), [railway-mongo-replica-set.md](railway-mongo-replica-set.md), [railway-migration.md](railway-migration.md). **Scripts:** `scripts/railway-apply-secrets.sh`, `scripts/railway-acceptance.sh`.

## 0. Dependency map & hard sequencing rules

```
2a CORS_EXTRA_ORIGINS code  ── applied (main.ts, tested)
2a apply secrets ───────────→ A2/A3 admin login + bundle
2c R2 token + bucket ───────→ C1/C2 media upload
2b Mongo replica set ───────→ B1/B2/B3 transactions  ── MUST precede any real withdrawal
2b data migration (after B) →  B4 counts
3  disable sleep + replicas=1 → D1/D2/D3 cron always-on
4  custom domains + DNS ─────→ E1 TLS + CORS  ── BEFORE end-to-end browser acceptance
4  rebuild front-ends ───────→ only AFTER api.gogocash.co live
4  decommission Cloud Run ───→ only AFTER each host validates (scale-to-zero, ≥7-day window)
4  scratch cleanup (independent)
```

1. **Mongo replica set (B1→B3) BEFORE any real withdrawal.** `runSerializedWithdraw` (`withdraw.service.ts:1941`) uses `session.withTransaction()`; standalone Mongo throws `Transaction numbers are only allowed on a replica set member or mongos`.
2. **Secrets BEFORE login (A2).** Missing `NEXTAUTH_SECRET` + `JWT_ADMIN_SECRET` ⇒ `/signin` loop.
3. **CORS + custom domains BEFORE end-to-end browser acceptance.** Post-login admin fetches run in the browser; without `CORS_EXTRA_ORIGINS` they're blocked.
4. **`api.gogocash.co` live BEFORE rebuilding front-ends.** `NEXT_PUBLIC_API_URL` / `EXPO_PUBLIC_API_URL` are build-time inlined.
5. **Each host validates on Railway BEFORE scaling its Cloud Run to zero.** Scale-to-zero (not delete) for ≥7 days.
6. **Disable app-sleep AND pin replicas=1.** Sleep-off so cron fires; replicas=1 because in-process `@nestjs/schedule` has no distributed lock and money jobs would double-fire.

## ⚠️ Decisions to confirm before execution

- **R2 bucket (staging vs prod).** Provision and review a production bucket and
  bucket-scoped token; never reuse the staging bucket/token silently.
- **Custom domains.** Phase 4 assumes `admin.gogocash.co`, `app.gogocash.co`, `api.gogocash.co`. Confirm.
- **app-web host.** Confirm its real preview/custom host (`railway domain --service @gogocash/mobile`) before wiring CORS/DNS.

## 1. Phase 2a — Secrets & config

- **1.1** `[CLAUDE-CAN-DO]` CORS env-driven allow-list — **applied** to `apps/api/src/main.ts` via `common/cors-origins.ts` (exact-match, empty env = prior behavior; unit-tested in `cors-origins.spec.ts`).
- **1.2** `[USER-ONLY: secret]` API secrets on `gogocash-api`: `JWT_SECRET` (`openssl rand -hex 32`), `JWT_ADMIN_SECRET` (`openssl rand -hex 32`).
- **1.3** `[USER-ONLY: secret]` `gogocash-admin`: `NEXTAUTH_SECRET` (`openssl rand -base64 32`).
- **1.4** `[CLAUDE-CAN-DO]` runtime admin vars: `NEXTAUTH_URL` and the private `API_URL` BFF upstream. `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_APP_URL` are build-time; use the clean exact-source `railway up --ci` + manifest/digest proof in section 8, never a plain redeploy.
- **1.5** `[CLAUDE-CAN-DO]` `CORS_EXTRA_ORIGINS` on `gogocash-api` (admin + app-web preview hosts).
- **1.6** `[USER-ONLY: secret]` runtime feature secrets as needed: `INVOLVE_SECRET`, `INVOLVE_POSTBACK_SECRET` (fails closed empty), `INVOLVE_AI_API_KEY` (fails closed), `RESEND_API_KEY`, `FIREBASE_PROJECT_ID`, `POSTHOG_KEY`. Put `EXPO_PUBLIC_FIREBASE_*` only in the verified frontend build manifest. Leave both Telegram tokens unset until their separate rollouts are approved: `TELEGRAM_LOGIN_BOT_TOKEN` enables only Login Widget signature verification, while `TELEGRAM_BOT_TOKEN` enables Mini App verification and — unless `TELEGRAM_POLLER_ENABLED=false` — also starts the getUpdates poller. Exactly one service may run the poller: under the web/worker split the token goes on BOTH `gogocash-api` (initData HMAC) and `gogocash-worker`, with `TELEGRAM_POLLER_ENABLED=false` on api and `=true` on the worker. Code reads `INVOLVE_*`; the old `.env.example` `INVOVLE_*` typo has been removed.

Use `scripts/railway-apply-secrets.sh` for runtime values only (`--dry-run` first; never prints values). Start from `.env.railway.production.example`, keep every frontend build-time assignment blank, preserve the exact `GOGOCASH_RAILWAY_LANE` marker, and pass both `ENV_FILE` and `RAILWAY_ENVIRONMENT` explicitly for mutation.

## 2. Phase 2c — Cloudflare R2 credentials

Without the complete R2 contract every upload fails closed with `503`.

- **2.1** `[USER-ONLY: secret]` create an R2 token scoped to Object Read & Write on the reviewed bucket only.
- **2.2** `[USER-ONLY: dashboard]` seal `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` on `gogocash-api`; never copy them into evidence.
- **2.3** `[CLAUDE-CAN-DO]` set and verify `R2_BUCKET`, `R2_ENDPOINT`, and `R2_PUBLIC_BASE_URL`.

## 3. Phase 2b — Mongo replica set (R0)

See [railway-mongo-replica-set.md](railway-mongo-replica-set.md). Summary: stop ingress and every writer → restore-tested backup → pin `mongo:8.0.4` with `GLIBC_TUNABLES=glibc.pthread.rseq=1` → create the keyFile on `/data/db` → start authenticated `rs0` → initiate from a Railway dashboard shell or `railway ssh` using the exact internal host already present in the candidate API `MONGO_URI` → verify PRIMARY plus a real transaction → redeploy the exact candidate with an explicit database and `replicaSet=rs0` (never API `directConnection=true`) → acceptance B1/B2/B3 → restore candidate-only traffic. Do not revert the database to standalone after initiation; recover forward.

### Quest membership-audience preflight (#353)

- Production only: keep `QUEST_TASK_V2_ENABLED=false` while deploying the
  membership schema, fail-closed predicate, and atomic `changeTier` boundary
  update, until the production preflight is executed. Back up the exact
  production database, then follow the guarded dry-run/apply/rerun commands in
  `docs/quest-task-v2-rollout.md`. (Dev and staging: COMPLETE 2026-07-18 —
  `QUEST_TASK_V2_ENABLED=true` in both Railway envs; issue #353 closed with
  acceptance evidence. See the status note below.)
- The membership boundary apply requires a strict UTC rollout baseline no more
  than 15 minutes old, exact `--confirm-database`, `--backup-confirmed`, and
  `--confirm=APPLY_ISSUE_353_MEMBERSHIP_TIER_ASSIGNMENT_BOUNDARY`. It uses an
  absent-only CAS, never logs URI credentials, and refuses production-looking
  targets/hosts unless an approved operator adds `--allow-production`.
- Gate satisfied on dev and staging 2026-07-18 (`rerun.matched: 0`,
  `rerun.modified: 0`, `remaining_missing: 0`, `remaining_malformed: 0`,
  `ready_to_enable_task_v2: true`); membership audiences are enabled there.
  For production, do not enable until production evidence shows the same
  values. The backfill uses rollout time, not billing `start_date`;
  pre-baseline history is intentionally ineligible.
- Inventory every task-v2 quest whose audience is `membership_tiers` before
  production activation (completed for dev/staging as part of the 2026-07-18
  rollout). Each `tier_ids` entry must be a canonical `MembershipTier._id`
  hex string; old name/slug or malformed values fail closed at runtime and
  must be corrected before rollout.
- A tier must exist and be active when new quest economics are saved. Later
  global tier deactivation does not rewrite a frozen quest; runtime eligibility
  comes from the beneficiary's `Membership` record at the immutable event time.
- `MembershipService.changeTier` atomically advances
  `tier_assignment_started_at` only for a real tier change. The single row does
  not reconstruct any earlier tier; missing/malformed boundaries and events
  before the current boundary intentionally fail closed. Do not infer history
  from `User.privilege` or billing `start_date`.
- Cleanup/fixture ownership is N/A: the migration creates no QA documents and
  only sets the durable boundary on existing missing rows. Do not unset it
  after event evaluation; disable task-v2 and leave the additive field in
  place. Use separately approved point-in-time recovery/reconciliation only for
  a genuine database incident.

#### Status — task-v2 rollout COMPLETE on dev & staging (2026-07-18); production NOT yet enabled

- `QUEST_TASK_V2_ENABLED=true` in Railway envs **dev** and **staging** since
  2026-07-18 (production remains false). GitHub issue #353 closed 2026-07-18
  with acceptance evidence.
- Dev + staging Mongo are authenticated single-node replica sets (`rs0`;
  mongo 8.0.4 dev / 8.3.4 staging); transactions commit. The conversion is
  complete, not pending.
- All 18 `QUEST_TASK_V2_REQUIRED_INDEXES` plus the canonical fence doc
  `quest_source_config_fence` (`_id`/fence_key `task-v2-source-config-v1`,
  revision 0) are in place on both envs.
- Index migration executed on both envs: legacy `conversions.conversion_id_1`
  was `unique: true`; the task-v2 contract requires it NON-unique, so it was
  dropped and recreated non-unique. Identity uniqueness is now enforced by the
  composite unique index `uniq_conversion_provider_identity` on (`source`,
  `provider_account`, `provider_conversion_id`), partial-filtered to string
  identity fields. Staging pre-check found 0 duplicate identity groups across
  2907 string-identity conversions (all `source=involve`).
- Legacy quest backfill + membership reconciliation were no-ops at rollout
  time (0 quests, 0 memberships, 0 membership tiers, 0 legacy reward
  manifests/resolution commands/social rewards on both envs).
- Exact-once acceptance passed 7/7 on BOTH envs on 2026-07-18:
  `friend_referral` (account_created) credited the referrer 100 pts;
  `spend_target` (THB) credited the buyer 200 pts; `brand_purchase`
  completed=true with 0 pts (progress-only by design); replaying the same
  conversion `source_event_id` credited ZERO additional points.
- **Known failure mode (watch for this in production):** if any required index
  conflicts (e.g. `conversion_id_1` still unique), `createIndex` silently
  no-ops against the same-name index,
  `QuestTaskTransactionService.assertReady()` throws every tick, and the
  outbox consumer's drain loop swallows the error — outbox rows sit
  `status: pending`, `attempts: 0` with NO error logs.
- **Outbox payload contract:** `affiliate_conversion` outbox payloads MUST
  carry top-level `source` / `provider_account` / `provider_conversion_id` /
  `occurred_at` (not only nested under `payload.current`), else
  `canonicalConversionIdentity` throws "Conversion provider identity is
  missing."
- **Rollback:** set `QUEST_TASK_V2_ENABLED=false` (consumer no-ops instantly).
  The added indexes are harmless while disabled, BUT `conversion_id_1` must
  stay non-unique — `uniq_conversion_provider_identity` now carries the
  identity-uniqueness guarantee.

## 4. Phase 3 — cron always-on, and Phase 4 — cutover & cleanup

### Cron (in-process `@nestjs/schedule`, `app.module.ts:29`)

| Job                                          | Schedule (UTC) | Money?  | Break-glass route                      |
| -------------------------------------------- | -------------- | ------- | -------------------------------------- |
| `withdraw/tasksService.ts:15` syncConversion | every 12h      | no      | `/tasks/update-conversions/:id`        |
| `withdraw/tasksService.ts:30` quest reward   | 7th @01:00     | **yes** | `/tasks/update-conversions-reward/:id` |
| `point/tasksService.ts:22` award points      | daily @00:00   | **yes** | `/tasks/update-points/:id`             |
| `offer/tasksService.ts:28` refresh offers    | 1st @12:00     | no      | `/tasks/update-offers/:id`             |

- **3.1** `[USER-ONLY: dashboard]` disable App Sleeping on `gogocash-api` (a passing `/health` does NOT prevent sleep — sleep triggers on inbound idleness).
- **3.2** `[USER-ONLY: dashboard]` pin replicas = 1 (quest-reward job not verified idempotent — a replica bump >1 is a money-correctness incident). Superseded path: once the `gogocash-worker` service (config `/apps/api/railway.worker.json`, start `dist/worker`) is live, apply the canonical env split from `railway-env-matrix.md` (§Legacy cron gate) — `CRON_ENABLED=false` + `TELEGRAM_POLLER_ENABLED=false` on `gogocash-api`, `true`/`true` on the worker — and the money-correctness constraint moves to the worker (`[USER-ONLY: dashboard]` pin worker replicas = 1, same as 3.2); `api` replicas then wait only on the Redis-backed rate limiter swap.
- Acceptance harness: `scripts/railway-acceptance.sh` (ran 4/4 read-only PASS).

### Cutover

- **4.1** `[CLAUDE-CAN-DO]` `railway domain --service <svc> <host>` for admin/app-web/api → each returns a CNAME target.
- **4.2** `[USER-ONLY: DNS]` CNAME each host to its Railway target (record the old Cloud Run target = rollback). Railway auto-issues TLS.
- **4.3** Cutover order **admin → app-web → api** (API last; its hostname is unchanged so the Involve postback URL is unaffected). Per host: flip DNS → wait TLS → run E1.
- **4.4** `[CLAUDE-CAN-DO]` after `api.gogocash.co` live: rebuild front-ends (`NEXT_PUBLIC_API_URL` / `EXPO_PUBLIC_API_URL=https://api.gogocash.co` + redeploy). Helper: `scripts/railway-rebuild-frontends.sh`.
- **4.5** `[CLAUDE-CAN-DO]` after E1 api: `CORS_EXTRA_ORIGINS=https://admin.gogocash.co,https://app.gogocash.co`.
- **4.6** decommission Cloud Run: `[USER-ONLY: GCP]` scale to zero after each host validates (≥7-day window); `[CLAUDE-CAN-DO]` disable (not delete) the GCP deploy workflows; keep `ci.yml`/`codeql.yml`.
- **4.7** `[CLAUDE-CAN-DO]` scratch cleanup in project `attractive-enjoyment` (`ed82ec6c`): delete the `api`/`admin`/`app-web` services + `staging` env I created, NOT `urban-radio` or its production env. Safety-check (no custom domains, nothing in prod references them), confirm each name at the prompt.

## 5. Acceptance test table

| ID  | Criterion                      | Verify                                                                              | Expected                                            |
| --- | ------------------------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------- |
| A1  | DB route returns data          | `curl -sS $API/gototrack/merchants`                                                 | 200 + JSON array (`[]`+200 still proves DB up)      |
| A2a | Direct API login refused       | `POST $API/admin/login`, JSON from stdin, no x-admin-forwarder header               | 403 + `ADMIN_FORWARDER_REQUIRED`, no `token`        |
| A2b | Admin sign-in via admin host   | `POST $ADMIN/api/auth/callback/credentials` with CF Access config on stdin          | `next-auth.session-token` set (SKIP w/o Access)     |
| A3  | Admin bundle calls prod API    | inspect `/env-manifest.json` and built chunks                                       | only `https://api.gogocash.co`                      |
| B1  | `rs.status()` PRIMARY          | `rs.status().set` / `members[].stateStr` / `rs.conf().members[0].host`              | `rs0` / `PRIMARY` / exact host from API `MONGO_URI` |
| B2  | Transaction commits in mongosh | startSession→txn→commit (snippet in mongo doc)                                      | `2`, no RS error                                    |
| B3  | Withdrawal exercises txn       | `POST /withdraw/bank-transfer` (Firebase token, funded user)                        | 200/201, logs show no `Transaction numbers…`        |
| B4  | Restore counts match           | per-collection `countDocuments()` both sides                                        | identical map                                       |
| C1  | Media upload round-trips       | `PATCH /admin/update-category/:id -F image=@test.png` (admin token, `support` role) | 200 (not 503) + bucket object                       |
| C2  | R2 object publicly served      | `curl -sI "$R2_PUBLIC_BASE_URL/categories/<key>"`                                   | 200 image/png                                       |
| D1  | API doesn't sleep              | status Active; `sleep 900; curl $API/health`                                        | Active; 200 no cold start                           |
| D2  | Cron fires / force-trigger     | trigger route, then `railway logs --service gogocash-api \| grep '<event>'`         | matched log line                                    |
| D3  | Exactly 1 replica              | `railway status --json` numReplicas                                                 | `1`                                                 |
| E1  | Custom domains HTTPS + CORS    | per-host curl + OPTIONS preflight (allowed vs forged origin)                        | 200; ACAO for allowed; none for forged              |
| E2  | Involve postback survives flip | wrong token vs correct token                                                        | 401 vs OK 200 (guard checks only `?token=`)         |
| E3  | Scratch gone, others intact    | status of all three projects                                                        | scratch services gone; urban-radio + prod Online    |

## 6. Execution queue — `[CLAUDE-CAN-DO]` only (in order)

1. Non-secret admin vars (`NEXTAUTH_URL`, `NEXT_PUBLIC_API_URL`) + redeploy.
2. `CORS_EXTRA_ORIGINS` (confirm app-web host first).
3. R2 bucket/endpoint/public-base vars after bucket review; seal its token.
4. Add custom domains (`railway domain`).
5. Rebuild front-ends against `api.gogocash.co` (gated on E1 api).
6. Switch CORS to real origins (after E1 api).
7. Disable GCP deploy workflows.
8. Scratch cleanup after safety-check.
9. Run `scripts/railway-acceptance.sh` for the read-only subset; tail logs for B3/D2.

## 7. Risk register

- **R0 untested money path** — B3 before real withdrawals; replica-set steps restart the money DB (backup first).
- **R0 cron double-fire** — no distributed lock; quest-reward not verified idempotent; never run >1 replica.
- **R2 public-route drift** — a write can succeed while a wrong
  `R2_PUBLIC_BASE_URL` makes the resulting object unreadable; C1/C2 must use the
  same marker-owned key.
- **Build-time inlining** — `*_API_URL` take effect only on rebuild; API flips last. Railway **Skipped Builds** can re-serve another env's cached bundle → cross-env API host. Recovery + permanent fix: **§8**.
- **Reversibility** — every cutover step is DNS-reversible only while Cloud Run is scaled-to-zero (not deleted) — keep the ≥7-day window.

## 8. Cross-environment build reuse — force-rebuild recovery & permanent setting (#646)

**Symptom.** A front-end serves _another_ environment's API host: production
`app.gogocash.co` / `admin.gogocash.co` call `api-staging.gogocash.co`
(customer Quest fails with CORS; admin can read/write the staging API), or
`app-staging.gogocash.co` / `admin-staging.gogocash.co` call `api.gogocash.co`.

**Root cause.** Railway [Skipped Builds](https://docs.railway.com/builds/skipped-builds)
deployed a **cached image built in another environment**. `NEXT_PUBLIC_API_URL`
(admin) and `EXPO_PUBLIC_API_URL` (app-web) are inlined at **build** time, so the
reused bundle keeps the _other_ env's API host even though this env's service
variables are correct — variable changes are applied at runtime and do **not**
re-trigger a build. Observed 2026-07-24 after production PR #641.

Only the two build-time-inlined front-ends are affected: `gogocash-admin`
(d51b463c) and `@gogocash/mobile` / app-web (eb0903f8). `gogocash-api`
(912b6753) reads config at runtime and is not.

### 8a. Recovery — force a source rebuild in the affected environment

Run in the **exact environment** serving the wrong host (production **and/or**
staging — repeat per env). A plain `railway redeploy` is **not sufficient**: it
"redeploys the most recent deployment without uploading new code", so with
Skipped Builds on it can re-serve the same cached image (this is why
`scripts/railway-rebuild-frontends.sh`, which prints `railway redeploy`, does not
by itself guarantee a fresh build). Use an action Railway **always** rebuilds.

- **8a.1** `[CLAUDE-CAN-DO]` Confirm this env's build-time vars are correct FIRST
  — a rebuild bakes in whatever is set at build time:
  - production: `NEXT_PUBLIC_API_URL=https://api.gogocash.co` on
    `gogocash-admin`; `EXPO_PUBLIC_API_URL=https://api.gogocash.co` on app-web.
  - staging: both `…=https://api-staging.gogocash.co`.

  Full set: `docs/railway-env-matrix.md` (Staging vs Production column).

- **8a.2** `[USER-ONLY: dashboard]` Force a full rebuild of **both**
  `gogocash-admin` and `@gogocash/mobile` (app-web) in the affected environment.
  Each of these **always** rebuilds even with Skipped Builds enabled:
  - Service → **Deployments** tab → **Redeploy**, **or**
  - Command Palette (`CMD/CTRL + K`) → **"Deploy Latest Commit"**.

  This is the recovery the owner ran on 2026-07-24 (production customer deploy
  `e065ad11-9c54-42b7-a26a-4406f4a4fad6`, admin `47bb5977-defc-406e-bd2b-010c45cc7328`).

- **8a.3** `[CLAUDE-CAN-DO]` CLI equivalent, from a checkout with the service
  linked — `railway up` **always uploads and builds** (never reuses a cached
  image); prefer this over `railway redeploy` for this recovery:
  ```bash
  railway up --service gogocash-admin      --environment production --ci
  railway up --service @gogocash/mobile    --environment production --ci
  ```
  Swap `--environment staging` to rebuild staging.
- **8a.4** `[CLAUDE-CAN-DO]` Verify the rebuilt bundle no longer serves a foreign
  host. `scripts/railway-acceptance.sh` **fails closed** on a cross-env API host
  (guard wired into `.github/workflows/{staging,production}-smoke.yml`). It asks
  the deployed artifact directly — see 8c — and falls back to the legacy
  bundle-substring scan on deploys built before the manifest existed. The
  expected host comes from `API_URL`; `FOREIGN_API_HOSTS` names the other env's
  API host and is used only by that fallback:
  ```bash
  # Cloudflare Access (admin custom domains are enforced at the edge): export
  # the `gogocash-ci-acceptance` service token so the admin probes pass through
  # instead of receiving the Access login 302. The public sourcemap probe uses
  # the same pair. Values live in the founder secret store / GH secret
  # CLOUDFLARE_ACCESS_CLIENT_* — never in the repo.
  export CF_ACCESS_CLIENT_ID=<service-token client id>
  export CF_ACCESS_CLIENT_SECRET=<service-token secret>

  # production: canonical hosts only; beta aliases are never release targets
  API_URL=https://api.gogocash.co ADMIN_URL=https://admin.gogocash.co \
  APP_WEB_URL=https://app.gogocash.co FOREIGN_API_HOSTS=api-staging.gogocash.co \
    ./scripts/railway-acceptance.sh

  # staging is the preview environment, through its own addresses (app-staging
  # and admin-staging were retired on 25 Nov 2026, on Fronk's word):
  # expected api-preview, foreign = canonical production
  API_URL=https://api-preview.gogocash.co ADMIN_URL=https://admin-preview.gogocash.co \
  APP_WEB_URL=https://preview.gogocash.co FOREIGN_API_HOSTS=api.gogocash.co \
    ./scripts/railway-acceptance.sh
  ```
  Exit is non-zero if the reused bundle is still live; the guard prints
  `FAIL … serves a FOREIGN environment API host`. Force the rebuild again.

### 8b. Permanent setting — stop cross-env image reuse recurring

- **8b.1** `[USER-ONLY: dashboard]` **Disable Skipped Builds** for the two
  build-time-inlined front-ends. Per service: **Settings → Feature Flags →
  Skipped Builds → OFF** for `gogocash-admin` and `@gogocash/mobile` (app-web).
  Railway's own guidance: _only enable skipped builds when the build output is
  independent of environment variables; if the build inlines variables
  (`NEXT_PUBLIC_*`, `EXPO_PUBLIC_*`, `VITE_*`), keep skipped builds disabled._
  Leave it enabled only for env-independent services (e.g. `gogocash-api`) so
  their unrelated builds still skip normally — matching the issue's "keep
  API-only watch patterns" intent.
- **8b.2** Follow-up (**out of scope for #646's partial fix, track separately**):
  replace the build-time public config with a **runtime** contract so one image
  is safe across envs — read `API_URL` on the server and expose it to the client
  via `window.__env` instead of inlining `NEXT_PUBLIC_API_URL` /
  `EXPO_PUBLIC_API_URL` (Railway → Skipped Builds → "Inject environment variables
  at runtime"). Only after that lands can Skipped Builds be safely re-enabled for
  the front-ends.

### 8c. Build-time env manifest — how the guard knows which API a bundle uses

Each front-end writes `public/env-manifest.json` at build time, so the deployed
artifact states its own build inputs and the release guard never has to guess:

| Front-end | Written by                                                                                    | Served at                           |
| --------- | --------------------------------------------------------------------------------------------- | ----------------------------------- |
| app-web   | `apps/app/scripts/webEnvManifest.mjs` (via `prepare:web-metadata`, before `expo export`)      | `https://<front>/env-manifest.json` |
| admin     | `apps/admin/scripts/write-env-manifest.mjs` (via `prepare:env-manifest`, before `next build`) | `https://<admin>/env-manifest.json` |

```bash
curl -s https://app.gogocash.co/env-manifest.json
curl -s https://admin.gogocash.co/env-manifest.json
```

Read it as follows:

- `apiUrl` — the API host **inlined into this artifact**. If it is not this
  environment's own API host, the deployment is running another environment's
  image: run the 8a recovery.
- `builtAt` — when the artifact was built. Older than the promote you just ran
  ⇒ Railway served a cached image; the deploy did not rebuild.
- `commit` — the source SHA (from `RAILWAY_GIT_COMMIT_SHA`; both Dockerfiles
  declare the ARG). Comparing staging and production answers acceptance
  criterion 1 directly.

Why this replaced the bundle scan: substring-searching the served JS cannot
answer the question. Measured on the live bundles 2026-07-25 — the production
bundle contains `api-staging` once (the `envDefaults` fallback in
`apps/app/src/config/mobileAppConfig.ts`) and the staging bundle contains
`api-beta` once (`PRODUCTION_HOSTS` in `apps/app/src/config/env.ts`). Both
literals are inert, and with them present the scan reports **PASS for a swapped
bundle in either direction**. The manifest comparison is exact and symmetric.

The admin arm of the guard was also inert before this: the historical production
admin root answered `307` to `/signin`, so the old reachability probe warned and
returned without inspecting anything. `/env-manifest.json` is an unauthenticated
path (`apps/admin/src/proxy.ts`), so the canonical admin front-end is now checked.

- **8c.1** `[USER-ONLY: dashboard]` After **both** front-ends have been rebuilt
  once in **both** environments (so every live deploy serves a manifest), set
  `REQUIRE_ENV_MANIFEST=1` in `.github/workflows/{staging,production}-smoke.yml`.
  A missing manifest then becomes release-blocking instead of silently dropping
  back to the heuristic. Until then the fallback keeps pre-manifest deploys green.

## 9. Admin certificates behind Cloudflare Access (Cloudflare 526, #3954)

`admin.gogocash.co` and `admin-preview.gogocash.co` sit behind Cloudflare
Access, and the zone runs SSL **Full (strict)**. Railway renews each custom
domain's Let's Encrypt certificate over HTTP-01, so a request to
`/.well-known/acme-challenge/<token>` must reach Railway's edge. On 23 Oct 2026
Access answered that path with its login page instead, renewals failed, the
origin certificate expired, and Full (strict) turned every admin page into a
**526 Invalid SSL certificate**.

**What keeps renewals working (in place since 26 Oct 2026):**

- The Zero Trust Access application **"Admin certificate renewal (ACME)"** has
  the destinations `admin.gogocash.co/.well-known/acme-challenge/*` and
  `admin-preview.gogocash.co/.well-known/acme-challenge/*`, with the reusable
  policy **"ACME challenge bypass"** (Action: Bypass, Include: Everyone).
- Over HTTPS the admin app answers that path with its own 403, so the bypass
  exposes nothing else.
- A new admin host behind Access needs its destination added to this
  application before its first renewal.

**If a 526 comes back on a Railway host behind Access:**

1. `[CLAUDE-CAN-DO]` Check the origin certificate without Cloudflare in the
   way, against the host's Railway CNAME target:
   `openssl s_client -connect <railway-cname>:443 -servername <host> </dev/null 2>/dev/null | openssl x509 -noout -enddate`.
   For a full verification, use
   `curl -s -o /dev/null -w '%{ssl_verify_result}\n' --connect-to <host>:443:<railway-cname>:443 https://<host>/`.
   `0` means valid. macOS LibreSSL has no `-verify_hostname`, so use curl for
   this. Railway shows `CERTIFICATE_STATUS_TYPE_ISSUE_FAILED` when a renewal
   failed.
2. `[CLAUDE-CAN-DO]` Check that the challenge path reaches Railway over plain
   HTTP: `curl -sI http://<host>/.well-known/acme-challenge/probe` must return
   Railway's `404 page not found` with an `x-railway-request-id` header, not a
   redirect to `cloudflareaccess.com`.
3. `[USER-ONLY: dashboard]` If it redirects to Access, add the host's
   `/.well-known/acme-challenge/*` destination to the "Admin certificate renewal
   (ACME)" application.
   - In the destination field, use **Switch to custom input**: the domain
     dropdown does not list gogocash.co.
   - Saving the policy alone does not create the application. Click
     **Create**.
4. `[CLAUDE-CAN-DO]` Retry the certificate on the Railway domain (the Railway
   MCP tool `retry-domain-certificate` does this), then confirm the new expiry
   with step 1.
5. `[USER-ONLY: dashboard]` Stopgap only, if the site must return before the
   renewal: add a Cloudflare Configuration Rule that sets SSL **Full** for that
   hostname.
   - In the rule builder, use **Edit expression**. The default *URI Full* field
     saves the expression as a literal and matches nothing.
   - Delete the rule once the certificate renews, so the zone returns to Full
     (strict).

**How to prove Full (strict) works for a host behind Access:** an Access
redirect proves nothing, because Cloudflare answers it without contacting the
origin. Send HTTPS to the bypassed challenge path instead:
`curl -sI https://<host>/.well-known/acme-challenge/probe` must return the app's
own 403 with `x-railway-request-id`. A broken origin certificate shows 526
there.

## Appendix A — Staging DNS cutover (current)

Staging hostnames are registered on Railway but may still CNAME to `ghs.googlehosted.com` (GCP/Firebase). Until DNS flips, use `*.up.railway.app` URLs for acceptance.

| Host                        | CNAME target (Railway)                                                  |
| --------------------------- | ----------------------------------------------------------------------- |
| `api-staging.gogocash.co`   | `i313nfy0.up.railway.app`                                               |
| `admin-staging.gogocash.co` | `hs31ua3b.up.railway.app`                                               |
| `app-staging.gogocash.co`   | `dwxmdvrr.up.railway.app` (Railway custom domain on `@gogocash/mobile`) |

**Point API at external Atlas staging data — HISTORICAL (pre replica-set
conversion); do not repoint staging at Atlas.** Staging now runs on the
authenticated single-node `rs0` replica set (mongo 8.3.4; conversion complete,
transactions commit); the staging `MONGO_URI` must keep targeting it with
`replicaSet=rs0`. Kept for the record only:

```bash
railway variables --set 'MONGO_URI=<atlas-staging-uri>' --service gogocash-api
```

Atlas → Network Access → allow `0.0.0.0/0` (Railway egress is dynamic).

**After `api-staging` resolves to Railway**, rebuild front-ends (API URL is build-time):

```bash
railway variables --service gogocash-admin \
  --set 'NEXT_PUBLIC_API_URL=https://api-staging.gogocash.co' \
  --set 'NEXTAUTH_URL=https://admin-staging.gogocash.co'
railway redeploy --service gogocash-admin

railway variables --service app-web \
  --set 'EXPO_PUBLIC_API_URL=https://api-staging.gogocash.co'
railway redeploy --service app-web
```

**Media (Cloudflare R2):** `R2_BUCKET`, `R2_ENDPOINT`, `R2_PUBLIC_BASE_URL`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `MEDIA_MAX_UPLOAD_BYTES` on `gogocash-api`. Staging: bucket `gogocash-catalog-staging`, public domain **`https://media-staging.gogocash.co`**. Create S3 API token in Cloudflare → R2 → **Manage R2 API Tokens** (**Object Read & Write** on the bucket). **Migrate legacy GCS URLs in Mongo:** inventory first with `npm run media:inventory -w gogocash-api`, then audit with either `npm run media:migrate-gcs-to-r2 -w gogocash-api` (safe default) or the explicit alias `npm run media:migrate-gcs-to-r2:dry -w gogocash-api`. Review the complete dry-run result before applying with `npm run media:migrate-gcs-to-r2 -w gogocash-api -- --apply`. Apply requires `MONGO_URI` plus the R2 environment above and must run from a host that reaches Mongo (Railway shell or TCP proxy). The migration fails closed for Offer/Category structured ownership proof, any current or prospective `policy_media_asset_registry` row, or a concurrent document change; route those records through the durable API/service instead of bypassing the fence. GCS upload code removed; `@google-cloud/storage` dependency dropped.

**Common blockers:** empty `[]` merchants (wrong/empty Mongo), missing JWT secrets (login fails), DNS still on Google Frontend (custom domain 500).

## Appendix B — Railway exit (Phase 1)

This runbook cut production over to Railway. It is not an exit procedure. The way out starts with the [Railway exit dependency register](./railway-exit-register.md), a docs-only inventory of what depends on Railway (S1). The register changes no step in this runbook and asks for no production change.

Three points are still pending and are not decided here: the API and admin runtime, the database destination and the write-freeze. Sections 8 and 9 above describe Railway behaviour (build reuse, and certificate renewal behind Cloudflare Access) that a replacement runtime has to account for.

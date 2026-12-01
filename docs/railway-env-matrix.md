# Railway env-var / secret matrix (GoGoCash)

Authoritative list of every environment variable the deployable services need on Railway,
classified by when it matters. Non-secret values are the staging defaults from
`.github/workflows/deploy-*-staging.yml` and the per-app `.env.example`. Swap staging hostnames
(`*-staging.gogocash.co`, `gogocash-catalog-staging`) for production equivalents in a prod environment.

Railway project **GoGoCash** · services `gogocash-api`, `gogocash-admin`, `app-web` (`@gogocash/mobile`), `gogocash-worker` (same env contract as `gogocash-api` with the single-owner split applied — see Legacy cron gate), `MongoDB`.

## Classification

- **BOOT-CRITICAL** — the app crashes / won't bind the port without it.
- **RUNTIME-LAZY** — only a feature degrades; the app still boots and passes `/health`.
- **BUILD-TIME** — inlined into the image at build (must be set _before_ the build; Railway forwards a
  service variable as a Docker build arg only when the Dockerfile declares a matching `ARG`).

> `PORT` is injected by Railway for every service — never set it manually. The worker
> binds no port (application context, no HTTP) and simply ignores it.

## The one boot-critical var (API)

**`MONGO_URI`** — `apps/api/src/app.module.ts:38` `MongooseModule.forRoot(process.env.MONGO_URI!, { lazyConnection: true })`.
`lazyConnection` defers the _handshake_, not the URI _parse_; an undefined URI throws at module init before the
port binds. **Already set** on `gogocash-api` to `${{MongoDB.MONGO_URL}}`. Everything else in the API is
constructed defensively (JWT/PostHog/Firebase/R2/ethers are all lazy) and will NOT crash boot.

⇒ Outside production and off Railway, the API passes its DB-free `/health` probe with only `MONGO_URI` + `PORT`.
On Railway or in production it also needs `ADMIN_FORWARDER_SECRET`: without it `/health` answers 503, the
healthcheck fails, and Railway keeps the previous deployment serving. Other auth/email/etc. secrets need to be set
to _function_, but not to boot.

## gogocash-api — ready-to-paste

```bash
# minimum to boot: MONGO_URI already set. Add:
railway variables --set 'NODE_ENV=production' --service gogocash-api
# GoGoCompare (#2122). Fail-closed. Unset/0 404s POST /compare/rank.
# railway variables --set 'COMPARE_ENABLED=1' --service gogocash-api
# GoGoLink paste-to-resolve sign-in (#2587). Fail-closed: only 1 makes
# POST /golink/preview member-only. Leave unset until the app release that
# sends the member token is adopted; unset is the rollback (read per request).
# railway variables --set 'GOLINK_PREVIEW_REQUIRE_SIGNIN=1' --service gogocash-api
# Rewarded-ad SSV mint (#2312). Fail-closed. Do not set 1 until Play ads Yes.
# railway variables --set 'REWARDED_ADS_ENABLED=1' --service gogocash-api
# v2 Home engagement (design mix). Fail-closed and read per request: ONLY the
# literal 1 opens each; unset on every lane until the owner switches the cards
# on. Daily Rewards also needs its schedule (unset/invalid answers 503). Off:
# Daily Rewards 404s; the feed, Flash Sale and widget answer empty 200s. The
# Flash Sale and floating widget admin routes stay reachable while off.
# railway variables --set 'DAILY_CHECKIN_ENABLED=1' --service gogocash-api
# railway variables --set 'DAILY_CHECKIN_SCHEDULE=5,10,15,20,25,35,50' --service gogocash-api
# railway variables --set 'HOME_FEED_ENABLED=1' --service gogocash-api
# railway variables --set 'FLASH_SALE_ENABLED=1' --service gogocash-api
# railway variables --set 'FLOATING_WIDGET_ENABLED=1' --service gogocash-api
# GoGoQuest Sponsor MVP-S OpenQuok webhook (#2467). Fail-closed; both must be 1.
# railway variables --set 'SPONSOR_MVP_S_ENABLED=1' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_EVENTS_API=1' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_BEARER_TOKEN=<SET_ME>' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_HMAC_SECRET=<SET_ME: openssl rand -hex 32>' --service gogocash-api
# Upsize-event Max cap (#2845). OFF while unset/invalid (base max_cap as before).
# The owner sets it to the production release time (ISO instant) at deploy, the
# SAME value on gogocash-api and gogocash-worker (the worker runs the nightly
# referral bonus and partner pulls; a mismatch would price the bonus and the
# wallet differently):
# railway variables --set 'UPSIZE_MAX_CAP_ENFORCE_FROM=<SET_ME: release time, e.g. 2026-10-01T03:00:00Z>' --service gogocash-api
# railway variables --set 'UPSIZE_MAX_CAP_ENFORCE_FROM=<SET_ME: same value>' --service gogocash-worker
# railway variables --set 'PAID_ONLY_WITHDRAW_FROM=<SET_ME: paid-only cut-over, e.g. 2026-11-10T00:00:00+07:00>' --service gogocash-api
# railway variables --set 'PAID_ONLY_WITHDRAW_FROM=<SET_ME: same value>' --service gogocash-worker
# railway variables --set 'PARTNER_REVERSAL_LINE_ENABLED=1' --service gogocash-api      # #3107 D3-B, only after the member display ships
# railway variables --set 'PARTNER_REVERSAL_LINE_ENABLED=1' --service gogocash-worker
# Lock each order's cashback at Confirmed (#3106). Fail-closed: only the literal
# 1 turns it on. The SAME value on gogocash-api and gogocash-worker (the worker
# runs the partner pulls and the nightly referral bonus):
# railway variables --set 'CASHBACK_LOCK_ENABLED=1' --service gogocash-api
# railway variables --set 'CASHBACK_LOCK_ENABLED=1' --service gogocash-worker

# minimum to be USABLE (auth + Mongo-touching routes)
railway variables --set 'JWT_SECRET=<SET_ME: openssl rand -hex 32 — customer JWT>' --service gogocash-api
railway variables --set 'JWT_ADMIN_SECRET=<SET_ME: openssl rand -hex 32 — admin JWT>' --service gogocash-api
# FE-1: trust the client IP the admin server forwards for rate limiting. The SAME
# value must be set on gogocash-admin. Unset = every admin login shares one bucket.
railway variables --set 'ADMIN_FORWARDER_SECRET=<SET_ME: openssl rand -hex 32 — same on gogocash-admin>' --service gogocash-api

# non-secret config (safe defaults — already applied by the migration)
railway variables --set 'MAIL_FROM=GoGoCash <noreply@gogocash.co>' --service gogocash-api
# Recipient for internal ops alerts (stuck mint fences, pending-review offers,
# scheduler watchdog). Code falls back to info@gogocash.co if unset, but production
# still must set it explicitly so the mailbox cannot vanish from the service list.
# Must be a SINGLE address — fan-out belongs in the mailbox, not the app.
# Set on BOTH services: gogocash-api (watchdog; CRON_ENABLED=false) and
# gogocash-worker (stuck-mint sweep owner; CRON_ENABLED=true). #2160.
railway variables --set 'OPS_ALERT_EMAIL=info@gogocash.co' --service gogocash-api
railway variables --set 'OPS_ALERT_EMAIL=info@gogocash.co' --service gogocash-worker
# Bank of Thailand daily average FX rate (#3097, founder decision D7). Fail-closed
# (only the literal `1` turns it on); unset keeps exchangerate-api.com only. Set on
# BOTH gogocash-api (order notices, wallet, withdrawals) and gogocash-worker
# (re-reads, scheduled pulls), never through railway-apply-secrets. Put
# BOT_FX_API_KEY (the raw Authorization token) in the Railway dashboard, never on a
# command line. Off until the owner has a BOT API key; then:
# railway variables --set 'BOT_FX_ENABLED=1' --service gogocash-api
# railway variables --set 'BOT_FX_ENABLED=1' --service gogocash-worker
# After deploy, check the scheduler-ownership line shows bot_fx=on bot_fx_key=set on both.
# 06:00 Bangkok daily ops report (#2878). Opt-in, fail-closed (only the literal `1`
# sends); worker only, because it is the CRON_ENABLED owner. Report only: switching
# it off loses the email. Off until the owner approves the email; then run:
# railway variables --set 'OPS_DAILY_REPORT_ENABLED=1' --service gogocash-worker
# #3133 order-notice health alerts. Opt-in, fail-closed (only the literal `1`
# sends). The notice log writes either way. Silence and overdue run on the worker
# (CRON_ENABLED owner); the save-failure alert fires on the postback service. Run
# `npm run migrate:partner-order-notice-indexes` first. Off until the email alert
# plan names recipients; then run:
# railway variables --set 'INVOLVE_NOTICE_SILENCE_ALERT_ENABLED=1' --service gogocash-worker
# railway variables --set 'OVERDUE_CONFIRMATION_ALERT_ENABLED=1' --service gogocash-worker
# railway variables --set 'CONVERSION_SAVE_FAILURE_ALERT_ENABLED=1' --service gogocash-api
# 06:30 Bangkok untagged-order alert (#3130). Opt-in, fail-closed (only the literal
# `1` sends). Set UNTAGGED_ORDER_ALERT_ENABLED (and UNTAGGED_ORDER_WEEKLY_THRESHOLD,
# default 5 a shop a week, if it changes) on gogocash-api AND gogocash-worker
# together: the worker (the CRON_ENABLED owner) sends, the API shows the same values
# on the admin page. No index step: the read is bounded on datetime_conversion_1.
# Off until the email alert plan names recipients; then run both:
# railway variables --set 'UNTAGGED_ORDER_ALERT_ENABLED=1' --service gogocash-worker
# railway variables --set 'UNTAGGED_ORDER_ALERT_ENABLED=1' --service gogocash-api
# Monday 06:45 Bangkok weekly taps vs conversions report (#3096). Opt-in, fail-closed
# (only the literal `1` sends); worker only, because it is the CRON_ENABLED owner.
# Report only: our recorded Shop Now taps vs received conversions per programme, not
# Involve click counts. No index step of its own: conversions are bounded on
# datetime_conversion_1, taps on tracking_tap_result_time_v1 (the tap release's
# `migrate:tracking-tap-indexes`). Off until the owner approves the email; then run:
# railway variables --set 'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED=1' --service gogocash-worker
# Programme rules changed (#3130 slice D). Opt-in, fail-closed (only the literal
# `1` sends). The dated programme_rules records are written either way. Run
# `npm run migrate:programme-rules-indexes` first. Set on both services: the
# worker runs the monthly sync, the API runs admin records and the manual sync.
# railway variables --set 'PROGRAMME_RULES_ALERT_ENABLED=1' --service gogocash-worker
# railway variables --set 'PROGRAMME_RULES_ALERT_ENABLED=1' --service gogocash-api
# #3115 missing-order claims decided by the partner's own record. Opt-in,
# fail-closed (only the literal `1` writes; `dry-run` only logs counts); worker
# only. Run `dry-run` for a day, read the `missing_order_partner_record_sync`
# log, then:
# railway variables --set 'MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED=1' --service gogocash-worker
# #3110 nightly partner re-read by the owner's status rule. Opt-in, fail-closed
# (only the literal `1`); worker only. Before turning it on, confirm the
# deeplink owner/offer/merchant index is in place
# (`npm run migrate:deeplink-owner-offer-merchant-index`, dry run reports it), then:
# railway variables --set 'PARTNER_REREAD_BY_STATUS_ENABLED=1' --service gogocash-worker
# #3110 nightly Optimise / AccessTrade re-read. Opt-in, fail-closed; worker
# only, and each network also needs its ingestion switch on the worker:
# railway variables --set 'ENABLE_OPTIMISE_CONVERSION_INGESTION=true' --service gogocash-worker
# railway variables --set 'ENABLE_ACCESSTRADE_CONVERSION_INGESTION=true' --service gogocash-worker
# #3111 Impact re-read, same stack. Its switch also needs IMPACT_ACCOUNT_SID,
# IMPACT_AUTH_TOKEN and IMPACT_ACTIVE_CONTRACT_GATE=1 set on the worker:
# railway variables --set 'ENABLE_IMPACT_CONVERSION_INGESTION=true' --service gogocash-worker
# railway variables --set 'PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1' --service gogocash-worker
# #3110 monthly orders archive upload. Set the four PARTNER_ARCHIVE_R2_* values in the Railway dashboard (never on a command line), then:
# railway variables --set 'PARTNER_ARCHIVE_UPLOAD_ENABLED=1' --service gogocash-worker
# The job refuses an archive bucket named like the value of R2_BUCKET or MONGO_BACKUP_R2_BUCKET, or like gogocash-catalog-production, gogocash-catalog-staging or gogocash-mongo-backups (ignoring case and surrounding spaces), so use a new private bucket.
railway variables --set 'WEB_APP_URL=https://app-staging.gogocash.co' --service gogocash-api
railway variables --set 'API_BASE_URL=https://api-staging.gogocash.co' --service gogocash-api
railway variables --set 'ADMIN_APP_URL=https://admin-staging.gogocash.co' --service gogocash-api
railway variables --set 'LINE_CHANNEL_ID=2008237916' --service gogocash-api # must match the staging LIFF channel
# Native Android LINE Login channel (same id staging + production). Do not
# replace LINE_CHANNEL_ID — the API allowlists both.
railway variables --set 'LINE_NATIVE_CHANNEL_ID=2009098578' --service gogocash-api
railway variables --set 'POSTHOG_HOST=https://us.i.posthog.com' --service gogocash-api
railway variables --set 'POSTHOG_ENABLED=true' --service gogocash-api
# Optional verbose server capture logs (RUNTIME-LAZY; default false)
# railway variables --set 'POSTHOG_DEBUG=true' --service gogocash-api
# GA4 Measurement Protocol (server-side). Off unless ENABLED=true AND both IDs set.
# railway variables --set 'GA4_MEASUREMENT_PROTOCOL_ENABLED=false' --service gogocash-api
# railway variables --set 'GA4_MEASUREMENT_ID=<SET_ME>' --service gogocash-api
# railway variables --set 'GA4_API_SECRET=<SET_ME: secret — never commit>' --service gogocash-api
# Batch window for GA4 conversion events (RUNTIME-LAZY; default 250ms, max 2000). 0 disables batching.
# railway variables --set 'GA4_BATCH_WINDOW_MS=250' --service gogocash-api
railway variables --set 'R2_BUCKET=gogocash-catalog-staging' --service gogocash-api
railway variables --set 'R2_ENDPOINT=https://187ab61ed9dbc6e616cb23e6b95aa8f1.r2.cloudflarestorage.com' --service gogocash-api
railway variables --set 'R2_PUBLIC_BASE_URL=https://media-staging.gogocash.co' --service gogocash-api
railway variables --set 'MEDIA_MAX_UPLOAD_BYTES=10485760' --service gogocash-api
railway variables --set 'OPTIMISE_CONTACT_ID=2442123' --service gogocash-api
railway variables --set 'OPTIMISE_API_BASE=https://api.optimisemedia.com' --service gogocash-api
railway variables --set 'STRIPE_BILLING_ENABLED=false' --service gogocash-api
railway variables --set 'CUSTOMER_FRONTEND_URL=https://app-staging.gogocash.co' --service gogocash-api

# GoGoPass / RevenueCat (RUNTIME-LAZY — fail-closed until ENABLED=true).
# Keep DISABLED until knowledge/delivery/gogopass-launch.md §6–§7 are signed off.
# When enabling: every var below (except optional API_BASE_URL) must be valid or boot refuses.
railway variables --set 'REVENUECAT_ENTITLEMENTS_ENABLED=false' --service gogocash-api
railway variables --set 'REVENUECAT_ENTITLEMENT_ID=gogopass' --service gogocash-api
# Staging/preview may use sandbox; Railway production must be production.
railway variables --set 'REVENUECAT_ACCEPTED_ENVIRONMENT=sandbox' --service gogocash-api
railway variables --set 'REVENUECAT_RESTORE_BEHAVIOR=keep_original' --service gogocash-api
# Schedule gate: purchases blocked until this instant (inclusive). Post–quest:
# railway variables --set 'REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT=2026-09-01T00:00:00+07:00' --service gogocash-api
# Launch allowlist: both v2 (฿49/฿490 + P3M) required when ENABLED; keep legacy until drained.
# railway variables --set 'REVENUECAT_GOGOPASS_PRODUCT_IDS=gogopass_annual_thb_v2,gogopass_monthly_thb_v2,gogopass_annual_thb,gogopass_monthly_thb' --service gogocash-api
# railway variables --set 'REVENUECAT_GOGOPASS_TIER_ID=<SET_ME: MembershipTier ObjectId>' --service gogocash-api
# railway variables --set 'REVENUECAT_GOGOPASS_PILOT_USER_IDS=<SET_ME: comma ObjectIds, max 100>' --service gogocash-api
# railway variables --set 'REVENUECAT_SECRET_API_KEY=<SET_ME: secret — never commit>' --service gogocash-api
# railway variables --set 'REVENUECAT_WEBHOOK_AUTHORIZATION=<SET_ME: 32+ bytes entropy>' --service gogocash-api
# railway variables --set 'REVENUECAT_WEBHOOK_HMAC_SECRET=<SET_ME: 64 hex chars from RC>' --service gogocash-api

# secrets for full functionality (user-entered)
railway variables --set 'FIREBASE_PROJECT_ID=<SET_ME: e.g. gogocash-staging-637d5>' --service gogocash-api
railway variables --set 'INVOLVE_SECRET=<SET_ME>' --service gogocash-api
railway variables --set 'INVOLVE_POSTBACK_SECRET=<SET_ME: openssl rand -hex 32 — FAILS CLOSED if empty>' --service gogocash-api
# Optional extra Involve redirect hosts. Catalogue hosts (incl. miniurl.app /
# invl.us / invl.app) live in code as of #2155. Unset is the correct production
# state; this is only an escape hatch for a host Involve adds before a release.
# railway variables --set 'INVOLVE_TRACKING_HOSTS=' --service gogocash-api
railway variables --set 'OPTIMISE_POSTBACK_SECRET=<SET_ME: openssl rand -hex 32 — FAILS CLOSED on /optimise/postback; pull cron unaffected>' --service gogocash-api
railway variables --set 'ACCESSTRADE_POSTBACK_SECRET=<SET_ME: openssl rand -hex 32 — FAILS CLOSED on /accesstrade/postback>' --service gogocash-api
# Partner Program (#1060): AES-256-GCM KEK for optional partner HMAC signing-secret envelopes.
# Credential issue still works without it; encryptHmacSecret / decryptHmacSecret fail closed.
railway variables --set 'PARTNER_SIGNING_KEK=<SET_ME: openssl rand -hex 32 — 32-byte hex or base64url>' --service gogocash-api
railway variables --set 'INVOLVE_AI_API_KEY=<SET_ME: FAILS CLOSED on /involve/create-affiliate-ai>' --service gogocash-api
# Telegram commands are intentionally commented: replace the placeholder and
# uncomment only after the corresponding rollout is approved.
# railway variables --set 'TELEGRAM_LOGIN_BOT_TOKEN=<SET_ME: Login Widget BotFather token>' --service gogocash-api
# railway variables --set 'TELEGRAM_BOT_TOKEN=<SET_ME: poller/Mini App BotFather token>' --set 'TELEGRAM_POLLER_ENABLED=false' --service gogocash-api
# railway variables --set 'TELEGRAM_BOT_TOKEN=<SET_ME: same token>' --set 'TELEGRAM_POLLER_ENABLED=true' --service gogocash-worker
# (token on every HTTP instance for Mini App initData; poller single-owner via the flag — see Special notes)
railway variables --set 'RESEND_API_KEY=<SET_ME: email OTP/invites>' --service gogocash-api
railway variables --set 'POSTHOG_KEY=<SET_ME: empty disables analytics>' --service gogocash-api
# Production MUST be enforce (API rejects boot on missing/shadow/unknown).
# Preview/staging may use shadow during soak; use a dedicated PostHog project key.
# railway variables --set 'SERVER_ANALYTICS_CONSENT_GATE=enforce' --service gogocash-api
# railway variables --set 'SERVER_ANALYTICS_CONSENT_GATE=shadow' --service gogocash-api  # non-prod soak only
# OTLP tracing (PostHog Tracing beta) — fail-closed; see docs/posthog-tracing.md
# railway variables --set 'POSTHOG_TRACING_ENABLED=true' --service gogocash-api
# railway variables --set 'POSTHOG_TRACING_SAMPLE_RATE=0.1' --service gogocash-api
# OTLP logs (PostHog Logs) — fail-closed; see docs/posthog-logs.md
# railway variables --set 'POSTHOG_LOGS_ENABLED=true' --service gogocash-api
# railway variables --set 'POSTHOG_LOGS_INCLUDE_DEBUG=true' --service gogocash-api

railway variables --set 'R2_ACCESS_KEY_ID=<SET_ME: Cloudflare R2 S3 API token access key>' --service gogocash-api
railway variables --set 'R2_SECRET_ACCESS_KEY=<SET_ME: Cloudflare R2 S3 API token secret>' --service gogocash-api

# Salt Edge (RUNTIME-LAZY). The GoGoSpend bank link and slip OCR were removed
# (#6834 step 2); account erasure still revokes a deleted member's Salt Edge
# customer with these keys. Empty = the erasure skips Salt Edge. Paid
# App-id/Secret only. Same names on gogocash-worker if env is copied.
# railway variables --set 'SALT_EDGE_APP_ID=<SET_ME>' --service gogocash-api
# railway variables --set 'SALT_EDGE_SECRET=<SET_ME>' --service gogocash-api

# Customer inbox (LINE OA + Messenger). Preview first. Messaging API channel
# is NOT LINE Login. Empty = HMAC 401 / Send 503. Never commit values.
# railway variables --set 'LINE_MESSAGING_CHANNEL_SECRET=<SET_ME>' --service gogocash-api
# railway variables --set 'LINE_MESSAGING_CHANNEL_TOKEN=<SET_ME>' --service gogocash-api
# railway variables --set 'FACEBOOK_MESSENGER_VERIFY_TOKEN=<SET_ME>' --service gogocash-api
# railway variables --set 'FACEBOOK_MESSENGER_APP_SECRET=<SET_ME>' --service gogocash-api
# railway variables --set 'FACEBOOK_PAGE_ACCESS_TOKEN=<SET_ME>' --service gogocash-api
```

### Production URL producers

Production must override every outbound URL producer below. These values create
email links, checkout returns, Telegram/Mini App links, billing callbacks, and
branded email assets; no new output may contain a `*-beta` hostname.

| Variable                | Production value                                    |
| ----------------------- | --------------------------------------------------- |
| `ADMIN_APP_URL`         | `https://admin.gogocash.co`                         |
| `WEB_APP_URL`           | `https://app.gogocash.co`                           |
| `CUSTOMER_APP_URL`      | `https://app.gogocash.co`                           |
| `CUSTOMER_FRONTEND_URL` | `https://app.gogocash.co`                           |
| `API_BASE_URL`          | `https://api.gogocash.co`                           |
| `EMAIL_LOGO_URL`        | `https://media.gogocash.co/email/gogocash-logo.png` |

The production env template and `scripts/railway-apply-secrets.sh` carry and
forward this exact set without logging their values.

### Quest task-v2 flag (RUNTIME-LAZY)

```bash
railway variables --set 'QUEST_TASK_V2_ENABLED=true' --service gogocash-api
```

Status (2026-07-18): `true` on **dev** and **staging** since the completed quest
task-v2 rollout (issue #353, exact-once acceptance passed 7/7 on both envs).
**Not yet enabled on production** as of that date; confirm the live value with
the `scheduler-ownership` boot line before relying on it. `quest_v2=on` reflects
the env value only, not readiness (fence, indexes, topology).

Setting `QUEST_TASK_V2_ENABLED=false` stops evaluation only: the outbox consumer
and reconciler no-op on their next tick. Journaling continues: once the
preparation migration has created the canonical fence, every sign-up and
conversion ingest writes its transition and outbox row whatever the flag says.
It also blocks what needs the engine on: task-v2 revision publication and
admin edits of task_v2 quest config return 503 (`quest-revision.service.ts`,
`quest-task-state-inspector.service.ts`), and GoGoPass enrollment stays paused
(`questBenefitsCompatible()` in `customer-entitlement.service.ts`, which also
keeps it paused while any open quest is still `legacy_v1`).
The task-v2 indexes are NOT harmless while the flag is off: any of them except
the two allowed baselines (a plain `conversions.conversion_id_1` and a
contract-matching `points.uniq_point_idempotency_key`) makes sign-ups and
conversion ingest return 503 without the fence, even with the flag off
(`durableJournalRequired()` in `quest-task-transaction.service.ts`). On a
migrated database `conversions.conversion_id_1` must stay NON-unique: identity
uniqueness is enforced by the composite unique index
`uniq_conversion_provider_identity` on
(source, provider_account, provider_conversion_id). The migration is
fix-forward; see `docs/quest-task-v2-rollout.md`.

### Legacy cron gate (RUNTIME-LAZY)

```bash
railway variables --set 'CRON_ENABLED=false' --service gogocash-api
```

Gates every LEGACY in-process scheduled job (conversion sync, point awards, monthly
payout, account-deletion purge, media recovery). Only the literal string `false`
disables — any other value (or unset) leaves the jobs running. Use it to single-own
scheduled jobs when multiple API-image services share one database: exactly one
keeps the default (enabled), every other sets `CRON_ENABLED=false`. Quest task-v2
jobs are governed solely by `QUEST_TASK_V2_ENABLED` (above) and ignore this gate;
the `legacy-cron-gate.sweep` spec enforces both sides of that split.

With the `gogocash-worker` service live (config-as-code `/apps/api/railway.worker.json`,
start command `dist/worker`), the intended split is EXPLICIT on both sides — never rely
on "unset" for the worker, because Railway's variable-copy workflow would carry the api's
`false` values across:

```bash
railway variables --set 'CRON_ENABLED=false' --set 'TELEGRAM_POLLER_ENABLED=false' --service gogocash-api
railway variables --set 'CRON_ENABLED=true'  --set 'TELEGRAM_POLLER_ENABLED=true'  --service gogocash-worker

# Catalogue sync (#2257) is a monthly in-process cron on the WORKER. Minting
# HTTP runs on gogocash-api. Copy publisher identity onto the worker or the
# cron logs `skipped (disabled)` / throws OPTIMISE_CONTACT_ID missing.
# Prefer Railway references so the secret lives in one place:
#   ACCESSTRADE_USERNAME=${{gogocash-api.ACCESSTRADE_USERNAME}}
#   ACCESSTRADE_PASSWORD=${{gogocash-api.ACCESSTRADE_PASSWORD}}
#   ACCESSTRADE_SITE_ID=${{gogocash-api.ACCESSTRADE_SITE_ID}}
#   ACCESSTRADE_API_BASE=${{gogocash-api.ACCESSTRADE_API_BASE}}
#   OPTIMISE_CONTACT_ID=${{gogocash-api.OPTIMISE_CONTACT_ID}}
#   OPTIMISE_AGENCY_ID=${{gogocash-api.OPTIMISE_AGENCY_ID}}
#   OPTIMISE_API_BASE=${{gogocash-api.OPTIMISE_API_BASE}}
# Worker already has OPTIMISE_API_KEY / postback secrets / INVOLVE_SECRET.
# Superadmin POST /admin/affiliate/sync-offers runs on the API and does not
# wait for this copy. New rows stay pending_review until Brands approves.
```

`QUEST_TASK_V2_ENABLED` / `QUEST_PROVISIONAL_SCORE_*` are also single-owner resources but are
NOT covered by this pair: their jobs use Mongo leases/atomic claims, so running them on both
services is safe (duplicate scans, no double-writes) during transition — still, prefer assigning
them to the worker once it is stable. Provisioning checklist for `gogocash-worker` (the audit
tooling is contract-listed and will not see the service until these land):
`scripts/railway-config-drift.mjs` `SERVICE_CONTRACTS.production` row (`kind: "always-on"`,
configPath `apps/api/railway.worker.json`), `scripts/railway-lane-check.mjs`
`expectedProductionLane.services` entry, and a `build_plan` target in
`scripts/railway-apply-secrets.sh` so secret rotation reaches the worker.

Verify on both services after deploy: `railway logs --service <svc> | grep scheduler-ownership`
— exactly one service may report `legacy_crons=on`, exactly one `telegram=on`, and check the
`quest_v2=` / `quest_provisional=` fields match the intended owner too. The line ends with
`referral_bonus=`, `referral_view_tracking=`, `referral_reconcile=`, `purchase_payout_repair=`,
`bot_fx=` and `bot_fx_key=` (see Referral switches below, and the BOT block above).

Runtime liveness is continuous, not deploy-time-only: the cron owner writes a Mongo
heartbeat every 30s (`scheduler-heartbeat.writer.ts`), and a watchdog on every service
emails `OPS_ALERT_EMAIL` if it goes stale for 10 minutes (dead worker — money crons
silently stopped) or if two live owners are detected (`CRON_ENABLED` on twice). One
alert per UTC day per episode; dedup is the ops-alert delivery ledger. ONE case is
deliberately never alerted: an owner that has NEVER beaten (empty heartbeat
collection — indistinguishable from a pre-split environment), so the log-grep
verification above is mandatory at provisioning time, not optional. Kill switch:
`SCHEDULER_WATCHDOG_ENABLED=false` (literal string; per-service) silences the
watchdog during planned long worker downtime — see knowledge/delivery/kill-switches.md.

### Withdrawal brake on both services (#6758)

`WITHDRAWALS_ENABLED=false` is the master withdrawal brake (`apps/api/src/withdraw/withdraw-gate.ts`).
Each service reads it from its own environment, and unset means on. Production's `gogocash-worker`
does not carry it, so a brake set on `gogocash-api` alone does not stop the worker's withdrawal jobs.
Since #6758 the two worker jobs that change withdrawal rows stop when the worker reads the brake:

- the payout-details expiry (06:10 Bangkok): read when the tick starts, before every row, and before
  each ending commits;
- the closure-payout sweep at the start of the 03:00 deletion run: read when the sweep starts, before
  each member, and before each reject commits. The erasure after it still runs.

A stopped run logs one warning that names `WITHDRAWALS_ENABLED=false` and leaves the rows it had not
reached as they were. The first run after the brake is lifted picks them up. No other worker job reads
`WITHDRAWAL_REQUESTS_ENABLED` or `WITHDRAWAL_SETTLEMENTS_ENABLED`; the API routes do.

The configuration is the founder's, not a code change. One switch for both services is a shared
variable that each service references (Railway's `shared` namespace):

1. In the production environment's Shared Variables, add `WITHDRAWALS_ENABLED` with the value
   `gogocash-api` has now.
2. On `gogocash-api`, replace the literal with `${{shared.WITHDRAWALS_ENABLED}}`.
3. On `gogocash-worker`, add `WITHDRAWALS_ENABLED=${{shared.WITHDRAWALS_ENABLED}}`.
4. Review and deploy the staged changes. Railway applies a variable edit by redeploying every service
   that references it.
5. On each service, `railway logs --service <svc> | grep scheduler-ownership` must show the same
   `withdrawals=` value (`on`, or `off` while braked).

To brake, set the shared variable to `false` and deploy the staged changes. A run already in progress
keeps its process's old value until that process stops (the worker drains for 30 s,
`apps/api/railway.worker.json`); the new process reads the brake at its first check. A service with
`PRODUCTION_CLOSED_TEST_MODE=true` refuses to boot unless `WITHDRAWALS_ENABLED` is the literal `true`
(`assertProductionClosedWithdrawalContainment`), so check that variable on both services before
braking.

### Quest auto-close gate (RUNTIME-LAZY)

```bash
railway variables --set 'QUEST_AUTO_CLOSE_ENABLED=false' --service gogocash-api
```

Default ENABLED — only the literal string `false` disables. The every-minute
sweep in `point/quest-auto-close.cron.ts` writes the stored `status: 'close'`
that the 7th-of-month rank-payout cron matches on. Without it a finished quest
reads "Closed" on every screen (status is derived from the dates) while the
database still says `open`, and that month's prizes are never distributed with
no error anywhere. Doubly gated: it also respects `CRON_ENABLED`, so it stays
single-owned across the two stacks. Turning it off re-strands every month-end
until someone closes the quest by hand.

### Referral switches (RUNTIME-LAZY, opt-in)

Each reads only `true` (trimmed, any case) as on; unset or anything else is off.

- `REFERRAL_VIEW_TRACKING_ENABLED` — **retired (#3101), read nowhere.** Invitation
  tracking is always on: the landing beacon on `gogocash-api` always writes the invite
  funnel, and the nightly referral reconcile on the cron owner always runs. Delete it
  from every service only once no rollback to a release before #3786 (`e18b3730e`) is
  planned: those releases read a missing value as tracking off.
- `REFERRAL_RECONCILE_APPLY` — worker. Off: the job reports what it would credit
  (`dry`). `true`: for each credited friend it writes `referred_by`, queues the
  inviter's join-points `quest_outbox` row, and records an audit claim. It pays no
  money. Production's worker has had `true` since 2 Oct 2026 (#3101); keep it.
- `REFERRAL_BONUS_ENABLED` — **retired (#3101), read by no payout code.** The bonus is
  switched on the admin Referral page (`referral_bonus_enabled` on the
  `referralprogrammes` singleton, default off) and saved on every new account at
  sign-up; payouts follow the saved value, never a variable. The emergency hold
  (`referral_bonus_paused`, same page) holds every payout without settling it, and the
  held backlog is paid through the nightly sweep (at most 200 per pass) once it is
  released. The start line (`inviter_bonus_started_at`) is drawn the first time the
  admin switch is seen on and never moves. Nothing reads it, the preview isolation
  attestation included, so it is safe to delete from every service: a release before
  #3786 reads a missing value as off, the same as `false`.
- `REFERRAL_V2_ENABLED` — the referral quest-point rules approved on 2026-09-29 (#2586).
  Only the literal `true` enables them. The first boot or nightly pass that sees it on
  draws `referral_v2_started_at`; friends who joined before it stay on the old rules.
  Set it on `gogocash-api` and `gogocash-worker` together (the outbox consumer and the
  customer `GET /point/quest-progress` both read it). Off restores today's behaviour.

Verify with the boot line on each service: `referral_bonus=admin` (the bonus is on the
admin Referral page, so the boot line cannot know its value), `referral_view_tracking=on`
(always), `referral_reconcile=off|dry|apply` and `purchase_payout_repair=off|dry|apply`,
each resolved the way its runtime gate resolves it. A value outside the documented
spellings renders with `(invalid)`, e.g. `REFERRAL_RECONCILE_APPLY=1` shows
`referral_reconcile=dry(invalid)`. For
`PURCHASE_PAYOUT_REPAIR` the gate treats any non-empty value other than `apply`
as report mode, but only `dry` and `report` render clean; `true` shows
`purchase_payout_repair=dry(invalid)`. `referral_reconcile` and
`purchase_payout_repair` read `off` on any service with `CRON_ENABLED=false`.

Optional / feature-gated (set only if used): `CORS_EXTRA_ORIGINS` (comma-separated exact-match
origins merged into the API CORS allow-list at runtime — use for Railway preview hosts
`*.up.railway.app` or new custom domains without a code deploy; no wildcards), e.g.
`https://admin-staging.gogocash.co,https://app-staging.gogocash.co,https://gogocash-admin-production.up.railway.app`,
MiniPay (`MINIPAY_ENABLED=false` by default;
production `SIWE_EXPECTED_DOMAIN=app.gogocash.co,beta.gogocash.co,gogocash.co,www.gogocash.co`;
preview `SIWE_EXPECTED_DOMAIN=preview.gogocash.co,app-staging.gogocash.co`;
plus `CHAIN_ID_WITHDRAW_CELO`, `RPC_URL_CELO`, and
`CONTRACT_WITHDRAW_ADDRESS_CELO` before enabling),
`OPTIMISE_API_KEY`/`OPTIMISE_AGENCY_ID`, `STRIPE_SECRET_KEY` +
`STRIPE_COMMERCE_WEBHOOK_SECRET` + `STRIPE_PRICE_*`, `TG_OPS_WITHDRAWALS_CHAT_ID`/`TG_ALERTS_CHAT_ID`,
withdrawal on-chain (`PRIVATE_KEY_WITHDRAW`, `CHAIN_ID_WITHDRAW_*`, `RPC_URL_*`, `CONTRACT_WITHDRAW_ADDRESS_*`),
legacy Google Drive (`GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI/REFRESH_TOKEN`).

> ⚠️ `INVOLVE_SECRET_OLD` no longer exists. Its only consumer was a legacy conversion cron whose
> entry point had been commented out, and #1707 removed the whole chain. Do not set it on any stack.

## gogocash-admin

> RUNTIME GUARD (#1707, 2026-08-15): do NOT provision `RESEND_API_KEY` or
> `POSTHOG_PERSONAL_API_KEY` on `gogocash-admin` or `gogocash-admin-preview`.
> The admin app never reads them — both are consumed only by `gogocash-api`
> (`email/resend.provider.ts`, `analytics/posthog-person-deletion.service.ts`).
> Dead copies were removed on 2026-08-15; reprovisioning them recreates
> plaintext drift of live credentials on a service that cannot use them.

```bash
# BUILD-TIME (set BEFORE build; Dockerfile declares ARG NEXT_PUBLIC_API_URL)
railway variables --set 'NEXT_PUBLIC_API_URL=https://api-staging.gogocash.co' --service gogocash-admin
# PRE-LAUNCH FEATURE FLAGS (build-time; Dockerfile declares ARG NEXT_PUBLIC_ENABLE_*).
# Set to "0" to keep the pre-launch surfaces HIDDEN (credit tier + membership +
# subscription columns/filters). Default-ENABLED, so an UNSET var ships them VISIBLE
# — you MUST set both here for Railway (the live deploy) to hide them.
railway variables --set 'NEXT_PUBLIC_ENABLE_CREDIT_SCORE=0' --service gogocash-admin
# Customer app My Rating Score (loyalty). #959 Phase 4 launched — fail-open
# (unset/enabled). Hide again with literal "0". Web: rebuild after var change.
# railway variables --set 'EXPO_PUBLIC_ENABLE_CREDIT_SCORE=0' --service gogocash-app
# Customer app home-screen widgets (wallet widget writer). Native-only and
# fail-closed: only the literal "1" enables it, and web ignores it entirely. The
# web Dockerfiles pin ARG EXPO_PUBLIC_ENABLE_HOME_WIDGETS=0 for parity; there is
# nothing to set on Railway. EAS profiles pin it per lane in apps/app/eas.json.
railway variables --set 'NEXT_PUBLIC_ENABLE_GOGOPASS=0' --service gogocash-admin
# Quest editor layout kill switch — three-step editor (General → Rewards → Tasks).
# Default ON. NOTE the contract differs from the two flags above: it is disabled by
# the literal string "false", NOT "0". Setting "false" restores the old single-page
# quest editor. See apps/admin/src/components/quest/questStepperFlag.ts.
# Requires the matching `ARG`/`ENV` pair in apps/admin/Dockerfile (present since
# the flag shipped) — Next inlines NEXT_PUBLIC_* at build time, so without it the
# Railway variable is accepted and silently dropped.
# railway variables --set 'NEXT_PUBLIC_QUEST_STEPPER_ENABLED=false' --service gogocash-admin
# Admin redesign design mix (epic #3506, src/config/adminDesignMix.ts). Build-time,
# "all" or a comma list of pieces. Fail-closed: unset (or "none") = the old design.
# Set "frame" (Page 1, the new frame, #3508) or "all" on preview to review it;
# leave production unset until the owner turns a piece on. Rebuild after a change.
# railway variables --set 'NEXT_PUBLIC_ADMIN_DESIGN_MIX=frame' --service gogocash-admin-preview
# RUNTIME BFF upstream (server-only). Prefer the private Railway service hostname so
# /api/backend/* does not hairpin through the public edge (Cloudflare header spoof /
# wrong host). Same value on staging and production:
railway variables --set 'API_URL=http://gogocash-api.railway.internal:8080' --service gogocash-admin
# AUTH-CRITICAL (boots without them but every route redirects to /signin)
railway variables --set 'NEXTAUTH_SECRET=<SET_ME: openssl rand -base64 32>' --service gogocash-admin
railway variables --set 'NEXTAUTH_URL=https://admin-staging.gogocash.co' --service gogocash-admin   # exact public HTTPS, no trailing slash
# ACCESS-GATE-CRITICAL (runtime; fail-closed on Railway). Without both, every route
# answers 503 and /api/health fails, so the deploy never goes live. Set them BEFORE
# the first deploy that contains apps/admin/src/lib/cloudflareAccess.ts.
railway variables --set 'CF_ACCESS_TEAM_DOMAIN=https://gogocash.cloudflareaccess.com' --service gogocash-admin
railway variables --set 'CF_ACCESS_AUD=<AUD tag of the Access application for this service hostname>' --service gogocash-admin
# RATE-LIMIT IDENTITY (FE-1, server-only). Must equal gogocash-api's value.
railway variables --set 'ADMIN_FORWARDER_SECRET=<SET_ME: same value as gogocash-api>' --service gogocash-admin
```

| Variable                 | Staging                                     | Production                                  | Notes                                                                                        |
| ------------------------ | ------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL`    | `https://api-staging.gogocash.co`           | `https://api.gogocash.co`                   | Build-time — browser/BFF mode signal                                                         |
| `NEXT_PUBLIC_APP_URL`    | `https://app-staging.gogocash.co`           | `https://app.gogocash.co`                   | Build-time — customer deep-link origin                                                       |
| `API_URL`                | `http://gogocash-api.railway.internal:8080` | `http://gogocash-api.railway.internal:8080` | Runtime — Nest upstream for `/api/backend/*`                                                 |
| `NEXTAUTH_URL`           | `https://admin-staging.gogocash.co`         | `https://admin.gogocash.co`                 | Exact public HTTPS, no trailing slash                                                        |
| `CF_ACCESS_TEAM_DOMAIN`  | `https://gogocash.cloudflareaccess.com`     | `https://gogocash.cloudflareaccess.com`     | Runtime — Access gate, fail-closed                                                           |
| `CF_ACCESS_AUD`          | AUD of the staging/preview Access app       | AUD of the `admin.gogocash.co` Access app   | Runtime — comma-separated, 64-hex each                                                       |
| `ADMIN_FORWARDER_SECRET` | secret, same as `gogocash-api`              | secret, same as `gogocash-api`              | Runtime: REQUIRED, gates admin login, invites and resets (05); per-client rate limits (FE-1). Unset on Railway, the API's `/health` (also in production) and the admin's `/api/health` return 503, so the deploy fails its healthcheck. |

**Do not** point `API_URL` at `https://gogocash-api-*.up.railway.app` or the public custom domain.
That path was the residual #407 admin-beta failure mode after Atlas integrity was
ready: the BFF must use the private service DNS. On Railway the admin BFF
**requires** `API_URL` and rejects public-edge values at runtime
(`ADMIN_UPSTREAM_MISSING` / `ADMIN_UPSTREAM_UNSAFE_PUBLIC` → 503).

**Cloudflare Access gate.** Access protects the admin hostnames at Cloudflare's
edge, but the Railway origin is public: the `*.up.railway.app` service domain and
Railway's edge (for anyone who pins the custom hostname to its IP) both serve the
app. `apps/admin/src/proxy.ts` therefore verifies the `Cf-Access-Jwt-Assertion`
header Access adds — RS256 signature against
`<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, issuer, `CF_ACCESS_AUD`, expiry —
on every request except `/api/health` (the Railway health check). No token: 403.
Missing settings on Railway, or Cloudflare's keys unreachable: 503. Off Railway the
gate is off unless both variables are set.

The AUD tag is in Zero Trust → Access → Applications → the admin application →
Overview ("Application Audience (AUD) Tag"). It is also the `kid` query parameter
of the Access login redirect for that hostname, e.g.
`curl -sI https://admin.gogocash.co/ | grep -i location`. As of 2026-10-17:
`admin.gogocash.co` → `28fd0ff0cfdf1924dd62156a5021fad04109388565eb190262c539f078b30adc`,
`admin-preview.gogocash.co` → `c92e09cd0cd07fe9367404348f3423bafc0c0c14e5292fb375c1e64c793d6afe`.
Recreating an Access application changes its AUD; update `CF_ACCESS_AUD` first.

**Do not** use Railway-injected `RAILWAY_SERVICE_GOGOCASH_API_URL` (public host,
often scheme-less) as the BFF upstream — that is not `API_URL`.

Verify from the admin container:

```bash
railway ssh -s gogocash-admin -e production -- \
  'node -e "fetch(\"http://gogocash-api.railway.internal:8080/health\").then(r=>r.text().then(t=>console.log(r.status,t)))"'
```

Railway staging and production both use the private `API_URL` pattern above.
Canonical `admin.gogocash.co` is the Railway production admin and is covered by
the `main → preview → production` promote chain. `admin-beta.gogocash.co` is
inbound compatibility only and redirects to the canonical host; never use it in
build variables, authentication configuration, invitations, or callbacks.

Do **not** set `ALLOW_MOCK_ADMIN_PASSWORD`, `BUILD_FOR_FIREBASE`, or `NEXT_PUBLIC_FIREBASE_STATIC` on Railway
(the last two switch on the Firebase static-export path, which disables the API routes the Node server needs).
If `NEXT_PUBLIC_API_URL` is empty at build, the admin silently falls back to its in-memory `/api/mock` backend.

## app-web (`@gogocash/mobile`) — ALL build-time (`EXPO_PUBLIC_*` inlined at `expo export`)

```bash
railway variables --set 'EXPO_PUBLIC_API_URL=https://api-staging.gogocash.co' --service app-web
railway variables --set 'EXPO_PUBLIC_APP_ENV=staging' --service app-web
railway variables --set 'EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend' --service app-web
railway variables --set 'EXPO_PUBLIC_FRONTEND_URL=https://app-staging.gogocash.co' --service app-web
# LINE Login channel 2008237916 / LIFF 2008237916-KY5oR5mW — if still "Developing",
# non-Tester users get 400 on access.line.me. Publish channel + LIFF for public QA:
# docs/line-login-channel.md (#382)
railway variable set 'EXPO_PUBLIC_LIFF_ID=2008237916-KY5oR5mW' --service '@gogocash/mobile' --environment staging
# Proof LIFF app id ("confirm it's you with LINE" on the web, #3670 s3c): optional, unset = off.
# railway variables --set 'EXPO_PUBLIC_LIFF_PROOF_ID=<SET_ME: proof LIFF id>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_API_KEY=<SET_ME: public web key>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=<SET_ME>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_PROJECT_ID=<SET_ME>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_APP_ID=<SET_ME>' --service app-web
# optional: EXPO_PUBLIC_POSTHOG_KEY/HOST, EXPO_PUBLIC_SENTRY_DSN, EXPO_PUBLIC_EAS_PROJECT_ID
# Client GA4 (web gtag) — public measurement id only. Rebuild required (build ARG).
# railway variables --set 'EXPO_PUBLIC_GA4_MEASUREMENT_ID=G-XXXXXXXX' --service app-web
# Web PostHog uses same-origin /ingest (nginx → us.i.posthog.com); EXPO_PUBLIC_POSTHOG_HOST
# still matters for native / local Expo web without the nginx proxy.
railway variables --set 'EXPO_PUBLIC_EAS_PROJECT_ID=0039c25f-f88e-491d-8da9-85b8d6e66558' --service app-web
# GoGoLink 3-state (build-time; Dockerfile.web.railway declares both ARGs).
# Unset → comingSoon (visible, non-clickable). Launch web:
#   EXPO_PUBLIC_GOLINK_COMING_SOON=0  (rebuild required — inlined at expo export)
# Hide entirely: EXPO_PUBLIC_ENABLE_GOLINK=0 (wins over coming-soon).
# railway variables --set 'EXPO_PUBLIC_GOLINK_COMING_SOON=0' --service app-web
# railway variables --set 'EXPO_PUBLIC_ENABLE_GOLINK=1' --service app-web
# GoGoLink server resolver (#2587, build-time, fail-closed: only "1").
# Dockerfile.web.railway defaults it to 1 (founder decision D32, 29 Oct 2026),
# so leave it unset. Rollback: set it to 0 and rebuild app-web (a Depot-built
# image takes docker-bake.hcl instead); the client resolver takes over, and it
# stays the fallback for any server error.
# railway variables --set 'EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER=0' --service app-web

# GoGoPass customer visibility (BUILD-TIME). Pin 0 until gogopass-launch §6 sign-off.
# Fail-open: unset ≠ "0" reveals membership UI — always set explicitly.
railway variables --set 'EXPO_PUBLIC_ENABLE_GOGOPASS=0' --service app-web
# Rewarded video ads (BUILD-TIME, #2311). Fail-open: unset ≠ "0" reveals the
# JS surface. AdMob has no web SDK — pin 0 on app-web until a dogfood profile.
railway variables --set 'EXPO_PUBLIC_ENABLE_REWARDED_ADS=0' --service app-web
# iOS Live Activity click-out card (BUILD-TIME, fail-closed). ONLY the literal
# "1" starts an activity; unset and every other value are off, and the resolver
# also refuses any platform except iOS. There is no web surface at all — the
# ARG exists on app-web solely because an EXPO_PUBLIC_* with no ARG is invisible
# to Metro, which is how the beta GoGoPass leak happened. Leave it unset here;
# setting it on app-web does nothing.
# Native: the widget extension is compiled into the binary, so this flag cannot
# be flipped on by an OTA update — it needs a store build. eas.json pins "0" on
# every profile except `development`.
# GoGoSpend (`/spend`). Launched fail-open. Chrome `feature.spend` is the
# country gate. Pin 0 on app-web only to hide the JS surface.
# railway variables --set 'EXPO_PUBLIC_ENABLE_SPEND=1' --service app-web
# GoGoCompare. Fail-open JS. Chrome + admin product-access decide who sees it.
# railway variables --set 'EXPO_PUBLIC_ENABLE_COMPARE=1' --service app-web
# API (runtime): COMPARE_ENABLED=1 to open POST /compare/rank; unset 404s.
# WebMCP site tools (BUILD-TIME, fail-closed). ONLY literal "1" registers
# document.modelContext tools on customer web. Dockerfile ARG defaults 0.
# docker-bake: app-web-preview = "1" (ChatGPT / Chrome smoke on
# preview.gogocash.co). app-web + app-web-production stay "0". Unset must
# not enable agent actions. Do not pin production to 1 until smoke passes.
# GoGoQuest Sponsor MVP-E Quest-board cards (BUILD-TIME, fail-closed, #2465).
# ONLY literal "1" shows SponsoredMission cards (sponsor_mvp_e_enabled).
# Dockerfile ARG defaults 0; eas.json pins "0" on closedtest/beta/production.
# railway variables --set 'EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E=0' --service app-web
# v2 Home engagement (BUILD-TIME, fail-closed; plan 2026-09-27-v2-engagement).
# ONLY literal "1" enables each surface; unset and every other value are off.
# Dockerfile ARG defaults 0; eas.json pins "0" on every profile. These are the
# build-time ceiling only — the API kill switches DAILY_CHECKIN_ENABLED,
# HOME_FEED_ENABLED, FLASH_SALE_ENABLED and FLOATING_WIDGET_ENABLED (read per
# request) are the runtime brakes and the rollback path. Leave unset on
# app-web until the preview dogfood pass; enabling needs a rebuild.
# railway variables --set 'EXPO_PUBLIC_ENABLE_DAILY_CHECKIN=0' --service app-web
# railway variables --set 'EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED=0' --service app-web
# railway variables --set 'EXPO_PUBLIC_ENABLE_FLASH_SALE=0' --service app-web
# railway variables --set 'EXPO_PUBLIC_ENABLE_FLOATING_WIDGET=0' --service app-web
# In-app chat (BUILD-TIME, fail-closed): the "GoGoCash updates" feed and the
# support thread (design mix pieces `updatesHub` / `supportChat`). ONLY the
# literal "1" shows them; Dockerfile ARG defaults 0 and eas.json pins "0" on
# every profile. The market's chrome slots (feature.chat / feature.support_chat)
# and the API flags CAMPAIGN_INBOX_ENABLED / SUPPORT_CHAT_ENABLED (read per
# request) are the runtime brakes. Enabling needs a rebuild.
# railway variables --set 'EXPO_PUBLIC_ENABLE_CHAT_HUB=0' --service app-web
# railway variables --set 'EXPO_PUBLIC_ENABLE_SUPPORT_CHAT=0' --service app-web
# Web Billing public key (rcb_…). Never bake test_ keys into production images.
# railway variables --set 'EXPO_PUBLIC_REVENUECAT_WEB_API_KEY=<SET_ME: rcb_…>' --service app-web
```

The nginx runtime reads no env except `$PORT`; all `EXPO_PUBLIC_*` must be present when the build runs the export.

| Variable                          | Staging                           | Production                |
| --------------------------------- | --------------------------------- | ------------------------- |
| `EXPO_PUBLIC_API_URL`             | `https://api-staging.gogocash.co` | `https://api.gogocash.co` |
| `EXPO_PUBLIC_APP_ENV`             | `staging`                         | `production`              |
| `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE` | `backend`                         | `backend`                 |
| `EXPO_PUBLIC_FRONTEND_URL`        | `https://app-staging.gogocash.co` | `https://app.gogocash.co` |

`beta.gogocash.co` and `api-beta.gogocash.co` are not valid values for a new
hosted build. The build guards fail closed if either appears.

### PostHog first-party `/ingest` proxy (app-web only)

`apps/app/nginx.conf.template` reverse-proxies:

| Path              | Upstream                                  |
| ----------------- | ----------------------------------------- |
| `/ingest/static/` | `https://us-assets.i.posthog.com/static/` |
| `/ingest/`        | `https://us.i.posthog.com/`               |

Web `posthog-js` sets `api_host: "/ingest"`. **Do not** add an equivalent proxy on `gogocash-api` — that would turn the authenticated Nest API into an open relay.

## Special notes

- **R2 media uploads** (`apps/api/src/media/r2-object-storage.service.ts`): all admin/customer media uploads require
  `R2_BUCKET`, `R2_ENDPOINT`, `R2_PUBLIC_BASE_URL`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`. Missing any of
  these returns HTTP 503 (not a crash) — RUNTIME-LAZY, but catalog/withdraw-slip/avatar media is broken until set.
  Create an S3 API token in Cloudflare → R2 → **Manage R2 API Tokens** (**Object Read & Write** on the bucket).
  Set `MEDIA_UPLOAD_DISABLED=true` only to deliberately disable uploads.
- **Telegram login and polling have separate runtime gates.**
  `TELEGRAM_LOGIN_BOT_TOKEN` verifies Login Widget callbacks without starting a
  poller or enabling Mini App login. `TELEGRAM_BOT_TOKEN` verifies Mini App
  initData on every HTTP-serving instance, and — unless
  `TELEGRAM_POLLER_ENABLED=false` (literal string, `common/telegram-poller-gate.ts`)
  — also loads `TelegramBotModule` and starts the getUpdates poller. Exactly one
  deployed service may run the poller (`gogocash-worker` once the split is live);
  HTTP instances keep the token with the poller gate set to `false`. Leave both
  tokens unset to keep both Telegram authentication paths fail-closed.
- **Fail-closed secrets**: `INVOLVE_POSTBACK_SECRET`, `OPTIMISE_POSTBACK_SECRET`, `ACCESSTRADE_POSTBACK_SECRET`, and `INVOLVE_AI_API_KEY` reject every request when empty. Optimise/Accesstrade pull cron does not use the postback secrets.
- **Partner Program**: after setting `OPTIMISE_POSTBACK_SECRET` / `ACCESSTRADE_POSTBACK_SECRET`, append `?token=<secret>` (or `&token=`) on the vendor postback URL in each network's portal. `PARTNER_SIGNING_KEK` is required only for HMAC signing-secret envelope encrypt/decrypt; leave unset to keep that path unavailable. Per-partner kill switch is exact-string `PARTNER_<KEY>_ENABLED=false` (e.g. `PARTNER_MINIPAY_ENABLED=false`).
- **Admin "boots ≠ works"**: without `NEXTAUTH_SECRET` the Next.js server binds the port (looks deployed) but
  every protected route redirects to `/signin` — the admin is unusable.

## Services this matrix does not cover

This matrix covers `gogocash-api`, `gogocash-worker`, `gogocash-admin` and `app-web`. The Railway project also holds the `mongo-backup` cron service and, in the preview environment, `gogocash-api-preview`, `gogocash-admin-preview`, `gogocash-app-preview` (deployed from a GHCR image) and `mongo-preview`. In Railway, and in the drift and lane scripts, the customer web service is named `@gogocash/mobile`.

The [Railway exit dependency register](./railway-exit-register.md) (S1, docs only) maps each of those services: start command, Dockerfile, config file, docs, CI paths and variable names (names only, read from code). It also lists the Railway-injected names and reference variables, and marks what is pending. It is a record and not a source for setting values: this matrix stays the place for what a variable does.

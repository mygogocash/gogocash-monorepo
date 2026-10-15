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

**`MONGO_URI`** — `apps/api/src/app.module.ts` `MongooseModule.forRoot(process.env.MONGO_URI!, { lazyConnection: true, ...mongoAppNameOption(process.env.MONGO_URI) })`.
`lazyConnection` defers the _handshake_, not the URI _parse_; an undefined URI throws at module init before the
port binds. **Already set** on `gogocash-api` to `${{MongoDB.MONGO_URL}}`. Everything else in the API is
constructed defensively (JWT/PostHog/Firebase/R2/ethers are all lazy) and will NOT crash boot.

⇒ The API passes its DB-free `/health` probe with only `MONGO_URI` + `PORT`. Auth/email/etc. need their
secrets to _function_, but not to boot.

**`MONGO_APP_NAME`** (optional, not a secret) — the MongoDB driver `appName` that every connection from
`gogocash-api` and `gogocash-worker` announces in its handshake (#3015), so server connection logs and the
G0-b census (#3030) can tell the services apart (`apps/api/src/common/mongo-app-name.ts`). **Leave it unset on
Railway:** the name defaults to the Railway-injected `RAILWAY_SERVICE_NAME` (`gogocash-api`, `gogocash-worker`),
to `<K_SERVICE>.cloudrun` on Cloud Run (the parked rollback host), and to `gogocash-api-local` anywhere else. Set
it only to override that, as a 1–128 character `[A-Za-z0-9._-]` token; any other value is ignored. An `appName=`
already in the `MONGO_URI` query wins over all of these, because the API then sets no option. Both entry points log
the result at boot as one `mongo app-name=<name> source=<uri|override|railway|cloudrun|local>` line (the URI and its
value are never echoed). The `apps/api` scripts that boot `AppModule` set `MONGO_APP_NAME` to their own
`gogocash-script-<file>` name before loading it (#3015 G6 step 2), so inside a service container they announce
the script, not the service; only an `appName=` in `MONGO_URI` still wins.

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
# Rewarded-ad permit issuance pause, the cutover's issue-vs-redeem gate (#3011).
# Only 1 pauses: POST /ads/rewarded/permit answers 503 MAINTENANCE with
# Retry-After, while the SSV callback keeps minting permits already issued
# (15 min TTL). Unset or any other value changes nothing (read per request).
# Must be LIVE by T-15 (the freeze manifest's t_minus_15_settings), not set
# then: this change redeploys the service, and a permit issued until the new
# deployment serves stays redeemable past T-0. Apply it early enough to cover
# the redeploy, confirm the boot line `rewarded-ads permit-issuance=paused
# config=1`, then (with rewarded ads enabled) an authenticated POST
# /ads/rewarded/permit answering 503 MAINTENANCE. Unsetting it resumes
# issuance. The timed cutover runbook (plan §9.4) owns both times.
# railway variables --set 'REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1' --service gogocash-api
# Inbound hold (#3011 X5). OFF by default. Only the literal 1 captures hold-listed
# provider callbacks byte-exact (encrypted). Needs INBOUND_HOLD_KEY_FILE on the
# service (0600, 64 hex chars) — never paste the key into a Railway variable.
# Confirm from the boot line `inbound-hold mode=on|off`. Unset is off.
# railway variables --set 'INBOUND_HOLD_ENABLED=1' --service gogocash-api
# Shadow reads (#3011 §9.5). OFF by default. Only the literal postgres enables
# lag-aware shadowing on safe GETs. Product Nest ships with a null ShadowBackend
# (decision 17: no pg in apps/api); turning this on without an injected adapter
# is a no-op. Confirm from `db-shadow mode=on|off`.
# railway variables --set 'DB_SHADOW=postgres' --service gogocash-api
# GoGoQuest Sponsor MVP-S OpenQuok webhook (#2467). Fail-closed; both must be 1.
# railway variables --set 'SPONSOR_MVP_S_ENABLED=1' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_EVENTS_API=1' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_BEARER_TOKEN=<SET_ME>' --service gogocash-api
# railway variables --set 'SPONSOR_PARTNER_HMAC_SECRET=<SET_ME: openssl rand -hex 32>' --service gogocash-api
# Upsize-event Max cap (#2845). OFF while unset/invalid (base max_cap as before).
# The owner sets it to the production release time (ISO instant) at deploy:
# railway variables --set 'UPSIZE_MAX_CAP_ENFORCE_FROM=<SET_ME: release time, e.g. 2026-10-01T03:00:00Z>' --service gogocash-api

# minimum to be USABLE (auth + Mongo-touching routes)
railway variables --set 'JWT_SECRET=<SET_ME: openssl rand -hex 32 — customer JWT>' --service gogocash-api
railway variables --set 'JWT_ADMIN_SECRET=<SET_ME: openssl rand -hex 32 — admin JWT>' --service gogocash-api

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
# Bank of Thailand daily average FX (#3009). RUNTIME-LAZY: unset skips BOT and
# keeps exchangerate-api.com. Set by hand (not railway-apply-secrets) on BOTH
# gogocash-api (HTTP ingest / postbacks) and gogocash-worker (cron pulls).
# Authorization header is the raw token — never log it.
# railway variables --set 'BOT_FX_API_KEY=<SET_ME>' --service gogocash-api
# railway variables --set 'BOT_FX_API_KEY=<SET_ME>' --service gogocash-worker
# Optional order (default bot,exchangerate-api):
# railway variables --set 'FX_RATE_PROVIDERS=bot,exchangerate-api' --service gogocash-api
# railway variables --set 'FX_RATE_PROVIDERS=bot,exchangerate-api' --service gogocash-worker
# 06:00 Bangkok daily ops report (#2878). Opt-in (only `true` sends); worker only,
# because it is the CRON_ENABLED owner. Report only: switching it off loses the email.
# Off until the owner approves the email; then run:
# railway variables --set 'OPS_DAILY_REPORT_ENABLED=true' --service gogocash-worker
# 06:30 Bangkok untagged-order alert (#3130). Opt-in (only `true` sends). Set
# UNTAGGED_ORDER_ALERT_ENABLED and UNTAGGED_ORDER_WEEKLY_THRESHOLD (default 5 a
# shop a week) on gogocash-api AND gogocash-worker together: the worker (the
# CRON_ENABLED owner) sends, the API shows the same values on the admin page.
# Off until the owner approves the email; then run both:
# railway variables --set 'UNTAGGED_ORDER_ALERT_ENABLED=true' --service gogocash-worker
# railway variables --set 'UNTAGGED_ORDER_ALERT_ENABLED=true' --service gogocash-api
# Monday 06:45 Bangkok weekly taps vs conversions (#3096). Opt-in (only `true`
# sends); worker only, because it is the CRON_ENABLED owner. Report only: our
# recorded Shop Now taps vs ingested conversions per programme/shop — not
# Involve click counts. Off until the owner approves the email; then run:
# railway variables --set 'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED=true' --service gogocash-worker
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
# App Review only: sandbox purchases of these accounts show active in production, money benefits off. Unset = none.
# railway variables --set 'REVENUECAT_REVIEW_SANDBOX_USER_IDS=<SET_ME: review account ObjectIds, max 5>' --service gogocash-api
# railway variables --set 'REVENUECAT_SECRET_API_KEY=<SET_ME: secret — never commit>' --service gogocash-api
# railway variables --set 'REVENUECAT_WEBHOOK_AUTHORIZATION=<SET_ME: 32+ bytes entropy>' --service gogocash-api
# railway variables --set 'REVENUECAT_WEBHOOK_HMAC_SECRET=<SET_ME: 64 hex chars from RC>' --service gogocash-api
# GoGoPass subscribe launch (RUNTIME-LAZY, every one fail-closed; spellings 1/true/yes unless noted).
# None of these ever stops honouring a member who already paid.
# Admission: false = pilot (invite list + 100-seat permit); true = any Thai-market account.
railway variables --set 'GOGOPASS_PUBLIC_ADMISSION_ENABLED=false' --service gogocash-api
# New-sales kill switch; rollback = false. false/typo = closed in pilot AND public mode.
# Unset = closed under public admission, no effect in pilot mode — always set it explicitly.
railway variables --set 'GOGOPASS_SALES_OPEN=false' --service gogocash-api
# Trial benefits: limited (1 waiver per trial, one trial waiver per payout account, plus boosts) unless exactly `full`.
# No trial benefit at all (waiver, Quest boost, rating boost) while the billing ledger is off,
# or (limited) while the fingerprint key below is unset. Paid members are never affected.
railway variables --set 'GOGOPASS_TRIAL_BENEFIT_POLICY=limited' --service gogocash-api
# Payout-account fingerprint HMAC key (>= 32 chars) for the one-trial-waiver-per-bank-account rule.
# REQUIRED before trial benefits under `limited`: unset = no trial waiver and no trial boosts.
# Canonical account (digits only, Thai bank code for any spelling). Per environment; rotating it resets every claim — ops review first.
# railway variables --set 'GOGOPASS_PAYOUT_FINGERPRINT_SECRET=<SET_ME: secret — never commit; openssl rand -hex 32>' --service gogocash-api
# Trial-ending reminder push/Activity (hourly, CRON_ENABLED owner only, 09:00-21:00 Bangkok).
railway variables --set 'GOGOPASS_TRIAL_REMINDER_ENABLED=false' --service gogocash-api
# Shadow billing ledger on the stack that serves the RevenueCat webhook (true|shadow).
# Run `npm run migrate:gogopass-billing-ledger -w gogocash-api` (dry-run, then --apply) FIRST:
# writes are refused until its indexes exist. Charges/refunds carry satang; other events record 0.
# At 2 net refunds per member: one ops.gogopass.refund_abuse_review alert (super admins, OPS_ALERT_EMAIL).
railway variables --set 'GOGOPASS_BILLING_LEDGER_ENABLED=false' --service gogocash-api
# Daily reconciliation (04:20 Bangkok) on the CRON_ENABLED owner only, needs REVENUECAT_ENTITLEMENTS_ENABLED.
# P1 ops.gogopass.paid_not_member + ops.gogopass.member_not_paid alerts (super admins).
railway variables --set 'GOGOPASS_RECONCILIATION_ENABLED=false' --service gogocash-api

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

# GoGoSpend Salt Edge (RUNTIME-LAZY). Empty = POST /spend/bank-link/connect
# returns 503 BANK_LINK_UNAVAILABLE. Paid App-id/Secret only. Never store
# bank passwords. Same names on gogocash-worker if env is copied.
# railway variables --set 'SALT_EDGE_APP_ID=<SET_ME>' --service gogocash-api
# railway variables --set 'SALT_EDGE_SECRET=<SET_ME>' --service gogocash-api
# Slip text OCR after QR miss. Literal 0 disables Tesseract. Worker parses.
# railway variables --set 'SPEND_OCR_ENABLED=1' --service gogocash-worker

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
`referral_bonus=`, `referral_view_tracking=`, `referral_reconcile=` and `purchase_payout_repair=`
(see Referral switches below), then `solana_sender=` (Solana payout contract v0 §9.6): `on` only
on the cron owner with `SOLANA_WITHDRAW_ENABLED=true` (exact), `SOLANA_WITHDRAW_SENDER_ENABLED`
not `false` and withdrawal settlements on; `(invalid)` when either Solana switch is not exactly
`true` or `false`. The cutover tail follows (#3011): `watchdog=` (off only for the literal
`SCHEDULER_WATCHDOG_ENABLED=false`; `on(invalid)` for any other set value), `maintenance=` (on only
for `MAINTENANCE_MODE_ENABLED=1`; `off(invalid)` for anything but `1` or `0`) and `db_backend=`
(always `mongo` until the flip wires `DB_BACKEND`; `mongo(invalid)` when it is set to anything
else). The freeze manifest's T-0 settings (`docs/migration/freeze-manifest.json`) turn every key
in its `boot_line_all_off` list off; the two referral money switches are left as they are. They
also set `SOLANA_WITHDRAW_ENABLED=false`, which stops the Solana rail status timer: it runs outside
the cron gate and writes halt causes, and its own `solana-withdraw rail=` boot line reports it.
The manifest's T-15 settings put `REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1` on `gogocash-api` only,
and that switch must be live by T-15, not set then. The variable change redeploys the service, and a permit
issued until the new deployment serves stays redeemable for its 15-minute TTL, past T-0. Apply it
early enough to cover the redeploy, and confirm it from the `rewarded-ads permit-issuance=paused`
boot line before T-15; the plan §9.4 runbook owns the exact time. From then on, new rewarded-ad
permits are refused with MAINTENANCE while issued ones still redeem, so none is left to redeem at
T-0. The T-0 settings add to the T-15 ones; they do not replace them.

Runtime liveness is continuous, not deploy-time-only: the cron owner writes a Mongo
heartbeat every 30s (`scheduler-heartbeat.writer.ts`), and a watchdog on every service
emails `OPS_ALERT_EMAIL` if it goes stale for 10 minutes (dead worker — money crons
silently stopped) or if two live owners are detected (`CRON_ENABLED` on twice). One
alert per UTC day per episode; dedup is the ops-alert delivery ledger. ONE case is
deliberately never alerted: an owner that has NEVER beaten (empty heartbeat
collection — indistinguishable from a pre-split environment), so the log-grep
verification above is mandatory at provisioning time, not optional, unless
`SCHEDULER_EXPECTED_OWNER_NAME` names the owner (see the off-Railway section
below), which turns that case into an alert. Kill switch:
`SCHEDULER_WATCHDOG_ENABLED=false` (literal string; per-service) silences the
watchdog during planned long worker downtime — see knowledge/delivery/kill-switches.md.

The same watchdog tick reads the Solana rail's per-loop records in
`scheduled_flow_health` (contract v0 §9.6) and emails `ops.solana.flow_stale` when a loop
has not succeeded within its limit (sender 60 s, reconciler 60 s, watcher 300 s), one
alert per loop per UTC day per episode. It reads nothing unless that service has
`SOLANA_WITHDRAW_ENABLED=true`, and only for loops that have shipped: each loop's PR
registers its key. A loop braked by a switch stops writing and reads as stale by design.
These limits are the contract's gate limits, much shorter than the 10-minute window above, so
a worker redeploy that leaves the sender or reconciler without a success for more than 60 s
can send one such email per redeploy once those loops ship.

### Off-Railway hosts: identity and cron ownership (migration P1, inert until set)

Every variable in this section is new with migration program P1 steps 2 to 4 and is unset
everywhere today. Unset, the API behaves exactly as before; the specs prove it. They exist so
that a host that is not Railway (Cloudflare Containers under amendment A1.20) can state what
Railway injects, and so that cron ownership is checked at boot instead of trusted. Set them
on Railway only when a step below says so.

**Deployment identity (`DEPLOY_ENV`, `DEPLOY_REVISION`).** Platform-neutral names for
`RAILWAY_ENVIRONMENT_NAME` and `RAILWAY_GIT_COMMIT_SHA`, resolved in one place
(`apps/api/src/common/platform-identity.ts`) and read exactly as the Railway names are by the
deployment proof, the preview isolation attestation, the QA guards (QA seed, quest-media QA,
policy failure injection, the missing-orders CLI and seed), RevenueCat's and the analytics
consent gate's production checks, and the Solana environment attestation. A host that is not
Railway sets both, for example `DEPLOY_ENV=preview` and `DEPLOY_REVISION=<40-character SHA>`.
Leave both unset on Railway: Railway's own values keep deciding. If a `DEPLOY_*` name and its
Railway name are both set and differ, every reader fails closed (no proof, production for the
billing and consent checks, no QA, Solana blocked). The mismatch itself never stops a process:
both entry points boot and log one `platform-identity conflict:` warning naming the variables,
so a stray `DEPLOY_*` name cannot take a Railway production service down. Off production, the
strict reading still applies where it already refuses: a `shadow` or `off` analytics consent
gate then refuses to boot, as it would in production. The boot line `platform-identity env_source=<deploy|railway|both|unset|conflict>
revision_source=<...>` appears only when a `DEPLOY_*` name is set. The admin BFF
(`apps/admin/src/lib/adminUpstreamSafety.ts`) treats `DEPLOY_ENV` as a deployed host
(`API_URL` required, no public fallback), and both build manifests (`env-manifest.json`, written by
`apps/app/scripts/webEnvManifest.mjs` for the web export and `apps/admin/scripts/envManifest.mjs`
for the admin build) record `DEPLOY_REVISION` as their commit (no commit when it disagrees with
`RAILWAY_GIT_COMMIT_SHA`). Metadata labels are the one exception to fail closed. Log, trace and
analytics-event labels read `deployEnvironmentLabel` and `deployRevisionLabel` from the same
module: the Railway name when set, else the `DEPLOY_*` name, else the raw Railway value. A
conflict keeps Railway's value, and a host that sets only the `DEPLOY_*` names is labelled from
them instead of falling back to `NODE_ENV` or the package version. The Mongo driver `appName`
still reads `RAILWAY_SERVICE_NAME`; `MONGO_APP_NAME` already overrides it.

**Heartbeat owner (`SCHEDULER_OWNER_NAME`, `SCHEDULER_EXPECTED_OWNER_NAME`).** The cron owner
beats under `SCHEDULER_OWNER_NAME`, else `RAILWAY_SERVICE_NAME` (read exactly as before). Off
Railway, without it, the owner runs the money crons and never beats, so the watchdog cannot see
it, including beside a second owner. Set a distinct 1-128 character `[A-Za-z0-9._-]` name per
cron-owner service; an invalid value stops the beat instead of falling back to the Railway
name. `SCHEDULER_EXPECTED_OWNER_NAME` goes on the services that watch (the API) and names the
one owner they expect. Unset, the watchdog and the healthy note behave as described above.
Set, an owner that never beat (the case above that is otherwise never alerted), or a single
live owner that is not the expected one, emails `ops.scheduler.heartbeat_owner_missing`
(super admins) once the expected owner has been missing for one 10-minute window, counted per
episode from the first watchdog check that found it missing; zero live owners and two or more
still send the stale and conflict alerts. The healthy note, and so the outside
`OPS_HEARTBEAT_PING_URL` ping that follows only a real note, is then withheld unless the
expected owner is the one live owner, so the outside monitor raises the alarm too.

**Per-job legacy crons (`LEGACY_CRON_DISABLED_JOBS`).** Comma-separated stable job ids that
stay off on this service while `CRON_ENABLED` keeps the other legacy jobs running, so jobs can
move to a new owner one at a time. There are 41 ids, one per legacy handler
(`LEGACY_CRON_JOB_IDS` in `apps/api/src/common/legacy-cron-gate.ts`; the sweep spec pins
which handler carries which id). Unset, every job follows `CRON_ENABLED` exactly as before. An
unknown id, or `scheduler_heartbeat`, makes both entry points refuse to start. The
`scheduler-ownership` boot line appends `legacy_cron_disabled=<sorted ids>` only while it is
set. See also `knowledge/delivery/kill-switches.md`.

**Process role and the cron-ownership boot check (`NEST_PROCESS_ROLE`).** Today the API and
the worker are the same image started two ways: `gogocash-api` and `gogocash-api-preview` run
`dist/main` (`apps/api/railway.json`, `railway.preview.json`, the Dockerfile `CMD`), and
`gogocash-worker` runs `dist/worker` (`apps/api/railway.worker.json`). Which of them owns the
legacy crons and the Telegram poller is decided only by `CRON_ENABLED` and
`TELEGRAM_POLLER_ENABLED`, and both run when unset. `NEST_PROCESS_ROLE` declares what a process
is, and the shared boot preflight (`apps/api/src/common/process-role.ts`) refuses to start one
whose settings contradict it:

- `api` (only on `dist/main`): `CRON_ENABLED` and `TELEGRAM_POLLER_ENABLED` must both be the
  literal `false`.
- `worker` (only on `dist/worker`): not held to that rule; while it owns the legacy crons it
  needs an owner name (`SCHEDULER_OWNER_NAME`, else `RAILWAY_SERVICE_NAME`) so it beats.
- Either role: a deployment environment (`DEPLOY_ENV`, else `RAILWAY_ENVIRONMENT_NAME`).

Any other value (`web`, `API`, a padded spelling) refuses to start; unset or blank checks
nothing, so every Railway service boots exactly as today. The `platform-identity` boot line
ends with `process_role=<api|worker|unset>`.

A host that is not Railway sets, for example (preview container Workers, A1.20):

```bash
# API container (dist/main)
NEST_PROCESS_ROLE=api
CRON_ENABLED=false
TELEGRAM_POLLER_ENABLED=false
DEPLOY_ENV=preview
DEPLOY_REVISION=<40-character SHA of the image's commit>
SCHEDULER_EXPECTED_OWNER_NAME=gogocash-nest-worker-preview

# Worker container (dist/worker)
NEST_PROCESS_ROLE=worker
CRON_ENABLED=true
TELEGRAM_POLLER_ENABLED=true
DEPLOY_ENV=preview
DEPLOY_REVISION=<the same SHA>
SCHEDULER_OWNER_NAME=gogocash-nest-worker-preview
```

**Driver write fence (`LEGACY_WRITE_FENCE` and `LEGACY_WRITE_FENCE_MODE`).** Built and off by
default. With both unset nothing changes: no driver method is wrapped, no line is logged, and the
W1 boot writers write as before. `LEGACY_WRITE_FENCE` lists the `app_config` collections to fence,
comma-separated, by exact name. Only the fifteen W1 collections in `FENCEABLE_COLLECTIONS`
(`apps/api/src/common/migration-write-fence.ts`) are accepted. `LEGACY_WRITE_FENCE_MODE` is the
literal `report` (log each write to a fenced collection and let it through), `enforce` (refuse it
before anything is sent, so the request answers 500), or `off` (install nothing; a listed boot
writer still tolerates a Mongo code 13 refusal on `admin_regions`). Each of these refuses to start:
a list without a mode, a mode without a list, any other spelling of the mode, and a collection
name outside the fifteen. The refusal echoes only collection-shaped names. Turning either variable
on is a founder decision (Gate 2). Set it on every service that runs the API or worker image,
because each process installs its own fence.

Two boot lines confirm it on each service. The preflight logs
`write-fence mode=<off|report|enforce> collections=<sorted list, or none>` whenever either variable
is set. The connection factory logs `write-fence installed mode=<report|enforce> collections=<list>`
when it puts the fence on the driver, and that line shows the fence is live. Under `enforce` the
four gated boot writers also log `write-fence boot-writer skipped`. A script that loads AppModule
and is started with an invalid value is different, because the preflight does not run there.
@nestjs/mongoose retries the connection about nine times over roughly 24 seconds, logging
`Unable to connect to the database.` each time, and a script that only sets `process.exitCode` can
stay running until it is stopped.

**Changing the mode after it is on.** Until the switch transaction commits, the abort state is `report` with the collection list kept. Unsetting both variables is not an abort while a G6 role fence still covers `admin_regions`: AdminScope then makes four attempts, each refused, and fails boot. After the switch commits, keep `enforce`: `report` or unset lets Nest write to the Mongo copy that the reverse mirror owns. The full abort steps are in the kill-switch register (`knowledge/delivery/kill-switches.md`).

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

- `REFERRAL_VIEW_TRACKING_ENABLED` — the landing beacon on `gogocash-api` writes the
  invite funnel only while this is on. The nightly referral reconcile runs on the cron
  owner and reads this flag from **that service's own env**
  (`user/referral-reconcile.service.ts`, via `isReferralViewTrackingEnabled()` in
  `user/referral-view-id.ts`): set it on `gogocash-worker` as well, or the job
  stays `off` while the api records visits.
- `REFERRAL_RECONCILE_APPLY` — worker. Off: the job reports what it would credit
  (`dry`). `true`: for each credited friend it writes `referred_by`, queues the
  inviter's join-points `quest_outbox` row, and records an audit claim.
- `REFERRAL_BONUS_ENABLED` — inviter cash payouts. Scheduled payouts run in the nightly
  pass on the cron owner; manual admin triggers on `gogocash-api` read the api's env. The
  first boot or nightly pass that sees it on draws the programme start line
  (`inviter_bonus_started_at`); once drawn it never moves, and purchases approved before
  it never pay. Switching it off (or the admin `referral_bonus_paused` brake) defers
  owed bonuses without spending a retry attempt; it does not forfeit them. Switching it
  back on pays the deferred backlog through the nightly sweep (at most 200 per pass).
  Both services also run the start-line check at boot, so keep the value identical on both.
- `REFERRAL_V2_ENABLED` — the referral quest-point rules approved on 2026-09-29 (#2586).
  Only the literal `true` enables them. The first boot or nightly pass that sees it on
  draws `referral_v2_started_at`; friends who joined before it stay on the old rules.
  Set it on `gogocash-api` and `gogocash-worker` together (the outbox consumer and the
  customer `GET /point/quest-progress` both read it). Off restores today's behaviour.

Verify with the boot line on each service: `referral_bonus=on|off`,
`referral_view_tracking=on|off`, `referral_reconcile=off|dry|apply` and
`purchase_payout_repair=off|dry|apply`, each resolved the way its runtime gate resolves
it. A value outside the documented spellings renders with `(invalid)`, e.g.
`REFERRAL_BONUS_ENABLED=1` shows `referral_bonus=off(invalid)`. For
`PURCHASE_PAYOUT_REPAIR` the gate treats any non-empty value other than `apply`
as report mode, but only `dry` and `report` render clean; `true` shows
`purchase_payout_repair=dry(invalid)`. `referral_reconcile` and
`purchase_payout_repair` read `off` on any service with `CRON_ENABLED=false`. The bonus
key shows the env switch only; the database brake can still stop payouts it reports as on.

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

### Solana payout rail on preview (devnet, contract v0 §7.10)

Every §7.10 name reaches `gogocash-api-preview` through `scripts/railway-apply-secrets.sh`
(`API_KEYS`; the two signing keys are `API_CRON_OWNER_KEYS`, preview only, because the preview
API is its own CRON owner). Nothing is typed by hand:

- the non-secret settings come from the committed `deployments/devnet.json` of
  `mygogocash/gogocash-public` through `scripts/solana-preview-env.mjs`, which writes every name
  the API reads, validated with the rules of `apps/api/src/withdraw/solana/solana-rail-config.ts`;
- the two keypairs come from `scripts/solana-keypair-to-env.mjs`;
- `SOLANA_RPC_URL` is a secret (a provider URL carries its key) and is set by stdin, never in a
  file, an argument or chat.

Before you start:

- The devnet deployment is recorded: gogocash-public `docs/RUNBOOK-DEVNET.md` steps 1 to 6, with
  `deployments/devnet.json` merged.
- The API build running on preview pins that program id for devnet (§7.7). Until the v0.1 pin
  ships, `apps/api/src/withdraw/solana/solana-cluster-pins.ts` still pins the v0 placeholder and
  the boot line reads `config=incomplete(1)` for `SOLANA_PROGRAM_ID`.
- Choose the four thresholds that have no default: `--fee-floor-minor` and `--ata-fee-minor`
  (THB satang: one receipt's rent plus fees, and one token account's rent, at the current SOL/THB,
  §6.5), `--vault-low-atomic` (USDC atomic units, §9.3) and `--fee-payer-min-lamports` (§9.1).
  The limits and FX names are written with the contract defaults unless you pass an override
  (`--max-payout-atomic`, `--fx-spread-bps`, ...; `--help` lists them).
- Blank lines in the values file are skipped, never cleared. If the service already has a
  Solana switch set, check it first; these values are not secret:
  `railway variable list --project 9b10473a-2831-4115-a69d-091e41f0511f --service gogocash-api-preview --environment preview --kv | grep '^SOLANA_WITHDRAW_[A-Z_]*ENABLED='`

From the monorepo root (`.env.railway.preview` is git-ignored by `.env.*`; every script writes
it at mode 0600 and prints names, public keys and the path only):

```sh
# 1. Keys: in gogocash-public, `npm run keygen` (RUNBOOK-DEVNET.md step 1) wrote
#    ~/.config/gogocash/devnet/api-claim-authority.json and api-fee-payer.json.
# 2. The two keypairs into a new values file with the preview lane marker.
node scripts/solana-keypair-to-env.mjs --name SOLANA_CLAIM_AUTHORITY_KEYPAIR \
  --in ~/.config/gogocash/devnet/api-claim-authority.json \
  --out .env.railway.preview --lane preview
node scripts/solana-keypair-to-env.mjs --name SOLANA_FEE_PAYER_KEYPAIR \
  --in ~/.config/gogocash/devnet/api-fee-payer.json \
  --out .env.railway.preview --append
# 3. The non-secret settings, appended. The pubkeys are the ones keygen printed; the claim
#    authority must be the usdc vault's in the record.
node scripts/solana-preview-env.mjs \
  --deployment ../gogocash-public/deployments/devnet.json \
  --claim-authority-pubkey <API_CLAIM_PUBKEY> --fee-payer-pubkey <API_FEE_PAYER_PUBKEY> \
  --fee-floor-minor <SATANG> --ata-fee-minor <SATANG> \
  --vault-low-atomic <ATOMIC> --fee-payer-min-lamports <LAMPORTS> \
  --out .env.railway.preview --append
# 4. Read the plan, then apply it (the apply redeploys the API service).
ENV_FILE=.env.railway.preview RAILWAY_ENVIRONMENT=preview ./scripts/railway-apply-secrets.sh --dry-run
ENV_FILE=.env.railway.preview RAILWAY_ENVIRONMENT=preview ./scripts/railway-apply-secrets.sh
# 5. SOLANA_RPC_URL from a hidden prompt, by stdin (redeploys the service).
read -rs SOLANA_RPC_URL_INPUT && printf '%s' "$SOLANA_RPC_URL_INPUT" \
  | railway variable set --project 9b10473a-2831-4115-a69d-091e41f0511f \
      --service gogocash-api-preview --environment preview --stdin SOLANA_RPC_URL
unset SOLANA_RPC_URL_INPUT
# 6. Delete the local copies (RUNBOOK-DEVNET.md step 8): Railway is now their only store.
rm .env.railway.preview
```

Check the boot line before going further:
`railway logs --project 9b10473a-2831-4115-a69d-091e41f0511f --service gogocash-api-preview --environment preview --lines 2000 | grep solana-withdraw`
must read
`rail=off cluster=devnet env_guard=ok config=complete signer=present sender=off`. With the rail off
nothing reads the chain, so `complete` covers the settings only; the RPC checks (genesis,
executable program, upgrade authority and deploy slot, one claim key per vault) run once it is on.

7. Last, and on purpose (the founder's call): turn the rail on. The vault must also be unpaused
   (RUNBOOK-DEVNET.md step 7).

   ```sh
   railway variable set --project 9b10473a-2831-4115-a69d-091e41f0511f \
     --service gogocash-api-preview --environment preview SOLANA_WITHDRAW_ENABLED=true
   ```

   The boot line then reads `rail=on` and `config=complete` once the RPC checks pass. Rollback:
   `SOLANA_WITHDRAW_ENABLED=false` stops challenges, submits and the sender while the reconciler
   and watcher keep observing; `SOLANA_WITHDRAW_REQUESTS_ENABLED=false` stops intake only (§7.5).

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
railway variables --set 'NEXT_PUBLIC_ENABLE_GOGOPASS=0' --service gogocash-admin
# Quest editor layout kill switch — three-step editor (General → Rewards → Tasks).
# Default ON. NOTE the contract differs from the two flags above: it is disabled by
# the literal string "false", NOT "0". Setting "false" restores the old single-page
# quest editor. See apps/admin/src/components/quest/questStepperFlag.ts.
# Requires the matching `ARG`/`ENV` pair in apps/admin/Dockerfile (present since
# the flag shipped) — Next inlines NEXT_PUBLIC_* at build time, so without it the
# Railway variable is accepted and silently dropped.
# railway variables --set 'NEXT_PUBLIC_QUEST_STEPPER_ENABLED=false' --service gogocash-admin
# RUNTIME BFF upstream (server-only). Prefer the private Railway service hostname so
# /api/backend/* does not hairpin through the public edge (Cloudflare header spoof /
# wrong host). Same value on staging and production:
railway variables --set 'API_URL=http://gogocash-api.railway.internal:8080' --service gogocash-admin
# AUTH-CRITICAL (boots without them but every route redirects to /signin)
railway variables --set 'NEXTAUTH_SECRET=<SET_ME: openssl rand -base64 32>' --service gogocash-admin
railway variables --set 'NEXTAUTH_URL=https://admin-staging.gogocash.co' --service gogocash-admin   # exact public HTTPS, no trailing slash
```

| Variable              | Staging                                     | Production                                  | Notes                                        |
| --------------------- | ------------------------------------------- | ------------------------------------------- | -------------------------------------------- |
| `NEXT_PUBLIC_API_URL` | `https://api-staging.gogocash.co`           | `https://api.gogocash.co`                   | Build-time — browser/BFF mode signal         |
| `NEXT_PUBLIC_APP_URL` | `https://app-staging.gogocash.co`           | `https://app.gogocash.co`                   | Build-time — customer deep-link origin       |
| `API_URL`             | `http://gogocash-api.railway.internal:8080` | `http://gogocash-api.railway.internal:8080` | Runtime — Nest upstream for `/api/backend/*` |
| `NEXTAUTH_URL`        | `https://admin-staging.gogocash.co`         | `https://admin.gogocash.co`                 | Exact public HTTPS, no trailing slash        |

**Do not** point `API_URL` at `https://gogocash-api-*.up.railway.app` or the public custom domain.
That path was the residual #407 admin-beta failure mode after Atlas integrity was
ready: the BFF must use the private service DNS. On Railway the admin BFF
**requires** `API_URL` and rejects public-edge values at runtime
(`ADMIN_UPSTREAM_MISSING` / `ADMIN_UPSTREAM_UNSAFE_PUBLIC` → 503).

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
railway variables --set 'EXPO_PUBLIC_FIREBASE_API_KEY=<SET_ME: public web key>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=<SET_ME>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_PROJECT_ID=<SET_ME>' --service app-web
railway variables --set 'EXPO_PUBLIC_FIREBASE_APP_ID=<SET_ME>' --service app-web
# optional: EXPO_PUBLIC_POSTHOG_KEY/HOST, EXPO_PUBLIC_EAS_PROJECT_ID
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
# GoGoLink server resolver (#2587 slice 1, build-time, fail-closed: only "1").
# Unset/0 keeps the client resolver; on, a server error still falls back to it.
# railway variables --set 'EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER=0' --service app-web

# GoGoPass customer visibility (BUILD-TIME). Pin 0 until gogopass-launch §6 sign-off.
# Fail-closed since the subscribe launch: ONLY the literal "1" reveals the
# membership UI; unset and every other value hide it. Still set it explicitly.
railway variables --set 'EXPO_PUBLIC_ENABLE_GOGOPASS=0' --service app-web
# GoGoPass upsell moments (BUILD-TIME, fail-closed): the withdraw-fee row, the
# Quest-award row and the member waiver/bonus lines. ONLY literal "1" enables
# them, and only with EXPO_PUBLIC_ENABLE_GOGOPASS on, app-chrome
# feature.gogopass=live and a server-admitted audience. Dockerfile ARG and every
# eas.json base profile pin 0.
# railway variables --set 'EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL=0' --service app-web
# GoGoPass in-app plan change (BUILD-TIME, fail-closed): monthly <-> yearly in
# the store that sold the subscription. ONLY literal "1" enables it; web has no
# in-app switch (Web Billing members use the RevenueCat page), so app-web keeps
# 0. Dockerfile ARG and every eas.json base profile pin 0.
# railway variables --set 'EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE=0' --service app-web
# Solana USDC wallet (BUILD-TIME, fail-closed, #2995): ONLY literal "1" with
# cluster devnet on the dappstore-devnet channel or __DEV__; web is always
# hidden by platform. Dockerfile ARG pins 0.
# railway variables --set 'EXPO_PUBLIC_ENABLE_SOLANA_WALLET=0' --service app-web
# Design mix (BUILD-TIME, fail-closed, #3409): "all" or a comma list of style-guide
# pieces; unset or empty keeps main's design. Dockerfile ARG and docker-bake.hcl
# pin it empty. Turning a lane on is an owner decision and needs a rebuild (and,
# on preview, a Depot rebuild plus digest repin).
# railway variables --set 'EXPO_PUBLIC_DESIGN_MIX=' --service app-web
# Rewarded video ads (BUILD-TIME, #2311). Fail-open: unset ≠ "0" reveals the
# JS surface. AdMob has no web SDK — pin 0 on app-web until a dogfood profile.
railway variables --set 'EXPO_PUBLIC_ENABLE_REWARDED_ADS=0' --service app-web
# In-app chat (BUILD-TIME, fail-closed): the Activity tab Messages segment and
# the support thread. ONLY the literal "1" shows them; pin 0 until a market is
# ready (plan docs/superpowers/plans/2026-09-27-in-app-support-chat.md §12).
railway variables --set 'EXPO_PUBLIC_ENABLE_CHAT_HUB=0' --service app-web
railway variables --set 'EXPO_PUBLIC_ENABLE_SUPPORT_CHAT=0' --service app-web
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
# Launch V2 overlay (BUILD-TIME, fail-closed). ONLY literal "1" mounts the
# first-run intro / member launch overlay. Off on web in v1 regardless, so leave
# it unset on app-web (Dockerfile ARG defaults 0). eas.json: "1" on development
# and preview, "0" on closedtest/beta/production. Runtime kill switch for
# returning users: PostHog UI flag `launch-v2` (off/minimal/on).
# railway variables --set 'EXPO_PUBLIC_ENABLE_LAUNCH_V2=0' --service app-web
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

### Launch V2 on the staging OTA channel (mobile EAS, not Railway)

`EXPO_PUBLIC_ENABLE_LAUNCH_V2` is opt-in: only the literal `"1"` turns it on, and the value is inlined when the bundle is built. The `eas.json` values above apply to **native builds only**. `eas update` never reads a build profile's `env`.

- **What an OTA bakes.** `scripts/ota-update-staging.sh` runs `eas update --channel staging --environment preview`. eas-cli builds the bundle with the shell environment, then lays the EAS `preview` environment over it (`{...process.env, ...easEnv}`, with `EXPO_NO_DOTENV=1`; checked in eas-cli 21.2.0 and 24.7.0). A value set in the EAS environment beats the shell. The shell value only counts when EAS does not define the variable.
- **One channel, two values.** Channel `staging` serves the `preview` profile (`"1"`), `closedtest` (`"0"`) and `staging-gogopass` (extends `closedtest`, `"0"`). One update carries one value to all of them, so a staging OTA ends up either turning Launch V2 on for closedtest binaries or off for preview binaries.
- **Fail-closed guard.** The script refuses to publish unless `EXPO_PUBLIC_ENABLE_LAUNCH_V2` is set in the shell to exactly `0` or `1`. It reads the effective value with `eas env:exec preview` (read-only, same merge as `eas update`) and refuses if the EAS environment would bake a different value. When the check passes, it prints the value that will ship. It never changes an EAS environment. Usage: `EXPO_PUBLIC_ENABLE_LAUNCH_V2=0 scripts/ota-update-staging.sh "<message>"`. Covered by `node --test scripts/ota-update-staging.test.mjs`.
- **Owner decision (open).** Should closedtest testers get the same Launch V2 behaviour as preview? Two options:
  - **(A) Share it.** Accept one value per staging OTA and choose it on each publish.
  - **(B) Keep it separate.** Move `closedtest`/`staging-gogopass` to their own channel. That needs a native rebuild, because the channel is baked into the binary.

  Until the owner picks one, publish with `0` unless preview testers need the intro. Do not add `EXPO_PUBLIC_ENABLE_LAUNCH_V2` to the EAS `preview` environment without this decision: it would silently override every future publisher's choice.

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

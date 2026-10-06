# Google Play launch runbook — co.gogocash.app

Re-audited 2026-07-29 (4-dimension readiness audit: build config, Play policy
compliance, production infra, store assets). This file is the single list of
what remains, who owns it, and in what order. Update it as items close.

## Status at a glance

| #   | Item                                                        | Owner                                                 | Severity                    | Status                          |
| --- | ----------------------------------------------------------- | ----------------------------------------------------- | --------------------------- | ------------------------------- |
| 1   | Production Firebase project + google-services secret        | Founder (console)                                     | **Blocker**                 | ☐                               |
| 2   | Account deletion — real backend flow + web URL              | Repo                                                  | **Blocker**                 | ✅ (30-day soft delete)         |
| 3   | GoGoTrack `PACKAGE_USAGE_STATS` gated out of store builds   | Repo                                                  | **Blocker**                 | ✅ this PR                      |
| 4   | Android App Links (intentFilters + assetlinks.json)         | Repo                                                  | Required                    | ✅ Play App Signing SHA (#1966) |
| 5   | Production profile: backend data + no-Sentry policy         | Repo                                                  | Required                    | ✅ guarded                      |
| 6   | Depot CI + local store configuration contracts              | Repo                                                  | Required                    | ✅ gates / ◐ internal artifact / ☐ isolated AAB |
| 7   | Play app, submit service account, first AAB + test tracks    | Founder + Repo                                        | Required                    | ✅ app/creds/internal/Alpha / ✅ production listing live |
| 8   | Store listing: copy, screenshots, feature graphic, icon     | ✅ drafted in `apps/app/store/play/` — founder review | Required                    | ✅ dimensions / ✅ founder paste 2026-08-29 |
| 9   | Data safety form + Financial features declaration           | Founder — paste kit in `store/play/`                  | Required                    | ✅ kit / ☐ console submit       |
| 10  | Reviewer login credentials (App access)                     | Founder — steps in `DECLARATIONS.md`                  | Required                    | ✅ kit / ☐ credentials          |
| 11  | Legal URLs live check (privacy/terms)                       | Repo                                                  | Required                    | ✅ 2026-07-29 probe             |
| 12  | Production Railway services healthy at candidate SHA        | Repo + Founder                                        | Required for launch traffic | ✅ `/health` / ☐ exact SHA      |
| 13  | PostHog production key + consent/device verification        | Founder (EAS secrets)                                 | Required                    | ◐ key / ☐ device evidence       |

## 1. Production Firebase (blocker)

The repo's committed `apps/app/google-services.json` is the **gogocash-staging**
project. Production config now refuses that fallback and the build preflight
stops until the approved production file is present. Do once:

1. Firebase console → open production project `gogocash-7518f` → add Android app
   `co.gogocash.app` (and iOS) → download `google-services.json` (+
   `GoogleService-Info.plist`).
2. Enable the same auth providers as staging (Phone, Email/Password, Google).
3. Local validator (fingerprints + `eas env:create` commands; never prints keys;
   rejects committed staging files):

```bash
npm run store-release:l0-01-firebase-files -- \
  --android ./google-services.prod.json \
  --ios ./GoogleService-Info.prod.plist
```

4. Run the printed `eas env:create` commands on EAS environment `production`
   (file secrets + `ANDROID_FIREBASE_API_FINGERPRINT_SHA256` /
   `IOS_FIREBASE_API_FINGERPRINT_SHA256`). Production never falls back to the
   committed staging file.
5. Add the production SHA-256 (from Play App Signing, see §4) to the Firebase
   Android app so phone OTP's SafetyNet/Play Integrity works.

## 2. Account deletion (blocker — Play policy)

Google Play requires apps with account creation to offer **in-app deletion**
and a **public web deletion URL**. Both are now implemented.

**Implemented 2026-07-11** (founder chose the 30-day soft delete):

- `apps/api`: `POST /user/account-deletion` schedules an anonymizing purge 30
  days out (idempotent — repeat requests keep the original clock);
  `POST /user/account-deletion/cancel` clears it inside the grace window; a
  daily 03:00 cron deletes the Firebase credential then blanks all PII fields
  (financial records keyed on `_id` survive — PDPA/financial retention).
  Firebase-delete failures skip the user and retry the next run so a live
  credential is never orphaned against an anonymized record.
- `apps/app`: the Account Setting deletion button is real — two-tap confirm →
  POST → toast → sign-out. Localized (en+th).
- **Data safety form deletion URL: `https://app.gogocash.co/account-deletion`**
  (public route, no sign-in required; live probe 200 on 2026-07-29).

Follow-ups (not blockers): Account Settings **Request data export** already
posts session-bound `POST /pdpa/data-export` (see
[data-rights](../knowledge/compliance/data-rights.md)); consider surfacing a
"deletion pending — cancel?" banner for users who sign back in mid-window.

## 3. GoGoTrack usage-access (blocker — handled)

`PACKAGE_USAGE_STATS` is a restricted permission: Play demands a declaration
form with core-functionality justification and rejects most apps that carry it.
Store builds (`production` / `closedtest` / `beta`) pin
`EXPO_PUBLIC_ENABLE_GOTOTRACK=0` so the config plugin strips Usage Access + FGS
via `tools:node="remove"`. Dev / the Route C `gototrack` EAS profile keep the
native surface.

The production Android catalog is a separate store-safe capability. Production
profiles and the remote EAS `production` environment pin
`EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG=1`, which exposes enabled provider-backed
merchants and routes manual starts through GoGoLink without restoring Usage
Access or the foreground service.

The `FOREGROUND_SERVICE` / `specialUse` service is **already declared** in the
native module library manifest
(`apps/app/modules/gototrack-detector/android/src/main/AndroidManifest.xml`) as
`co.gogocash.gototrack.GototrackMonitorService` with
`PROPERTY_SPECIAL_USE_FGS_SUBTYPE` matching
`docs/gototrack-play-internal-checklist.md`. It merges at Gradle time — do not
re-add it in the config plugin (store-privacy tests forbid a raw `<service>`
string there). To ship automatic GoGoTrack detection in a store build later:
use a dedicated track, set `EXPO_PUBLIC_ENABLE_GOTOTRACK=1` only on that profile,
and complete Play's restricted-permission + Data safety paperwork (prominent
disclosure + demo video). **Never** arm the detector flag on profiles that
submit to `GoGoCash Alpha`.

## 4. Android App Links

The app has `autoVerify` intent filters for `app.gogocash.co`,
`app-staging.gogocash.co`, and `gogocash.co`. `/.well-known/assetlinks.json`
is chosen per environment at build time (#2994):
`scripts/finalize-web-routes.mjs` copies one of two committed files from
`apps/app/well-known/`, and fails the export unless `EXPO_PUBLIC_APP_ENV` and
the `EXPO_PUBLIC_FRONTEND_URL` host name the same environment.

- `assetlinks.production.json` (gogocash.co, www, app.gogocash.co) publishes
  only the production Play App Signing SHA-256 for `co.gogocash.app` (#1966).
  That digest is the single SHA-256 registered on Firebase project
  `gogocash-7518f` for the production Android app — the same certificate
  Google Sign-In already requires. Do **not** add the upload-key fingerprint
  here; Play re-signs store APKs, and the upload key can sign from CI.
- `assetlinks.staging.json` (preview.gogocash.co, app-staging.gogocash.co)
  publishes the Play App Signing SHA-256 plus the Play upload key SHA-256, so
  upload-signed internal APKs (dappstore-devnet) verify app-staging.

After changing the file:

1. Redeploy both web artifacts: production (`gogocash.co`, `app.gogocash.co`)
   and preview (`preview.gogocash.co`, `app-staging.gogocash.co`). Curl each
   host and check it serves its own file.
2. Verify with
   `https://developers.google.com/digital-asset-links/tools/generator`.
3. Confirm on a Play-installed build that a `gogocash.co` link opens the app.
4. Add a second statement (own package + own SHA-256) only if staging Play
   builds of `co.gogocash.app.staging` should also verify. The upload-key SHA
   lives in `assetlinks.staging.json` only, never the production file.

## 5–6. Build & CI contract (handled in this PR)

- `eas.json` production: `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend`. The app
  ships no Sentry SDK.
- Target API pinned to 36 via expo-build-properties (Play requires 35+).
- Depot CI runs repository gates. Native builds and submissions are explicit
  EAS operator actions, recorded by exact source SHA and build ID in
  `docs/store-release-checklist.md`.
- `store-launch-config-contract.test.ts` rejects shaped placeholders, malformed
  fingerprints, nonnumeric ASC IDs, and staging-channel production routing.

## 7. Play Console mechanics

The production app exists as **GoGoCash** (`co.gogocash.app`, Play app ID
4972038426485039964) under personal developer account 7809578781158392361.
**Production listing is public** (verified 2026-08-29):
https://play.google.com/store/apps/details?id=co.gogocash.app
(Updated Aug 22, 2026). `PLAY_PRODUCTION_ACCESS` is `granted`
(`grantedOn: 2026-08-22`).

### Historical provider readback for issue #1793 (2026-08-14)

- Google requires a closed test with at least 12 testers continuously opted in
  for 14 days before the production-access application is enabled.
- All 12 required testers are opted in. The dated readback and the derived
  remaining-day count live in `scripts/check-play-production-access.mjs`; run
  `npm run store-release:play-production-gate -- --profile production` rather
  than trusting a countdown transcribed into prose, which goes stale overnight.
- Production is inactive and **Apply for production** is disabled.
- Internal testing is active on 0.7.0 (version code 72). This artifact uses
  the normal `production` OTA channel and remains internal-only.
- The existing closed Alpha track remains active on 0.5.1 (version code 70).
- The attempted 0.7.0/version code 72 Alpha promotion was removed from Google
  review and its draft was discarded on 2026-08-14. Publishing overview has no
  pending changes.
- No replacement `production-closed` AAB has been started. Build and submit a
  fresh isolated artifact before the next Alpha promotion.
- Managed publishing is off.

The submit identity is the production SA
`eas-play-submit@gogocash-7518f.iam.gserviceaccount.com` (GGC-255, 2026-08-18);
that answers the staging-named-account question from #1793 / #1857. Binding
the SA did **not** open the production track at the time — the public listing
did, later.

`npm run store-release:play-production-gate -- --profile production` enforces
the grant in code. It still fails closed without a dated `grantedOn` — never
on the tester clock alone.

Next production AAB: explicit EAS build ID, never `--latest`. Public rollout
of a *new* version remains a separate operator action.

See
[`knowledge/delivery/play-production-access.md`](../knowledge/delivery/play-production-access.md)
for the provider receipt, command gate, and recovery sequence.

## 8. Store listing

**Console-ready assets now live in `apps/app/store/play/`** (2026-07-11):
512×512 icon, 1024×500 feature graphic, five 1080×1920 screenshots captured
from the device, and `LISTING.md` with en-US + th-TH copy ready to paste.
Review/replace with designed versions any time — specs are already correct.
Splash remains 240×240 — consider a ≥1024px source asset eventually.

Copy drafts (edit freely):

- **Short (≤30 chars)** en: `Cashback on every purchase` · th: `เงินคืนทุกการช้อป`
- **Full description** skeleton: what GoGoCash is (cashback on Shopee/Lazada/
  Traveloka + 100s of brands), how it works (copy link → paste → shop & earn),
  GoGoLink, withdraw to PromptPay/bank, referral rewards. Localize to th-TH
  (catalog strings in `src/messages/th.json` are a good source).

## 9. Data safety + declarations

**Paste-ready kit (repo):**
[`apps/app/store/play/DATA_SAFETY.md`](../apps/app/store/play/DATA_SAFETY.md)
and
[`apps/app/store/play/DECLARATIONS.md`](../apps/app/store/play/DECLARATIONS.md).
Pinned by `apps/app/src/__tests__/play-data-safety-declarations.test.ts` to
`eas.json` store flags (GoGoTrack/GoGoPass off); the app ships no Sentry SDK.

Summary (re-derive from the exact AAB before submit):

- Personal info: phone number (OTP auth), email (email/password auth), name,
  and optional profile address and date of birth.
- Financial info: payout details (PromptPay ID / bank account) for withdrawals;
  optional purchase history (missing-order claims, GoGoSpend transactions).
- Photos and files: GoGoSpend slip camera, photo picker and statement import
  ship in the store binary.
- App activity / Usage Access: only if GoGoTrack ships (it does NOT in this
  first build — `PACKAGE_USAGE_STATS` absent).
- Analytics: PostHog is configured for production and remains consent-gated.
- Crash data: the app ships no Sentry SDK, but EAS Observe collects
  crash, diagnostic and performance data, so those rows are **Yes**.
- Device or other IDs: includes the advertising ID, **shared with Google**
  (AdMob), and Play Integrity device attestation from `1.0.10`
  ([PLAY_INTEGRITY_PLAN.md](PLAY_INTEGRITY_PLAN.md)).
- Rows marked **DECISION PENDING** in the kit wait on a founder call; paste
  what the kit says the binary does today.
- Data deletion: `https://app.gogocash.co/account-deletion`.
- **Financial features**, **IARC**, **ads (Contains ads: Yes)** and the
  **Advertising ID** declaration — see `DECLARATIONS.md`. The AdMob SDK and the
  `AD_ID` permission are in the Android binary even while the rewarded-ads flag
  is off, so never answer "no ads".
  GoGoPass is gated off the Android store binary, so do not answer Play Billing
  as if GoGoPass ships in this AAB.

## 10. Reviewer access

The app requires login. Create a dedicated review account — full steps in
`DECLARATIONS.md`:

- Easiest: email/password account (flow shipped in #194) — enter the
  credentials in Play Console → App access with step-by-step login notes.
- If phone OTP must be reviewable: add a Firebase **test phone number** with a
  fixed OTP in the production Firebase project.

## 11. Legal URLs (verify they resolve)

Hardcoded in the app: `gogocash.co/privacy-policy`, `gogocash.co/term-of-use`
(singular!), `gogocash.co/terms-of-service`. **All three are served by this
repo**, not a separate marketing site: the routes are `apps/app/app/
privacy-policy.tsx`, `term-of-use.tsx` and `terms-of-service.tsx`, plus the
server-side redirect in `apps/app/nginx.conf.template`. So a 404 here means the
app-web deploy is stale or a route regressed — fix it in this repo, do not go
looking for another one. Click all three before submitting; a 404 in front of a
reviewer is an instant rejection. The privacy policy URL also goes in the store
listing.

**Agent receipt (2026-07-29):** `npm run store-release:agent-preflight:live`
confirmed marketing + app-web legal routes and
`https://app.gogocash.co/account-deletion` return 200 (`privacy-policy`
redirects to `privacy-notice`). Evidence:
`evidence/store-release/issue-1124-agent-preflight-20260729T120356Z.md`.

## 12. Production runtime traffic

Production runs on Railway. Before inviting a store cohort, align the reviewed
source SHA across `main`, `preview`, and `production`, then prove API/app/admin
health at that exact release. The mobile production build points at
`api.gogocash.co`; smoke-test auth, offers, consent, and withdrawal containment
from the installed artifact.

## 13. Observability

The production EAS environment must provide `EXPO_PUBLIC_POSTHOG_KEY` and
`EXPO_PUBLIC_POSTHOG_HOST`. The app ships no Sentry SDK. Before inviting the cohort,
prove on an installed artifact that consent granted produces events in the
production PostHog project, consent denied produces none, and Firebase phone
OTP reaches `gogocash-7518f`.

For production-backed closed testing, the API must also start with
`PRODUCTION_CLOSED_TEST_MODE=true`, requests explicitly enabled, and settlement
explicitly disabled. The startup invariant and required evidence are defined in
[production-closed-android-rollout.md](production-closed-android-rollout.md).

## Post-launch roadmap

- **Play Integrity API** (withdraw fraud protection): implemented, default
  off. Waiting on founder Phase 0 (service account and Console responses; the
  Cloud project link is done), app `1.0.10` on the production track, then a
  shadow rollout. Runbook in [PLAY_INTEGRITY_PLAN.md](PLAY_INTEGRITY_PLAN.md).

## Suggested order

1. §1 Firebase native files and §7 Play/Apple console setup.
2. Build the exact `production-closed` candidate and inspect its merged
   manifest before upload.
3. Start the ≥12 tester clock and add the real signing SHA to §4.
4. Complete §8–§11 forms and reviewer access during the clock.
5. Complete §13 device evidence, then submit the reviewed final production
   artifact.

# Play Console — Data safety answers (paste-ready)

Pinned to store-distributed EAS profiles `production` and `production-closed`
(closed test / alpha). Both pin `EXPO_PUBLIC_ENABLE_GOTOTRACK=0`,
`EXPO_PUBLIC_ENABLE_GOGOPASS=0`, and `SENTRY_DISABLE_AUTO_UPLOAD=true`.
GoGoSpend is **on** in both (no `EXPO_PUBLIC_ENABLE_SPEND` pin; unset means
on), so the slip camera, photo picker and file import are in the binary even
though server access is granted per member. Re-derive from the **exact
candidate AAB** before submit if flags change.

Last re-derived from source on 2026-09-26 (app `1.0.10`). If the Console form
was pasted from an earlier version of this kit, resubmit it and keep a
readback receipt: earlier versions answered No for photos, files, purchase
history, address, date of birth, location, search, crash logs and
diagnostics.

The rows for Google's Mobile Ads SDK (Approximate location, App interactions,
Diagnostics, Device or other IDs, and Data sharing) were re-derived on
2026-11-06 from Google's Play disclosure for the SDK (#4009). Compared with
the Console answers saved on 24 Oct 2026, they add **Fraud prevention,
security, and compliance** to those three types, and **Analytics** and
**Fraud prevention** to the share with Google: re-save the form from them.
The Device or other IDs purposes are unchanged; they now use the Console's
own labels, so each one can be ticked as written.

Rows marked **DECISION PENDING** depend on an open founder decision (listed at
the end). Paste the answer shown; it describes what the binary does today.

Package: `co.gogocash.app` · Privacy policy: `https://gogocash.co/privacy-notice`
(listing may still show `/privacy-policy`, which redirects).

Account deletion URL (Data safety form):
**https://app.gogocash.co/account-deletion**

---

## Overview questions

| Console question | Answer for this build |
| --- | --- |
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** (TLS) |
| Do you provide a way for users to request that their data is deleted? | **Yes** — in-app Account Settings deletion + web URL above (30-day soft delete) |

---

## Data types collected (account-bound; encrypted in transit)

Mark **Collected = Yes**, **Shared = No** (not sold; not transferred to data
brokers) unless the sharing section says otherwise. Service providers that
process data for us (Expo, PostHog, Google/Firebase, the API host) are not
"sharing" in the Play sense. Purpose notes below match shipped behavior.

### Personal info

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Name | Yes | Account management | Profile display name when provided, or from Facebook sign-in (1.0.12+) |
| Email address | Yes | Account management | Email/password, Google sign-in and Facebook sign-in (1.0.12+) |
| User IDs | Yes | Account management, Analytics | Internal account id / auth uid (a Facebook sign-in links its Firebase uid, 1.0.12+) |
| Address | Yes | Account management | **Optional.** Profile legal address, province, city and postcode fields |
| Phone number | Yes | Account management, App functionality | Firebase Phone OTP auth |
| Other info | Yes | App functionality, Account management | **Optional.** Date of birth, entered on the profile or age-verification page |

### Financial info

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Purchase history | Yes | App functionality | **Optional.** Missing-order claims (order ID, amount, purchase date, shop) and GoGoSpend transactions read from a slip or imported from a file. No Play Billing purchases in this build |
| Credit score | No | — | My Rating Score surface is not credit; gated separately |
| User payment info | Yes | App functionality | **Optional** until withdraw setup. Withdrawal payout methods: bank account number + bank metadata, or a PromptPay ID (which can be a national ID number). No card numbers |
| Other financial info | Yes | App functionality | **Optional.** GoGoSpend imports of bank or expense-app statements |

### Location

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Approximate location | Yes | Analytics, Advertising or marketing, Fraud prevention, security, and compliance | **Optional** (after analytics consent, or once the member watches a rewarded ad). No location permission is requested. Product analytics derives a coarse location from the IP address, and the Google Mobile Ads SDK sends the device's IP address, which Google may use to estimate a general location: **shared with Google** (AdMob). Stays Yes while the ad SDK ships, even if PostHog's IP location is turned off |
| Precise location | No | — | No location permission |

### Photos and videos

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Photos | Yes | App functionality | **Optional.** GoGoSpend payment slips from the camera or photo library. Ephemeral: **No** — a slip read is processed in memory and not stored, but an image sent through file import is held until the import is parsed, then deleted |
| Videos | No | — | |

### Files and docs

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Files and docs | Yes | App functionality | **Optional.** GoGoSpend CSV / Excel / image import. The file is deleted once the import is parsed; the parsed transactions stay with the account |

### Contacts / calendar

| Type | Collected |
| --- | --- |
| Contacts | No |
| Calendar | No |

### App activity

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| App interactions | Yes | Analytics, App functionality, Advertising or marketing, Fraud prevention, security, and compliance | Product events via **PostHog** only after PDPA analytics consent. Screen-load timing per route via EAS Observe runs without that consent. When a rewarded ad plays, the Google Mobile Ads SDK records app launches, taps and video views: **shared with Google** (AdMob). **DECISION PENDING:** optional if Observe is gated on consent, otherwise required |
| In-app search history | Yes | App functionality | Ephemeral: **Yes**. Search terms are sent to fetch results and are not stored server-side; recent searches stay on the device |
| Installed apps | **No** | — | **GoGoTrack is off / disabled** on `production` and `production-closed`. `PACKAGE_USAGE_STATS` is **not** present in the store binary (config plugin strips Usage Access + FGS). Do **not** declare installed-apps / Usage Access for this AAB. |
| Other user-generated content | Yes | App functionality | **Optional.** The note on a missing-order claim, and answers to in-app surveys (after analytics consent) |
| Other actions | No | — | |

### Web browsing / messages / audio

| Type | Collected |
| --- | --- |
| Web browsing history | No (the in-app Learn Center viewer shows our guide pages; browsing is not recorded) |
| Emails / SMS / other messages | No (OTP is Firebase Auth, not stored as message content in-app) |
| Voice / sound recordings | No |

### Device or other IDs

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Device or other IDs | Yes | App functionality, Analytics, Advertising or marketing, Fraud prevention, security, and compliance | Over-the-air update client ID (Expo); analytics installation IDs (PostHog under consent, EAS Observe sampling); Firebase auth device checks; Play Integrity device attestation (see below); Android advertising ID and app set ID, read by the Google Mobile Ads SDK for non-personalised rewarded ads and **shared with Google** (AdMob) |

### App info and performance

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Crash logs | Yes | App functionality, Analytics | Collected by service providers: EAS Observe (Expo) crash and exit reports, and PostHog error tracking after analytics consent. **Sentry is not used** — founder policy; `EXPO_PUBLIC_SENTRY_DSN` must stay unset. **DECISION PENDING:** optional if Observe is gated on consent, otherwise required |
| Diagnostics | Yes | App functionality, Analytics, Advertising or marketing, Fraud prevention, security, and compliance | Same providers. Stack traces, request failure codes and latency bands. The Google Mobile Ads SDK also sends app and SDK performance, such as launch time, hang rate and energy usage: **shared with Google** (AdMob). **DECISION PENDING:** as Crash logs |
| Other app performance data | Yes | App functionality, Analytics | EAS Observe startup and screen-load timing. **DECISION PENDING:** as Crash logs |

---

## Play Integrity (withdraw fraud prevention)

The Android app includes the Google Play Integrity library. When the server
turns the check on, the app asks Google Play for an integrity token before a
money action (bank withdrawal, adding or editing a payout method, correcting
payout details) and the API has Google decode it.

| Console item | Answer |
| --- | --- |
| Data types | **Device or other IDs** (Google Play's device attestation), counted in that row above. Google also receives the request nonce, app metadata (package, version, signing certificate) and the Play licence status of the install; the API keeps only pass/fail labels derived from them |
| Purpose | **Fraud prevention, security, and compliance** |
| Collected | Yes — processed by Google Play as a service provider. Google's own disclosure: encrypted, not transferred to third parties, deleted after a fixed retention period |
| Shared | No — not shared with third parties, never sold, not used for advertising |
| Retention | The API keeps a verdict summary (pass/fail, reasons, device and app integrity labels) for **90 days**, then deletes it automatically; it is also erased with the account and included in the PDPA data export |
| Not stored | The token, the nonce, certificate digests and any device identifier. Google's Play Integrity terms forbid using it to fingerprint or track users or devices |

The library ships in every build from `1.0.10`, including while the server
keeps the check off, so declare it for any AAB that contains it.

**App access risk and Play Protect (on in Play Console since 2026-10-20):**
Google Play also checks for running apps that can capture the screen, draw
overlays or control the device, and reports Play Protect status, which is
device information. The app never learns which apps are installed: Google
returns only category labels (for example `KNOWN_CAPTURING`), not linked to
user or device identifiers, and the API stores only those labels. The store
binary has no `QUERY_ALL_PACKAGES` and never lists installed apps. Answer
**Installed apps: No** and **Other actions: No**. If a reviewer reads the
verdict as installed-app collection, the fallback is Installed apps: Yes,
Fraud prevention, not shared.

Rollout and operations: [docs/PLAY_INTEGRITY_PLAN.md](../../../../docs/PLAY_INTEGRITY_PLAN.md).

---

## Facebook Login (1.0.12+) — DRAFT, owner review before submitting

Production builds from 1.0.12 offer native Facebook sign-in (Meta's Facebook
SDK; Limited Login on iOS). What GoGoCash's build does, verifiable in code:

- Automatic app events are **off** and advertiser-ID collection is **off**
  (`autoLogAppEventsEnabled: false`, `advertiserIDCollectionEnabled: false` in
  `app.config.js`); Meta's process-start initializer is removed and the SDK is
  initialised only after both legal-consent boxes (`knowledge/identity/auth-providers.md`).
- The SDK's token goes to Firebase Auth and our API, which stores the linked
  Firebase uid (`id_facebook`). Name and email come from the member's Facebook
  profile under the default `public_profile` / `email` permissions.

**Open before submit:** confirm against Meta's own Play Data safety guidance for
the Facebook SDK whether its login traffic must be declared as data **shared
with Meta** (device or other IDs, app info). Do not mark it "No" from this draft
alone.

## Data sharing

The Google Mobile Ads SDK (AdMob) ships in the binary and serves the rewarded
ads. Google's Play disclosure for it lists four data types that it collects
and shares, all encrypted in transit. For each of them, mark **Shared = Yes**,
recipient **Google** (AdMob), purposes **Advertising or marketing**,
**Analytics** and **Fraud prevention, security, and compliance**.
Non-personalised rewarded ads still send all four.

| Shared type | What the ad SDK sends |
| --- | --- |
| Device or other IDs | The Android advertising ID and app set ID |
| Approximate location | The device's IP address, which Google may use to estimate a general location |
| App interactions | App launches, taps and video views |
| Diagnostics | App and SDK performance, such as launch time, hang rate and energy usage |

Every other type marked Collected is **not shared** with third parties in the
Play sense of “sold / transferred for advertising / data brokerage.”

Operational processors (Firebase Auth, Railway API host, PostHog under consent,
Expo for over-the-air updates and EAS Observe, Google Play Integrity,
payment/payout rails) stay service providers under our privacy notice.

Rewarded ads were switched on on 24 Oct 2026 (`EXPO_PUBLIC_ENABLE_REWARDED_ADS`
is `"1"` on the store profiles), and the same day the Console marked
approximate location, app interactions and diagnostics shared for advertising.
This section now carries the full answer from Google's disclosure (#4009).
Keep the four shared answers while the ad SDK is in the binary, whatever the
flag says.

**DECISION PENDING:** shop links carry the member's account ID to affiliate
networks for cashback attribution. Confirm whether that is a User IDs share
before resubmitting.

---

## Ephemeral / required / optional

- Phone / email: **required** for account creation paths that use them.
- Address, date of birth, purchase history, photos, files, user-generated
  content: **optional** — collected only when the member uses that feature.
- Payout PromptPay / bank: **optional** until the user initiates withdraw setup.
- In-app search history: **ephemeral**.
- Analytics (PostHog): **optional** — consent-gated; deny ⇒ no product analytics.
- EAS Observe (crash logs, diagnostics, performance, screen-load timing):
  **required** today. **DECISION PENDING** (see below).

---

## Evidence — where each answer comes from

L4-01 AC1 (#1124) requires every answer to be traceable to a named file, not a
recollection. Kept as a separate table on purpose: the answer rows above are
**paste-ready** for the Play Console, and repo paths must not be pasted into it.

Re-verify this table against the exact candidate AAB before submit — a flag flip
changes the answers, not just the evidence. `apps/app/src/__tests__/data-safety-kit-drift.test.ts`
fails when a collecting dependency (image picker, document picker, EAS
Observe, Google Mobile Ads, the Play Integrity module) is present while its
row says No.

| Answer above | Source of truth | What it establishes |
| --- | --- | --- |
| Financial info collected, but **no exact amounts** reach analytics | `packages/analytics-schema/src/bands.ts` | `amountBand()` / `pointsBand()` bucket money and point totals into coarse ranges; non-finite or negative inputs collapse to `unknown` so a raw value cannot leak through an unexpected path |
| Device or other IDs — **no raw resource ids** in analytics | `apps/app/src/analytics/endpointGroup.ts` | Path segments matching UUID / Mongo ObjectId / numeric / long-hex are replaced before an event is sent, and query strings are stripped |
| Address / Other info (date of birth) **Yes** | `apps/app/src/components/ProfileInfoPanel.tsx` (legal address, `BirthDateField`) · `apps/app/src/account/ageVerificationResource.ts` · `apps/api/src/user/schemas/user.schema.ts` | Profile form fields persisted through `PUT /user/profile` |
| Purchase history **Yes** | `apps/app/src/account/missingOrderResource.ts` · `apps/api/src/spend/spend-import.service.ts` · `apps/api/src/spend/spend.controller.ts` (`slips/read`) | Claims send order ID, amount and date; GoGoSpend stores parsed transactions |
| Photos / Files and docs **Yes**, not ephemeral | `apps/app/src/spend/pickSpendImportFile.ts` · `apps/app/src/spend/spendResource.ts` · `apps/api/src/spend/spend-import.service.ts` (`$unset: { payload: 1 }`) | Camera, library and document picker feed `/spend/slips/read` (read, not saved) and `/spend/imports` (held until parsed, then removed) |
| Approximate location **Yes** | `apps/app/src/analytics/createPostHogClient.native.ts` | The client is built without `disableGeoip`, so PostHog adds IP-derived location |
| Approximate location, App interactions, Diagnostics and Device or other IDs **shared with Google** for advertising, analytics and fraud prevention | `apps/app/package.json` (`react-native-google-mobile-ads`) · `apps/app/eas.json` (`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the store profiles) · `apps/app/src/ads/rewardedAdGoogleAdapter.ts` · Google's Play disclosure for the SDK: https://developers.google.com/admob/android/privacy/play-data-disclosure | The ad SDK is in every store AAB whatever the flag says, and starts on the first Watch tap. Google's disclosure lists the IP address (general location), product interactions (app launch, taps, video views), app and SDK diagnostics, and device identifiers (advertising ID, app set ID), collected and shared for advertising, analytics and fraud prevention, encrypted in transit. The page covers only the latest SDK: read for 25.5.0 on 2026-11-06, while the AAB ships 25.0.0 (`react-native-google-mobile-ads` 16.3.4, `sdkVersions.android.googleMobileAds`). Re-read the page when the SDK is bumped (`data-safety-kit-drift.test.ts` fails until this row names the new version) |
| In-app search history **Yes**, ephemeral | `apps/app/src/account/searchResource.ts` · `apps/app/src/search/searchHistory.ts` | The query goes to the offer search endpoint; history is kept in on-device storage |
| Crash logs / Diagnostics / performance **Yes** | `apps/app/app/_layout.tsx` (`Observe.configure`, `ObserveRoot.wrap`) · `apps/app/src/observability/client.ts` · `apps/app/eas.json` (`SENTRY_DISABLE_AUTO_UPLOAD=true`) · `apps/app/src/__tests__/store-launch-config-contract.test.ts` | EAS Observe runs in every release build; PostHog exceptions follow consent; the Sentry DSN is absent and its reappearance fails the suite |
| App interactions **after consent** (PostHog) | `apps/app/src/analytics/createPostHogClient.native.ts` | The client is not constructed unless `analyticsConsentGranted === true`; denial yields the no-op client |
| Installed apps **No** / `PACKAGE_USAGE_STATS` absent | `apps/app/plugins/withGototrackUsageAccess.js` · `apps/app/eas.json` (`EXPO_PUBLIC_ENABLE_GOTOTRACK=0`) | The config plugin force-removes the Usage Access permission and the special-use foreground service from the merged manifest |
| No session recording on native | `apps/app/src/analytics/SessionReplayGate.native.tsx` | Native gate renders `null`; the RN SDK is constructed without any replay flag |
| Play Integrity: fraud prevention, 90-day retention, nothing identifying stored | `apps/app/modules/play-integrity/` · `apps/api/src/play-integrity/schemas/play-integrity-verdict.schema.ts` | Verdict summaries only, TTL 90 days; erased with the account and exported on request |

⚠️ The installed-apps row is the one claim **no source file can fully close**:
the strip happens at Gradle merge time, so the receipt is the merged
`AndroidManifest.xml` extracted from the candidate AAB, not a passing test. See
#1292 item 7.

---

## Open founder decisions behind DECISION PENDING rows

| Decision | Rows it changes |
| --- | --- |
| Gate EAS Observe on analytics consent, or keep it always on and name Expo in the privacy notice | Crash logs, Diagnostics, Other app performance data, App interactions: optional vs required |
| Turn off IP-derived location in PostHog (client option plus project IP discard) | None while the Google Mobile Ads SDK ships: it sends the IP address, so Approximate location stays Yes (#4009) |
| Whether account IDs passed to affiliate networks count as sharing | User IDs: Shared |

---

## GoGoTrack / closed-test reminder

- First store binary and **alpha closed testing** (`production-closed` extends
  `production`): GoGoTrack **disabled**, `PACKAGE_USAGE_STATS` **absent**.
- If a future track ships GoGoTrack, rewrite this form, add restricted-permission
  declarations, prominent disclosure, and demo video — never paste these answers
  for that AAB.

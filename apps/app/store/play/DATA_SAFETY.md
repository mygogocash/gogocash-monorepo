# Play Console — Data safety answers (paste-ready)

Pinned to store-distributed EAS profiles `production` and `production-closed`
(closed test / alpha). Both pin `EXPO_PUBLIC_ENABLE_GOTOTRACK=0`,
`EXPO_PUBLIC_ENABLE_GOGOPASS=0`, and `SENTRY_DISABLE_AUTO_UPLOAD=true`.
Re-derive from the **exact candidate AAB** before submit if flags change.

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
brokers). Purpose notes below match shipped behavior.

### Personal info

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Phone number | Yes | Account management, App functionality | Firebase Phone OTP auth |
| Email address | Yes | Account management | Email/password + Google sign-in |
| Name | Yes | Account management | Profile display name when provided |
| User IDs | Yes | Account management, Analytics | Internal account id / auth uid |
| Address | No | — | |
| Other info | No | — | |

### Financial info

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Purchase history | No* | — | *Affiliate cashback conversions are merchant-side; we store wallet ledger for the user, not Play Billing SKUs in this build |
| Credit score | No | — | My Rating Score surface is not credit; gated separately |
| Other financial info | Yes | App functionality | Withdrawal payout methods: PromptPay ID / bank account number + bank metadata for payouts |

### Photos and videos / files / contacts / calendar / location

| Type | Collected |
| --- | --- |
| Photos / videos | No (no camera/gallery collection in store v1) |
| Files / docs | No |
| Contacts | No |
| Calendar | No |
| Approximate / precise location | No |

### App activity

| Type | Collected | Notes |
| --- | --- | --- |
| App interactions | Yes (limited) | In-app navigation / product events via **PostHog** only after PDPA/cookie consent |
| In-app search history | No | |
| Installed apps | **No** | **GoGoTrack is off / disabled** on `production` and `production-closed`. `PACKAGE_USAGE_STATS` is **not** present in the store binary (config plugin strips Usage Access + FGS). Do **not** declare installed-apps / Usage Access for this AAB. |
| Other user-generated content | No | No UGC feed |
| Other actions | No | |

### Web browsing / messages / audio

| Type | Collected |
| --- | --- |
| Web browsing history | No |
| Emails / SMS / other messages | No (OTP is Firebase Auth, not stored as message content in-app) |
| Voice / sound recordings | No |

### Device or other IDs

| Type | Collected | Purpose | Notes |
| --- | --- | --- | --- |
| Device or other IDs | Yes | Analytics, Fraud prevention / security, Advertising | PostHog distinct id / device identifiers under consent; Firebase auth device checks; Android advertising ID used by AdMob for non-personalised rewarded ads and **shared with Google** for ad serving |

### Crash / diagnostics

| Type | Collected | Notes |
| --- | --- | --- |
| Crash logs | **No** | **Sentry is not used** — founder policy; `EXPO_PUBLIC_SENTRY_DSN` must stay unset. Do not declare crash SDK collection. |
| Diagnostics | No | Beyond PostHog product analytics under consent |
| Other performance data | No | |

---

## Data sharing

For every type marked Collected except **Device or other IDs**: **Data is not
shared with third parties** in the Play sense of “sold / transferred for
advertising / data brokerage.”

**Device or other IDs (Android advertising ID):** mark **Shared = Yes**,
recipient **Google** (AdMob), purpose **Advertising**. Non-personalised
rewarded ads still transmit the advertising ID to Google.

Operational processors (Firebase Auth, Railway API host, PostHog under consent,
payment/payout rails) stay service providers under our privacy notice.

---

## Ephemeral / required / optional

- Phone / email: **required** for account creation paths that use them.
- Payout PromptPay / bank: **optional** until the user initiates withdraw setup.
- Analytics (PostHog): **optional** — consent-gated; deny ⇒ no product analytics.

---

## Evidence — where each answer comes from

L4-01 AC1 (#1124) requires every answer to be traceable to a named file, not a
recollection. Kept as a separate table on purpose: the answer rows above are
**paste-ready** for the Play Console, and repo paths must not be pasted into it.

Re-verify this table against the exact candidate AAB before submit — a flag flip
changes the answers, not just the evidence.

| Answer above | Source of truth | What it establishes |
| --- | --- | --- |
| Financial info collected, but **no exact amounts** reach analytics | `packages/analytics-schema/src/bands.ts` | `amountBand()` / `pointsBand()` bucket money and point totals into coarse ranges; non-finite or negative inputs collapse to `unknown` so a raw value cannot leak through an unexpected path |
| Device or other IDs — **no raw resource ids** in analytics | `apps/app/src/analytics/endpointGroup.ts` | Path segments matching UUID / Mongo ObjectId / numeric / long-hex are replaced before an event is sent, and query strings are stripped |
| Crash logs **No** | `apps/app/eas.json` (`SENTRY_DISABLE_AUTO_UPLOAD=true`, no `EXPO_PUBLIC_SENTRY_DSN` on any profile) · `apps/app/src/__tests__/store-launch-config-contract.test.ts` | The DSN is absent and its reappearance fails the suite, so no crash SDK transmits |
| App interactions **only after consent** | `apps/app/src/analytics/createPostHogClient.native.ts` | The client is not constructed unless `analyticsConsentGranted === true`; denial yields the no-op client |
| Installed apps **No** / `PACKAGE_USAGE_STATS` absent | `apps/app/plugins/withGototrackUsageAccess.js` · `apps/app/eas.json` (`EXPO_PUBLIC_ENABLE_GOTOTRACK=0`) | The config plugin force-removes the Usage Access permission and the special-use foreground service from the merged manifest |
| No session recording on native | `apps/app/src/analytics/SessionReplayGate.native.tsx` | Native gate renders `null`; the RN SDK is constructed without any replay flag |

⚠️ The installed-apps row is the one claim **no source file can fully close**:
the strip happens at Gradle merge time, so the receipt is the merged
`AndroidManifest.xml` extracted from the candidate AAB, not a passing test. See
#1292 item 7.

---

## GoGoTrack / closed-test reminder

- First store binary and **alpha closed testing** (`production-closed` extends
  `production`): GoGoTrack **disabled**, `PACKAGE_USAGE_STATS` **absent**.
- If a future track ships GoGoTrack, rewrite this form, add restricted-permission
  declarations, prominent disclosure, and demo video — never paste these answers
  for that AAB.

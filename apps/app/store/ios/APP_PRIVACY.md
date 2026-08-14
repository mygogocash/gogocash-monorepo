# App Store Connect — App Privacy (paste-ready)

Pinned to EAS `production` / `production-closed` store flags:
`EXPO_PUBLIC_ENABLE_GOTOTRACK=0`, `EXPO_PUBLIC_ENABLE_GOGOPASS=0`,
`SENTRY_DISABLE_AUTO_UPLOAD=true`. Re-derive from the exact IPA before submit.

Bundle ID: `co.gogocash.app`  
Privacy policy URL: `https://gogocash.co/privacy-notice`  
Account deletion: in-app + `https://app.gogocash.co/account-deletion`

---

## Privacy nutrition labels

Answer **Yes, we collect data from this app** → then declare:

### Contact Info

| Data type | Linked to user | Used for tracking | Purpose |
| --- | --- | --- | --- |
| Phone Number | Yes | No | App Functionality, Account Management |
| Email Address | Yes | No | App Functionality, Account Management |
| Name | Yes | No | App Functionality |

### Identifiers

| Data type | Linked to user | Used for tracking | Purpose |
| --- | --- | --- | --- |
| User ID | Yes | No | App Functionality, Analytics |
| Device ID | Yes | No | Analytics (PostHog, **only after consent**) |

### Financial Info

| Data type | Linked to user | Used for tracking | Purpose |
| --- | --- | --- | --- |
| Other Financial Info | Yes | No | App Functionality — PromptPay / bank payout methods for withdrawals |

### Product Interaction / Usage Data

| Data type | Linked to user | Used for tracking | Purpose |
| --- | --- | --- | --- |
| Product Interaction | Yes | No | Analytics — PostHog consent-gated product events |

### Diagnostics / Crash Data

| Data type | Collected |
| --- | --- |
| Crash Data | **No** — Sentry is not used / disabled by founder policy |
| Performance Data | No |

### Not collected in this store binary

- Precise / Coarse Location
- Contacts, Photos, Camera, Microphone
- Browsing History
- Purchases (no App Store IAP / GoGoPass is **off**)
- Other Usage Data from installed apps — **GoGoTrack is off**; no Usage Access on iOS store path

---

## Tracking

- **Do you or your third-party partners use data for tracking?** → **No** for this
  build (PostHog is analytics under PDPA/cookie consent, not cross-app advertising
  tracking). Reconfirm if ATT / advertising SDKs are ever added.

### 2026-08-13 — Guideline 5.1.2(i) rejection, and why this answer did not change

App Review rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` because the
native consent prompt carried the website's cookie wording ("We use cookies in the
delivery of our services" / "Accept all cookies"), and read as a tracking consent
without App Tracking Transparency.

Resolved with Apple's **first** stated remediation — "if you do not collect cookies
for tracking purposes on Apple devices, remove the cookie prompts or revise them to
clarify you do not track users" — because the iOS binary genuinely does not track:
no IDFA access, no `ATTrackingManager`, no advertising or attribution SDK (the Meta
SDK is excluded from iOS autolinking), no data-broker sharing, and GA4/gtag cannot
load without a DOM. The prompt now says the app does not track across other
companies' apps or websites; the Privacy Center rows that mentioned advertising
cookies are hidden on native.

**This "No" therefore stays "No", and ATT stays out of the binary.** Both halves are
CI-enforced: `src/__tests__/ios-app-privacy-declarations.test.ts` fails if
`expo-tracking-transparency`, `NSUserTrackingUsageDescription`, `NSPrivacyTrackingDomains`,
or `SKAdNetworkItems` ever appear, and `src/__tests__/consent-banner-copy.test.ts`
fails if any native consent string says "cookie" again. Revisit this answer before
adding any advertising or attribution SDK — not after.

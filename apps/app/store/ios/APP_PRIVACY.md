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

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
| Device ID | Yes | **Yes** (IDFA via ATT, only if the member allows tracking) | Analytics (PostHog, **only after consent**); Third-Party Advertising (Google AdMob rewarded video) |

### Advertising Data

| Data type | Linked to user | Used for tracking | Purpose |
| --- | --- | --- | --- |
| Advertising Data | Yes | **Yes** | Third-Party Advertising — Google AdMob rewarded video (impressions / attribution) |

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

- **Do you or your third-party partners use data for tracking?** → **Yes**
  (Google AdMob rewarded video + SKAdNetwork. PostHog remains analytics under
  PDPA consent, not cross-app advertising tracking).

### ATT / AdMob (1.0.8)

The IPA includes `react-native-google-mobile-ads` and `expo-tracking-transparency`.
`NSUserTrackingUsageDescription` and `SKAdNetworkItems` are in Info.plist.
ATT is requested when the member taps Watch on Daily Bonus, not on first launch.
Denied ATT still loads non-personalised ads. Rewarded ads were turned on on
24 Oct 2026: the JS flag `EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the
store profiles (closed test, beta, production and the profiles extending
them) and `"0"` on internal ones. The native SDK is in the binary either way,
so the tracking answer above does not change with the flag.

The PDPA consent sheet must not say "cookie" (Guideline 5.1.2(i), 2026-08-13)
and must not claim the iOS app does not track. iOS copy names AdMob; Android
copy is unchanged.

### 2026-08-13 — Guideline 5.1.2(i) rejection (historical)

App Review rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` because the
native consent prompt carried the website's cookie wording ("We use cookies in the
delivery of our services" / "Accept all cookies"), and read as a tracking consent
without App Tracking Transparency. Cookie language stays banned on native.
Tracking is now disclosed via ATT + this nutrition label, not via a cookie prompt.

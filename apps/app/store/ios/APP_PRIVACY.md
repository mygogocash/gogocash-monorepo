# App Store Connect — App Privacy (paste-ready)

Pinned to EAS `production` / `production-closed` store flags:
`EXPO_PUBLIC_ENABLE_GOTOTRACK=0`, `EXPO_PUBLIC_ENABLE_GOGOPASS=0`,
`SENTRY_DISABLE_AUTO_UPLOAD=true`, and from 1.0.12
`EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS=line,facebook`. Re-derive from the exact IPA before submit.

Bundle ID: `co.gogocash.app`  
Privacy policy URL: `https://gogocash.co/privacy-notice`  
Account deletion: in-app + `https://app.gogocash.co/account-deletion`

---

## Privacy nutrition labels

Answer **Yes, we collect data from this app** → then declare the rows below.
These rows are the label published in App Store Connect on 1 Nov 2026.

| Data type | Purposes | Linked | Tracking |
| --- | --- | --- | --- |
| Name, Email Address, Phone Number, Other Financial Info | App Functionality | Yes | No |
| User ID | App Functionality, Analytics | Yes | No |
| Device ID | Analytics, Third-Party Advertising | Yes | Yes |
| Product Interaction | Analytics, Third-Party Advertising | Yes | Yes |
| Advertising Data | Third-Party Advertising, Analytics | Yes | Yes |
| Coarse Location | Third-Party Advertising, Analytics | Yes | No |
| Crash Data, Other Diagnostic Data | Analytics, App Functionality | Yes | No |
| Performance Data | Analytics, App Functionality | No | No |

- Other Financial Info is the PromptPay or bank payout method for withdrawals.
- Device ID: IDFA is read only if the member allows tracking under ATT.
- Diagnostic data sources: EAS Observe, Google Mobile Ads, Facebook and
  Firebase. Crash Data and Other Diagnostic Data are linked because handled
  errors also go to PostHog Error Tracking, which identifies the member once
  they allow analytics. Performance Data is not linked.
- Sentry is not named as a source above. `SENTRY_DISABLE_AUTO_UPLOAD=true` turns
  off source-map auto-upload on the store profiles.

### Not collected in this store binary

- Precise Location
- Contacts, Photos, Camera, Microphone
- Browsing History
- Purchases (no App Store IAP / GoGoPass is **off**)
- Other Usage Data from installed apps — **GoGoTrack is off**; no Usage Access on iOS store path

Coarse Location is not listed here because it is now declared above: Google
Mobile Ads' own privacy manifest declares it.

---

## Facebook Login (1.0.12+) — DRAFT, owner review before submitting

Native Facebook sign-in uses Meta's SDK with **Limited Login** on iOS: no
tracking permission is requested and no Graph access token is used (the OIDC
authentication token goes to Firebase Auth). Automatic app events, advertiser-ID
collection and SDK auto-init are off; the SDK starts only after consent.

- Email Address, Name and User ID above also cover Facebook sign-in; purposes
  as in the table above, **not used for tracking**.
- User ID stays **not used for tracking** although Facebook's login kit manifest
  declares it, because the app uses Limited Login with auto events off.
- **Open before submit:** check the Facebook SDK's own privacy manifest
  (`PrivacyInfo.xcprivacy` in the shipped FBSDK pods) for any data type it
  declares that this table does not, and add it. Do not submit from this draft alone.

---

## Tracking

- **Do you or your third-party partners use data for tracking?** → **Yes**
  (Google AdMob rewarded video + SKAdNetwork. PostHog remains analytics under
  PDPA consent, not cross-app advertising tracking).

### ATT / AdMob (1.0.8)

The IPA includes `react-native-google-mobile-ads` and `expo-tracking-transparency`.
`NSUserTrackingUsageDescription` and `SKAdNetworkItems` are in Info.plist.
From 1.0.12 (50), ATT is requested once on first launch, after the first
screen is up (founder's call after the 1 Nov 2026 rejection, #5116). If it is
still undetermined when a member taps Watch, it is asked again then, before
the ads SDK starts.
Denied ATT still loads non-personalised ads. Rewarded ads were turned on on
24 Oct 2026: the JS flag `EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the
store profiles (closed test, beta, production and the profiles extending
them) and `"0"` on internal ones. The native SDK is in the binary either way,
so the tracking answer above does not change with the flag.

The PDPA consent sheet must not say "cookie" (Guideline 5.1.2(i), 2026-08-13)
and must not claim the iOS app does not track. iOS copy names neither AdMob nor
ATT; Android copy is unchanged.

### 2026-08-13 — Guideline 5.1.2(i) rejection (historical)

App Review rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` because the
native consent prompt carried the website's cookie wording ("We use cookies in the
delivery of our services" / "Accept all cookies"), and read as a tracking consent
without App Tracking Transparency. Cookie language stays banned on native.
Tracking is now disclosed via ATT + this nutrition label, not via a cookie prompt.

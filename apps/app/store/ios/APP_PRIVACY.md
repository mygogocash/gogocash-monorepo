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
| Physical Address | App Functionality | Yes | No |
| User ID | App Functionality, Analytics | Yes | No |
| Coarse Location | App Functionality, Third-Party Advertising, Analytics | Yes | No |
| Device ID | Analytics, Third-Party Advertising, App Functionality | Yes | Yes |
| Product Interaction | Analytics, Third-Party Advertising, App Functionality | Yes | Yes |
| Advertising Data | Third-Party Advertising, Analytics | Yes | Yes |
| Other Usage Data | Analytics | Yes | No |
| Purchase History | App Functionality | Yes | No |
| Other User Content | App Functionality | Yes | No |
| Other Data | Analytics, App Functionality | Yes | No |
| Crash Data | Analytics, App Functionality | Yes | No |
| Performance Data, Other Diagnostic Data | Third-Party Advertising, Analytics, App Functionality | Yes | No |

- Other Financial Info is the PromptPay or bank payout method for withdrawals.
- Physical Address is the legal address in Profile, Personal Information
  (street, city, state, zip and country, kept for verification), saved with
  `PUT /user/profile`. Birthdate from the same form is covered by Other
  Data; gender is shown there but never saved.
- Device ID: IDFA is read only if the member allows tracking under ATT.
- Diagnostic and identifier sources: EAS Observe, Google Mobile Ads,
  reCAPTCHA Enterprise (phone sign-in), Google Sign-In, the LINE SDK (User
  ID), Facebook, Firebase, and PostHog (handled errors and API latency, under
  the identified member, after the member allows analytics).
- Other Usage Data and Other Data are declared because Google Sign-In's
  privacy manifest declares them (linked); it also uses Coarse Location for
  App Functionality.
- Purchase History is the missing-order claim: the shop, order ID, purchase
  date and amount go to `/offer/saveMissingOrder`, and the claim is kept and
  shown back to the member. Other User Content is the claim's free-text note.
- Google Mobile Ads also declares Third-Party Advertising on Performance Data
  and Other Diagnostic Data, so those rows carry it.
- Google Mobile Ads evidence: Google's iOS disclosure for the SDK,
  https://developers.google.com/admob/ios/privacy/data-disclosure, lists crash
  logs, performance data, the device ID, advertising data, coarse location and
  other product interactions such as taps and video views. The page covers
  only the latest SDK: read for 13.12.0 on 2026-11-06, while the IPA ships
  13.1.0 (`react-native-google-mobile-ads` 16.3.4,
  `sdkVersions.ios.googleMobileAds`). Re-read the page, and the SDK's privacy
  manifest in the IPA, when the SDK is bumped
  (`ios-app-privacy-declarations.test.ts` fails until this line names the new
  version).
- Not declared, on purpose (founder's call, 1 Nov 2026, #5116):
  - **Developer's Advertising or Marketing**, which Google Mobile Ads declares
    on six types: GoGoCash runs no house or cross-promotion ads through AdMob,
    only third-party rewarded video.
  - **Product Personalization**, which Facebook's login kit declares on Product
    Interaction and User ID: Limited Login personalises nothing.
- Crash Data, Performance Data and Other Diagnostic Data are all linked,
  because reCAPTCHA Enterprise and PostHog link them to the member.
- Sentry is inert because the production EAS environment sets no DSN. It starts
  only when a DSN is set. `SENTRY_DISABLE_AUTO_UPLOAD=true` turns off source-map
  auto-upload on the store profiles.

### Not collected in this store binary

- Precise Location
- Contacts, Photos, Camera, Microphone
- Browsing History
- GoGoSpend's spending data: GoGoSpend ships in the binary, but production
  product access is Allowlist with no grants (1 Nov 2026). Before anyone is
  granted it, check that Purchase History, Other Financial Info (income rows)
  and Photos or Videos (uploaded slips held until they are parsed) cover it.
- Usage of other installed apps: **GoGoTrack is off**, and there is no Usage
  Access on the iOS store path. Other Usage Data above covers Google Sign-In
  only.

Coarse Location is not listed here because it is now declared above: Google
Mobile Ads' own privacy manifest declares it.

---

## Facebook Login (1.0.12+)

Native Facebook sign-in uses Meta's SDK with **Limited Login** on iOS: no
tracking permission is requested and no Graph access token is used (the OIDC
authentication token goes to Firebase Auth). Automatic app events, advertiser-ID
collection and SDK auto-init are off; the SDK starts only after consent.

- Email Address, Name and User ID above also cover Facebook sign-in; purposes
  as in the table above, **not used for tracking**.
- User ID stays **not used for tracking** although Facebook's login kit manifest
  declares it, because the app uses Limited Login with auto events off.
- The declarations above are published in App Store Connect (1 Nov 2026).
- The Facebook SDK privacy manifests also list **Other Data Types** (not linked,
  Analytics). Other Data is declared above anyway, linked, because Google
  Sign-In declares it.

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
From 1.0.13, the first Watch tap in each app session also records the answer
(#4009): one `rewarded_ad_tracking_answer` product event with the status before
and after that ask (equal when the member had already answered), under
analytics consent like other product events. It is sent at most once per app
session, even when the ads SDK fails to start and a later tap retries it. It
measures the opt-in rate among members with analytics consent only, and changes
no label above. 1.0.12 and older binaries never send it: `runtimeVersion`
follows `appVersion`, and the event's code is in runtime 1.0.13 (#5161) and
later only, so no OTA brings it to them.
Denied ATT still loads non-personalised ads. Rewarded ads were turned on on
24 Oct 2026: the JS flag `EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the
store profiles (closed test, beta, production and the profiles extending
them) and `"0"` on internal ones. The native SDK is in the binary either way,
so the tracking answer above does not change with the flag.

The PDPA consent prompt (the in-app notice, or the system alert in builds that
include #5954) must not say "cookie" (Guideline 5.1.2(i), 2026-08-13) and must
not claim the iOS app does not track. iOS copy names neither AdMob nor ATT;
Android copy is unchanged.

### 2026-08-13 — Guideline 5.1.2(i) rejection (historical)

App Review rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` because the
native consent prompt carried the website's cookie wording ("We use cookies in the
delivery of our services" / "Accept all cookies"), and read as a tracking consent
without App Tracking Transparency. Cookie language stays banned on native.
Tracking is now disclosed via ATT + this nutrition label, not via a cookie prompt.

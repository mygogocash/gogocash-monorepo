# App Store launch runbook — `co.gogocash.app`

This runbook prepares iOS releases. **iOS 1.0 is already public** on the App
Store (App Store Connect: **Ready for Distribution**, founder receipt
2026-08-24). Use [knowledge/delivery/app-store-review.md](../knowledge/delivery/app-store-review.md)
for live status. Further IPAs that restore Apple/Google stay blocked until GOGO
HOLDING org enrollment (`4J79CNBTJZ`) finishes, Identifiers load, and Sign in
with Apple is enabled on the App ID. Live check 2026-08-26/27: team still
**(Pending)** and membership migration disables Identifiers. **Option B**
store updates (entitlement off, phone + email only) can ship meanwhile. GitHub
#2027 / Linear GGC-277.

## Source contract

- Bundle identifier: `co.gogocash.app`
- EAS build/submit profile: `production`
- EAS environment: `production`
- Runtime: production API and web hosts
- Export compliance: `ITSAppUsesNonExemptEncryption=false`
- Sign-in on iOS: **Sign in with Apple first, then Google**, plus phone OTP and
  email/password. Google account-linking in Profile is available again. App Review
  rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` on 2026-08-13 under
  Guideline 4.8: offering a third-party login service obliges an equivalent
  option, and Google alone still tripped it. Apple is that option, and the two are
  **coupled** — if the Apple availability probe fails on a device, Google is
  withdrawn with it rather than left standing alone, because Google alone is the
  violation. Apple is never offered on Android (no implementation exists).
  Facebook is an explicit native rollout gate; LINE/Telegram are web-only.
  Browser-to-native auth handoff is disabled. `ios.usesAppleSignIn` must be
  matched by the capability enabled on `co.gogocash.app` in Apple Developer or the
  build fails to **sign**; console prerequisites are in
  `knowledge/identity/auth-providers.md`.
- Consent prompt on iOS: says nothing about cookies. Same rejection, Guideline
  5.1.2(i) — the website's cookie wording was reaching the native binary, which
  has no WebView and sets no cookies, so Apple read it as a tracking consent.
  Resolved with Apple's first remediation option (revise the prompt), **not** by
  adding App Tracking Transparency; the ASC privacy answer stays "tracking → No".
  Copy is resolved per platform in `apps/app/src/pdpa/consentBannerCopy.ts` and
  pinned by `src/__tests__/consent-banner-copy.test.ts`.
- Sentry: not included; the app ships no Sentry SDK
- GoGoTrack and GoGoPass: disabled

## Human prerequisites

1. Purchase and activate Apple Developer Program membership.
2. Run `eas credentials -p ios` interactively for the GoGoCash organization.
3. Create the App Store Connect app for `co.gogocash.app`.
4. Upload production `GoogleService-Info.plist` to EAS as the
   `GOOGLE_SERVICE_INFO_PLIST` file secret.
5. Set `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` in the EAS production environment.
6. Complete App Privacy, export compliance, reviewer sign-in, screenshots,
   support URL, privacy URL, age rating, and financial-feature disclosures —
   paste kits live in
   [`apps/app/store/ios/`](../apps/app/store/ios/APP_PRIVACY.md)
   (`APP_PRIVACY.md`, `DECLARATIONS.md`, `LISTING.md`), pinned by
   `ios-app-privacy-declarations` tests.

Never paste Apple credentials or two-factor codes into issues, chat, shell
history, source files, or EAS JSON.

Universal Links: committed
`public/.well-known/apple-app-site-association` is fail-closed (`details: []`)
until a real Apple Team ID exists. nginx serves it as `application/json`
(see `nginx.conf.template`). Do not invent a Team ID.

## Fail-closed build gate

For `EAS_BUILD_PLATFORM=ios`, the production pre-install check requires the
plist, `IOS_FIREBASE_API_FINGERPRINT_SHA256`, and iOS OAuth client. It verifies:

- Firebase project is `gogocash-7518f`
- plist bundle ID is `co.gogocash.app`
- plist native API key matches the independently reviewed SHA-256 fingerprint
- plist iOS client matches `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`
- The app ships no Sentry SDK

The Expo config also refuses to fall back to committed staging Firebase files
when `EXPO_PUBLIC_APP_ENV=production`.

## Build and submit

Record the clean source SHA before spending a build credit:

```bash
git status --short
git rev-parse HEAD
cd apps/app
eas build --platform ios --profile production
eas submit --platform ios --profile production --id <REVIEWED_BUILD_ID>
```

`submit.production.ios.ascAppId` now carries the **real numeric** App Store
Connect app id, committed in #1261. It is not a secret — it identifies a public
App Store listing — so it lives in source rather than in EAS credentials.

What stays banned is a **placeholder**: the field was once the literal
`SET_VIA_EAS_CREDENTIALS_OR_...`, which is shaped enough to pass a presence
check and fail at submit time.
`apps/app/src/__tests__/store-launch-config-contract.test.ts` enforces
`/^\d+$/`, so a non-numeric value fails the suite. Note that guard checks the
*shape*, not that the digits name our app — if the listing is ever recreated,
update the value here deliberately.

## Acceptance

- EAS build ID and artifact hash match the recorded source SHA.
- Installed iPhone reaches `https://api.gogocash.co`.
- Cold start, login/logout, phone OTP, email/password, wallet, withdrawal
  containment, legal links, consent allow/deny, offline recovery, and
  custom-scheme return pass. On iOS, **Sign in with Apple must appear first**,
  above Google — Google appearing without Apple means the build is wrong and must
  not be submitted (Guideline 4.8). Android still exercises native Google and
  never shows Apple.
- Sign in with Apple, on a device: complete it with **Hide My Email**, confirm the
  account is created from the relay address, sign out, sign in again and confirm
  it is the **same** account with the display name intact. That second sign-in is
  the real test — Apple sends the name only on the first authorization, so a
  regression here shows up as a nameless duplicate account, not as an error. To
  repeat the first-run path, revoke via Settings > Apple ID > Sign-In & Security >
  Sign in with Apple > GoGoCash > Stop Using Apple ID.
- The first-run consent prompt is the system alert shown once Home has loaded:
  "We use in-app analytics to improve GoGoCash" with Allow analytics / Essential
  only / Privacy Notice, in EN and TH. It never mentions ATT, AdMob or the
  advertising identifier, and it never opens over the Welcome screens, sign-in
  or "You're in". The word "cookie" must appear nowhere on that prompt, nor on
  the Privacy Center. The Privacy Center is reachable only when signed in
  (Profile > Consent Preferences) or by deep link (`gogocash://privacy-center`);
  a signed-out reviewer has no in-app route to it, so the alert does not point
  to it. "Privacy Notice" opens the notice without recording a choice, and the
  prompt returns on Home. `.maestro/flows/consent-prompt-no-cookie-language.yaml`
  asserts exactly this on-device (it leaves the first-run intro first, then
  opens the Privacy Center by deep link); run it against a fresh install, since
  the prompt shows once per install and a dismissed one makes it pass vacuously.
- Review Notes in App Store Connect carry the sign-in path from
  `apps/app/store/ios/DECLARATIONS.md`. Match the **binary in review**:
  0.7.0 (20) is email + phone only (tick both legal checkboxes first). Do
  not tell reviewers to tap Apple on that IPA. The 2026-08-16 rejection of
  submission `64251591-0394-46a3-a9d5-10d3111b83bd` is Guideline 2.1(a)
  (demo login in App Review Information) and 4.1(b) (brand ownership reply).
  Recovery: `docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md`.
- PostHog events appear only with consent and in the production project.
- App Store Connect upload requires no unexpected capabilities or permission
  purpose strings.
- TestFlight and final review receipts are appended to
  `docs/store-release-checklist.md`.

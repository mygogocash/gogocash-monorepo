# GoGoTrack iOS — DeviceActivity / Family Controls

**Status: REJECTED (2026-08-08). Do not request the entitlement. Do not build this.**

Superseded status: ~~blocked on Apple entitlement (2026-06-30)~~. It was never
"blocked" — blocked implies waiting works. It does not. Nothing in this approach
becomes shippable by waiting, so the track is closed.

## Original goal (abandoned)

Show a Live Activity / Dynamic Island "Accept to track" prompt **while the
customer is still inside a merchant app** (Shopee, Lazada) — parity with the
Android foreground-service notification path.

## Why it is rejected

Four independent blockers. Any one is fatal; all four hold.

### 1. Apple explicitly forbids monetizing the Screen Time APIs

App Store Review Guideline **4.10**: *"You may not monetise built-in
capabilities provided by the hardware or operating system, such as Push
Notifications, the camera or the gyroscope; or Apple services and technologies,
such as Apple Music access, iCloud storage or Screen Time APIs."*

Screen Time APIs are named specifically. A cashback commission triggered by a
DeviceActivity signal is the case the rule describes.

### 2. The data cannot leave the device, by design

- `FamilyActivitySelection` holds **opaque tokens**. They cannot be derived from
  a bundle identifier, so we can never pre-target Shopee or Lazada — the
  customer picks apps in Apple's own `FamilyActivityPicker`, and even then our
  code never learns which apps they picked.
- The `DeviceActivityReport` extension is sandboxed with **no network access**,
  specifically so activity data cannot be exfiltrated.
- Apple Frameworks Engineer, on the developer forums: *"The data on screen time
  cannot be exported for privacy reasons."*

Our flow is "detect Shopee → tell our backend → mint an affiliate link." That is
an export. It cannot be built.

### 3. The entitlement request asks the question we fail

The Family Controls distribution request form asks whether the app will *"share
device or usage data beyond the individual... including through means such as
screenshots, screen recordings, or server logging."*

Apple refused this for a **voluntary opt-in friends leaderboard**. A
commission-generating server call is not a closer case.

There are also no published eligibility criteria — it is a discretionary manual
review with no appeal — and the entitlement must be granted **per bundle ID,
including separately for every Screen Time extension**.

### 4. Guideline 5.1.2(i) kills the design for a cashback product specifically

*"Your app may not require users to enable system functionalities (e.g. push
notifications, location services, tracking) in order to access functionality,
content, use the app, or receive monetary or other compensation, including but
not limited to gift cards and codes."*

Cashback **is** that compensation, so we could not gate the reward on consent
even if the rest were permitted.

### Supporting context

- **5.1.2(iv)** bans collecting information about which other apps are on a
  device for analytics or advertising/marketing.
- **ATT applies.** Affiliate attribution is "advertising measurement" under
  Apple's definition, and the only exemption — on-device-only matching — is
  incompatible with crediting a per-user cashback wallet.
- **Precedent.** Apple pulled Facebook's Onavo Protect (2018) and revoked
  Facebook's enterprise certificates (2019) over app-usage collection.
- **Nobody ships it.** Rakuten, Honey, ShopBack and TopCashback do no background
  app detection on iOS. The pattern does not exist in production.
- **Legal tail.** ePrivacy Art 5(3) requires consent before reading anything off
  the device; app identity leaks GDPR Art 9 / PDPA s.26 special-category data;
  GDPR Art 35 forces a DPIA; PDPA s.41(2) forces a DPO past 100k users, with THB
  5m fines and director criminal liability.

### The iOS 26.4 sub-entitlement is not a door

iOS 26.4 added `com.apple.developer.family-controls.app-and-website-usage`,
which does expose bundle identifiers and visited domains. It sits behind the
same discretionary Family Controls gate, is all-or-nothing for the user, and we
found **no reported grants**. Guidelines 4.10 and 5.1.2(i) still apply
regardless. Re-evaluate only if Apple publishes commercial eligibility criteria.

## What ships instead

iOS is not cashback-less. **GoLink already works there today** — paste a
merchant URL, mint a tracking link, no platform gate — and the backend already
matches merchants by URL: `detectionPlatforms` includes `'ios'`,
`detectionMethods` includes `'browser_url'`, and `normalizeDomain` +
`domainMatches` are implemented in `apps/api/src/gototrack/gototrack.service.ts`.

So iOS does not need new API work. It needs **user-initiated entry points** to
replace passive detection:

| Phase | Surface | Notes |
| --- | --- | --- |
| 1 | **Share Sheet extension** | In Shopee → Share → GoGoCash → `browser_url` match → mint → open. Reuses the existing contract. No entitlement. |
| 2 | **In-app browser** for shop click-out | We own the redirect, so attribution stops depending on system-browser cookie state. |
| 3 | **Safari Web Extension** | Broadest coverage; requires manual user enablement, so treat as reach. |
| 4 | **Live Activity as post-click status** | Legitimate ActivityKit use ("tracking active"), never detection. |

## Current state of the code

GoGoTrack is gated off on iOS: `resolveGoGoTrackEnabled` returns `false` for
`Platform.OS === "ios"` (#1576). The gate stays until a phase above ships — it
is **not** waiting on Apple.

Machinery that exists behind the gate, and what to do with it:

- `modules/gototrack-live-activity` — Swift module exposing
  `startActivationPrompt` / `endActivationPrompt` / `updateActivationPrompt`.
  Currently logs an ActivityKit deferral and posts a local notification when
  permission is granted. **Keep** — Phase 4 can reuse it for post-click status.
  Note it registers no notification-response handler, so its notification taps
  go nowhere today.
- `createIosAppStateFallbackDetector` — records when the app backgrounds.
  Nothing consumes `getIosAppStateFallbackLastBackgroundAt()`. **Dead code**;
  delete it when Phase 1 lands rather than carrying it.
- `selectGoGoTrackDetector` keeps an unsupported detector on iOS for the
  UsageStats-shaped API. **Keep** — it is what makes the contract total.
- ~~Hub banner (`GoGoTrackDetectionBanner`) is the primary iOS activation UX.~~
  **Was never true.** It renders only on `state.lastMatch`, fed by
  `getCurrentForegroundPackage()`, which returns `null` unconditionally on iOS.
  Believing this claim is what let an unusable surface ship.

## Lesson

The spike documented an approach as "blocked on approval" without first checking
whether approval was *obtainable* or the API *capable*. Both answers were
available in Apple's own documentation the whole time. Check the guideline and
the data-flow constraints **before** the entitlement request, not after.

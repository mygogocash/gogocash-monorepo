# App Store Connect — declarations & reviewer access (paste-ready)

For `co.gogocash.app` EAS `production` (and `production-closed` Android cohort
parity). GoGoPass is **off / disabled** — do not declare in-app subscriptions
or StoreKit for this IPA.

---

## Export compliance

`ITSAppUsesNonExemptEncryption` is **false** in `app.config.js` (standard HTTPS
only). In ASC answer:

- Uses encryption: Yes (HTTPS)
- Exempt / non-exempt: **exempt** / app only uses standard encryption — matches
  the Info.plist flag already set for EAS export.

Never paste Apple credentials into chat or git.

---

## Financial / business model

- Cashback wallet funded by affiliate conversions after external merchant checkout
- Withdrawals to **PromptPay** or **Thai bank** account
- No crypto trading desk, no peer-to-peer lending, no credit origination
- GoGoPass subscription is **not** in this store binary

---

## Age rating

Shopping / cashback; no UGC, gambling, or violence. Follow the ASC age-rating
questionnaire; unrestricted web content may raise the rating because users open
external merchant sites.

---

## App Review information (reviewer login)

ASC → App Review Information → Sign-in required → provide credentials + notes.

Never put the demo password in this file, git, chat, or EAS JSON. It lives
only in App Store Connect.

### Historical: 0.7.0 (20)

Kept for the review history. This binary predates Sign in with Apple; for the
1.0.7 IPA use **Active: 1.0.7 (Sign in with Apple)** below instead.


Submission `64251591-0394-46a3-a9d5-10d3111b83bd` was rejected again on
2026-08-16 under **Guideline 2.1(a)** (could not sign in) and **Guideline
4.1(b)** (copycats / brand authorization). Apple's screenshot is the email
form with both legal boxes unchecked and Sign in disabled.

1. Create a **Thai-market** production user (`appstore-review@gogocash.co` or
   keep the mailbox that already works). Thai market so the reviewer never
   hits the non-TH crypto payout tab.
2. Sign in on a real iPhone as that user: tick both legal boxes, then email
   login. Confirm Home, Wallet, Quest, and Profile load.
3. Paste username + password into ASC App Review Information only.
4. Replace Review Notes with the block below. Do **not** tell the reviewer to
   tap Apple or Google on *this* IPA — third-party social is hidden (4.8 rail).
   For 1.0.7 and later see **Active: 1.0.7** below, where both are restored.

```text
SIGN-IN (required — Guideline 2.1)

1. First launch may show an analytics consent sheet. Either choice continues.
   This is Thailand PDPA analytics consent. The iOS app has no WebView and
   sets no cookies. We do not track users. App Tracking Transparency does
   not apply.
2. You will land on Sign in. Tick BOTH checkboxes:
   - Privacy Notice and Terms of Service
   - Age 20+ / legal capacity under Thai law
   Sign in stays disabled until both are ticked. That is expected.
3. If the screen shows a phone field, tap "Use email instead".
4. Use the Email and Password in App Review Information (not phone OTP).
5. After sign-in, Home shows live cashback offers. Wallet, GoGoLink, Quest,
   and Profile are in the tab bar.

This is version 0.7.0 (20), bundle co.gogocash.app, the official GoGoCash
iOS app operated with https://gogocash.co. See the Resolution Center reply
for company authorization (Guideline 4.1).

Do not complete a real withdrawal. Payout methods are PromptPay / Thai bank.

Account deletion: Profile → Account Settings → delete, or
https://app.gogocash.co/account-deletion

Sign-in options on this binary: email+password and phone OTP.
Third-party social login is not offered on this iOS build.
```

The 13 Aug 2026 4.8 / 5.1.2(i) notes still matter historically. This IPA hid
Google rather than adding Sign in with Apple. Never paste the Apple/Google
paragraph into Review Notes for 0.7.0 (20) — that binary cannot honour it.

### Active: 1.0.12 (50) (ATT at launch)

Use this block for 1.0.12 (50) and later. App Review rejected 1.0.12 (49) on
1 Nov 2026 (submission `dc3b314b-fba9-4ac5-9e62-e3fc4fdf54b8`, #5116) under
2.3.10, 5.1.2(i) and 2.1. Before pasting, check:

- the app-open popup with the App Store and Google Play badges is switched
  off in Admin;
- `https://gogocash.gitbook.io/doc` no longer loads the Google Analytics
  integration (`integrations/googleanalytics` is absent from the page);
  shows no cookie notice (`CookiesToast` is absent);
- App Privacy declares Device ID and Advertising Data as used for tracking.

```text
WHAT CHANGED SINCE THE 1 NOV 2026 REVIEW

1. App Tracking Transparency: the permission request now appears on first
   launch, about one second after the first screen opens. Google AdMob
   rewarded video is the only feature that uses tracking data, and the ads
   SDK starts only when a member taps Watch now on Daily Bonus, after the
   request has been answered. If the member declines, ads load without the
   advertising identifier.
2. The notice at the bottom of Home is Thailand PDPA consent for
   first-party in-app analytics. It is not a cookie prompt and not a
   tracking prompt: these analytics are not linked with other companies'
   data, and we never sell data to data brokers. The app's own screens set
   no cookies.
3. The "GoGoCash has an app" announcement with App Store and Google Play
   badges was a web campaign image sent by our server. It has been removed
   and no longer appears in the app.
4. The Learn Center opens our help guide (gogocash.gitbook.io) in a private
   in-app web view that keeps no cookies or website data after it closes.
   The guide no longer loads Google Analytics and no longer shows a cookie
   notice.

SIGN-IN (required, Guideline 2.1)

1. First launch shows the App Tracking Transparency request, then may show
   the analytics notice. Either choice continues.
2. Open the Profile tab; it shows Sign in. Tick BOTH checkboxes:
   - Privacy Notice and Terms of Service
   - Age 20+ / legal capacity under Thai law
   Sign in stays disabled until both are ticked. That is expected.
3. If the screen shows a phone field, tap "Use email instead".
4. Use the Email and Password in App Review Information (not phone OTP).
5. After sign-in, Home shows live cashback offers and Daily Bonus.
   Wallet, GoGoLink, Quest, and Profile are in the tab bar.

This is version 1.0.12, bundle co.gogocash.app, the official GoGoCash
iOS app operated with https://gogocash.co. See the Resolution Center reply
for company authorization (Guideline 4.1).

Do not complete a real withdrawal. Payout methods are PromptPay / Thai bank.

Account deletion: Profile → Account Settings → delete, or
https://app.gogocash.co/account-deletion

Sign-in options on iOS include Sign in with Apple, phone number with SMS
one-time code, and email with password. Sign in with Apple requests only
name and email and fully supports Hide My Email: an account created from a
private relay address works normally.
```

### Pending: the first build that includes the phone consent alert (#5954)

Builds 1.0.12 (50) and 1.0.13 (51) show PDPA consent as the in-app notice, so
the Active block above stays as it is for them. Do not publish the #5954 OTA to
runtime 1.0.13 while 1.0.13 is in review. For the first build whose binary
includes #5954, change the Active block's reviewer notes as follows:

- In item 2, replace the first sentence ("The notice at the bottom of Home is
  Thailand PDPA consent for first-party in-app analytics.") with: "About one
  second after the tracking request is answered, a system alert asks for
  Thailand PDPA consent for first-party in-app analytics (Essential only /
  Allow analytics)." Keep the rest of item 2.
- In SIGN-IN step 1, replace "then may show the analytics notice" with "then
  may show the analytics consent alert".

### Historical: 1.0.8 (AdMob + ATT)

Kept for the review history. Its step 1 is wrong for 1.0.12 and later: the app
has a WebView (the Learn Center guide), and ATT is asked at launch.

Use this block for the 1.0.8 IPA and anything after it. Native AdMob + ATT
ship in this runtime. Builds from the store profiles carry
`EXPO_PUBLIC_ENABLE_REWARDED_ADS=1` since 24 Oct 2026, so the Daily Bonus and
Quest "Watch ads" cards show whenever the API has ads on; with the flag at `0`
they stay hidden.

**Paste the whole block. Do not reuse the 1.0.7 notes** — those said ATT does
not apply.

```text
SIGN-IN (required — Guideline 2.1)

1. First launch may show an analytics consent sheet. Either choice continues.
   This is Thailand PDPA analytics consent. The iOS app has no WebView and
   sets no cookies. Google AdMob is in the binary for rewarded video; App
   Tracking Transparency is requested only if you tap Watch on Daily Bonus
   (that card is off on this store profile).
2. You will land on Sign in. Tick BOTH checkboxes:
   - Privacy Notice and Terms of Service
   - Age 20+ / legal capacity under Thai law
   Sign in stays disabled until both are ticked. That is expected.
3. If the screen shows a phone field, tap "Use email instead".
4. Use the Email and Password in App Review Information (not phone OTP).
5. After sign-in, Home shows live cashback offers. Wallet, GoGoLink, Quest,
   and Profile are in the tab bar.

This is version 1.0.8, bundle co.gogocash.app, the official GoGoCash
iOS app operated with https://gogocash.co. See the Resolution Center reply
for company authorization (Guideline 4.1).

Do not complete a real withdrawal. Payout methods are PromptPay / Thai bank.

Account deletion: Profile → Account Settings → delete, or
https://app.gogocash.co/account-deletion

Sign-in options on iOS are Sign in with Apple, Google, phone number with SMS
one-time code, and email with password. Sign in with Apple is presented first,
above Google. It requests only name and email, fully supports Hide My Email —
an account created from a private relay address works normally.

To verify Sign in with Apple: tick the two consent checkboxes, tap Apple, and
complete the system sheet. To see the first-run path again afterwards, revoke via
Settings > Apple ID > Sign-In & Security > Sign in with Apple > GoGoCash > Stop
Using Apple ID.
```

### Historical: 1.0.7 (Sign in with Apple)

Use this block only for the 1.0.7 IPA. `app.config.js` sets
`appleSignInEntitlementEnabled = true`, so `resolveAuthSocialProviders` returns
`["apple", "google"]` on iOS with Apple first — Apple and Google are coupled by
Guideline 4.8 and come back in the same release.

**Paste the whole block. Do not assemble it from the 0.7.0 one.** An earlier
revision said to reuse the block above and swap its last two lines, which
silently kept `This is version 0.7.0 (20)` on a 1.0.7 submission. Telling the
reviewer the wrong binary is what Guideline 2.1 rejections are made of.

**Update the version line every submission.** The text below says
`1.0.7 (31)` — EAS auto-increments the build number, so vc32 needs an edit here.
Confirm against `eas build:list --platform ios --limit 1`.

Do not paste it against a binary built with the entitlement off — verify the
IPA actually shows the Apple button above Google before submitting.

```text
SIGN-IN (required — Guideline 2.1)

1. First launch may show an analytics consent sheet. Either choice continues.
   This is Thailand PDPA analytics consent. The iOS app has no WebView and
   sets no cookies. We do not track users. App Tracking Transparency does
   not apply.
2. You will land on Sign in. Tick BOTH checkboxes:
   - Privacy Notice and Terms of Service
   - Age 20+ / legal capacity under Thai law
   Sign in stays disabled until both are ticked. That is expected.
3. If the screen shows a phone field, tap "Use email instead".
4. Use the Email and Password in App Review Information (not phone OTP).
5. After sign-in, Home shows live cashback offers. Wallet, GoGoLink, Quest,
   and Profile are in the tab bar.

This is version 1.0.7 (31), bundle co.gogocash.app, the official GoGoCash
iOS app operated with https://gogocash.co. See the Resolution Center reply
for company authorization (Guideline 4.1).

Do not complete a real withdrawal. Payout methods are PromptPay / Thai bank.

Account deletion: Profile → Account Settings → delete, or
https://app.gogocash.co/account-deletion

Sign-in options on iOS are Sign in with Apple, Google, phone number with SMS
one-time code, and email with password. Sign in with Apple is presented first,
above Google. It requests only name and email, fully supports Hide My Email —
an account created from a private relay address works normally — and no in-app
interaction is collected for advertising.

To verify Sign in with Apple: tick the two consent checkboxes, tap Apple, and
complete the system sheet. To see the first-run path again afterwards, revoke via
Settings > Apple ID > Sign-In & Security > Sign in with Apple > GoGoCash > Stop
Using Apple ID.
```

The reviewer is still steered to the **email** path in step 4. That is
deliberate: Apple's 2026-08-16 rejection was "could not sign in", and email with
a known credential is the path that cannot fail on their device. Apple sign-in
is described so they can verify 4.8 compliance, not so they have to use it.

### Guideline 4.1 — Resolution Center reply

Paste into the 2026-08-16 App Review thread. Attach company registration PDF
in ASC; do not commit that PDF here.

```text
Hello App Review,

GoGoCash is our own product. We are not impersonating a third-party brand.

- App name: GoGoCash
- Bundle ID: co.gogocash.app
- Website and privacy policy: https://gogocash.co
  Privacy: https://gogocash.co/privacy-notice
- Apple Developer account and App Store Connect listing are in the name of
  the same operator (Kunanon Jarat).
- Attached: company registration for the legal entity that owns the GoGoCash
  brand and operates gogocash.co.

Merchant names in the listing (Shopee, Lazada, and others) are cashback
partner stores reached through our affiliate network. The app does not claim
to be those companies. Users leave GoGoCash to check out on the merchant site.

We have also added a demo email/password in App Review Information with
pre-populated production content so you can sign in (tick both consent
checkboxes first).

Please continue review of version 0.7.0 (20).

Thank you,
Kunanon Jarat
GoGoCash
```

### Contact

- Support URL: `https://gogocash.co` (or support email once confirmed)
- Privacy policy: `https://gogocash.co/privacy-notice`

---

## Face ID / biometric unlock

### What is declared, and what is not

`NSFaceIDUsageDescription` is present in **every** IPA, including every build
shipped before #1870 — the `expo-secure-store` config plugin writes it
unconditionally at prebuild. What changed is only the string: `app.config.js`
now passes `faceIDPermission` so the prompt explains the reason rather than the
mechanism. Reverting to the bare `"expo-secure-store"` plugin entry silently
restores the vendor default and is caught by `mobile-launch-contract.test.ts`.

**Data collection: no change. Do not declare biometrics in the Data Types
questionnaire.** Biometric data never reaches the app. iOS returns a pass/fail
against the Secure Enclave and Android returns a Keystore unlock; there is no
biometric value to collect, store, or transmit, so declaring one would be wrong.

**Export compliance: unchanged.** Keychain access-control flags are OS-standard
encryption, still covered by the exempt answer above.

**Android:** no Play Data Safety change. The same plugin already writes the
backup and data-extraction rules, and no new data type is collected.

### Reviewer notes

Biometric unlock ships **off** behind `EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK`,
which enables only on the literal `"1"`. Unless that is pinned on the build's
EAS profile, a reviewer will never see it and no extra step is needed.

If a build ships with it on, add to Review Notes:

```text
Biometric unlock is OFF by default. To see it: Profile > Account Settings >
Biometric unlock. It only re-opens a session you have already signed into — it
is never required to sign in, and it cannot create an account. Turning it off,
or failing the biometric check, returns you to the normal sign-in screen.
```

Two things a reviewer may notice and should not have to guess at:

- On the **simulator**, biometrics are not actually enforced on read, so the
  prompt may not appear even with the feature on. That is an OS behaviour, not a
  bypass — the vendor documents it, and the keychain ACL is real on hardware.
- Adding a fingerprint or re-scanning a face **destroys** the stored credential;
  iOS invalidates the key by design. The app handles this by signing the member
  out to the normal sign-in screen. It is expected behaviour, not a crash.

### What the copy may and may not claim

Disabling biometric unlock deletes a keychain item on that one device. It does
**not** revoke anything server-side — customer sessions have no per-device
revocation today — so no App Store copy, screenshot, or Review Note may describe
this as "sign out everywhere", "revoke access", or "securely erase".

---

## Universal Links

`public/.well-known/apple-app-site-association` now carries the real grant:
`N66J8AA6TA.co.gogocash.app`, all paths, matching the `handle_all_urls`
delegation already in `assetlinks.json`. It was fail-closed (`details: []`)
only because no Apple Team ID existed; the organization migration completed
2026-09-03 and Membership details shows Team ID `N66J8AA6TA`.

**Deploying app-web is what switches this on, and it is immediate for everyone.**
`ios.associatedDomains` has been compiled into the binary since **0.3.2**
(`f6d4547d`, 2026-08-06), so the live 1.0.4 install base already claims
`app.gogocash.co`, `app-staging.gogocash.co` and `gogocash.co`. The only thing
that was refusing the claim was this file. The moment it ships, every one of
those links tapped on an iPhone with GoGoCash installed opens the app instead of
Safari — no app update, no store review.

Rollback is the same lever: restore `details: []` and redeploy.

A wrong Team ID fails **silently** — iOS fetches the file, finds no matching
appID, and quietly does not open the app, which looks exactly like the
fail-closed state. `store-launch-config-contract.test.ts` pins the exact value
for that reason.

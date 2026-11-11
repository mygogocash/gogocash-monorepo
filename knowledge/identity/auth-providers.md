---
type: Policy
title: Auth providers
description: What sign-in is offered, sticky Google redirect-resume errors, and how /login creates accounts.
tags: [audience:internal, identity]
timestamp: 2026-10-17T00:00:00+07:00
---

# Auth providers

## Web (`/login`) — create-account surface

The register CTA is disabled for launch (founder 2026-07-12). **`/login` is the
create-account path** for new users:

- Firebase **phone OTP** — after age attestation + privacy, OTP exchange hits
  `POST /auth/register` (creates when unknown; signs in when already linked).
  Do **not** block signup with phone-eligibility / “link required” pre-gates.
- Firebase **social** (Google, Facebook) — same pattern: age attestation, then
  `POST /auth/register`.
- **LINE** — age attestation, then `POST /auth/line-login` (creates when new).
- **Telegram** — same age attestation on exchange when configured.

If a member later discovers they already have an account under another method,
linking extra identities is **Profile-side** — do not refuse signup for that.

Terms §3.1 age attestation is required on the login phone/social surface before
create-account providers fire. Email password **sign-in** stays the existing-user
path (age only for email signup).

## Profile linking: one Firebase login, one account

Google, Facebook and email-password links store a Firebase uid in `id_google`,
`id_facebook` or `id_password`, beside the `id_firebase` the account registered
with. One uid is one login at Google, so it may sit on only **one** account, in
whichever field (`FIREBASE_LOGIN_FIELDS` in `social-link-policy.ts`). The
per-field unique indexes cannot see a uid that is `id_firebase` on one account
and `id_google` on another, so both link paths call
`UserService.firebaseLoginHeldByAnotherAccount` before claiming. It refuses with
`SOCIAL_LINK_IDENTITY_TAKEN` for social links and with the "already linked to
another account" 409 for email-password (#2804).

- The linking account itself is excluded: the same uid can already be its main
  login under another provider.
- When the uid is already the linking account's `id_firebase`, only other
  accounts' `id_firebase` and the field being written are searched. Sign-in
  matches `id_firebase` first, so that account owns the login and a stale copy
  in another account's link field must not block it.
- Erased accounts still count, unlike erasure's live-owner check: sign-in looks
  these fields up without an `anonymized_at` filter.
- LINE and Telegram ids are not Firebase uids and only check their own field.
- Registration (`signInFirebase` create) refuses a uid that any account
  already holds in one of these fields (`UserService.firebaseLoginHeldByAnyAccount`,
  #4430), with the same `EMAIL_LINK_REQUIRED` answer as an address on no
  account. Otherwise the new account would hold it as `id_firebase`, which
  sign-in looks up first, and capture that member's linked Google, Facebook
  or password sign-in. `firebase_phone_uids` is not searched: it is history,
  and a phone login moves with its number (#2803). Pairs linked before #2804
  may also still exist until cleaned.
- Once `RETIRED_PASSWORD_UIDS_INDEX_READY` is exactly `true`, registration and
  the link check also refuse a uid that another account keeps only in
  `retired_password_uids`. The linking account's own list does not block a
  re-link. That lookup is a separate query hinted to
  `user_retired_password_uids_v1`. Until the flag is exactly `true`, neither
  check asks the list. A failed hinted lookup refuses the link or registration.

## Unproven emails and old Firebase logins (SEC-4, SEC-7)

Firebase lets anyone create an email/password login for any address without
proving the inbox. `signInFirebase` therefore stores or fills in `email` only
from a token with `email_verified: true` (and marks it `email_verified: true`
at registration); an unverified password sign-up gets
an account with no email until the member verifies it from Profile
(`POST /auth/link/email-password`). The guard's email fallback (cutover
project uids) matches only rows whose stored `email_verified` is `true`.
Before this, a squatter's unverified row held the address in the unique
`email_1` index, which blocked the owner's Google sign-up and could route the
owner's verified token into the squatter's account.

"Sign out everywhere" stamps `sessions_revoked_at` in the same write as the
`session_version` bump. Firebase ID tokens carry no session version, and
gogocash-api has no Firebase Admin credential to revoke them at Google, so
the guard and `signInFirebase` refuse a Firebase login whose `auth_time` is
older than that stamp (`SESSION_REVOKED` on the exchange). Whole-second
comparison, as Firebase's own `checkRevoked`.

A phone sign-in proves only its own number (#2816). Once an account's
`verified_phone_e164` is a different number, a phone sign-in with another
number signs in the account that holds that number as its verified phone, or
gets `PHONE_LINK_REQUIRED` when none does, and the guard refuses it as a
bearer. The member's sign-up phone login still holds the old number at Google,
so a recycled number would otherwise sign in as it. An account with no
verified phone keeps the old path. A sign-in that reaches an account through
its number, not its own uid, needs `auth_time` within five minutes
(`PHONE_SIGN_IN_STALE` otherwise: the app signs Firebase out and asks for a
new code), and only phone sign-ins are matched by number. A phone sign-up
stores its own `auth_time` as `sessions_revoked_at`, so SEC-7 refuses older
sessions of a recycled login, and its own login reaches it only through phone
sign-ins.

A phone sign-up itself needs `auth_time` within five minutes too
(`PHONE_SIGN_IN_STALE` otherwise, before any write). Firebase keeps one login
per number, so a member who once held the number can keep a session for its
login and mint new tokens with no SMS; without this rule they could create an
account for that number that its next holder's SMS sign-in would land in.
Linking a phone from Profile (`POST /auth/firebase`) binds the same login and
number to the signed-in account, so it needs `auth_time` within five minutes
as well (400 `FRESH_PHONE_CODE_REQUIRED` otherwise, before any read, proof or
write; the app maps it to "request a new code"). Without it, the previous
holder could sign up with Google and link the old token, and the next
holder's SMS sign-in would land in that account. Other providers and every
existing account are unchanged, and anyone still refused goes to support
(founder decision 15).

## Changing a verified email (#3664)

Three steps, all with the GoGoCash session in `Authorization`:

1. Prove it is the member. `POST /auth/reauth/email` takes the
   `/auth/email/verify-otp` temp token for the CURRENT email;
   `POST /auth/reauth/password` takes a Firebase password sign-in made in the
   last five minutes for one of the account's own password logins
   (`id_password`, or `id_firebase` for a password sign-up). Either returns a
   single-use, 10-minute `email_change` proof from the `reauth_proofs` store
   (#3665).
2. The member types the new email.
3. `POST /auth/email/change` takes the proof, the temp token for the NEW email
   and, when the account signs in with a password, a Firebase password login
   for the new address. It swaps `email` (and `id_password`) on the same user
   with a compare-and-set on the old address. Another account's address or
   login is a 409; every proof failure is `400 CURRENT_EMAIL_PROOF_REQUIRED`.

"Signs in with a password" means `id_password` is set, `provider` is
`password`, or (#5169) a real Firebase main login carries a `provider` that
MiniPay, LINE, Telegram or email-code sign-in wrote (`minipay`, `line`,
`telegram`, `email`). None of those signs in through `id_firebase`: they only
fill a blank `provider` (MiniPay overwrote it until #5169), so the main login
may still be a password login, which the change retires. Without a new password
the member would have no way in, so the answer is `400
NEW_EMAIL_PASSWORD_REQUIRED` before the proof is spent, and the app shows its
password box for it. An account whose main login is a stand-in (`minipay:`,
`line_`, `telegram_`, `email_`) was made by that sign-in and is not asked.
Open: the admin contact save's last-sign-in guard
(`withoutRetiredPasswordSignUp`) still counts that retired main login as a way
in, so an admin email change can still leave such a member with none.

The member's answer comes back before the "email changed" alert is sent (#5179):
the change ends every other session in its own write, and this device holds the
old token until the fresh pair reaches it.

`POST /auth/link/email-password` stays add-only: it still refuses to replace a
verified email. A member with no verified email gets `NO_CURRENT_EMAIL` and adds
one instead. Since #4400 the API no longer signs in the old address's password
login: it is queued for removal at Firebase, or retired when it is the password
sign-up's main login (`retired_password_uids`). Since #3664, tokens from log-in,
register and refresh carry `passwordLoginId` (`''` = none), recomputed from the
account; the app offers Change password when this device's Firebase password user
is that login or `firebaseId`. The API never reads the claim. The old phone
number is refused since #2816 (above).

## Providers offered

- Firebase **phone OTP** (`EXPO_PUBLIC_FIREBASE_*`, reCAPTCHA, authorized domains)
- Firebase **social** via `firebaseSocialAuth.ts` — Google, Apple, X, Microsoft,
  LINE, plus Facebook and Telegram (see below)

Provider visibility is computed by `resolveAuthSocialProviders`, which reads the
hidden set below. The **account-link** screen additionally hides **Apple** and
**X** whenever those providers are not offered.

## What backend mode hides

`BACKEND_HIDDEN_PROVIDER_IDS` in `apps/app/src/api/backendIntegrationScope.ts`:

```
wallet · apple · x · microsoft
```

Everything not in that set is shown — **including Facebook and Telegram**.

## Admin-controlled availability (per platform)

Since 2026-08-14 an operator can hide a provider per platform from the admin panel
at **/auth-providers**, without a code change or a new build. The API is
`GET /auth/provider-availability` (public, read by every client at startup) and
`GET`/`PATCH /admin/auth-provider-availability` (`superadmin`).

**The matrix narrows; it never widens.** Precedence, narrowest wins:

1. compiled platform capability — native module present, client ids configured.
   This is a hard ceiling.
2. the admin matrix — removes only, within that ceiling.
3. the iOS Guideline 4.8 rail — applied last, unconditionally.

So a remote `enabled: true` cannot add a provider this binary has no code for.
That asymmetry is deliberate: a toggle that surfaced a button which then failed
would be a 2.1 App Completeness rejection, strictly worse than showing fewer
buttons.

**An absent row is not `false`.** Absent means "no opinion recorded", and each
client falls back to its compiled default. This is what makes the empty
collection a no-op rather than a global removal of social login, and it is why
the admin screen renders three states — on, off, and *not configured*.

**Not seeded, on purpose.** The original plan called for seeding the collection
with today's values so that enabling the feature changed nothing. That turned out
to be both unnecessary and harmful: absent-means-no-opinion already makes day one
a no-op, and writing explicit rows would *freeze* today's values against future
build changes — a later release that adds Sign in with Apple to Android would be
silently overridden by a seeded `apple: false`. The collection starts empty and
gains a row only when an operator makes a real decision.

**The 4.8 rule is enforced twice**, from one definition in
`packages/contracts/src/auth-provider-availability.ts`: the API refuses an illegal
write with 409, and the client coerces an illegal payload into a safe one. Two
enforcement points because the API and an installed binary ship on different
release cycles — a phone from six weeks ago must be unable to render an illegal
screen even if the server is wrong.

`PLATFORM_PROVIDER_SUPPORT` in the same file records which provider each platform
can actually complete, and why not when it cannot, so the admin UI can explain an
untoggleable cell. It is a declarative **mirror** of what
`resolveAuthSocialProviders` decides imperatively;
`apps/app/src/__tests__/platform-provider-support.test.ts` asserts the two agree
cell by cell, so changing one tells you about the other.

## iOS: Sign in with Apple first, Google second, coupled (App Review 4.8)

**Current state.** `resolveAuthSocialProviders` returns `["apple", "google"]` on
iOS, in that order. Apple is ordered first deliberately: the shared registry lists
google at index 1 and apple at index 4, so registry order would rank Google above
the option that satisfies 4.8, and both the guideline and the Sign in with Apple
HIG expect the equivalent option to be at least as prominent.

**They are coupled, not merely ordered.** If `useNativeAppleSignInAvailable`
resolves false — module missing from the binary, or the OS cannot honour it — the
resolver returns `[]` rather than Google alone. Google standing alone is the exact
4.8 violation, so degrading to phone plus email is correct and shipping Google
without Apple is a rejection. `backend-integration-scope.test.ts` pins this.

Apple is never offered on Android: `expo-apple-authentication` has no Android
implementation, and the gate is platform, not configuration.

**Implementation.** `src/auth/nativeAppleAuth.ts` → hashed nonce to Apple, raw
nonce to Firebase as `rawNonce`; read that file's header before touching it, the
two values are not interchangeable and swapping them looks exactly like a console
misconfiguration. `ios.usesAppleSignIn: true` in `app.config.js` makes the
`expo-apple-authentication` plugin write `com.apple.developer.applesignin` at
prebuild — never hand-write an `entitlements` key.

Backend needed no change: `registration-source.manifest.ts` already enabled
`firebase_apple`, and `auth.service.ts` resolves users on `id_firebase`. Apple
**linking** from Profile would still need an `id_apple` field, a unique partial
index, and `social-link-policy.ts` changes (including `FIREBASE_LOGIN_FIELDS`) —
not done, not required for login.

## Historical: iOS showed no third-party login service (2026-08-13 → Apple ship)

`resolveAuthSocialProviders` returns `[]` for `platform === "ios"`, before the
hidden-set filter and regardless of `nativeGoogleEnabled`. Profile linking
matches: `resolveSocialLinkProviderSupport` returns `false` for Google on iOS
(`apps/app/src/account/socialLinkPlatformSupport.ts`).

Apple rejected submission `64251591-0394-46a3-a9d5-10d3111b83bd` under Guideline
4.8: an app that uses a third-party login service must also offer an equivalent
option limiting collection to name and email, allowing the user to hide that
email, and not collecting in-app interactions for advertising. Sign in with Apple
qualifies; **Google alone still trips the rule**, so narrowing native to Google
(#1730) did not clear it. Phone OTP and email/password are a first-party account
system, which 4.8 does not cover, so iOS ships those until Apple sign-in lands.

Android is unaffected — 4.8 is an App Store rule with no Play equivalent.

Pinned by `src/__tests__/backend-integration-scope.test.ts` (iOS → `[]` with
`nativeGoogleEnabled: true`), `social-link-platform-support.test.ts`, and
`customer-auth-social.render.test.tsx`.

### Restoring Google, with Sign in with Apple

Both come back in the same release; shipping Google alone re-triggers 4.8.
Console prerequisites, both founder-only:

- **Apple Developer → Identifiers → `co.gogocash.app` → enable "Sign In with
  Apple".** The actual blocker: without it the entitlement does not match the
  provisioning profile and the build fails to sign.
- **Firebase → Authentication → Sign-in method → Apple → Enable, Save.** The
  Services ID field stays **blank** — the console labels it "(not required for
  Apple)". The `__/auth/handler` callback URL and the OAuth code-flow section are
  for the *web* redirect flow only, which is out of scope while Apple stays in
  `BACKEND_HIDDEN_PROVIDER_IDS` for web. No Services ID, Key ID, .p8, or Team ID
  is needed for the native iOS flow.

**Live 2026-08-27:** prod `gogocash-7518f` already has Apple **Enabled**
(`apple.com`), plus Email, Phone, Google, Facebook, Twitter, Microsoft. iOS
app **GoGoCash iOS** is bundle `co.gogocash.app`. Staging
`gogocash-staging` has Apple **off** (Google + Email + Phone only). Firebase
is not the SIWA blocker — Apple Identifiers / org enrollment is (see
[app-store-review](../delivery/app-store-review.md)).

Enabling the Firebase provider early is inert: Twitter and Microsoft are Enabled
in that console today and reachable by nobody, because the app-side registry
hides them.

Backend needs no change for Apple **login** — `registration-source.manifest.ts`
already enables `firebase_apple`, and `auth.service.ts` resolves users on
`id_firebase`. Apple **linking** from Profile would additionally need an
`id_apple` field, a unique partial index, and `social-link-policy.ts` changes
(including `FIREBASE_LOGIN_FIELDS`).

> **Correction, 2026-07-26.** This concept originally said Facebook was
> _removed_ and Telegram was _hidden_ — copied from `AGENTS.md`, which was not
> updated when both were **re-enabled on 2026-07-22** (`920862e8` / `ba53d57d`,
> "enable Telegram + Facebook sign-in (second social row)"). The code comment in
> `backendIntegrationScope.ts` records the re-enable explicitly.

Telegram runs a full Login Widget flow in `CustomerAuthScreen`, backed by
`log-in/telegram`, `log-in/telegram-miniapp`, and `check-account-telegram/:id`
on the API.

## LINE sticky callback errors (#1053)

OAuth return lands on `CustomerLineAuthCallbackScreen`. A failure toast alone
(~2.5s) disappears before many users finish reading it. On failure the callback
screen parks `{ title, body, kind }` via `setPendingLineAuthError`
(`apps/app/src/auth/pendingLineAuthError.ts`) — `sessionStorage` key
`gogocash.pendingLineAuthError.v1` plus an in-memory fallback.

`/login` (`CustomerAuthScreen`) **consumes** that payload once and renders a
sticky banner. Social/auth failure toasts that still fire use
`AUTH_SOCIAL_TOAST_DURATION_MS` (**8000**), not the default flash.

Do not "fix" LINE errors by only lengthening a toast — the parked payload is
what survives "Back to sign in".

## Google / Firebase redirect resume (#1118)

Mobile web prefers `signInWithRedirect` + `getRedirectResult` (see
`firebaseSocialAuth.ts`, #990). Before leaving for Google the client marks
`gogocash.firebaseSocial.redirectPending.<provider>` (and nativeReturn marks
`gogocash.nativeReturn.autoStarted.<provider>`). On return to `/login`:

1. Resume the Firebase result and exchange via `POST /auth/register`.
2. If resume is **null** after that marker, show the same sticky provider
   banner (do **not** silently sit on login, do **not** restart OAuth in a
   loop).
3. Do not discard a recovered `idToken` just because another auth op is briefly
   in flight — wait a short window, then surface a sticky error if still busy.

`AGE_ATTESTATION_REQUIRED` from register maps to a clear client exchange kind
(`age-attestation`), not a silent bounce.

### Safari / iOS same-origin auth helpers

Safari partitions Firebase redirect state when the app runs on a GoGoCash host
but `authDomain` remains on `*.firebaseapp.com`. The account picker can finish
successfully while `getRedirectResult()` returns `null`.

On hosted GoGoCash web origins, `firebaseClient.ts` therefore resolves
`authDomain` to the current app hostname. The customer-web Nginx service proxies
`/__/auth/*` to the configured `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, preserving
Firebase's official helper while keeping its iframe first-party. Keep the
upstream environment-specific; do not hardcode the production Firebase project
into preview.

Each Google OAuth web client must also allow its matching helper callback before
deploying this mode:

- production: `https://app.gogocash.co/__/auth/handler`
- staging: `https://app-staging.gogocash.co/__/auth/handler`
- preview web: `https://preview.gogocash.co/__/auth/handler`

Without that console registration Google returns `redirect_uri_mismatch` before
Firebase can complete the handoff.

This is enforced, not just documented — the rewrite shipped ahead of its console
entry once and blocked production Google sign-in outright (2026-08-01). All
three URIs were registered the same day; production then measured a clean
20/20.

`npm run verify:oauth-redirects` replays the real browser handoff against Google
and gates **every lane**. `--gate=production` is the escape hatch for shipping a
production fix while a non-customer lane is knowingly broken. A
`*.firebaseapp.com` control host is probed first, so a red result means the
console entry is missing rather than the probe being broken, and
`scripts/verify-firebase-oauth-redirects.test.mjs` fails whenever
`SAME_ORIGIN_FIREBASE_AUTH_HOSTS` gains a host the preflight does not cover.

Expect a newly registered URI to stay intermittently red: Google replicates
OAuth client changes over minutes-to-hours, and stale replicas returned
`redirect_uri_mismatch` on 2–4 of every 15 requests for roughly an hour after
the console save. The preflight retries mismatches four times for that reason —
Google never serves a sign-in page for an unregistered URI, so a pass is always
trustworthy while a mismatch may simply be stale. Do not read a single red
sample as a missing registration.

### Ops — Firebase / Google API key HTTP referrers

Customer session is a **localStorage JWT**, not cookies. SameSite is irrelevant
here. After #1058 API-key referrer lockdown, Identity Toolkit calls from the
app origin or `*.firebaseapp.com` must be allowlisted or Google account pick
succeeds while session mint fails. Confirm browser-key HTTP referrer allowlist
includes production/staging app hosts and `https://*.firebaseapp.com/*`, and
that Firebase Auth authorized domains match. Probe Identity Toolkit with a
production `Referer` (allow → non-403 auth error such as
`INVALID_LOGIN_CREDENTIALS`; wrong referer → 403). Receipt on 2026-07-31:
`app.gogocash.co` / `gogocash.co` / `gogocash-7518f.firebaseapp.com` allowed;
`evil.example` and `preview.gogocash.co` blocked on the production browser key
(preview uses the staging key). No secrets in this doc.

## Native

Phone OTP ships via `@react-native-firebase/auth` + committed
`google-services.json` (requires an EAS native rebuild — OTA cannot add the
module). Play Integrity is the default app verification; when it fails
(sideloaded preview APKs, or devices with broken DICE attestation such as
Solana Seeker), `sendNativePhoneOtp` retries once with the browser reCAPTCHA
flow. Web OTP does **not** flow into native SecureStore.

The Expo config must include both `@react-native-firebase/app` and
`@react-native-firebase/auth` whenever native Firebase files are enabled. The
Auth plugin installs iOS reCAPTCHA callback URL schemes and the AppDelegate URL
handler; omitting it sends the Firebase callback into Expo Router as an
unmatched application route. Adding or changing this plugin requires a new
native runtime and EAS build, not only an OTA.

Native Google Sign-In uses `@react-native-google-signin/google-signin`, then
exchanges the Google ID token through **`@react-native-firebase/auth`**
(`GoogleAuthProvider.credential` + `signInWithCredential`) — the same native
Firebase stack as phone OTP and Facebook. Do **not** route native Google through
the Firebase JS SDK: after the #1058 browser-key HTTP referrer lockdown,
Identity Toolkit rejects empty-Referer calls with
`auth/requests-from-referer-<empty>-are-blocked` (seen on TestFlight 0.3.2).

Production OTAs **must** use `eas update --environment production` so
`EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` / `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` from the
EAS production environment are inlined. An OTA without that flag bakes empty
client IDs → a fail-closed `GoogleSignInNotConfiguredError`; it must never open
Safari as an authentication fallback.
Operators must use `npm run mobile:ota:production -- <lane> "message"`; raw
production `eas update` commands bypass source-provenance and identity pins and
are not an approved release path.
The wrapper also proves both production channels are active and each maps only
to its same-named branch before any update is published.

Android production builds additionally require a type-1 OAuth client for
package `co.gogocash.app` bound to the Play App Signing certificate SHA-1.
`ANDROID_APP_SIGNING_CERT_SHA1` pins that public certificate independently, and
the production build validator rejects `google-services.json` when the matching
client is absent. Re-download the file after registering SHA-1 in Firebase.

Auth OTAs must cover every intended lane explicitly. The normal production
channel and Android `production-closed` channel are separate, and an update is
eligible only when its platform and app-version runtime also match the installed
binary.

**Logout:** `clearMobileAppSession` → `signOutFirebaseClient` must tear down
**RNFB**, `GoogleSignin.signOut`, and Facebook `LoginManager.logOut` on native.
Do **not** initialize the Firebase
JS SDK solely for logout when it was never used that session — that path hits
empty-Referer Identity Toolkit after #1058 and can hard-fail logout after a
successful native Google/phone login.
When `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` **and** `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`
are set, the login screen prefers the native SDK on iOS/Android so Safari
never has to resume a Firebase redirect (#1118). WEB alone is not enough —
without the iOS client id the binary lacks `iosUrlScheme` and sign-in fails
closed. Staging/preview/closedtest/beta/gototrack
pin both from the committed staging `GoogleService-Info.plist`. Production
`gogocash-7518f` client IDs must be set on the EAS **production** environment
(not staging IDs in `eas.json`) once production Firebase native files land.
Android Facebook uses `react-native-fbsdk-next`'s Facebook SDK login, converts
its access token with `FacebookAuthProvider.credential`, and completes the
Firebase session through RNFB `signInWithCredential`. RNFB `signInWithPopup`
is not supported for Facebook on Android and must not be reintroduced. The app
manifest removes Meta's process-start initializer; GoGoCash's local Android
bridge runs `sdkInitialize` and `fullyInitialize` only after both legal-consent
boxes pass, or when a durable cleanup marker requires logout recovery. Automatic
app events, advertiser-ID collection, ad permissions, and Privacy Sandbox
permissions remain disabled or removed.

iOS Facebook (owner, 2026-10-19) is Limited Login: `logInWithPermissions(…,
"limited", sha256(rawNonce))`, then the OIDC `AuthenticationToken` (its `nonce`
claim must equal our hash) goes to `FacebookAuthProvider.credential(token,
rawNonce)` — no tracking permission, no Graph access token. The package links on
iOS; its Expo AppDelegate subscriber would start Meta's SDK at every launch
(the FacebookAutoInitEnabled opt-out is gone since FBSDK v9), so
`plugins/withFacebookIosDeferredInit.js` rewrites it at every iOS prebuild and
GoGoCash calls `FBSettings.initializeSDK` only after consent.
`plugins/withFacebookIosLogin.js` writes the Info.plist keys (events, ad id and
auto-init forced off). The button also needs the Meta SDK in the binary
(runtime probe), so iOS binaries up to 1.0.10 never show it. Both platforms are
listed after Apple on iOS (4.8 rail) and need the iOS bundle ID / Android key
hashes registered on the Meta app. The native provider on either platform is
enabled only when `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS`
contains `facebook` and both `EXPO_PUBLIC_FACEBOOK_APP_ID` and
`EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN` are non-empty. Those two values are public
mobile SDK identifiers; the Facebook App Secret must remain only in the
provider consoles. The SDK/config plugin starts runtime `0.6.0`, so it requires
a new native build and cannot be delivered to `0.5.x` binaries by OTA.

**Production Facebook rollout (owner, 2026-10-24).** Production builds turn
native Facebook on from app version **1.0.12**. Order matters, because a 1.0.11
binary links the Meta SDK but lacks the plist/manifest keys:
1. Ship pending JS to 1.0.11 by OTA first (done 2026-10-24, update group
   `fa3f7087-…`): after 1.0.12 lands on main, OTAs target 1.0.12 only.
2. The 1.0.12 PR puts `facebook` on the production allowlist in `eas.json`,
   pins the App ID and client-token SHA-256 in
   `scripts/mobile-production-public-identities.mjs`, and makes both required in
   the OTA preflight (`EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` must be `line,facebook`).
3. After merge, set the EAS **production** env: `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS`
   `line,facebook`, `EXPO_PUBLIC_FACEBOOK_APP_ID`, `EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN`.
   Setting a Meta value BEFORE its digest is pinned blocks every production OTA
   (it did, 2026-10-24).
4. Meta console: iOS bundle `co.gogocash.app`; Android package `co.gogocash.app`
   with the Play app-signing key hash; app Live with Facebook Login on.
5. Update the store declarations (`apps/app/store/{play,ios}`), then build and
   submit 1.0.12 for iOS and Android.

Android LINE Login uses `@xmartlabs/react-native-line` (LINE Android SDK
5.12.0). The access token is exchanged by the existing `POST /auth/line-login`
path — the same one LIFF uses on web. It is enabled only when
`EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line` and
`EXPO_PUBLIC_LINE_CHANNEL_ID` is the LINE **Login** channel id `2009098578`
(not the Mini App LIFF prefix). Mini-app login stays on `LINE_CHANNEL_ID`
(`2008237916` staging / `2008237918` production); the API allowlists both
via optional `LINE_NATIVE_CHANNEL_ID=2009098578`. The channel secret stays
on the API. Runtime `1.0.3` — requires a fresh Android store build.

**Expo 58 and native Firebase on iOS (found 2026-10-19).** React Native
Firebase's plugin inserts `FirebaseApp.configure()` above
`factory.startReactNative(`; Expo 58 moved that call into `SceneDelegate`, so the
plugin warns "Unable to determine correct Firebase insertion point" and skips it.
Without a default app, phone OTP and native Google fail and the Google button
hides itself. `plugins/withFirebaseConfigureIos.js` puts the call back (only when
`GoogleService-Info.plist` is in the build). Under the scene life cycle every
opened URL also reaches the router whatever the AppDelegate returns, so
`app/+native-intent.tsx` drops Firebase's `…://firebaseauth/…` and LINE's
`line3rdp.…` returns. All iOS store builds up to 1.0.7 were SDK 57 and unaffected.

**iOS phone OTP needs the reCAPTCHA Enterprise SDK (found 2026-10-19).** The
Firebase project protects phone auth with reCAPTCHA Enterprise (staging:
`PHONE_PROVIDER` AUDIT, toll-fraud protection, an iOS site key). Firebase iOS 12
then runs the Enterprise check before every send — on real devices too — and
rethrows a missing SDK as `[auth/unknown] The reCAPTCHA SDK is not linked to your
app` ("Could not complete your request"). `plugins/withRecaptchaEnterpriseIos.js`
adds `pod 'RecaptchaEnterprise', '~> 18.9'`. On the simulator a second, local-only
failure follows: no APNs, so Firebase falls back to the browser reCAPTCHA page,
whose Identity Toolkit call carries no `X-Ios-Bundle-Identifier` and the
iOS-restricted API key answers `API_KEY_IOS_APP_BLOCKED` (firebase-ios-sdk #11287).
Test phone OTP on a physical iPhone.

iOS LINE Login (owner, 2026-10-19) uses the same package (LineSDKSwift 5.16)
and the same `POST /auth/line-login` exchange. It is listed after Sign in with
Apple and withdrawn with it (Guideline 4.8 rail). The vendor Expo plugin is not
applied: it anchors on an AppDelegate open-URL override that the Expo 58
template no longer has. `plugins/withLineIosLogin.js` adds the
`line3rdp.$(PRODUCT_BUNDLE_IDENTIFIER)` scheme, the `lineauth2` query and an
AppDelegate `application(_:open:options:)` override (ExpoAppSceneDelegate
forwards scene URLs to it); `app/+native-intent.tsx` stops the return URL from
reaching the router. The button needs the `LineLogin` TurboModule at runtime,
so iOS binaries up to 1.0.10 never show it. Requires a fresh iOS store build
and the iOS bundle ID on LINE Login channel `2009098578`.

Telegram remains web-only/Coming soon on native. `/auth/mobile/init`,
`/auth/mobile/handoff`, `/auth/mobile/callback`, and web `nativeReturn` are
disabled until GoGoCash uses verified HTTPS Universal/App Links or
device-attested initiation; PKCE alone cannot authenticate a custom-scheme
caller. The API's `signInFirebase` already accepts `google.com` tokens.

## MiniPay (web only)

When `window.ethereum.isMiniPay` is true, the customer web app offers **Connect
Wallet** SIWE (`POST /auth/minipay-siwe`) and can show the crypto payout tab.
The server feature is fail-closed: only literal `MINIPAY_ENABLED=true` enables
nonce issuance, SIWE, and new manual payout requests. Existing pending manual
requests remain settleable by an approver; bank and PromptPay are unaffected.

SIWE domain binding uses exact customer origins:

- production compatibility window:
  `app.gogocash.co,beta.gogocash.co,gogocash.co,www.gogocash.co`
- preview: `preview.gogocash.co,app-staging.gogocash.co`

`beta.gogocash.co` is inbound-only during retirement. New SIWE messages,
provider callbacks, and application links use `app.gogocash.co`; remove the
legacy SIWE entry only after host-level traffic proves no in-flight or supported
client still depends on it.

The signed message requires a canonical first line, the same permitted domain
in an HTTPS URI, one unambiguous Version/Chain ID/Nonce/Issued At field, the
configured Celo chain, a fresh server nonce, and atomic replay consumption.
MiniPay auto-login remains frictionless only for an existing wallet account.
An unknown wallet must use the explicit auth surface, submit the age
attestation, and enter the same transactional registration path as every other
verified identity. Native mobile stays Firebase/social only.

## Related

[token-precedence](./token-precedence.md),
[guard-ordering](./guard-ordering.md),
[ota-vs-native](../delivery/ota-vs-native.md)

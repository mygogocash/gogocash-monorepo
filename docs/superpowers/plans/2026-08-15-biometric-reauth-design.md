# Biometric re-auth (Face ID / fingerprint) — custody design

Ticket #1870. Founder said YES at Gate 1 on 2026-08-15. This document is the
design only: **no implementation, no dependency added, no source file touched.**

Biometric unlock changes an auth surface and needs an Info.plist change, so it
cannot ship over OTA and triggers the repo's mandatory security review. Writing
the custody design before the code is the point of this slice.

---

## TL;DR — three findings that change the ticket's premise

**1. No new dependency is needed.** The ticket assumed `expo-local-authentication`.
It is not required. `expo-secure-store@~57.0.1` is already a dependency
(`apps/app/package.json:75`) and already ships the biometric gate:
`requireAuthentication`, `authenticationPrompt`, and `canUseBiometricAuthentication()`
(`node_modules/expo-secure-store/build/SecureStore.d.ts:64,68,151`). The keychain
item itself becomes the gated object — which is strictly safer than reading a
plaintext item after a separate `LocalAuthentication.authenticateAsync()` boolean
returns true. A boolean can be defeated by patching the JS bundle; a keychain ACL
cannot.

**2. `NSFaceIDUsageDescription` is already in the shipping binary, and its text is
wrong.** `app.config.js:367` lists the bare `"expo-secure-store"` plugin, whose
permission plugin unconditionally writes the vendor default string
(`node_modules/expo-secure-store/plugin/build/withSecureStore.js:7,10`):

> `Allow $(PRODUCT_NAME) to access your Face ID biometric data.`

That string is already in every production IPA and it is a poor one — it explains
nothing about why. This is a store-declaration fix we owe regardless of whether
#1870 ships.

**3. The customer session model cannot support per-device revocation today.**
This is the hard finding and section 2 is built around it. There is no
`session_version` for customers — that mechanism exists only for admins
(`apps/api/src/admin/session/admin-session.service.ts:220-221`). The customer
refresh token is a stateless 30-day JWT whose only server-side kill switch is
disabling the entire account. See section 2 for exactly what that means and what
must be built before the biometric toggle is honest.

---

## What the session model actually is (researched, not assumed)

| Fact | Evidence |
| --- | --- |
| Access token: backend JWT, **1 day** | `apps/api/src/auth/auth.service.ts:1519` |
| Refresh token: backend JWT `typ: 'refresh'`, **30 days** | `apps/api/src/auth/auth.service.ts:1539` |
| Both persisted together in one JSON blob | `apps/app/src/auth/session.ts:170` key `gogocash.mobile.session.v1` |
| Native storage is SecureStore, web is `localStorage` | `apps/app/src/auth/session.ts:430-450`, `452-459`, resolved at `543-555` |
| Client auto-rotates on 401 using the stored refresh token | `apps/app/src/api/client.ts:230-283` |
| Refresh only checks signature, `typ`, and `user.disabled` | `apps/api/src/auth/auth.service.ts:1586-1596` |
| Request guard does **no** DB read on the backend-JWT path | `apps/api/src/auth/firebase-auth.guard.ts:74-105` — sets `request['user']` from claims and returns |
| Session teardown chokepoint | `apps/app/src/auth/session.ts:690` `clearMobileAppSession` |
| Auth guard signal for the router | `apps/app/src/auth/useAuthGuardSession.ts:31` |

Two consequences fall straight out of that table and both matter more than any
UI decision in this ticket:

- **A stolen phone with an unlocked screen already has full account access
  today.** The refresh token sits in the keychain under the default
  `WHEN_UNLOCKED` accessibility and the app restores the session with no prompt.
  Biometric unlock is therefore a *real* security improvement, not theatre — but
  only for the local-device threat, and only if the credential is genuinely
  ACL-gated rather than merely hidden behind a JS boolean.
- **We cannot revoke one device.** Disabling the account is the only server-side
  kill, and even that leaves a live access token working for up to 24 hours
  because the guard never re-reads the user row.

---

## 1. What is custodied

**The credential gated by biometrics is the persisted mobile session blob — and
specifically its `refresh_token` field.** Not the access token, not a
biometrics-derived key, not a PIN.

Rationale: `refresh_token` is the only long-lived bearer credential on the
device. The 1-day `access_token` is a derivative — it can always be re-minted
from the refresh token (`apps/app/src/api/client.ts:253`), so gating it alone
buys nothing.

### Where it is stored

The same key, the same store, the same JSON shape as today —
`gogocash.mobile.session.v1` in `expo-secure-store` (`apps/app/src/auth/session.ts:170,430`).
**What changes is the keychain ACL on that item, not its location or its
contents.**

```
setItemAsync(mobileSessionStorageKey, json, {
  requireAuthentication: true,
  authenticationPrompt: <tc("Unlock GoGoCash")>,
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
})
```

Three deliberate choices:

- **`requireAuthentication: true`** — the OS refuses to return the bytes without a
  successful biometric/passcode check. This is why no separate
  `expo-local-authentication` call is needed and why it is *better*: a
  `authenticateAsync() === true` branch is a JS-side decision that a repackaged
  bundle or a Frida hook can flip. A `kSecAccessControl` ACL is enforced by the
  Secure Enclave / Android Keystore. Never write the credential to plain storage
  and check a boolean beside it.
- **`WHEN_UNLOCKED_THIS_DEVICE_ONLY`** — excludes the item from iCloud Keychain and
  from encrypted iTunes/Finder backups. A cashback wallet's refresh token must not
  restore onto a second device from a backup.
- **The gate is a wrapper, not a rewrite.** `createSecureSessionStore(secureStore)`
  (`apps/app/src/auth/session.ts:343`) already takes an injected `SecureStoreLike`
  (`:164-168`). A gated variant supplies the same three methods with options
  bound. Every existing caller — the API client, the auth guard, the teardown
  path — is unchanged. Do not fork the store.

### The asymmetry nobody should discover at runtime

`getItemAsync` prompts on **every read** when `requireAuthentication` is set, and
the shared API client reads the session on **every request**
(`apps/app/src/auth/sharedSessionStore.ts:3-11` memoises the *store*, explicitly
never the *value*). A naive gating of the existing store therefore produces a
Face ID prompt per HTTP call. That is the single most likely way this feature
ships broken.

**Required split.** Two keychain items, not one:

| Item | ACL | Holds | Read frequency |
| --- | --- | --- | --- |
| `gogocash.mobile.session.v1` (existing key, unchanged) | current, ungated | everything **except** `refresh_token` | every request |
| `gogocash.mobile.session.refresh.v1` (new key) | `requireAuthentication: true` | `refresh_token` only | once per app-open, and on 401 rotation |

The ungated item keeps a 1-day access token — a bounded credential — and the
30-day credential is the one behind the prompt. Prompts then occur at app open
and at token rotation (at most daily), which is the intended UX.

**This is a genuine security trade and the founder should see it stated plainly:**
splitting means a stolen unlocked phone still has up to 24 hours of access via
the ungated access token. Gating both items removes that window and costs a
prompt per request, which is unusable. The split is the right call; it is not a
free one.

### The re-enrolment invalidation nobody documents

> "Keys are invalidated by the system when biometrics change, such as adding a
> new fingerprint or changing the face profile. After a key has been invalidated,
> it becomes impossible to read its value."
> — `node_modules/expo-secure-store/build/SecureStore.d.ts:110-112`

So a customer who adds a fingerprint **loses their refresh token permanently**.
Section 4 treats this as a first-class failure mode, not an edge case. It is the
most common real-world path into the fallback and it must land on the sign-in
screen, not on an error.

---

## 2. The revocation order — and why it is currently a lie

### The order at app open

```
1. Read the ungated session item (access_token + profile fields).
   No token at all              -> signed out. Stop. No biometric prompt.
2. hasUsableMobileSessionToken()   (apps/app/src/auth/sessionValidity.ts:7)
   Fails                        -> clearMobileAppSession(). Stop.
3. Feature flag + platform + enrolment check.
   Off / web / unenrolled       -> today's behaviour exactly. Stop.
4. Biometric read of the gated refresh item.
   Any failure                  -> section 4 fallback. NEVER a silent success.
5. FIRST authenticated network call decides.
   401  -> clearMobileAppSession({ expectedAccessToken })  (apps/app/src/api/sharedClient.ts:29)
   403  -> honour it
   428  -> legal re-acceptance recheck  (apps/app/src/legal/legalAcceptanceRecheck.ts)
```

**Step 5 is the whole design.** Biometric success must never be treated as an
authorization result. It is a *decryption* result: it means "the bytes were
released", nothing more. The server verdict on the next request always wins, and
a biometric success followed by a 401 must clear the session exactly as it does
today. Never cache "biometrics passed" as a session state.

### Why the order is not yet honest

The order above is correct and still cannot deliver what a "revoke this device"
promise implies, because the server has nothing to revoke *to*:

- `refreshSession` accepts any correctly-signed `typ: 'refresh'` JWT for a
  non-disabled user (`apps/api/src/auth/auth.service.ts:1586-1596`). There is no
  `jti`, no denylist, no version, no device binding.
- `FirebaseAuthGuard` does not re-read the user row on the backend-JWT path
  (`apps/api/src/auth/firebase-auth.guard.ts:74-105`), so even
  `disabled: true` leaves live access tokens working for up to 24 hours.
- The commented-out `signOut` / revoke path at
  `apps/api/src/auth/auth.controller.ts:809-822` shows this was contemplated and
  never built.
- Customers have no analogue of `session_version`
  (`apps/api/src/admin/session/admin-session.service.ts:220-221`, admin only).

**Stated plainly: today, "revoke my session" for a customer means "disable the
whole account, and wait up to 24 hours."** Biometric unlock does not cause this
gap — it exists right now — but it *advertises* a custody guarantee we cannot
back, and it lengthens the exposure by making a 30-day credential a promoted
product feature rather than an implementation detail.

**Recommendation to the security reviewer: do not sign off the customer-facing
copy until a customer `session_version` exists.** The mechanism already exists in
this codebase for admins and can be ported: a `session_version` on the user
document, minted into both tokens, compared in `refreshSession`, incremented by a
"sign out everywhere" endpoint. That is a separate ticket. The biometric slice
can ship before it — the local-device threat is real and this genuinely improves
it — but only with copy that claims device convenience, never remote revocation.

---

## 3. The consent / terms invariant

### What the gates actually are (both are weaker than the ticket assumes)

**The PDPA analytics consent is not a wall.** `useConsentStore`
(`apps/app/src/pdpa/consentStore.ts:12`) feeds analytics client construction in
`AppProviders` (`apps/app/src/providers/AppProviders.tsx:77-83`). Declining
restricts nothing — and this is a documented, deliberate answer to Apple:
`apps/app/store/ios/DECLARATIONS.md:51-55` tells the reviewer "Either choice
continues; nothing is restricted by declining."

**The terms gate is not a wall either.** `LegalReacceptanceGate`
(`apps/app/src/legal/LegalReacceptanceGate.tsx:259-261`) renders `children`
regardless and overlays a non-blocking notice whose layer is
`pointerEvents: "box-none"` (`:565-573`). Real enforcement is server-side: a 428
on classified operations, which the client turns into a recheck (`:121`).

**The gate that IS a wall is at sign-in.** `CustomerAuthScreen` blocks social
sign-in until the privacy consent and age attestation checkboxes are ticked
(`apps/app/src/screens/CustomerAuthScreen.tsx:696-697,895`).

### The invariant, stated correctly

Because the real wall is at **account creation / first sign-in**, the invariant
is not "biometric unlock must not skip the consent wall" — it is:

> **Biometric unlock is a restore path, never an entry path.** It may only
> re-open a session that was already created through `CustomerAuthScreen`, where
> the consent wall was satisfied. It must never mint, register, or link an
> account, and it must never be reachable when no session exists.

Structurally this is enforced by step 1 of the order in section 2: if no session
item exists, there is nothing to unlock and no prompt is shown. Biometrics can
only ever release bytes that a consented sign-in previously wrote.

Secondary invariant: unlock must not change the terms posture either. It restores
a session; `LegalReacceptanceGate` then evaluates it identically to a cold start,
and a pending 428 still fires on the first classified operation.

### The pin test

`apps/app/src/__tests__/biometric-reauth-consent-invariant.test.ts` (new,
unit config). Source-scan pins in the style of
`apps/app/src/__tests__/security-pentest.test.ts:211-234`, which already pins the
SecureStore contract this way:

1. The biometric module's source contains **no** import from `firebaseLogin`,
   `emailPasswordAuth`, `nativePhoneAuth`, `firebaseSocialAuth`, or any
   `@mobile/auth/*Login*` module — an unlock path that can call a login path can
   create an account.
2. It contains **no** `persistMobileSession(` and **no** `setSessionIfEmpty` —
   unlock reads; it never writes a new session.
3. It contains **no** `buildDemoMobileSession` (`apps/app/src/auth/session.ts:566`) —
   the demo token must never be reachable from a biometric branch.
4. The unlock entry point is unreachable when the session read returns null
   (behavioural: given an empty store, assert zero calls to the SecureStore mock
   with `requireAuthentication: true`).
5. `CustomerAuthScreen`'s consent-gate expressions at `:696-697` and `:895` are
   unchanged by this ticket (source scan asserting both still reference
   `ageAttested` and `privacyAccepted`).

---

## 4. Failure and fallback

**One rule: every failure lands on the normal sign-in screen or on today's
ungated behaviour. There is no state in which the customer is stuck.**

| Case | Detection | Behaviour |
| --- | --- | --- |
| Hardware absent | `canUseBiometricAuthentication() === false` (`SecureStore.d.ts:151`) | Toggle hidden in Account Settings. Never gate the write. Today's behaviour exactly. |
| No enrolment | same call — it returns false when the enrolled method is not sufficiently secure | Same as above. If enrolment is lost *after* enabling, the read fails and falls to the row below. |
| User cancels the prompt | `getItemAsync` rejects | Sign-in screen with the session **left intact**. A cancel is not a logout. Offer "Try again". |
| Repeated biometric failure / OS lockout | `getItemAsync` rejects | Same as cancel. Do not implement our own attempt counter; the OS owns lockout and duplicating it creates a second, wrong policy. |
| **Biometrics re-enrolled → key invalidated** | `getItemAsync` resolves `null` or rejects (`SecureStore.d.ts:110-112`) | **The refresh token is gone forever.** Clear the biometric preference, run `clearMobileAppSession()`, land on sign-in with an explanatory message. This is the most common real path here and it must not read as a bug. |
| Keychain unavailable / SecureStore throws | `createExpoSecureSessionStore` already throws (`apps/app/src/auth/session.ts:437,445`) | Existing fallback at `:550-554` applies. Feature simply does not engage. |
| Web | `Platform.OS === "web"` | Feature does not exist. `createAvailableSessionStore` returns the localStorage store first (`:543-548`), and there is no keychain to gate. Do not ship a WebAuthn variant under the same flag. |
| Expo Go / dev client | vendor warns `requireAuthentication` is unsupported in Expo Go (`SecureStore.d.ts:59-60`) | Flag must be off outside a prebuilt binary, or local dev breaks for everyone. |

**Explicitly refused:** a "biometrics failed, enter your password instead"
in-place unlock. That is a second credential path over the same custodied secret
and it doubles the review surface. Failure goes to `CustomerAuthScreen`, which is
already reviewed, already carries the consent gate, and already handles five
providers.

---

## 5. Disable semantics

Disabling in Account Settings (`apps/app/src/screens/CustomerAccountSettingsScreen.tsx`,
alongside the existing Password / Download my data / Account & deletion sections)
performs, in this order:

1. `SecureStore.deleteItemAsync("gogocash.mobile.session.refresh.v1")` — deletes
   the biometric-gated keychain item. **On iOS this requires a successful
   biometric check to delete an item stored with `requireAuthentication`.** If the
   customer cannot authenticate, the delete cannot complete; in that case fall
   through to a full `clearMobileAppSession()` (`apps/app/src/auth/session.ts:690`),
   which signs them out entirely. A disable request must always end with the
   credential unreachable — signing out is the acceptable worst case, leaving it
   in place is not.
2. Write the preference flag to false (an ordinary ungated SecureStore key, e.g.
   `gogocash.biometric.enabled.v1`, matching the
   `apps/app/src/gototrack/promptSettingsStorage.ts:31` idiom).
3. Re-write the refresh token into the **ungated** session item, restoring
   today's exact behaviour — the customer stays signed in, without the prompt.
   Step 3 is what makes disable a preference change rather than a punishment.

### What "wipes" means concretely — and what it does not

"Wipes" means: the keychain entry is deleted via the platform API, and the
in-memory copy is dropped when the module's reference goes out of scope.

**It does not mean the bytes are forensically erased.** Per the repo mandate
(§8, "never claim forensic erasure on SSD storage"): iOS and Android keychains
sit on wear-levelled flash. A delete unlinks the entry and — on iOS, via
effaceable-storage key destruction — makes it cryptographically unrecoverable in
practice, but we control neither guarantee from JS and must not claim either.
JavaScript strings are immutable and garbage-collected, so we cannot zero the
in-memory copy either.

Correct claim: *"the saved credential is deleted from the device keychain."*
Never: *"securely erased", "unrecoverable", "shredded".*

Also true and worth saying out loud: **disabling biometrics does not revoke
anything server-side.** Per section 2 there is nothing to revoke to. Copy must
not imply otherwise.

---

## 6. Store declarations

### iOS — `NSFaceIDUsageDescription`

Already present in every production IPA with the vendor default string
(`node_modules/expo-secure-store/plugin/build/withSecureStore.js:7`), because
`app.config.js:367` lists the plugin without options. Replace it by passing
`faceIDPermission`:

```js
["expo-secure-store", { faceIDPermission: "<string>" }]
```

Proposed English (Thai in `i18n_keys_needed` — note this string is **not**
`translateCopy`-able; Info.plist localisation is a separate `InfoPlist.strings`
mechanism, so a th-TH device shows English until that is added. Flagged as an
open question):

> "GoGoCash uses Face ID to unlock your saved sign-in so you do not have to sign
> in again."

This is prebuild-time Info.plist. `app.config.js` is **outside this slice's file
ownership** — reported, not edited.

### App Privacy answers this changes

- **Data collection: no change.** Biometric data never reaches the app. iOS
  returns a pass/fail against the Secure Enclave; Android returns a Keystore
  unlock. There is nothing to declare under "Biometrics" in the Data Types
  questionnaire, and declaring it would be wrong.
- **`apps/app/store/ios/DECLARATIONS.md` needs a new section.** The reviewer
  script at `:49-75` walks sign-in end to end. If a build ships with the flag on,
  a reviewer restarting the app will hit a Face ID prompt that the current script
  does not mention, on a simulator where — per the vendor note at
  `SecureStore.d.ts:62` — biometrics are not actually required. Needs: "Biometric
  unlock is off by default; enable it under Profile → Account Settings. It only
  re-opens an existing session and is never required to sign in."
- **Export compliance: unchanged.** Keychain ACLs are OS-standard crypto; the
  existing exempt answer at `DECLARATIONS.md:9-16` still holds.
- **Android:** `expo-secure-store`'s plugin already writes the backup and
  data-extraction rules (`withSecureStore.js:14-30`). No Play Data Safety change —
  no new data type is collected.

---

## 7. Test plan — RED first

Every test below is written and proven failing for the right reason before any
implementation. Unit: `npx vitest run --config vitest.config.ts <file>`.
Render: `npx vitest run --config vitest.render.config.ts <file>`.

Note the standing trap for this feature specifically: app unit tests run in node
with no `localStorage` and no keychain, and a `SecureStore` mock will happily
report success for a gate that does nothing on device. **Behaviour that only
exists on a real device (prompt-on-read, key invalidation on re-enrolment,
delete-requires-auth) cannot be proven by vitest.** Those three need a physical
device pass, listed at the end.

### RED set

1. **`biometric-reauth-consent-invariant.test.ts`** (unit) — the five pins in
   section 3. RED because the module does not exist. This is the pin the ticket
   asks for.
2. **`biometric-session-store.test.ts`** (unit) — the gated store wrapper.
   - Given the flag on and a gated store, `setItemAsync` is called with
     `requireAuthentication: true` and
     `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
   - Given the flag off, the options object is absent — byte-identical to today.
   - `refresh_token` is written to the gated key and is **absent** from the
     ungated blob. (This one is the split from section 1 and is the most
     valuable test in the set.)
3. **`biometric-revocation-order.test.ts`** (unit) — the order from section 2.
   - Biometric read succeeds, first API call returns 401 → `clearMobileAppSession`
     is called with `expectedAccessToken`, and `isAuthed` goes false.
   - No session in the store → the gated read is never attempted (zero calls).
   - Biometric success alone never sets `isAuthed` without a server round trip.
4. **`biometric-fallback.test.ts`** (unit) — one case per row of section 4.
   Cancel and lockout leave the session intact; key-invalidation clears it and
   clears the preference; every path terminates at sign-in, none at an error
   screen.
5. **`biometric-disable.test.ts`** (unit) — the three-step order in section 5,
   including the branch where the gated delete rejects and the code falls through
   to `clearMobileAppSession`.
6. **`biometric-account-settings.render.test.tsx`** (render) — the toggle is
   hidden when `canUseBiometricAuthentication()` is false, hidden on web, hidden
   when the flag is off; and when visible its **painted** box clears
   `MINIMUM_TAP_TARGET = 24` (`apps/app/src/theme/tapTarget.ts:22`), with
   `TAP_TARGET_HIT_SLOP = 10` (`:28`) bringing native to 44. Measure the painted
   box, not the wrapper: react-native-web implements `hitSlop` only on the legacy
   `Touchable`, so on web the painted box *is* the tap target (`:8-10`), and a
   style sitting on a wrapper passes a token check while failing on device.
7. **Extend `mobile-launch-contract.test.ts`** — pin that `app.config.js` passes a
   non-default `faceIDPermission`, in the style of the existing
   `associatedDomains` pin at `:365-372`. Guards against a silent revert to the
   vendor string.

### Cannot be proven in vitest — physical device required

- A prompt actually appears on read (simulators do not enforce it —
  `SecureStore.d.ts:62`).
- Key invalidation after adding a fingerprint / re-enrolling a face.
- Delete-requires-auth on iOS for a `requireAuthentication` item.
- Prompt frequency across a real session — the whole justification for the split
  in section 1. If this is not measured on device, ship the flag off.

---

## 8. Rollout

**Flag: `EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK`.**

The repo's flag contract (`apps/app/src/config/featureFlags.ts:1-21`) is
"enabled unless the literal string `"0"`" — an unset env can never regress an
existing build. **This feature must invert that**, following the GoLink
coming-soon precedent at `:166-168`: default OFF, and only the literal `"1"`
enables it.

Justification: the default-on contract exists so an omitted `ARG` in
`Dockerfile.web.railway` cannot hide a shipped surface. Here the failure mode is
the opposite — an omitted var would ship a biometric gate over a money-path
credential to every customer, on a physical-device behaviour that CI cannot
verify. The GoGoPass beta leak cited in that same comment block is the argument
for default-on; a keychain ACL that can permanently strand a refresh token is the
argument against it. Fail closed.

```
export function isBiometricUnlockEnabled(): boolean {
  return process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK === "1";
}
```

Pin `"1"` on the EAS `development` profile only. `eas.json` and `app.config.js`
are outside this slice's ownership — reported, not edited.

**Why it ships dark:** four of the behaviours that decide whether this is safe
(section 7, "cannot be proven in vitest") are only observable on a physical
device. Shipping the flag off lets the store build carry the Info.plist string and
the native capability while the behaviour is validated on real hardware, and lets
it be enabled without another store review.

**Why this cannot be an OTA update:**

- `NSFaceIDUsageDescription` is written into Info.plist at prebuild by the
  `expo-secure-store` config plugin (`withSecureStore.js:9-13`). OTA ships a JS
  bundle; it cannot alter Info.plist. Same class of constraint the repo already
  documents for `associatedDomains` (`app.config.js:264-270`).
- Setting `requireAuthentication` without the plugin-written key is not a
  degraded experience — on iOS it is an outright rejection.
- The Android manifest backup/data-extraction rules (`withSecureStore.js:14-30`)
  are likewise prebuild-time.

So: store build, then flip the flag. Bear in mind the standing constraint that
Play production submission is currently blocked by the personal-account
closed-test gate, which is policy rather than credentials — sequence the iOS and
Android rollouts independently rather than waiting on a joint release.

---

## 9. Open questions

### For the founder

1. Ship the biometric toggle before customer-side `session_version` exists?
   It genuinely improves the stolen-unlocked-phone case, but until that lands we
   cannot honestly offer "sign out everywhere", and disabling biometrics revokes
   nothing server-side (section 2).
2. Is the 24-hour access-token window acceptable as the price of a usable prompt
   frequency (section 1)? The alternative is a Face ID prompt on every HTTP
   request, which is not shippable.
3. Should re-enrolling a fingerprint silently sign the customer out? The OS
   destroys the key and we cannot prevent it — the only choice is how it is
   explained. Recommended: an explicit "Your biometrics changed, please sign in
   again" screen rather than a bare sign-in screen.
4. Is a Thai `NSFaceIDUsageDescription` needed for launch? It requires
   `InfoPlist.strings` localisation, which `translateCopy` does not cover and
   which no other permission string in this app currently uses. A th-TH device
   would see English until it is added.
5. Should this be offered on Android at all in v1, or iOS-only first? Android's
   `requireAuthentication` prompts on *all* operations including writes
   (`SecureStore.d.ts:56-57`), so the write path needs its own UX pass that iOS
   does not.

### For the security reviewer

6. Is the two-item split (section 1) an acceptable trade, or must both items be
   gated despite the per-request prompt cost?
7. Is `WHEN_UNLOCKED_THIS_DEVICE_ONLY` the right accessibility class, or should
   the credential also require a device passcode to be set
   (`WHEN_PASSCODE_SET_THIS_DEVICE_ONLY`, `SecureStore.d.ts:24`)? The latter is
   stricter but strands anyone who removes their passcode.
8. Does the absence of any customer-side revocation
   (`auth.service.ts:1586-1596`) block this ticket, or is it a separate P0 that
   this ticket merely makes more visible?
9. Should `refreshSession` gain a `jti` + denylist, or should the admin
   `session_version` mechanism
   (`admin-session.service.ts:220-221,361-371`) simply be ported to customers?
   The latter reuses reviewed code and is the recommendation.
10. Is the source-scan pin style of section 3 sufficient to enforce "unlock is
    never an entry path", or does the reviewer want a runtime capability boundary
    (e.g. the biometric module in a directory with an import-lint rule)?
11. Should the biometric preference flag itself be integrity-protected? Today it
    is an ordinary SecureStore boolean; on a rooted device it can be flipped to
    false, downgrading to today's ungated behaviour. Arguably acceptable, since
    that is exactly today's posture — but it should be a stated acceptance, not
    an oversight.

---

## Explicitly out of scope

- Any source change. This slice is the document.
- Adding `expo-local-authentication` — see the TL;DR; it is not needed and adds a
  weaker JS-boolean gate over the ACL we already have.
- A biometric gate on individual money actions (withdraw, payout-method change).
  Different threat, different design, different ticket.
- Web / WebAuthn.
- Customer `session_version`. Named as a prerequisite for the copy, designed
  elsewhere.

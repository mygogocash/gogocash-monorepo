---
type: Runbook
title: App Store review
description: iOS 1.0.4 is live and 1.0.7 (31) is in TestFlight with Sign in with Apple; the developer-information update is in flight, so check ASC agreements before submitting.
tags: [audience:internal, delivery, ios, app-store]
timestamp: 2026-09-03T14:10:00+07:00
---

# App Store review

Canonical paste kit: [apps/app/store/ios/DECLARATIONS.md](../../apps/app/store/ios/DECLARATIONS.md).
Recovery plan (historical): [docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md](../../docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md).
Never put demo passwords in git, chat, or EAS JSON.

## Current provider state (2026-09-03)

- Bundle: `co.gogocash.app`
- App Store Connect status: **iOS 1.0.4 Ready for Distribution** — that is what is live
- **1.0.7 (31)** uploaded to ASC 2026-09-03, in TestFlight, not yet submitted for review
- Do **not** treat review as still open; further binary uploads are normal release work, not a resubmit of the 0.7.0 review thread

Account Holder still must accept any new **Apple Developer Program License Agreement** banner before updating existing apps or submitting new ones.

### BLOCKER — agreements are `Pending (New Legal Entity)` (2026-09-03)

**Do not submit for review until the Free Apps Agreement reads `Active`.**
Verified in ASC → Business on 2026-09-03:

| Agreement | Effective | Status |
| --- | --- | --- |
| Free Apps Agreement | Sep 2, 2026 – Jul 29, 2027 | **Pending (New Legal Entity)** |
| Paid Apps Agreement | — | **Pending (New Legal Entity)** |

The live 1.0.4 is riding the **old individual entity's** agreement. The new
organization entity has no active agreement, so a new submission can stall on
paperwork that has nothing to do with the binary.

**Free Apps is the one that gates this app.** Production ships
`EXPO_PUBLIC_ENABLE_GOGOPASS=0`, so there is no in-app purchase and Paid Apps is
not required yet — it becomes required before any paid feature ships. Do not let
Paid Apps block a free-app release.

Remedy, Account Holder only. The page changes as Apple processes, so read the
**action column** rather than assuming a step is yours:

1. **Legal entity information** — done 2026-09-03. ASC first showed *"To offer
   apps or other in-app purchases, you must update your legal entity information
   prior to signing the Paid Apps Agreement"* with an **Edit Legal Entity** link;
   that banner cleared once the entity was complete. D-U-N-S `94792885` and the
   registered address are on file.
2. **Free Apps Agreement** — offers **no action link**. There is nothing to sign;
   activation is Apple-side while the entity migration completes. Re-check
   periodically. This is the one that gates a free-app release.
3. **Paid Apps Agreement** — offers **View and Agree to Terms** once the legal
   entity is complete. Not required for this app today
   (`EXPO_PUBLIC_ENABLE_GOGOPASS=0`, no in-app purchase), and signing it does
   **not** activate Free Apps. Required before any paid feature ships, and it
   additionally needs banking and tax details to reach `Active`.
4. Submit only when **Free Apps** reads `Active`.

The trap is assuming the actionable row is the blocking row. Paid Apps is the one
with a button and the one you do not need; Free Apps is the one you need and the
one you cannot act on.

**All three migration symptoms are one root cause.** The *Developer Information
Update In Process* banner on the Apps list, the App Store "Developer" name still
reading `Kunanon Jarat`, and these pending agreements are the same in-flight
individual → organization change. Apple Developer → Membership details already
shows entity name **GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP**, Team ID
`N66J8AA6TA`, enrolled as **Organization** — the developer account migrated
cleanly and ASC is the half still catching up. The seller name most likely
resolves as a consequence of signing rather than independently, so do **not**
open a support ticket for the name; work the agreement and re-check.

TestFlight testing is unaffected by any of this. Device verification can and
should proceed in parallel — a failure there needs a new build regardless, so
finding it during the agreement wait is free.

### Membership expiry — this lapsing invalidates everything

From Apple Developer → Membership details, checked 2026-09-03:

| Item | Date | Note |
| --- | --- | --- |
| Membership renewal | **2026-07-30 → July 30, 2027** | **Auto-renew is OFF** |
| Distribution certificate `3940BB9D…` | Sep 3, 2027 | issued 2026-09-03 |
| Provisioning profile `8492KD9224` | Sep 3, 2027 | issued 2026-09-03 |

A lapsed membership removes the apps from the App Store and invalidates every
certificate and profile — the same recovery documented below, except with the
app delisted while it runs. The membership expires **before** the certificate,
so July 2027 is the real deadline. Either enable auto-renew or hold a calendar
reminder well ahead of it.

## What Apple rejected, and what we answered (shipped)

| Date | Guideline | Cause | Answer on the approved resubmit |
| --- | --- | --- | --- |
| 2026-08-13 | 4.8, 5.1.2(i) | Google without Apple; cookie wording on native consent | 0.7.0 (20) hides third-party social; consent copy has no cookie language. OS permission matrix (ATT = Watch only; PDPA ≠ OS): [system-consent](../compliance/system-consent.md) |
| 2026-08-16 | 2.1(a) | Could not sign in. Screenshot is email form, boxes unchecked, Sign in disabled | ASC **Sign-in required** on. Demo user `appstore-review@gogocash.co` (Thai market). Notes tell reviewer to tick **both** legal boxes, then email (not phone OTP, not Apple/Google) |
| 2026-08-16 | 4.1(b) | Template: resembles GoGoCash without authorization | Resolution Center reply: we **are** GoGoCash (`co.gogocash.app`, gogocash.co). Company registration PDF attached. Operator Kunanon Jarat |
| 2026-08-22 | — | Resubmit after 2.1 + 4.1 answers | Submission `64251591-0394-46a3-a9d5-10d3111b83bd` / binary **0.7.0 (20)** went to Waiting for Review, then approved into **1.0 Ready for Distribution** |

The public 1.0 binary does **not** show Sign in with Apple or Google. Keep reviewer notes aligned with the binary that is actually live.

## Next IPA

**Option A is live as of 2026-09-03.** Apple accepted the company entity, the
Identifiers page loads, and the founder enabled **Sign In with Apple** on
`co.gogocash.app`. `appleSignInEntitlementEnabled = true` in
`apps/app/app.config.js`, app version bumped to **1.0.7** — the entitlement is
compiled into the binary while `extra.appleSignInEntitlementEnabled` rides the
OTA payload, so the two must not share a runtime with a 1.0.6 binary signed
without it. Restoring Apple restores Google on iOS; they are coupled by
Guideline 4.8.

**Push Notifications is also enabled on the App ID, and had to be.** Not a
change of heart on shipping push — a signing prerequisite. `expo-notifications`
sits unconditionally in the `app.config.js` plugins array and writes
`aps-environment` into every IPA from `1.0.5` onward, with no strip-plugin to
undo it. Without the capability the profile omits it, the binary claims an
entitlement the profile does not grant, and the build fails to SIGN. That is the
real cause of iOS `1.0.5 (30)` erroring, not the build profile it used; plain
`production` would have failed identically.

Push still ships dark: `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS` stays `"0"` on
store profiles and `PUSH_ENABLED` gates the server. Build plain `production` for
the store — `production-push-internal` is the dogfood channel and carries the
client flag on. See [push-notifications-rollout](../../docs/push-notifications-rollout.md).

**`eas credentials -p ios` is not optional.** Enabling the capability does not
update an existing provisioning profile. A stale profile fails to SIGN and
reports a missing entitlement rather than a missing console setting.

## The org migration replaced the signing identity, not just the capabilities

Budget for four artifacts, not one checkbox. Migrating the Apple account from
the individual **Kunanon Jarat** team to **GOGO HOLDING (THAILAND) LIMITED
PARTNERSHIP** kept the Team ID string `N66J8AA6TA` but replaced the signing
identity underneath it. Everything derived from that identity stopped being
valid, silently:

| Artifact | Before | After |
| --- | --- | --- |
| Program License Agreement | issued 2026-08-18, unaccepted | accepted 2026-09-03 |
| Sign In with Apple | unreachable | enabled |
| Push Notifications | unreachable | enabled (signing prerequisite) |
| Distribution certificate | `39176EA7…` | `3940BB9D…` |
| Provisioning profile | `962DLPWUT7` | `8492KD9224` |

**`0/1 Distribution Certificates are currently valid` is the diagnostic**, and it
only appears under `eas credentials -p ios` → **Distribution Certificate: Use an
existing one**. Nothing else surfaces it. The credentials summary still printed
the dead certificate with a future `Fri, 30 Jul 2027` expiry, so expiry is not
the signal and reusing it is not an option — a new one must be generated.

The tell is a malformed team field on the stale record:

```
Distribution Certificate → Apple Team   N66J8AA6TAN66J8AA6TA    (doubled, pre-migration)
Provisioning Profile     → Apple Team   N66J8AA6TA (GOGO HOLDING … (Company/Organization))
```

Recovery order, all inside `eas credentials -p ios` → **production** →
**Build Credentials**:

1. **Provisioning Profile: Delete one from your project** — removes the stale profile
2. **Distribution Certificate: Add a new one to your account** → generate, then
   answer yes to *"use the new Distribution Certificate"*
3. Answer yes to *"Generate a new Apple Provisioning Profile"*

Do **not** pick **All** first. It walks every credential offering to recreate
each, so declining a new certificate is read as *"then supply your own"* and it
prompts for a `.p12` path — a private signing key that does not exist locally
and must never be placed in the repo. Do not pick **Add a new one** for a
certificate that is genuinely valid either; Apple caps distribution
certificates, and revoking one invalidates every profile signed against it.

First green result: EAS build `33579f00-c93c-4aea-9a20-a71c51cf1a17` —
**1.0.7 (31)**, profile `production`, commit `79c1250d`, FINISHED 2026-09-03.
The first iOS binary carrying Sign in with Apple, and the first `1.0.5`-or-later
iOS build to sign at all.

Both new artifacts expire **`Fri, 03 Sep 2027`**. An expired distribution
certificate blocks all builds exactly the way this invalid one did.

Firebase prod `gogocash-7518f` already has Apple IdP **Enabled**. Staging
`gogocash-staging` does not — enable it only if SIWA is wanted on
`preview` / `closedtest`. The Services ID field stays blank; no Services ID,
Key ID, .p8, or Team ID is needed for the native iOS flow.

Historical, while Identifiers were down:

- iOS **0.9.0 (22)** / **(23)** ERRORED: App Store profile
  `*[expo] co.gogocash.app AppStore 2026-07-30T16:31:53.666Z` missing
  Sign In with Apple / `com.apple.developer.applesignin`
- iOS **1.0.2 (27)** `99407b49-dba8-40d3-85ca-0d41532879f4` **FINISHED**
  with entitlement **off** (current store path)
- iOS **1.0.5 (30)** `a133e2f4-17e1-4a37-a444-3c43aec3d885` **ERRORED**
  (2026-09-02): the same App Store profile missing Push Notifications /
  `aps-environment`. Founder: do **not** enable Push on Identifiers until
  company verification finishes. Park iOS APNs. Android-internal dogfood
  does not need this Apple capability.

Remaining sequence for the 1.0.7 SIWA IPA:

1. ~~Apple Developer → Identifiers → `co.gogocash.app` → enable **Sign In with Apple**~~ — done 2026-09-03
2. ~~Flip `appleSignInEntitlementEnabled` to `true` and bump `version` to 1.0.7~~ — done
3. ~~Review notes switch to the Apple-first-then-Google block in `DECLARATIONS.md`~~ — done
4. `eas credentials -p ios` so the App Store profile picks up the capability
5. New `eas build --platform ios --profile production` that **FINISHED** (not `production-push-internal` — Push is still parked)
6. Device-verify Sign in with Apple, including **Hide My Email**, per [APPSTORE_LAUNCH](../../docs/APPSTORE_LAUNCH.md)
7. Check for an unaccepted **Apple Developer Program License Agreement** banner — it silently blocks submission

Tickets: GitHub #2027 / Linear GGC-277.

See [auth-providers](../identity/auth-providers.md).

## Reviewer mailbox

- App Store: `appstore-review@gogocash.co` (Workspace alias on `info@gogocash.co` is mail only)
- Play Store: `playstore-review@gogocash.co` — **different form**, see [play-production-access](./play-production-access.md)

Passwords live only in the store consoles.

---
type: Runbook
title: App Store review
description: GoGoCash iOS is public on the App Store; retain 2.1/4.1 review history, and both Sign in with Apple and the APNs signing capability are enabled on the App ID for the 1.0.7 IPA.
tags: [audience:internal, delivery, ios, app-store]
timestamp: 2026-09-03T11:05:00+07:00
---

# App Store review

Canonical paste kit: [apps/app/store/ios/DECLARATIONS.md](../../apps/app/store/ios/DECLARATIONS.md).
Recovery plan (historical): [docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md](../../docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md).
Never put demo passwords in git, chat, or EAS JSON.

## Current provider state (2026-08-24)

- Bundle: `co.gogocash.app`
- ASC version record: **1.0**
- App Store Connect status: **Ready for Distribution** — iOS **1.0 is public**
- Founder receipt: App Store Connect → Apps → GoGoCash shows green **iOS 1.0 Ready for Distribution** (2026-08-24)
- Do **not** treat review as still open; further binary uploads are normal release work, not a resubmit of the 0.7.0 review thread

Account Holder still must accept any new **Apple Developer Program License Agreement** banner before updating existing apps or submitting new ones.

## What Apple rejected, and what we answered (shipped)

| Date | Guideline | Cause | Answer on the approved resubmit |
| --- | --- | --- | --- |
| 2026-08-13 | 4.8, 5.1.2(i) | Google without Apple; cookie wording on native consent | 0.7.0 (20) hides third-party social; consent copy has no cookie language |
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

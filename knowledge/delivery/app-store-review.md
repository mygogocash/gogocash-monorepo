---
type: Runbook
title: App Store review
description: GoGoCash iOS is public on the App Store; retain 2.1/4.1 review history and the Identifiers signing blocker (Sign in with Apple and Push Notifications) for the next IPA.
tags: [audience:internal, delivery, ios, app-store]
timestamp: 2026-08-27T08:45:00+07:00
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

**Option B still required (live check 2026-08-26/27):** keep
`appleSignInEntitlementEnabled = false` in `apps/app/app.config.js`. Auth
surface matches public 1.0 — phone + email only; Apple and Google stay
coupled-off. Do **not** flip the flag or cut a SIWA IPA until Identifiers
can enable Sign In with Apple on `co.gogocash.app`.

**Apple org enrollment is the blocker, not the app.** Checked Apple
Developer as Kunanon Jarat:

- Team **GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP (Pending)** —
  enrollment ID `4J79CNBTJZ` — *Your enrollment is being processed.*
- Individual team **Kunanon Jarat** (`N66J8AA6TA`) — *We're processing
  your membership migration from an individual to an organization.
  Membership benefits are temporarily disabled.*
- Certificates, Identifiers & Profiles: *Unable to find a team* for both
  `4J79CNBTJZ` and `N66J8AA6TA`. The SIWA checkbox is unreachable.

Firebase prod `gogocash-7518f` already has Apple IdP **Enabled** (inert until
the IPA carries the entitlement). Staging does not.

**Option A still fails to sign** while Identifiers are down. Historical:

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

When Identifiers loads:

1. Apple Developer → Identifiers → `co.gogocash.app` → enable **Sign In with Apple** and, separately, **Push Notifications** (only when iOS push is unparked)
2. `eas credentials -p ios` so the App Store profile includes those capabilities
3. Flip `appleSignInEntitlementEnabled` to `true` (Apple+Google coupled, Guideline 4.8)
4. New `eas build --platform ios --profile production` that **FINISHED**
5. Review notes switch to the “Next IPA” Apple-first-then-Google block in `DECLARATIONS.md`

Do not email Apple Support unless enrollment was submitted 2+ weeks ago.
Typical remaining wait is 1–4 weeks. Tickets: GitHub #2027 / Linear GGC-277.

See [auth-providers](../identity/auth-providers.md).

## Reviewer mailbox

- App Store: `appstore-review@gogocash.co` (Workspace alias on `info@gogocash.co` is mail only)
- Play Store: `playstore-review@gogocash.co` — **different form**, see [play-production-access](./play-production-access.md)

Passwords live only in the store consoles.

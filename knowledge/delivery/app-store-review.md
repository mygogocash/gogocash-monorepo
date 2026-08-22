---
type: Runbook
title: App Store review
description: Live iOS review status, 2.1 demo login, 4.1 ownership reply, and the Sign in with Apple signing blocker.
tags: [audience:internal, delivery, ios, app-store]
timestamp: 2026-08-22T00:00:00+07:00
---

# App Store review

Canonical paste kit: [apps/app/store/ios/DECLARATIONS.md](../../apps/app/store/ios/DECLARATIONS.md).
Recovery plan: [docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md](../../docs/superpowers/plans/2026-08-22-ios-app-review-2-1-4-1.md).
Never put demo passwords in git, chat, or EAS JSON.

## Current provider state (2026-08-22)

- Bundle: `co.gogocash.app`
- ASC version record: **1.0**
- Binary in review: **0.7.0 (20)** — EAS `228adb1f-46e9-4fc4-bec6-8b5d941dc382`, git `ebe0fb95`
- Submission: `64251591-0394-46a3-a9d5-10d3111b83bd`
- Status: **Waiting for Review** (founder submitted 2026-08-22 after 2.1 + 4.1 answers)
- Do **not** upload a new IPA while this review is open

## What Apple rejected, and what we answered

| Date | Guideline | Cause | Answer on this resubmit |
| --- | --- | --- | --- |
| 2026-08-13 | 4.8, 5.1.2(i) | Google without Apple; cookie wording on native consent | 0.7.0 (20) hides third-party social; consent copy has no cookie language |
| 2026-08-16 | 2.1(a) | Could not sign in. Screenshot is email form, boxes unchecked, Sign in disabled | ASC **Sign-in required** on. Demo user `appstore-review@gogocash.co` (Thai market). Notes tell reviewer to tick **both** legal boxes, then email (not phone OTP, not Apple/Google) |
| 2026-08-16 | 4.1(b) | Template: resembles GoGoCash without authorization | Resolution Center reply: we **are** GoGoCash (`co.gogocash.app`, gogocash.co). Company registration PDF attached. Operator Kunanon Jarat |

This IPA does **not** show Sign in with Apple or Google. Review notes that tell Apple to tap Apple will fail 2.1 again.

## Next IPA (blocked)

iOS **0.9.0 (22)** (`6c4d2f8a-37a3-43a5-9759-afdebf92fd7e`) **ERRORED**: App Store profile missing Sign In with Apple / `com.apple.developer.applesignin`. Current source sets `ios.usesAppleSignIn: true`.

Before any 0.9.0 iOS submit:

1. Apple Developer → Identifiers → `co.gogocash.app` → enable **Sign In with Apple**
2. New `eas build --platform ios --profile production` that signs
3. Review notes switch to the “Next IPA” Apple-first-then-Google block in `DECLARATIONS.md`

See [auth-providers](../identity/auth-providers.md).

## Reviewer mailbox

- App Store: `appstore-review@gogocash.co` (Workspace alias on `info@gogocash.co` is mail only)
- Play Store: `playstore-review@gogocash.co` — **different form**, see [play-production-access](./play-production-access.md)

Passwords live only in the store consoles.

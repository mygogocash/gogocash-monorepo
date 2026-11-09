---
type: Policy
title: PDPA consent
description: Dismissal is per-install, stored client-side, and must not reappear on session expiry. The web shows an in-app banner; the phone apps show a system alert after the ATT launch prompt.
tags: [audience:internal, compliance]
timestamp: 2026-11-09T00:00:00Z
---

# PDPA consent

## Where the question is asked

| Platform | Surface | When |
| --- | --- | --- |
| Web | In-app banner (`CustomerCookieConsentBanner`) | First visit, until a choice is saved |
| iOS and Android | System alert (`apps/app/src/pdpa/nativeConsentAlert.ts`, mounted by `NativeConsentAlertPrompt`) | Each launch until a choice is saved, while the app is active, after one settle window of one second; on iOS only after the ATT launch prompt has stopped |

The phone alert asks the same question as the banner, with the same two
answers, worded for the phone: "Essential only" and "Allow analytics". Neither
button is styled as cancel or destructive. On Android the alert cannot be
cancelled, so a tap outside it or the Back key cannot skip the choice. The
alert has no link and never names cookies. Privacy settings stay at
`/privacy-center`.

- The alert is shown at most once per app run. A provider remount does not show it again.
- A choice counts as saved only after the server confirms its audit row. If the
  save fails, a second alert says so, and it cannot be cancelled on Android. It
  offers two buttons: "Try again", which shows the question again, and "Not now".
  Nothing is marked as answered until a save succeeds.
- "Not now" closes the alert and records nothing (founder decision, 9 Nov 2026,
  "Yes, ask later"). The install stays undetermined and analytics stays off, which
  is the privacy-safe default. No referral step is reported for it, the app run
  does not ask again, and the next launch asks again.
- If the app closes before a choice is saved, the next launch asks again.
- The audit row names the wording the person saw: `banner accept (web)` on the
  web, `system alert accept (app)` on the phones.

## Storage

| Platform | Where |
| --- | --- |
| Native | `expo-secure-store`, key `pdpa_consent_banner_dismissed_v1` |
| Web | `localStorage` |

Implementation: `apps/app/src/pdpa/cookieConsentStorage.ts` (storage),
`apps/app/src/pdpa/consentChoice.ts` (saving a choice, shared by both surfaces),
and `apps/app/src/pdpa/nativeConsentAlert.ts` (the phone alert). The storage
key and its lifetime are the same on every platform.

## Lifetime rule

Once a choice is saved, never ask again on this install until storage is
cleared. Until then (for example after "Not now" on the save-failed alert), the
phones ask again at the next launch.

**Not on auth session expiry.** A user logging out and back in must not see the
banner again — consent is a device-level decision, not a session-level one.
Re-prompting on session change is a bug, and an annoying one.

## Account linkage

The app sends the stable per-install `X-PDPA-Consent-ID` on every real session
exchange: Firebase login/register, MiniPay SIWE, Telegram Login Widget,
Telegram Mini App, and LINE. After successful authentication the API awaits an
idempotent `(userId, consentId, ACCOUNT_LINK)` upsert. A failed link is logged
without identifiers and never turns a valid authentication into a failure. The
auth response waits no more than 750 ms for this best-effort write.

Existing sessions self-heal through authenticated
`POST /pdpa/consent/account-link`. The API derives the account only from the
verified bearer-token subject and the install only from the consent header; it
does not accept either identity from the request body. The root bridge attempts
once per account session token, tries again only after a token refresh, never
polls, and re-checks session ownership before sending so an account switch
cannot link the prior account. This is a repair of known local evidence, not an
inferred historical backfill.

## Related

[data-rights](./data-rights.md) — the accept action's audit trail is still incomplete.

[system-consent](./system-consent.md) — OS permissions (push, camera/photos, ATT,
Usage Access). Orthogonal layer: never mix PDPA copy with OS permission prompts.
The phone alert is an app alert, not a permission, and it waits for the ATT
prompt to settle first; native must never say “cookies.”

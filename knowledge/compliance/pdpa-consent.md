---
type: Policy
title: PDPA consent banner
description: Dismissal is per-install, stored client-side, and must not reappear on session expiry.
tags: [audience:internal, compliance]
timestamp: 2026-08-12T00:00:00Z
---

# PDPA consent banner

## Storage

| Platform | Where |
| --- | --- |
| Native | `expo-secure-store`, key `pdpa_consent_banner_dismissed_v1` |
| Web | `localStorage` |

Implementation: `apps/app/src/pdpa/cookieConsentStorage.ts`.

## Lifetime rule

Show **once per install**, until storage is cleared.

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
Usage Access). Orthogonal layer: never mix PDPA banner copy with system dialogs;
native must never say “cookies.”

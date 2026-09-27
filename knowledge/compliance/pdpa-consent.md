---
type: Policy
title: PDPA consent banner
description: Native asks through the OS alert, web through the banner; dismissal is per-install, stored client-side, and must not reappear on session expiry.
tags: [audience:internal, compliance]
timestamp: 2026-09-27T00:00:00Z
---

# PDPA consent banner

## Surfaces

Owner decision 2026-09-27.

| Platform | Prompt | Code |
| --- | --- | --- |
| iOS / Android | OS-native alert (RN core `Alert.alert`): "Allow analytics" / "Essential only" / "Privacy Notice" | `useNativeConsentAlert` called from Home (`apps/app/src/pdpa/useNativeConsentAlert.ts`); pure rules in `nativeConsentAlert.ts` |
| Web | In-app banner, unchanged | `CustomerCookieConsentBanner` (renders nothing on native) |

Native alert text (English; TH and VI come from the reviewed catalogue):

- Title: "We use in-app analytics to improve GoGoCash."
- Body: "Analytics stays off unless you allow it. We never sell your data to
  data brokers." (`NATIVE_CONSENT_ALERT_MESSAGE`). No cookie wording, no
  "does not track", and no pointer to Consent Preferences.
- Buttons: "Allow analytics", "Essential only", "Privacy Notice". All three are
  plain buttons: none is the cancel button or the preferred one.

Native alert rules:

- Shown once Home's first load settles, on a focused Home, after consent
  storage is hydrated (a policy-stale record is cleared before the dismissed
  flag is read). It waits while anything else is on screen
  (`consentPromptBlockers.ts`): the app-open popup, the Terms re-acceptance
  notice (and any Terms status fetch in flight after sign-in), the Welcome
  screens (`/onboarding`), sign-in (`/login`), "You're in" (`/welcome`), the
  guest "How cashback works" sheet and the push pre-prompt sheet.
- "Allow analytics" / "Essential only" POST `/pdpa/consent` with method
  `IN_APP_ONBOARDING` (consent text names `native-alert-ios` /
  `native-alert-android`), then save locally, then mark the prompt dismissed
  (`consentDecision.ts`). Allow grants product analytics only; marketing is
  never granted on native, and on iOS it would also need ATT granted
  (`resolveNativeMarketingAllowed`).
- A failed save never dismisses. A second alert says "We could not save your
  choice. Check your connection and try again." with two buttons:
  - "Try again" asks the same question again.
  - "Not now" leaves the choice pending. Nothing is recorded, analytics stays
    off (fail closed), and the prompt stays away for the rest of this session
    so Home is usable offline or while `/pdpa/consent` is failing. It asks
    again next session.
- "Privacy Notice" records nothing, opens `/privacy-notice`, and the alert
  returns the next time Home is focused.
- The Android dialog is non-cancelable; a defensive dismiss leaves the
  decision pending.
- A Privacy Center save on native retires the prompt (marks it dismissed) only
  when the server audit write (`POST /pdpa/consent`, method `PRIVACY_CENTER`)
  succeeded (`savePrivacyCenterConsent`). A save that only reached the device
  still applies locally, and the prompt asks again on Home. Web keeps its
  banner behaviour. The Privacy Center is reachable only when signed in (the
  profile menu row) or by deep link (`gogocash://privacy-center`), which is why
  the alert does not point anyone to it.
- A deep-link launch that never reaches Home is not asked, so analytics stays
  off until it does.
- `CONSENT_POLICY_VERSION` was not bumped for this change: decisions recorded
  through the banner stand.
- The alert never reads or requests ATT; ATT stays in front of the rewarded-ad
  Watch only ([system-consent](./system-consent.md)).

On-device receipt: `apps/app/.maestro/flows/consent-prompt-no-cookie-language.yaml`.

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

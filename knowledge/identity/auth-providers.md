---
type: Policy
title: Auth providers
description: What sign-in is offered, what is hidden, and how /login creates accounts.
tags: [audience:internal, identity]
timestamp: 2026-07-27T00:00:00Z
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

> **Correction, 2026-07-26.** This concept originally said Facebook was
> *removed* and Telegram was *hidden* — copied from `AGENTS.md`, which was not
> updated when both were **re-enabled on 2026-07-22** (`920862e8` / `ba53d57d`,
> "enable Telegram + Facebook sign-in (second social row)"). The code comment in
> `backendIntegrationScope.ts` records the re-enable explicitly.

Telegram runs a full Login Widget flow in `CustomerAuthScreen`, backed by
`log-in/telegram`, `log-in/telegram-miniapp`, and `check-account-telegram/:id`
on the API.

## Native

Phone OTP ships via `@react-native-firebase/auth` + committed
`google-services.json` (requires an EAS native rebuild — OTA cannot add the
module). Play Integrity is the default app verification; when it fails
(sideloaded preview APKs, or devices with broken DICE attestation such as
Solana Seeker), `sendNativePhoneOtp` retries once with the browser reCAPTCHA
flow. Web OTP does **not** flow into native SecureStore.

Native Google Sign-In uses `@react-native-google-signin/google-signin` and is
present but **dormant**: empty
`EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` / `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` produce
a coming-soon toast. The API's `signInFirebase` already accepts `google.com`
tokens, so no API change is needed — only founder OAuth setup and a rebuild.

## Related

[token-precedence](./token-precedence.md),
[ota-vs-native](../delivery/ota-vs-native.md)

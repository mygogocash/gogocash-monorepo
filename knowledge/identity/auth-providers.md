---
type: Policy
title: Auth providers
description: What sign-in is offered, what is hidden, and what was removed.
tags: [audience:internal, identity]
timestamp: 2026-07-26T00:00:00Z
---

# Auth providers

## Web (`/login`)

- Firebase **phone OTP** (`EXPO_PUBLIC_FIREBASE_*`, reCAPTCHA, authorized domains)
- Firebase **social**: Google, Apple, X, Microsoft, LINE — via `firebaseSocialAuth.ts`

| Provider | Status |
| --- | --- |
| Facebook | **Removed** |
| Telegram | **Hidden** in backend scope (`resolveAuthSocialProviders`) |

Account-link UI hides **Apple** and **X** when those providers are not offered.

## Native

**Real phone OTP is not shippable yet.** `expo-firebase-recaptcha` pulls
`expo-firebase-core`, which **breaks Gradle on Expo SDK 57**. The migration path
is `@react-native-firebase/auth` plus `google-services.json` plus an EAS rebuild
— OTA cannot add native modules.

Until then, device demos use JWT inject or the auth callback. Web OTP does
**not** flow into native SecureStore.

Native Google Sign-In is present but **dormant**: empty
`EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` / `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` produce
a coming-soon toast. The API's `signInFirebase` already accepts `google.com`
tokens, so no API change is needed — only founder OAuth setup and a rebuild.

## Related

[token-precedence](./token-precedence.md),
[ota-vs-native](../delivery/ota-vs-native.md)

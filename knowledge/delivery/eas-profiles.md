---
type: Environment
title: EAS build profiles
description: Which profile targets which API, the SDK pin on dev, and the iOS credentials blocker.
tags: [audience:internal, delivery, mobile]
timestamp: 2026-07-26T00:00:00Z
---

# EAS build profiles

Native iOS and Android ship through **EAS Build**, never Railway.

| Profile | Targets |
| --- | --- |
| `development` | `api.dev.gogocash.co` |
| `preview` | staging — the profile whose APK must carry `GototrackMonitorService` |
| `production` | production API |

## SDK pin

The **`dev` branch is on Expo SDK 57.** Rebuild the dev client after any SDK or
native plugin bump — a stale dev client against a bumped SDK fails in ways that
look like application bugs.

SDK 57 is also why native phone OTP is blocked: `expo-firebase-recaptcha` pulls
`expo-firebase-core`, which breaks Gradle there. See
[auth-providers](../identity/auth-providers.md).

## ⚠️ iOS is blocked on an interactive step

**iOS internal distribution needs `eas credentials` run interactively** before
any CI iOS build can succeed. This cannot be automated away — a human has to sit
through it once. Plan iOS work around that, rather than discovering it mid-release.

## Inlined at build time

`EXPO_PUBLIC_*` values are baked into the binary by EAS. Changing an API URL
means a **rebuild**, not a republish. See [ota-vs-native](./ota-vs-native.md).

---
type: Policy
title: Platform detection support
description: Android uses UsageStats only. Notification listener matching is not implemented.
tags: [audience:internal, gototrack, mobile]
timestamp: 2026-07-26T00:00:00Z
---

# Platform detection support

## Android (MVP)

**UsageStats + `GototrackMonitorService`** (`modules/gototrack-detector`).

**`NotificationListenerService` is not implemented.** Notification listener
matching is unsupported and the settings UI marks it as such. Do not block work
on granting listener permission — it does nothing.

Requires:
- Usage Access granted by the user (cannot be granted remotely)
- `POST_NOTIFICATION` re-granted after Android OS updates
- `GototrackMonitorService` present in the **installed APK** — this is native
  Kotlin, so OTA cannot ship it. See [ota-vs-native](../delivery/ota-vs-native.md).

## Preconditions

`POST /gototrack/settings` with `enabled: true` must run **before** detect, or
the API returns `400 tracking disabled`.

## iOS — surface hidden

**GoGoTrack is hidden on iOS.** `resolveGoGoTrackEnabled` returns `false`
whenever `Platform.OS === "ios"`, regardless of the build flag or update
channel, so the profile entry is filtered out, every `/gototrack` route bounces
to `/profile`, and the `gogocash://gototrack/activate` deeplink refuses to
activate.

Reason: without the DeviceActivity + Family Controls entitlement iOS has no
detection **and no activation entry point**. The detector is an AppState stub
that never yields a foreground package, so the hub banner is unreachable;
ActivityKit is deferred in `GototrackLiveActivityModule`; and nothing consumes
the local-notification tap. The surface could only collect permissions for
cashback it can never detect.

To re-enable after Apple approves: delete the `platformOS === "ios"` branch in
`apps/app/src/config/featureFlags.ts`. Everything downstream is already
platform-agnostic. See
[gototrack-ios-deviceactivity-spike.md](../../docs/gototrack-ios-deviceactivity-spike.md).

## Other platforms

`match_merchant` accepts `platform` values `android`, `ios`, `web`, `line`.
Only Android has background detection; the rest rely on agent hints or manual
selection. The `ios` value stays valid on the API — it is the mobile *surface*
that is hidden, not the contract.

## Source

`AGENTS.md` → Learned Workspace Facts (GoGoTrack section);
`docs/gototrack-agentic-architecture.md`.

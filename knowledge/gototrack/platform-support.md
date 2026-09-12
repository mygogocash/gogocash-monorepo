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

## iOS — surface hidden, detection abandoned

**GoGoTrack is hidden on iOS.** `resolveGoGoTrackEnabled` returns `false`
whenever `Platform.OS === "ios"`, regardless of the build flag or update
channel, so the profile entry is filtered out, every `/gototrack` route bounces
to `/profile`, and the `gogocash://gototrack/activate` deeplink refuses to
activate.

**Background detection on iOS is rejected, not pending.** DeviceActivity /
Family Controls cannot carry this use case: App Store guideline 4.10 forbids
monetizing the Screen Time APIs, guideline 5.1.2(i) forbids conditioning
cashback on enabling tracking, the activity data is architecturally barred from
leaving the device (opaque tokens, network-less report extension), and the
entitlement request asks directly whether usage data is sent to a server. Do not
file the entitlement request. Full reasoning and sources:
[gototrack-ios-deviceactivity-spike.md](../../docs/gototrack-ios-deviceactivity-spike.md).

**The gate is not waiting on Apple.** It lifts when a user-initiated iOS entry
point ships — share sheet, in-app browser, or Safari extension — not when an
approval arrives. The backend already supports that path: `browser_url`
detection with domain matching works for any platform.

Peer scopes (neither is approved to build until #1582 Gate 1 + Gate 2 post):
[gogotrack-ios-phase1-share-sheet-plan.md](../../docs/gogotrack-ios-phase1-share-sheet-plan.md),
[gototrack-ios-safari-extension-plan.md](../../docs/gototrack-ios-safari-extension-plan.md).

Until then iOS customers still earn cashback through **GoLink** (paste a
merchant URL, mint a tracking link), which has no platform gate.

## Other platforms

`match_merchant` accepts `platform` values `android`, `ios`, `web`, `line`.
Only Android has background detection; the rest rely on agent hints or manual
selection. The `ios` value stays valid on the API — it is the mobile *surface*
that is hidden, not the contract.

## Store vs internal Usage Access

Store Play profiles pin `EXPO_PUBLIC_ENABLE_GOTOTRACK=0` and
`withGototrackUsageAccess` **force-strips** `PACKAGE_USAGE_STATS` + special-use
FGS from the merged manifest. Internal / non-store builds with GoGoTrack on keep
Usage Access and use the primer + Open Settings path as the system-consent gold
reference. Full matrix: [system-consent](../compliance/system-consent.md).

## Source

`AGENTS.md` → Learned Workspace Facts (GoGoTrack section);
`docs/gototrack-agentic-architecture.md`.

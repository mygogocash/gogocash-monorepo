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

## Other platforms

`match_merchant` accepts `platform` values `android`, `ios`, `web`, `line`.
Only Android has background detection; the rest rely on agent hints or manual
selection.

## Source

`AGENTS.md` → Learned Workspace Facts (GoGoTrack section);
`docs/gototrack-agentic-architecture.md`.

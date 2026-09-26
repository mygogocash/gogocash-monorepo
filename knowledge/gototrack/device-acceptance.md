---
type: Runbook
title: Device acceptance
description: Running GoGoTrack preflight on a real Android, and what an agent cannot do remotely.
tags: [audience:internal, gototrack, mobile, testing]
timestamp: 2026-09-26T00:00:00Z
---

# Device acceptance

Validating GoGoTrack on a physical Android. Preflight defaults to
`api-preview.gogocash.co`.

> **2026-09-07:** `https://api-staging.gogocash.co` (and `app-staging`) answer with
> Railway's edge 404 `{"message":"Application not found"}` while `admin-staging`
> is up, so staging is no longer the default. Preflight now targets
> `https://api-preview.gogocash.co`. Pass `--api-url` (or set `GOGOTRACK_API_URL`)
> for production or a restored staging lane. The preflight names a Railway edge
> 404 instead of suggesting a reseed.

## What the founder must supply

| Input | Notes |
| --- | --- |
| `EXPO_TOKEN` | For EAS operations |
| `GOGOTRACK_AUTH_TOKEN` | A backend JWT. Falls back to `GOTOTRACK_AUTH_TOKEN`, then `GOGOSENSE_AUTH_TOKEN`. |
| A physical Android | Emulators do not exercise UsageStats meaningfully |

On the target API (default `api-preview`), mint the JWT with that lane's
Railway `JWT_SECRET` against a seeded user.

## Running preflight

Full physical-device acceptance (#2556). Export `GOGOTRACK_AUTH_TOKEN` first,
start Metro when the installed APK is a dev client, and keep the phone unlocked:

```
npm run gototrack:preflight -w @gogocash/mobile -- \
  --api-url https://api-preview.gogocash.co \
  --merchant-packages com.shopee.th \
  --require-auth --enable-tracking --grant-usage-access \
  --detect-package com.shopee.th \
  --open-merchant --require-foreground \
  --return-to-gototrack --require-nudge --tap-nudge \
  --open-deeplink --require-background-prompt \
  --capture-device-evidence --evidence-dir /tmp/gototrack-acceptance-2556
```

A clean run prints **28/28 pass** and exits 0. The fixed result order is locked
by `apps/app/src/__tests__/gototrack-preflight-acceptance.test.ts`. The old
22/22 and 23/23 counts came from earlier flag sets and are not comparable.

Checks that map to the #2556 checklist:

| Checklist item | Result |
| --- | --- |
| APK contains `GototrackMonitorService` | `GoGoTrack monitor service in APK` (`cmd package query-services -n …`; `dumpsys package` never lists it because it has no intent filter) |
| Tracking enabled before detect | `GoGoTrack tracking enabled` (reads `GET /gototrack/settings`) |
| Usage Access | `Usage Access grant` |
| `POST_NOTIFICATIONS` granted | `GoGoCash POST_NOTIFICATIONS permission` (read-only; granting stays behind `--grant-notifications`) |
| Background prompt | `GoGoTrack hub primed` + `GoGoTrack monitor service running` + `GoGoTrack background prompt notification` |

`POST /gototrack/detect` answers `400 GoGoTrack tracking is disabled` unless
`enabled` is true, and `400 Usage access detection is disabled` for
`android_package` unless `usage_stats_enabled` is true. A first
`POST {"enabled":true}` creates the row with `usage_stats_enabled:false`, so
send both. `--enable-tracking` writes exactly
`{"enabled":true,"usageStatsEnabled":true}` (plus `"backgroundPromptsEnabled":true`
with `--require-background-prompt`) for the token's account, and only when a
field is off. It changes server state, so it is opt-in and CLI-only (no
environment variable turns it on).

Evidence: device gates without `--evidence-dir` write to
`<os tmpdir>/gototrack-preflight/<timestamp>` and print the path. Every text
artifact is scrubbed of the auth token, `token=` query values, and JWT-shaped
strings before it is written, because the token rides the
`gogocash://auth/callback?token=…` deep link into result details and logcat.
Reports committed before 2026-09-26 carried JWTs (all expired by 2026-07-10);
the working-tree copies are redacted, but git history still holds them.

Railway preview/production `gogocash-api` needs `INVOLVE_SECRET` set for
`POST /gototrack/activate` to work at all.

### Phase 7 — demo-day Android

`--require-background-prompt` works with or without `--return-to-gototrack`.
It matches only the app's own records: the old copy markers (`Accept`,
`Cashback available`) also matched other apps' notifications, and the
`gototrack_prompt` channel is registered whether or not a prompt was posted.
With `--open-merchant` it opens the GoGoTrack hub before the merchant
(`GoGoTrack hub primed`), which mirrors the opt-in journey; without it the
prime is skipped (warn) so a merchant you opened by hand keeps the foreground.
The prompt (id 7102) is sampled while the merchant is foreground, because the
app cancels it once `/gototrack/activate` opens. A prompt left in the shade by
an earlier run does not count: with `--open-merchant` a baseline is taken just
before the launch, and only a prompt with a new `when=` post time passes.
The prompt stays off for 5 minutes per merchant after it fires, and for 24 h
after **Dismiss**, so a quick rerun can fail the prompt check.

Before #2556 the root `GoGoTrackBackgroundPromptBridge` sent an empty
allowlist on every launch and sign-in, which the native side treats as
"clear". Reproduced on the Seeker: after a cold start Shopee got no prompt; after
opening the hub it did. The bridge now loads the merchant catalogue itself and
pushes it once loaded; it and the settings toggle never send `[]` for a
catalogue that is loading or failed (native keeps the stored list). Logout
still clears it. Builds without that JS fix only prompt after a GoGoTrack
screen was opened since launch.

Checklist: preview APK containing `GototrackMonitorService`, preview
API (or `--api-url` override), JWT injected via `staging:inject-auth-wallet`
(or `GOGOTRACK_AUTH_TOKEN`), tracking enabled, background prompts on, Usage
Access granted, `com.shopee.th` installed. **No native phone OTP required.**

A **failed OTP-only EAS build does not block GoGoTrack** — what matters is
whether the monitor service is in the installed APK, not whether OTP shipped.

## ⚠️ What an agent cannot do

An agent can run preflight and `adb`, but **cannot grant Usage Access
remotely.** That is a human action on the device. `POST_NOTIFICATION` must also
be re-granted by hand after Android OS updates.

Plan around this — do not design an acceptance flow that assumes an agent can
complete permission grants.

## Seeding merchants

Seed via the **Railway dev API shell**. A local `railway run` cannot reach
`mongo-staging.railway.internal`.

## Maestro

A physical device must be **unlocked**. The cookie-dismiss subflow must set
`appId`.

## Build prerequisite

The installed APK must already contain `GototrackMonitorService` — native
Kotlin, so an EAS rebuild is required and OTA cannot deliver it. See
[ota-vs-native](../delivery/ota-vs-native.md) and
[platform-support](./platform-support.md).

## Related

[gototrack-android-acceptance-plan.md](../../docs/gototrack-android-acceptance-plan.md)

Device handoff lives in the acceptance plan above. The historical
`docs/android-bug-hunt-2026-07-09.md` note was removed from the tree
(`916e72f5`); recover with
`git show 916e72f5^:docs/android-bug-hunt-2026-07-09.md` if needed.

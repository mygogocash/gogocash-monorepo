---
type: Policy
title: Mobile system consent (OS permissions)
description: JIT primer + Open Settings for push and Spend media; ATT on Watch only; PDPA stays a separate in-app layer; Usage Access store-stripped on Play.
tags: [audience:internal, compliance, mobile]
timestamp: 2026-09-12T00:00:00Z
---

# Mobile system consent (OS permissions)

OS permission grants on `@gogocash/mobile` (`apps/app`). **Not** the in-app
[PDPA consent banner](./pdpa-consent.md) and **not** money-path withdraw
confirm.

Epic #2646. Behaviour locked by T2–T4 + T7 (#2649 / #2650 / #2651 / #2654).
This concept is the knowledge source of truth for the matrix — no code change
belongs here.

## Contract

1. Ask **only when the feature needs it** — never cold-start spam.
2. Show a short **primer** (why) before the system dialog when denial is costly.
3. After deny / “don’t ask again,” offer **Open Settings** via shared
   `openAppSettings` (`apps/app/src/lib/openAppSettings.ts`).
4. Keep **PDPA banner** and **OS permissions** as separate layers — never mix
   copy or prompts. Native must **never** say “cookies” (App Review 5.1.2(i)).

## Permission matrix (shipping)

| Permission | When prompted | Primer? | Open Settings? |
| --- | --- | --- | --- |
| **Push** (`expo-notifications` / Android 13+ `POST_NOTIFICATIONS`) | Account Settings toggle → peek → OS sheet — **not** cold start | **Yes** — `PushPermissionPrimer` before first undetermined ask | **Yes** — `openAppSettings({ surface: "notifications" })` |
| **Camera / Photos** (`expo-image-picker`) | GoGoSpend slip pick (photos / camera) | **Yes** — `SpendMediaPermissionPrimer` before first undetermined ask | **Yes** — `openAppSettings()` (app Settings) |
| **Files** (`expo-document-picker`) | Spend CSV/XLS/slip file | — | N/A (system file UI); still usable when media denied |
| **ATT** (iOS, `expo-tracking-transparency`) | Rewarded-ad **Watch** / configure — **not** first launch | Watch is the gate; optional Watch one-liner copy exists in `systemConsentCopy` (T7) — not a cold-start primer | **No** (denied ATT still loads non-personalised ads) |
| **AD_ID** (Android) | Install / Play | N/A | N/A |
| **Face ID / biometrics** (`expo-secure-store` Face ID string; no LocalAuthentication) | Account Settings biometric unlock (flagged) | Settings section | **No** |
| **Usage Access** (`PACKAGE_USAGE_STATS`, Android GoGoTrack) | Opens system Usage Access list | **Yes** — `/gototrack/permissions`, hub banner, education | **Yes** — native Usage Access settings |
| **PDPA banner** | First install (in-app) | Is the primer | N/A — **not an OS dialog** |

Copy source of truth for push + Spend primers / denied recovery:
`apps/app/src/consent/systemConsentCopy.ts` (EN keys + TH/VI overlays via `tc()`).

## Never requested

Location, contacts, microphone (explicitly `false` on image-picker), bluetooth.
Do not add these without a new Gate 1 + privacy-notice update.

## PDPA vs OS layers

| Layer | What it is | Where |
| --- | --- | --- |
| **PDPA banner** | First-party in-app consent (analytics/marketing grants); per-install dismiss | [pdpa-consent](./pdpa-consent.md), `src/pdpa/*` |
| **OS permissions** | System dialogs for Notifications, Camera, Photos, Tracking, Usage Access | This concept; push / Spend / GoGoTrack / ATT paths |

History: cookie wording on native looked like tracking → App Review asked for
ATT under Guideline **5.1.2(i)** (2026-08-13). Native PDPA copy was fixed to
ban “cookies”; real ATT stays separate and tied to AdMob Watch only. See
[app-store-review](../delivery/app-store-review.md) and
[rewarded-ads](../rewards/rewarded-ads.md).

## ATT = AdMob Watch only

iOS requests ATT on rewarded-ad **configure / Watch**, not cold start.
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` can stay `"0"` while the native SDK ships.
Denied ATT still loads non-personalised ads. Do not put ATT on first launch or
inside the PDPA banner.

## GoGoTrack Usage Access — store vs internal

| Build | Usage Access / FGS |
| --- | --- |
| Store Play profiles (`production`, `production-closed`, …) | Plugin **force-strips** `PACKAGE_USAGE_STATS` + special-use FGS when `EXPO_PUBLIC_ENABLE_GOTOTRACK=0` |
| Internal / non-store with GoGoTrack on | Declares Usage Access; primer + Open Settings path is the gold reference |

iOS: GoGoTrack surface hidden; no Usage Access analogue. Details:
[platform-support](../gototrack/platform-support.md),
[gototrack-detection-data](./gototrack-detection-data.md),
`apps/app/plugins/withGototrackUsageAccess.js`,
`apps/app/store/play/DATA_SAFETY.md`.

## Shared recovery helper

`openAppSettings` (#2649):

- Default surface `app` → `Linking.openSettings()` (iOS + Android) — camera /
  photos / Tracking live here.
- Surface `notifications` → Android prefers
  `ACTION_APP_NOTIFICATION_SETTINGS`, falls back to app Settings; iOS same as
  `app`.
- Recovery-only — never call from a cold-start effect.

## Citation roots

`apps/app/app.config.js`, `src/lib/openAppSettings.ts`,
`src/consent/systemConsentCopy.ts`, `src/push/*`,
`src/components/PushPermissionPrimer.tsx`,
`src/spend/pickSpendImportFile.ts`,
`src/components/SpendMediaPermissionPrimer.tsx`,
`src/ads/rewardedAdClient.ios.ts`, `src/auth/biometricUnlock.ts`,
`src/gototrack/*`, `src/pdpa/*`.

## Related

- [pdpa-consent](./pdpa-consent.md) — in-app PDPA, not OS
- [rewarded-ads](../rewards/rewarded-ads.md) — ATT on Watch
- [platform-support](../gototrack/platform-support.md) — Usage Access Android-only
- [device-acceptance](../gototrack/device-acceptance.md) — cannot grant Usage Access remotely
- [app-store-review](../delivery/app-store-review.md) — cookie vs ATT rejection history

## Open (Phase 0 #2647)

Founder answers still open on epic #2646 / #2647 (push contextual moment,
Spend media required vs files-only, store-stripped Usage Access copy, ATT
market dark flags, shared vs per-feature primer chrome). Shipping UX above
matches closed T2–T4/T7; update this matrix when Phase 0 lands.

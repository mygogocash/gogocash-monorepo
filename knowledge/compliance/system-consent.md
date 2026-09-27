---
type: Policy
title: Mobile system consent (OS permissions)
description: Phase 0 Option A lock — JIT primer + Open Settings for push and Spend media; ATT on Watch only; PDPA stays a separate layer (native OS alert, web banner); Usage Access store-stripped on Play.
tags: [audience:internal, compliance, mobile]
timestamp: 2026-09-27T00:00:00Z
---

# Mobile system consent (OS permissions)

OS permission grants on `@gogocash/mobile` (`apps/app`). **Not** the in-app
[PDPA consent banner](./pdpa-consent.md) and **not** money-path withdraw
confirm.

Epic #2646. **Phase 0 #2647 locked to Option A** (JIT asks + primers + Open
Settings) — matches shipped T2–T7 (#2649 / #2650 / #2651 / #2652 / #2653 /
#2654). This concept is the knowledge source of truth for the matrix — no code
change belongs here.

## Contract

1. Ask **only when the feature needs it** — never cold-start spam.
2. Show a short **primer** (why) before the system dialog when denial is costly.
3. After deny / “don’t ask again,” offer **Open Settings** via shared
   `openAppSettings` (`apps/app/src/lib/openAppSettings.ts`).
4. Keep the **PDPA consent prompt** and **OS permissions** as separate layers —
   never mix copy or prompts. On native the PDPA prompt uses the OS alert
   *style* (RN `Alert.alert`, owner decision 2026-09-27) but requests no OS
   permission; it only records a PDPA decision. Native must **never** say
   “cookies” (App Review 5.1.2(i)).

## Permission matrix (shipping)

| Permission | When prompted | Primer? | Open Settings? |
| --- | --- | --- | --- |
| **Push** (`expo-notifications` / Android 13+ `POST_NOTIFICATIONS`) | Account Settings toggle → peek → OS sheet — **not** cold start | **Yes** — `PushPermissionPrimer` before first undetermined ask | **Yes** — `openAppSettings({ surface: "notifications" })` |
| **Camera / Photos** (`expo-image-picker`) | GoGoSpend slip pick (photos / camera) | **Yes** — `SpendMediaPermissionPrimer` before first undetermined ask | **Yes** — `openAppSettings()` (app Settings) |
| **Photos, Android 12 and below** (`READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE`, `maxSdkVersion` 32, merged from `expo-image-picker` and `expo-file-system`) | GoGoSpend slip pick from the library on API 32 and below. API 33+ uses the system photo picker and asks for nothing | **Yes** — same `SpendMediaPermissionPrimer` | **Yes** — `openAppSettings()` |
| **Camera in a WebView** (`react-native-webview`, Learn Center viewer) | Only if a loaded page asks for camera access. The viewer shows our guide pages, which never do, so no member should see this prompt | No | No |
| **Files** (`expo-document-picker`) | Spend CSV/XLS/slip file | — | N/A (system file UI); still usable when media denied |
| **ATT** (iOS, `expo-tracking-transparency`) | Rewarded-ad **Watch** / configure — **not** first launch | Watch is the gate; optional Watch one-liner copy exists in `systemConsentCopy` (T7) — not a cold-start primer | **No** (denied ATT still loads non-personalised ads) |
| **AD_ID** (Android) | Install / Play | N/A | N/A |
| **Face ID / biometrics** (`expo-secure-store` Face ID string; no LocalAuthentication) | Account Settings biometric unlock (flagged) | Settings section | **No** |
| **Usage Access** (`PACKAGE_USAGE_STATS`, Android GoGoTrack) | Opens system Usage Access list | **Yes** — `/gototrack/permissions`, hub banner, education | **Yes** — native Usage Access settings |
| **PDPA consent** | First Home load after install — native: OS alert (`useNativeConsentAlert`, RN `Alert.alert`); web: in-app banner | Is the primer | N/A — **not an OS permission**; records a PDPA decision only |

Copy source of truth for push + Spend primers / denied recovery:
`apps/app/src/consent/systemConsentCopy.ts` (EN keys + TH/VI overlays via `tc()`).

## Declared by a dependency, never prompted by a feature

These appear in the Play permission list without any runtime ask. Confirm
them in Play Console → App bundle explorer after each native build.

| Permission | Source | Status |
| --- | --- | --- |
| `SYSTEM_ALERT_WINDOW` ("display over other apps") | Expo template main manifest | No feature uses it. Removed from release builds by `android.blockedPermissions` in `apps/app/app.config.js`; the template's debug manifest keeps it for dev tooling |
| `RECEIVE_BOOT_COMPLETED` | `expo-notifications` (WorkManager) | Normal permission, kept; blocking it breaks the notifications library |
| `com.google.android.gms.permission.AD_ID` | AdMob (`react-native-google-mobile-ads`) | Kept on purpose; declared in Play App content and Data safety |
| `com.android.vending.BILLING` | RevenueCat (`react-native-purchases`) | No purchase flow while GoGoPass is off on the store profiles |

Play Integrity (`apps/app/modules/play-integrity`) adds **no** permission.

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
inside the PDPA consent prompt (native alert or web banner). ATT denied means
marketing off: on iOS `resolveNativeMarketingAllowed` requires ATT granted AND
the marketing grant, and no native surface grants marketing today.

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

## Phase 0 lock — Option A (#2647)

**Decided 2026-09-12** (founder “ok continue”): ship **Option A** from the
mobile system-consent plan — contextual JIT ask → short primer when denial is
costly → OS dialog → denied recovery with Open Settings. GoGoTrack Usage Access
remains the gold reference. Options B (onboarding cluster) and C (settings-only
soft asks) are **rejected**.

### Founder questions → locked defaults

| # | Question | Lock |
| --- | --- | --- |
| 1 | Push: Settings-toggle-only forever, or also one cashback-relevant moment (still not cold start)? | **Settings-toggle-only.** Ask from Account Settings with primer + Open Settings (#2650). Not cold start. |
| 2 | GoGoSpend camera/photos required for MVP markets, or document-picker enough when media denied? | **Document-picker is enough** when media is denied. Camera/photos stay an enhanced slip path with primer + Open Settings (#2651); CSV/XLS/file pick stays available. |
| 3 | Store Play strips Usage Access — “supported builds” copy vs hide entry? | **Show supported-builds copy**; hide Settings deep-link (`supported_builds` checklist status). Hub uses store-safe GoGoLink posture. Shipped #2652 / GoGoTrack strip UX. |
| 4 | Any market where ATT must stay dark even after rewarded-ads flag on? | **No extra per-market ATT dark.** ATT follows Watch / `EXPO_PUBLIC_ENABLE_REWARDED_ADS` only — never cold start, never inside PDPA. |
| 5 | One shared `PermissionPrimer` component vs per-feature sheets? | **Shared pattern + shared copy/helper**, per-feature sheets OK (`PushPermissionPrimer`, `SpendMediaPermissionPrimer`, `systemConsentCopy`, `openAppSettings`). Do not force one mega component. |

### Primer tone + binary gate (also locked)

- Primer copy: short **why**, EN + TH (+ VI) via `tc()`; **no** “cookies” on
  native; PDPA banner stays a separate layer.
- Any **new** Info.plist / Play declaration / Usage Access / FGS string →
  **store binary (not OTA)**. See [ota-vs-native](../delivery/ota-vs-native.md).

### Residual — needs product (parked, not blockers)

| Item | Owner | Note |
| --- | --- | --- |
| One cashback-relevant push ask (still not cold start) | Product | Only if Settings-toggle conversion is proven too low; new Gate 1. |
| Per-market ATT stay-dark after ads flag on | Product | None named at lock; would need flag/matrix + App Review note. |
| Biometric unlock polish | Product | Already settings-gated; Face ID string declared — out of Phase 0–3 MVP. |

Do not reopen Option B/C without a new Gate 1. Money-path confirm / withdraw
step-up remains a **separate** spec (not this epic).

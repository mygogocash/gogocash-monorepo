---
type: Environment
title: EAS build profiles
description: Which profile targets which API, Android perf knobs, and the iOS credentials blocker.
tags: [audience:internal, delivery, mobile]
timestamp: 2026-10-02T00:00:00+07:00
---

# EAS build profiles

Native iOS and Android ship through **EAS Build** (cloud by default). Optional
Android compute on Depot uses `eas build --local` — see
[docs/depot.md](../../docs/depot.md) and
[deploy-lanes](./deploy-lanes.md).

| Profile             | Targets                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `development`       | `api-staging.gogocash.co` (4 ABIs, internal)                                                        |
| `preview`           | staging — the profile whose APK must carry `GototrackMonitorService` (4 ABIs)                   |
| `closedtest`        | staging store AAB — **2 ABIs** (`arm64-v8a,armeabi-v7a`)                                        |
| `beta`              | legacy isolated beta-channel AAB; never promote or relabel it as production                     |
| `production`        | canonical `api.gogocash.co` / `app.gogocash.co` store AAB — **2 ABIs** + `resourceClass: large` |
| `production-closed` | inherits production config, isolated OTA channel, Play closed track `GoGoCash Alpha`. Overrides `resourceClass: medium` — Expo Free rejects `large` (Closed Alpha 1.0.8/108, 2026-09-10). |
| `staging-gogopass`  | extends `closedtest`; `EXPO_PUBLIC_ENABLE_GOGOPASS=1` for post–quest sandbox / pilot devices    |
| `production-gogopass` | extends `production`; `EXPO_PUBLIC_ENABLE_GOGOPASS=1` only after launch §6 sign-off            |
| `production-push-internal` | extends `production`; `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS=1`; isolated OTA channel. Android: EAS internal APK (dogfood). iOS store-signed TestFlight is **parked** until Identifiers can enable Push Notifications (company verification; same lock as SIWA). Store profiles stay `"0"`. Do not OTA this flag onto the production channel. |
| `production-dappstore` | extends `production`; `api.gogocash.co` / Solana mainnet identity, Solana UI **off** (`EXPO_PUBLIC_ENABLE_SOLANA_WALLET=0`), GoGoPass off. Solana dApp Store listing APK (#2995): `buildType: apk`, `credentialsSource: local` (the dApp Store keystore), so the founder builds it only with `eas build --local` on the Mac, never on cloud EAS or Depot. Own channel `production-dappstore` with no OTA (`checkAutomatically: NEVER` plus an early return in the launch hook), `arm64-v8a` only, en/th/vi resource locales (`withAndroidLocaleFilters`), no Play Integrity token or dialog. Preflight requires `ANDROID_DAPPSTORE_SIGNING_CERT_SHA1` / `_SHA256` (well-formed, SHA-1 different from the Play app-signing key) and `EAS_BUILD_RUNNER=local-build-plugin`, so a cloud run fails before it signs. That check cannot undo the upload: a cloud attempt has already sent the dApp Store keystore to EAS and is a keystore rotation trigger. No submit entry. |
| `dappstore-devnet` | extends `preview`; `api-preview.gogocash.co` / Solana devnet, Solana UI **on** (`EXPO_PUBLIC_ENABLE_SOLANA_WALLET=1`, `EXPO_PUBLIC_SOLANA_CLUSTER=devnet`), GoGoPass and GoGoTrack off. Internal APK signed with the EAS-managed Play upload key (not a separate preview key, see [the cost-reduction plan](../../docs/superpowers/plans/2026-09-03-eas-build-cost-reduction.md)); a [native-android.yml](../../.depot/workflows/native-android.yml) option. Own channel `dappstore-devnet` with no OTA, `arm64-v8a` only, en/th/vi locales, no Play Integrity token. No submit entry. |

Android links the Mobile Wallet Adapter native module (`@solana-mobile/mobile-wallet-adapter-protocol`) only for `development`, `dappstore-devnet` and local builds with no EAS profile. Every other profile leaves it out, so no Play binary carries it. `production-dappstore` leaves it out too, because it lists with Solana off; a profile that turns Solana on must be added ([`apps/app/react-native.config.js`](../../apps/app/react-native.config.js), #3125). iOS never links it.

Submit-only (no matching build profile):

| Submit profile    | Play track | `releaseStatus` | Use |
| ----------------- | ---------- | --------------- | --- |
| `production-closed` | `alpha` (Closed testing / GoGoCash Alpha) | `completed` | Default closed cohort |
| `production-open` | `beta` (Open testing) | `draft` | Same production-closed AAB; Play Console “Open testing”. Version codes already ingested cannot be re-uploaded — **Add from library** |
| `production` | `production` | `draft` | Public listing. Executable gate still `gated` until a dated Play grant. Console may still accept a human draft — see [play-production-access](./play-production-access.md) |
| `production-gogopass` | `production` | `draft` | Same as production submit after GoGoPass binary is ready |
| `staging-gogopass` | `internal` | `completed` | Internal Play track for staging GoGoPass builds |

Do not reuse submit profile `beta` for Open testing. That entry still targets closed `alpha` for the legacy staging-API lane.

The `beta` **build** profile exists only for rollback/reproduction of the former lane.
New closed-track and store submissions use `production-closed` or `production`;
production output must never contain a `*-beta` hostname.

Public store profiles (`production`, `beta`, `closedtest`, `production-closed`)
keep `EXPO_PUBLIC_ENABLE_GOGOPASS=0`. Use `staging-gogopass` for device sandbox
after the quest window (§7 in [gogopass-launch](./gogopass-launch.md)); use
`production-gogopass` only after named owners sign off §6. RevenueCat public
keys (`appl_` / `goog_` / `rcb_`) come from EAS environment secrets — never
inline them in `eas.json`.

## Android R8 (Play obfuscation)

Play Console flags production AABs with **obfuscation under 25%**. 1.0.5
measured **2%** because Expo's Gradle template leaves
`minifyEnabled` / `shrinkResources` off until
`expo-build-properties` sets `enableMinifyInReleaseBuilds` and
`enableShrinkResourcesInReleaseBuilds`. That is the Expo mapping of the
[legacy Groovy DSL](https://developer.android.com/topic/performance/app-optimization/enable-app-optimization#legacy-dsl-groovy)
(`proguard-android-optimize.txt`). Extra keep rules live in
`apps/app/proguard-rules.extra.pro`.

This is a **native rebuild** (EAS AAB), not an OTA. Mapping files ship with the
AAB so Play can retrace crashes.

## Android build perf (#1131)

Every profile sets:

- `EAS_USE_CACHE=1` — ccache for native C/C++ (helps Android **and** iOS)
- `EAS_GRADLE_CACHE=1` — EAS remote Gradle cache (~50% claim; prefer before Depot Cache)
- `ORG_GRADLE_PROJECT_org.gradle.jvmargs` with `-Xmx8g`
- `ORG_GRADLE_PROJECT_org.gradle.configuration-cache=true`

**Measured Gate 1 (2026-07-28, gogocash Starter plan):**

| Run      | Build      | Wall         | `RUN_GRADLEW` | Executed / cache | Worker        |
| -------- | ---------- | ------------ | ------------- | ---------------- | ------------- |
| Baseline | `41ea3807` | 17.17 min    | 15.49 min     | 1064 / 0         | medium 4 vCPU |
| Cold     | `bb0b7147` | **8.26 min** | **6.73 min**  | 922 / 130        | large 8 vCPU  |
| Warm     | `addadb41` | **4.46 min** | **2.93 min**  | 635 / 417        | large 8 vCPU  |

Gate 1 **PASS** (warm `RUN_GRADLEW` ≤ 8). Phase 2 Depot Cache challenger **SKIPPED** (EAS Gradle cache already won). Artifacts + JSON: `apps/app/docs/native-build/`.

EAS workers may ship npm 10.x; root `eas-build-pre-install` upgrades to
`npm@12.0.1` before `npm ci`, and every profile pins `node: "26.5.1"`.

Depot Gradle Cache (`withDepotBuildCache`) remains available for the local
Depot lane. Token is `DEPOT_TOKEN` (never `EXPO_PUBLIC_*`). On Depot CI runners
the name is reserved/auto-injected; for cloud EAS it is an EAS secret env.

## Observability (#1124)

- **Errors:** PostHog Error Tracking captures handled JS exceptions
  (`captureHandledException`). Native crash reports come from EAS Observe
  (`expo-observe`) and from Play Console (Android vitals) and App Store Connect /
  Xcode Organizer.
- **PostHog:** keys come from the EAS **environment** (`production` / `preview`),
  never hardcoded. Runbook: `docs/eas-native-firebase-posthog.md`.
- Store profiles bind `"environment"` so dashboard secrets actually inject.
- Agent-only public preflight (Play asset dimensions, legal URLs, env **names**):
  `npm run store-release:agent-preflight` / `:live` — see
  `docs/store-release-checklist.md`. Does not replace Firebase file secrets.
- L0-01 local Firebase file helper (rejects staging, fingerprints, prints
  `eas env:create`): `npm run store-release:l0-01-firebase-files` — see
  `docs/eas-native-firebase-posthog.md`.
- iOS ASC paste kit: `apps/app/store/ios/`. AASA fail-closed at
  `public/.well-known/apple-app-site-association` until a real Team ID exists.

## SDK pin

The customer app and admin-native workspaces are on **Expo SDK 58 beta**
(`expo@58.0.0-preview.2`, React Native `0.88.0-rc.0`). Store binaries remain
SDK 57 until a new native build. Rebuild the dev client after any SDK or
native plugin bump — a stale client against a bumped SDK fails in ways that
look like application bugs. OTA cannot ship this bump.

Native phone OTP uses `@react-native-firebase/*` when Google services files are
present. The old `expo-firebase-core` Gradle patch/`postinstall` was removed
(#1131) — that package is no longer in the lockfile.

The mobile workspace has no `postinstall`. React Native 0.88 no longer ships
`React/RCTTextView.h`, and a native module whose iOS sources still import it
fails every clean iOS build. Check a new native SDK's iOS sources against the
pinned React Native before adding it.

## ⚠️ iOS credentials still require an interactive step

**iOS distribution needs `eas credentials` run interactively** before any iOS
build can succeed. `submit.production.ios.ascAppId` is pinned to the real
numeric App Store Connect identifier so submission can run non-interactively
after credentials exist. Credential setup itself cannot be automated away — a
human has to sit through it once.

## Inlined at build time

`EXPO_PUBLIC_*` values are baked into the binary by EAS. Changing an API URL
means a **rebuild**, not a republish. See [ota-vs-native](./ota-vs-native.md).

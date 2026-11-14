---
name: gogocash-ota-vs-native
description: >
  Decide whether a GoGoCash mobile change can ship as Expo OTA or needs an EAS
  native rebuild. Use when shipping to phones, Play/App Store, LINE SDK,
  GoGoTrack native modules, expo-updates, or "can we OTA this?".
---

# OTA is JS only

Canonical: [knowledge/delivery/ota-vs-native.md](../../../knowledge/delivery/ota-vs-native.md).
Play Closed Alpha cut: `gogocash-eas-release`. iOS simulator: `gogocash-ios-build`.

## OTA can ship

JavaScript/TypeScript in `apps/app` when `expo-updates` is enabled on that
binary. Pass the reviewed EAS environment (`--environment production`) so
Metro inlines the right `EXPO_PUBLIC_*` **JS** values. Staging OTAs are retired
(`docs/ota-rollout.md`); a tester build gets a new build instead.

## OTA cannot ship

| Change | Why |
| --- | --- |
| Kotlin / Swift (e.g. `GototrackMonitorService`) | In the binary |
| New native modules (`@xmartlabs/react-native-line`, usage-stats) | Missing from installed APK |
| `EXPO_PUBLIC_*` consumed by **native config/plugins** | Compiled at prebuild |
| Expo SDK / native plugin bumps | Needs a new dev client / store binary |
| `eas.json` resourceClass / ABI / Gradle cache knobs | Native build inputs |
| Config plugins (`withDepotBuildCache`, entitlements) | Regenerated into `android/` / `ios/` |

## JS only, but does it reach anyone?

`runtimeVersion` follows `appVersion`. If main's `version` is ahead of the
stores, a JS-only change on main reaches nobody until that native release
ships. Run `npm run store:live-version` before writing "ships by OTA" in a PR
or on a card. On `OTA reaches nobody`, say when it does reach phones, and offer
the founder a cherry-pick onto a release lane at the store's version (a
production OTA: his go). Details: the canonical doc above.

## Silent "OTA does nothing"

A preview/dev client only accepts OTA if it was built **with**
`EXPO_PUBLIC_EAS_PROJECT_ID` and `updates.url`. Otherwise logcat:

```
expo-updates explicitly disabled
```

Fix is a **new native build**, not another publish.

## Railway app-web ≠ store binary

Pushing `production` updates `https://app.gogocash.co` (and GitHub-sourced
`@gogocash/mobile` on Railway). Phones on Play/App Store stay on the last
EAS binary + last successful OTA. LINE native SDK, GoGoTrack detection, and
plugin-backed flags need EAS.

## Quota

EAS free-tier Android quota can block cloud builds. OTA still ships JS-only
fixes while waiting — that is why the distinction matters for runway.

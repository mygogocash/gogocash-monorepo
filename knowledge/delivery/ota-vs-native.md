---
type: Policy
title: OTA versus native rebuild
description: What an Expo OTA update can ship, and what forces an EAS rebuild.
tags: [audience:internal, delivery, mobile]
timestamp: 2026-07-28T00:00:00Z
---

# OTA versus native rebuild

## OTA can ship

JavaScript and TypeScript changes only. The app auto-reloads OTA on launch when
updates are enabled.

## OTA cannot ship

| Change | Why |
| --- | --- |
| Native Kotlin / Swift (e.g. `GototrackMonitorService`) | Compiled into the binary |
| New native modules | Not present in the installed APK |
| `EXPO_PUBLIC_*` used by native config/plugins | Native manifests and plugin output are compiled at build time |
| Expo SDK or native plugin bumps | Rebuild the dev client |
| `EAS_USE_CACHE` / `EAS_GRADLE_CACHE` / ABI env / `resourceClass` | Native build inputs in `eas.json` — not OTA ([#1131](https://github.com/mygogocash/gogocash-monorepo/issues/1131)) |
| `withDepotBuildCache` / other config plugins | Regenerated into `android/` / `ios/` at prebuild |

## The silent-failure trap

`EXPO_PUBLIC_*` values read by JavaScript can ship in a compatible OTA because
Metro inlines them while creating the update bundle. Always pass the reviewed
EAS environment explicitly (`--environment preview` or `--environment
production`). This does not make native plugin or manifest configuration
OTA-capable; those consumers still need a new binary.

A preview build only accepts OTA if it was built **with**
`EXPO_PUBLIC_EAS_PROJECT_ID` and `updates.url` wired. Otherwise logcat reports:

```
expo-updates explicitly disabled
```

That device will never receive an OTA, no matter how many you publish. Fix is a
new preview build — not another publish.

## Quota

EAS free-tier Android quota can block cloud builds entirely. Either the Starter
plan or wait for the monthly reset. OTA still ships JS-only fixes while blocked,
which is exactly why the distinction above matters for runway.

## Related

[deploy-lanes](./deploy-lanes.md),
[platform-support](../gototrack/platform-support.md)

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

## JS only does not mean it reaches phones

`runtimeVersion` follows `appVersion`, so an update reaches only installs of
the same version. When main's `version` in `apps/app/app.config.js` is ahead of
what the stores serve, a JS-only change merged to main reaches nobody until
that native release ships. Before a PR or a card says "ships by OTA", run
`npm run store:live-version`. If it prints `OTA reaches nobody`, write when the
change does reach phones (the first binary at main's version), and offer the
founder a cherry-pick onto a release lane at the store's version as the other
option; publishing that OTA is a production action and needs his go. On
6 Nov 2026 main was 1.0.13 and both stores served 1.0.12 (#5665 review
round 2). The release-side check is in
[store-release-checklist](../../docs/store-release-checklist.md).

## The silent-failure trap

`EXPO_PUBLIC_*` values read by JavaScript can ship in a compatible OTA because
Metro inlines them while creating the update bundle. Always pass the reviewed
EAS environment explicitly (`--environment production`; staging OTAs are
retired, see `docs/ota-rollout.md`). This does not make native plugin or
manifest configuration OTA-capable; those consumers still need a new binary.

A preview build only accepts OTA if it was built **with**
`EXPO_PUBLIC_EAS_PROJECT_ID` and `updates.url` wired. Otherwise logcat reports:

```
expo-updates explicitly disabled
```

That device will never receive an OTA, no matter how many you publish. Fix is a
new preview build — not another publish.

## Quota

Expo is on **Free**, and native compute moved to Depot — Android on Depot CI,
iOS on `depot-macos-26` — so a normal native build spends **no Expo quota at
all**. The limits below apply only when a Depot lane fails and someone falls
back to an EAS **cloud** build:

| Limit | Free allowance | Warn at |
| --- | --- | --- |
| EAS cloud builds | 15 iOS + 15 Android / month | 9 either platform |
| Cloud build timeout | 45 minutes | — |
| EAS Update MAU | 1,000 | 600 |

Crossing any of these is an **outage**, not an invoice: Free has no overage
pricing. Neither counter can be alerted on automatically today, so both are on
the manual check in
[store-release-checklist](../../docs/store-release-checklist.md); the reasoning
is in [cost-budget](../practice/cost-budget.md).

The MAU ceiling is the one that bites hardest here, because it stops **OTA
delivery** — the very lane this document exists to protect. OTA still ships
JS-only fixes while cloud builds are blocked, which is exactly why the
distinction above matters for runway; it stops working if MAU crosses 1,000.

## Related

[deploy-lanes](./deploy-lanes.md),
[platform-support](../gototrack/platform-support.md)

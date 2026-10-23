---
type: Policy
title: Design mix default
description: Every build and update ships the new design unless EXPO_PUBLIC_DESIGN_MIX opts out with `none`.
tags: [audience:internal, delivery, mobile]
timestamp: 2026-10-23T00:00:00+07:00
---

# Design mix default

`EXPO_PUBLIC_DESIGN_MIX` decides which pieces of the new design a build shows.
The rule lives in `parseDesignMix` (`apps/app/src/design/designMix.ts`):

| Value | Result |
| --- | --- |
| unset, empty or spaces | **every piece on**: the new design (default since 2026-10-23) |
| `all` | every piece on |
| a comma list, e.g. `shopPage,goLink` | only the listed known pieces |
| `none`, alone or anywhere in the list | **every piece off**: the old design |

The value is inlined at build time. Changing it needs a new native build, or an
OTA update for JS-only pieces (see [ota-vs-native](./ota-vs-native.md)).

## Why the default flipped

Until 2026-10-23 an unset value meant "old design". Only Railway production web
set `all`. EAS had no value, so store builds 1.0.11 iOS (47) and Android (125)
shipped the old design while app.gogocash.co showed the new one. The founder
caught it on TestFlight. Making the new design the default removes the setting
every lane had to remember.

## Where it is still set

- Railway production `@gogocash/mobile`: `all`. Redundant now.
- EAS `production` environment: `all`, added 2026-10-23 for builds 48 / 126
  before this default landed. Redundant now. Deleting it changes nothing.
- `docker-bake.hcl` app-web targets: `""`, which now means the new design.

To ship the old design on purpose, set `none` on that lane.

## Tests

Both app vitest configs pin `EXPO_PUBLIC_DESIGN_MIX: "none"`, so the existing
suites keep testing the old design. A test opts into the pieces it covers, and
resets to `none`, never to unset. `delete` now means "new design".

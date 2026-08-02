---
type: Policy
title: Brand logo resolution
description: resolvePublicOfferLogo fallback order, and when to drop the brand tint.
tags: [audience:internal, cashback, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Brand logo resolution

Resolve every brand tile through `resolvePublicOfferLogo`, then
`resolveRemoteImageUri`. Do not read media fields directly.

## Fallback order

1. **`logo_circle` first**, when it is *distinct* — i.e. not a banner duplicate
2. Then non-Drive `logo_desktop` / `logo_mobile`

Legacy Google Drive wordmarks are **not square** and are excluded at step 2.

Implemented twice and kept in sync: `apps/app/src/api/offerLogo.ts` and
`apps/api/src/offer/offer-logo.util.ts`. Change one, change both.

> **Correction, 2026-07-26.** This originally listed the order reversed —
> desktop/mobile before circle. Both implementations check circle first.

## Background rule

When a remote `logoUri` loads successfully, the tile background becomes neutral
`colors.card` — **not** the brand tint. Applies to `BrandCard`, directory,
search, favorites, and Top Brands tiles.

Render with `expo-image` and `contentFit="contain"`, sized with **percentages**
(`height: "100%", width: "100%"`) — see `BrandLogoTile.tsx`.

⚠️ **Not `StyleSheet.absoluteFillObject`.** expo-image on Android's new
architecture can collapse to 0×0 with absolute-fill alone. The percent sizing is
a deliberate workaround, not a style preference.

## Source

`AGENTS.md` → Learned User Preferences.

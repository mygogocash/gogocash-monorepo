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

1. HTTPS `media` → `logo_desktop` / `logo_mobile` (square)
2. `logo_circle`, **only when it is not a banner duplicate**

Legacy Google Drive wordmarks are **not square** and must not be treated as
square tiles.

## Background rule

When a remote `logoUri` loads successfully, the tile background becomes neutral
`colors.card` — **not** the brand tint. Applies to `BrandCard`, directory,
search, favorites, and Top Brands tiles.

Render with `expo-image`, `contentFit="contain"`, and
`StyleSheet.absoluteFillObject`.

## Source

`AGENTS.md` → Learned User Preferences.

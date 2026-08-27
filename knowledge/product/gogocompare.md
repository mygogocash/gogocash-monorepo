---
type: Surface
title: GoGoCompare
description: Rank catalog shops by estimated cashback. No scrape, no GDS, no LLM itinerary.
tags: [audience:internal, product, compare]
timestamp: 2026-08-27T00:00:00Z
---

# GoGoCompare

A catalog cashback ranker at `/compare`. It is **not** a travel scraper.

## What it does

- Search approved offers by name or `merchant_domains`.
- Estimate net cashback: catalog `commission_store` % of the typed spend,
  then `FeeRate.system`, then `offer.max_cap ?? fee.max_cap`.
- Shop Now opens the existing offer page and reuses Shop Now / GoLink mint.
- No 6th tab. Home, Wallet, and Profile do not move.

## Flags

| Layer | Default |
| --- | --- |
| `EXPO_PUBLIC_ENABLE_COMPARE` | `"0"` on hosted/store pins |
| `feature.compare` chrome | compiled **hidden** |

## Non-goals

Scrape, GDS, LLM itinerary, a new Railway service.

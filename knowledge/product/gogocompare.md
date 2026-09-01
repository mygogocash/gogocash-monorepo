---
type: Surface
title: GoGoCompare
description: Rank pasted shop URLs by net baht after expected cashback. No scrape, no GDS, no LLM itinerary.
tags: [audience:internal, product, compare]
timestamp: 2026-08-27T00:00:00Z
---

# GoGoCompare

Paste-and-rank at `/compare`, plus eight locked trip kits at `/compare/[kit]`.
It is **not** a travel scraper. Canonical flow:
[cashback/gogocompare](../cashback/gogocompare.md).

## Flags

| Layer | Default |
| --- | --- |
| `EXPO_PUBLIC_ENABLE_COMPARE` | fail-open: only `"0"` hides JS |
| `COMPARE_ENABLED` | Railway emergency brake: only `"1"` opens `POST /compare/rank` |
| `feature.compare` chrome | compiled **hidden** — Markets country gate |
| Admin product-access | Off / Allowlist / Everyone. Empty allowlist = nobody. `/product-access` |

Production stays dark until chrome is live, access is not Off, and `COMPARE_ENABLED=1`.

## Competitor rates

Admin types a customer-facing Shopback net % on the catalog offer (`competitor_rates`, as-of date + caveat). Compare shows GoGoCash baht vs Shopback baht on the same sticker. Shop Now still tracks GoGoCash. Optional paste of `shopback.co.th/{brand}` matches the catalog brand; it never mints Shopback.

## Non-goals

Scrape, GDS, LLM itinerary, a 6th tab, a new Railway service, minting competitor URLs.

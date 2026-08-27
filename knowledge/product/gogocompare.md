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
| `EXPO_PUBLIC_ENABLE_COMPARE` | fail-closed: only literal `"1"` |
| `COMPARE_ENABLED` | fail-closed: only literal `"1"` opens `POST /compare/rank` |
| `feature.compare` chrome | compiled **hidden** |

Hosted/store pins stay `"0"`. Production stays dark until founder enable.

## Non-goals

Scrape, GDS, LLM itinerary, a 6th tab, a new Railway service.

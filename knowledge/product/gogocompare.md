---
type: Surface
title: GoGoCompare
description: Rank pasted shop URLs by net baht after expected cashback. No scrape, no GDS, no LLM itinerary.
tags: [audience:internal, product, compare]
timestamp: 2026-08-27T00:00:00Z
---

# GoGoCompare

Paste-and-rank at `/compare` (catalog chrome, not Profile). Shop pages show a guest-visible GoGoCash vs Shopback card and **Rank this shop** (`/compare?shop=:id`). When Shopback's saved rate beats our headline rate, that card leaves the hero and becomes its own **GoGoCompare** section under Cashback Tracking Period — a two-row rate table with no call to action, because the paste-and-rank form is a dead end from a shop page. In that table the competitor is labelled **Other** with an info affordance and is named only after the member taps it (the rate itself is never withheld); the hero card, by contrast, still names Shopback outright. when we match or beat it, the card stays (with its **Rank this shop** button) and a **Best rate now** chip joins the tag row. Eight locked trip kits sit collapsed below paste at `/compare/[kit]`.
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

Admin types a customer-facing Shopback net % on the catalog offer (`competitor_rates`, as-of date + caveat). Guests see catalog % on the shop vs card and baht on Rank (global FeeRate.system). Shop Now still tracks GoGoCash and still requires sign-in. Optional paste of `shopback.co.th/{brand}` matches the catalog brand; it never mints Shopback. Hide the Shopback line when no rate is saved.

## Non-goals

Scrape, GDS, LLM itinerary, a 6th tab, a new Railway service, minting competitor URLs.

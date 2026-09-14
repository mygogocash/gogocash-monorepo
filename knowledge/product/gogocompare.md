---
type: Surface
title: GoGoCompare
description: Shop-page GoGoCash vs Shopback rate cards. The /compare paste-and-rank page is retired.
tags: [audience:internal, product, compare]
timestamp: 2026-09-09T00:00:00Z
---

# GoGoCompare

**Page status (Option A, 2026-09-09):** the `/compare` paste-and-rank page and `/compare/[kit]` trip kits are **retired**. Soft redirects land on `/`. Profile menu no longer links to GoGoCompare.

**What remains:** shop pages still show a guest-visible GoGoCash vs Shopback card above the Cashback Tracking Period section when compare flags allow it. When Shopback's saved rate beats our headline rate, it is a named **GoGoCompare** section — a two-row rate table with no call to action. In that table the competitor is labelled **Other** with an info affordance and is named only after the member taps it (the rate itself is never withheld); when we match or beat it, the card names Shopback outright and a **Best rate now** chip joins the tag row. There is no **Rank this shop** CTA (that opened the retired page).

It is **not** a travel scraper. Canonical flow:
[cashback/gogocompare](../cashback/gogocompare.md).

## Flags

| Layer | Default |
| --- | --- |
| `EXPO_PUBLIC_ENABLE_COMPARE` | fail-open: only `"0"` hides shop-card JS |
| `COMPARE_ENABLED` | Railway emergency brake: only `"1"` opens `POST /compare/rank` (API kept; page gone) |
| `feature.compare` chrome | compiled **hidden** — Markets country gate |
| Admin product-access | Off / Allowlist / Everyone. Empty allowlist = nobody. `/product-access` |

## Competitor rates

Admin types a customer-facing Shopback net % on the catalog offer (`competitor_rates`, as-of date + caveat). Guests see catalog % on the shop vs card (global FeeRate.system for baht math on the API rank path). Shop Now still tracks GoGoCash and still requires sign-in. Hide the comparison card entirely when no competitor rate is saved.

## Non-goals

Scrape, GDS, LLM itinerary, a 6th tab, a new Railway service, minting competitor URLs, restoring the paste page without an explicit reopen decision.

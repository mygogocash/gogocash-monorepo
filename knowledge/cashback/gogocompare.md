---
type: Flow
title: GoGoCompare
description: Shop-page rate cards vs Shopback; /compare paste page retired. API rank path retained.
tags: [audience:internal, cashback, gogocompare]
timestamp: 2026-09-09T00:00:00Z
---

# GoGoCompare

Issue #2122 / Linear GGC-293 origin. **Option A (2026-09-09):** customer `/compare` paste-and-rank + kit hub **removed** (redirect to `/`). Shop-detail Compare cards and admin `competitor_rates` **kept**.

Same-shop **Shopback** (and later Magpie) comparison uses **admin-entered** `offer.competitor_rates`. No scrape. Shop Now still mints **GoGoCash only**.

## Flags

| Side | Env                          | Open when                                    |
| ---- | ---------------------------- | -------------------------------------------- |
| App  | `EXPO_PUBLIC_ENABLE_COMPARE` | fail-open: only `"0"` hides shop-card JS     |
| API  | `COMPARE_ENABLED`            | literal `"1"` else `POST /compare/rank` 404s |
| Chrome | `feature.compare`          | compiled **hidden** until Markets cell is live |
| Access | Admin `/product-access`    | Off / Allowlist / Everyone. Empty = nobody   |

`COMPARE_ENABLED` is the Railway emergency brake; admin cannot set it. PostHog flags never gate mint or estimates.

## Rank API (retained; no customer page)

`POST /compare/rank` remains for clients/tools that still call it — 1–3 `{ url?, sticker_minor?, shop_id? }` plus optional ISO-2 `country` (default TH). Host allowlist is GoLink's. Match catalog like GoLink (brand token **and** `countryEligibilityClause`), or match `shop_id` directly. Estimates use global `FeeRate.system` + Max cap for **guests and** signed-in members. Unmatched / zero-comm cannot be คุ้มสุด. Never return inbound bps or raw URLs.

Each matched GoGoCash slot may include `competitor_estimates[]` from admin `competitor_rates`. Public list `GET /offer` omits `competitor_rates`. Public detail `GET /offer/:id` adds `competitor_rate_labels[]` and still omits the raw array.

Winner CTA for any remaining caller is existing Shop Now / `openGoLinkTracked`. Do not compose Involve links. Do not mint Shopback URLs.

## Retired: kit hub

The eight locked trip kits on `/compare` / `/compare/[kit]` are gone with the page. Soft redirects only.

Frozen: Shop / GoLink / nav / wallet restyle.

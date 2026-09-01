---
type: Flow
title: GoGoCompare
description: Rank pasted shop URLs by net baht after expected cashback, then mint via existing Shop Now / GoLink.
tags: [audience:internal, cashback, gogocompare]
timestamp: 2026-09-01T00:00:00Z
---

# GoGoCompare (P0)

Issue #2122 / Linear GGC-293. Rank platforms on **จ่ายสุทธิ = ราคา − คืนเงิน**. No scrape. No 6th footer tab.

Same-shop **Shopback** (and later Magpie) comparison uses **admin-entered** `offer.competitor_rates`. No scrape. Winner / Shop Now still mint **GoGoCash only**.

## Flags

| Side | Env                          | Open when                                    |
| ---- | ---------------------------- | -------------------------------------------- |
| App  | `EXPO_PUBLIC_ENABLE_COMPARE` | fail-open: only `"0"` hides JS               |
| API  | `COMPARE_ENABLED`            | literal `"1"` else `POST /compare/rank` 404s |
| Chrome | `feature.compare`          | compiled **hidden** until Markets cell is live |
| Access | Admin `/product-access`    | Off / Allowlist / Everyone. Empty = nobody   |

`COMPARE_ENABLED` is the Railway emergency brake; admin cannot set it. PostHog flags never gate mint or estimates.

## Rank

`POST /compare/rank` — 1–3 `{ url?, sticker_minor? }` plus optional ISO-2 `country` (default TH). Host allowlist is GoLink's. Match catalog like GoLink (brand token **and** `countryEligibilityClause`). Estimates for **logged-in** members only: reconstruct gross from `commission_store` (already net, 0–100) then `cappedConversionNet`. Guest: match metadata, no baht. Unmatched / zero-comm cannot be คุ้มสุด. Never return inbound bps or raw URLs. Winner Shop Now passes the member `region` into `openGoLinkTracked`.

Each matched GoGoCash slot may include `competitor_estimates[]` from admin `competitor_rates` (`platform`, `net_rate_percent`, `as_of`, `caveat`) through the same fee + Max cap path. `rate_source` is `gogocash` | `shopback`. Shopback paste (`shopback.co.th/shopee`, …) is a **compare-only** host map — not on the GoLink allowlist. That slot is `mintable: false`; Shop Now uses the catalog offer against a canonical merchant origin (`https://shopee.co.th`), never `shopback.co.th`. Public `GET /offer` omits `competitor_rates`.

Winner CTA is existing Shop Now / `openGoLinkTracked`. Do not compose Involve links. Do not mint Shopback URLs.

## P1 kit hub

Hub on `/compare` lists the eight locked slugs. `/compare/[kit]` is leave-home → return-home playbook. CTAs mint public partner search/city URLs through existing Shop Now / GoLink — never Involve composers. No invented fares. Pattaya and Bangkok weekend omit flight rows. Osaka USJ/Disney/JR have no mint URL. Pre-trip packing rows use Shopee/Lazada search URLs. LINE/OS share stays locked until 20 `compare_winner_click` events; the template is static and includes the kit city. At most one reminder per kit (shop packing 24h, travel flight/hotel/grab 72h).

Frozen: Shop / GoLink / nav / wallet restyle. No 9th city.

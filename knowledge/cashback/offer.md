---
type: Entity
title: Offer
description: The admin catalog offer, which owns Involve commissions, optional Max cap and the Shop now page. Not the GoGoTrack merchant.
tags: [audience:public, cashback]
timestamp: 2026-09-30T00:00:00Z
---

# Offer

A cashback deal in the **admin catalog**. Its type lives in
`apps/admin/src/types/api.ts`.

## ⚠️ Two different things are called an "offer"

They are separate entities with **no shared fields**. Conflating them is easy
and produces confident, wrong answers.

| | Catalog Offer | GoGoTrack merchant result |
| --- | --- | --- |
| Owns `commissions` | ✅ Involve-shaped objects | ❌ has `cashback_rate: string` |
| Has `offerId` / `networkMerchantId` | ❌ | ❌ — see below |
| Source | admin `/offer` catalog | `GET /agent/v1/gototrack/merchants/search` |

`GET /agent/v1/gototrack/merchants/search` returns only:

```
merchantId · merchantName · brandSlug · cashbackRate · platforms
```

`offerId` and `networkMerchantId` come from
`POST /agent/v1/gototrack/match-merchant`, not from search, and not from the
catalog — see [detection-event](../gototrack/detection-event.md).

## Commissions

The catalog Offer's `commissions` field is the Involve-shaped one. Parsing rules
in [commission-parsing](./commission-parsing.md).

## Competitor rates (admin, Compare only)

`competitor_rates[]` is `{ platform: shopback | magpie, net_rate_percent, as_of, caveat }`.
Admin write only. Public list `GET /offer` omits it. Public detail `GET /offer/:id`
projects `competitor_rate_labels[]` (same four fields) and still omits the raw
array. GoGoCompare rank selects the raw array to show Shopback baht beside
GoGoCash. Never a scrape.

## Max cap (per offer)

| Field | Role |
| --- | --- |
| `max_cap` | Per-offer ceiling on user net after system fee (money path) |
| `upsize_max_cap` | When an upsize window is active, customer **shop display** prefers this (#955) |

Customer shop detail shows a labeled **Max cap** row only when the active cap
is positive (`resolveActiveShopMaxCap` in `apps/app/src/api/merchantMapper.ts`).
That disclosure date is why ledger Max-cap enforcement is gated — see
[conversion-net](../ledger/conversion-net.md).

Global fallback when offer has no `max_cap`: `FeeRate.max_cap` in
[fee-structure](../admin/fee-structure.md).

## Shop now page (#3054)

A brand-level Shop now (no product picked) posts `POST /affiliate/tracking-link`
with `deeplink: ""`. For an Involve offer the API then calls
`POST https://api.involve.asia/api/deeplink/generate` with
`{ offer_id, merchant_id, aff_sub: "user_id:<member id>", deeplink: "" }`,
authorized by a Bearer token from `POST /authenticate` (`INVOLVE_SECRET`,
`key: general`). An empty `deeplink` returns the network's default link for the
offer. For TikTok Shop TH (5005 / 103851) that default opened TikTok's web page
and then the For You feed on iPhone (28 Sep 2026).

`shop_now_url` is an admin-set product page on the offer's reviewed
`merchant_domains`. When set, a general mint sends it as `deeplink`, the path a
pasted GoGoLink product URL already takes. That covers Shop now and no-code
coupons (which ask for a general mint) on web and on every native build since
3 Aug 2026 with no app release, because the server chooses the destination.
Empty keeps the network default. Set it in admin: brand page, **Info from
partner**, **Shop now page**.

| Rule | Where |
| --- | --- |
| Save refuses non-https links, credentials, `aff_sub*` params, partner tracking links, hosts off `merchant_domains`, paths that are not a product shape (`/view/product/`, `/product(s)/`, `/item/`, TikTok `/pdp/<slug>/<id>`), and the #2254 device-blocked campaign | `apps/api/src/affiliate/shop-now-url.ts` |
| A save that changes only `merchant_domains` re-checks the saved page | `AdminService.updateOffer` |
| Mint and status poll derive the same destination | `AffiliateTrackingService.resolveMintTarget` |
| A saved page that fails at mint time refuses (400 `SHOP_NOW_PAGE_REFUSED`); it never falls back to the default | same |
| Admin-only: not in public lists; partner sync never writes it | `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT`, `AFFILIATE_SYNC_FORBIDDEN_FIELDS` |

Not covered: the legacy `POST /involve/create-affiliate` (builds before 3 Aug
2026), `create-affiliate-ai` and GoGoTrack activation still mint the default.

An Involve smart link cannot go here: it is a tracking link, not a merchant
page. Do not pin one by binding a `source: manual` offer to the live provider
ids either. `hasManualProviderBinding` would then quarantine every other
conversion on that provider offer, including GoGoLink purchases.

Proof is a physical device: Shop now opens the product and the click shows in
the Involve dashboard. No server probe can see where TikTok lands.

## Related

[commission-parsing](./commission-parsing.md), [rate-display](./rate-display.md),
[conversion-net](../ledger/conversion-net.md), [golink](./golink.md),
[first-shop](./first-shop.md)

> **Correction, 2026-07-26.** This concept originally attributed `offerId`,
> `networkMerchantId`, and `commissions` all to the GoGoTrack search route.
> None of those three appear in that response. Caught by a verification pass.

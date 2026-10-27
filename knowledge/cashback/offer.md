---
type: Entity
title: Offer
description: The admin catalog offer, which owns Involve commissions and optional Max cap. Not the GoGoTrack merchant.
tags: [audience:public, cashback]
timestamp: 2026-10-27T00:00:00Z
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

`shop_now_url` is an optional, admin-set page on the offer's reviewed
`merchant_domains`. It is saved through the admin update-offer API. The classic
offer form edits it under Info from partner, after Merchant website domains. The
form sends it only when the admin has changed it since the last save, and a
refused save shows the reason beside the field. On a manual programme the field
is not offered unless the programme already holds a page, because the rule
refuses every page there. It is checked and stored only. Nothing mints from it yet: a
later slice will send it to the network for a general mint, behind a flag that
stays off until the read-only audit of stored pages is clean.

| Rule                                                                                                                                                             | Where                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Any page on a reviewed domain, on any path. The host rule is the mint's own: the domain or a subdomain of it, and the merchant-owned short domains listed for it | `belongsToAuthoritativeHost`, `apps/api/src/affiliate/merchant-authorities.ts`                                           |
| https only, no credentials, no port other than the default, no `aff_sub` parameters, no IP address as the host, at most 2048 characters once stored, and stored without its fragment              | `checkShopNowUrl`, `apps/api/src/affiliate/shop-now-url.ts`                                                              |
| Refused when the page is a hash route on the site root: a fragment that starts with `/` or `!/` (also percent-encoded), such as `#/product/1`, because the stored page drops its fragment and would save as the site root. On any other page path the fragment is dropped, so `/men/1-1-hummingbird.html#/1-size-s/8-color-white` is stored as `/men/1-1-hummingbird.html`. A plain fragment such as `#reviews` is accepted and dropped | `checkShopNowUrl`, `apps/api/src/affiliate/shop-now-url.ts` |
| Refused on every row, whatever its source, when the link is a partner tracking link (Involve, AccessTrade, Impact, Optimise)                                     | `isPartnerTrackingLink`, which reads the host lists in `apps/api/src/affiliate/tracking-link-authority.ts`               |
| Refused when the link is a share or short link (a leading `www.` ignored): Shopee `s.shopee.*` and `shp.ee`, TikTok `vt.tiktok.com` and `vm.tiktok.com`, Lazada `s.lazada.*` and its affiliate click host `c.lazada.*`, and every merchant-owned alias     | `checkShopNowUrl` (reuses `goLinkHostRequiresResolution`)                                                                |
| Refused when a query key or value, the fragment or the path carries another http(s) link (also when encoded more than once, written with backslashes or one slash, or next to a malformed escape), or when the link carries Shopee `utm_source=an_*`, `af_siteid`, `pid=affiliates`, Impact `irclickid`, or Lazada `laz_trackid`, `exlaz` or `mkttid`      | `checkShopNowUrl`, `apps/api/src/affiliate/shop-now-url.ts`                                                              |
| Refused when the path is an Impact click path, `/c/<digits>/<digits>/<digits>`, on any account, not only the GoGoCash account                                    | `checkShopNowUrl`, `apps/api/src/affiliate/shop-now-url.ts`                                                              |
| Refused on the #2254 device-blocked campaign (Involve 5031, merchant 103877) when the link is a Shopee product page                                              | `isUnverifiedProductDeeplinkRequest`                                                                                     |
| A refused save returns 400 `SHOP_NOW_PAGE_REFUSED` with the reason in `message`, and writes nothing. The global error filter passes the code through, so the admin field can show the reason | `AdminService.updateOffer`, `apps/api/src/common/sanitised-exception.filter.ts` |
| A save that sends `shop_now_url` checks it against the domains that save leaves: its own `merchant_domains`, else the stored ones                                | `AdminService.updateOffer`                                                                                               |
| A save that does not send `shop_now_url` neither checks nor changes the saved page, including `PATCH /admin/offer/:id/tracking`                                  | `AdminService.updateOffer`                                                                                               |
| Empty or `null` clears the page; an absent field leaves it alone                                                                                                 | `UpdateOfferAdminDto`, `AdminService.updateOffer`                                                                        |
| Partner syncs never write it. A provider refresh drops the field, and the managed sync builders pick only the commercial allowlist                               | `AFFILIATE_SYNC_FORBIDDEN_FIELDS` and `fenceAffiliateSyncPatch` in `apps/api/src/affiliate/affiliate-commercial-sync.ts` |
| Never public: listed in `RAW_PARTNER_LINK_FIELDS` (#3130)                                                                                                        | `apps/api/src/offer/public-offer-fields.ts`                                                                              |

A manual offer cannot hold a Shop now page: its Shop now opens its own tracking
link.

Pages already stored are not cleared or rewritten by this rule. Stored pages
that would fail the check are for a read-only audit, not an automatic repair.
A stored page is re-checked when a link is minted (a later slice), never
trusted because it was saved.

## Related

[commission-parsing](./commission-parsing.md), [rate-display](./rate-display.md),
[conversion-net](../ledger/conversion-net.md)

> **Correction, 2026-07-26.** This concept originally attributed `offerId`,
> `networkMerchantId`, and `commissions` all to the GoGoTrack search route.
> None of those three appear in that response. Caught by a verification pass.

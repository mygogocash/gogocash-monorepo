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
refuses every page there. It is checked on save and checked again at every mint.
The mint reads it only behind `SHOP_NOW_PAGE_MINT_ENABLED`, described below.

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
A stored page is re-checked when a link is minted, never trusted because it was
saved.

### The mint (behind `SHOP_NOW_PAGE_MINT_ENABLED`)

The switch is fail-closed. Only the literal `1` turns it on, and it is read at
each mint. Off, every mint is exactly as before.

With the switch on, a general mint on the primary partner (no product link
picked, or the offer's stored tracking link picked) opens the page:

- A page that passes `checkShopNowUrl` at that mint is the destination. On
  AccessTrade it replaces the member-tag home page (#3111).
- A page that fails the check at that mint (its domains, tracking link, source
  or the #2254 list changed since the save) is not used. The mint takes the
  default link, as with no page, and logs one line per programme per Bangkok day
  in each API process, with the offer id and the reason. The member is never
  refused, and no mint answers `SHOP_NOW_PAGE_REFUSED`.
- A product link the member picked is unchanged. It is the destination, and the
  page is not used.

When a page mint fails, the steps run in this order:

1. The member's cached default link is read, observe only: the read records no
   click. If there is one, it is served. On this mint path its tap time is appended
   to the served row, best effort, as the reuse paths do; the `tracking_taps` row
   is written as for any tap. This holds for any failure: a timeout, a 5xx, a
   ledger 503 or a refusal. The read finds the member's exact row and, for the
   general destination, a legacy general row from before the identity change, so a
   member whose only default link is legacy still gets it.
2. Only a definitive refusal goes on. A definitive refusal is Involve's
   `PROVIDER_REJECTED`, `PROVIDER_PROGRAM_UNAVAILABLE` or
   `GOGOSENSE_DEEPLINK_UNAVAILABLE`; AccessTrade's or Optimise's 502 that carries a
   4xx upstream status other than 401, 403 or 429; or a 4xx the backup path does not
   handle, such as Involve's `INVOLVE_MINT_QUOTA_RATIONED` on a cache miss. The
   default destination is minted once, unless the budget gate holds it back. The
   gate applies only when a backup can actually run for the error and the request
   still waits on a blocking provider: then the time left must cover the page
   attempt's own duration plus 300 ms, so the backup keeps its window. A pollable
   provider is never held back: its request answers 202 at the budget, and the poll
   serves the default once it is written. If the default mint fails, its error is
   the answer and goes to the backup decision, as for any default mint.
3. Otherwise the page mint's error goes to the backup decision, as before. The
   backup decision sees the default's error when the default was tried, and the
   page's error otherwise.

A partner refusal of the page skips the page for that programme for the rest of
the Bangkok day, in that API process, and logs the refusal once, with its code.
The skip also applies to the status poll. Page mints never touch Involve's brand
mint circuit or its tracking relink: a refused page is not counted toward the
circuit and does not rewrite the offer row.

Backup rule: the backup partner runs as before, on the error the primary (or its
default retry) produced. It always takes its own default link and never either
page, its own page included. With the backup off, a partner refusal of the page
still gives the member the default link (step 2). A timeout or outage with no
cached default goes to the backup, as before.

Timeouts: a page mint that times out or fails with a 5xx serves the member's
cached default link when there is one. A member without one is answered as
before, by the backup or with the error. That holds for a server-side failure
only. On a blocking provider a slow page mint is not a failure, and nothing serves
the cached default first. Optimise spaces its calls 12 seconds apart per process,
so in a switch-on wave the first page taps of existing members can queue past the
app's 2.5 second cap. Serving the cached default first and warming the page in the
background is a founder decision, not built here.

Status poll: when the page's own read is still pending, or the page was refused
today, the poll answers with the member's cached default link if there is one,
read through the same observe-only read. So a page mint that is still running can
be answered with the default link, and a page refusal that settles after the
response budget still reaches the member's next poll. The poll never records a
tap.

Changed pages: a page is a new destination, so no member gets a link minted for
the old one. The reuse keys include the destination on Involve
(`apps/api/src/involve/involve.service.ts`, `destinationIdentity`), AccessTrade
(`apps/api/src/accesstrade/accesstrade.service.ts`, `createTrackingLink`) and
Optimise (`apps/api/src/optimise/optimise.service.ts`, `createTrackingLink`).
Impact builds its link from the destination on each mint and keeps no cache. On
Impact the destination is sent only while the offer allows deep linking
(`allows_deep_linking` is not `false`), so the page is not honoured otherwise.

Re-mint cost: each member who taps a page re-mints once on Involve. A re-mint is
a cache miss, and it spends Involve's mint quota (`INVOLVE_MINT_QUOTA_CAP`,
default 1,000, over `INVOLVE_MINT_QUOTA_WINDOW_DAYS`, default 30 days;
`apps/api/src/involve/involve-mint-quota.policy.ts`). The quota is one pool shared
by every programme, and it is rationed above 85 %, so a switch-on wave can ration
new-shop mints everywhere. Under rationing a page mint on a cache miss can answer
422 `INVOLVE_MINT_QUOTA_RATIONED`; the fallback above serves the cached default
when there is one, and otherwise the member gets that refusal, as for a default
mint. Optimise (paced 12 seconds apart per process) and AccessTrade (one new
creative per member and page) re-mint for every member on a changed page too.

Before turning it on, all of these must hold:

1. The read-only audit of stored pages is clean.
2. One controlled sandbox mint per stored page per network (Involve, AccessTrade
   and Optimise). For Optimise, check the campaign id and the encoding of the
   minted link, because a page is sent as the `url` without `pid`.
3. Involve quota headroom covers the members who hold cached default links on
   page programmes, checked against `InvolveMintQuotaService.snapshot()`. The
   switch moves all of them onto new destinations at once.
4. A read-only count of hashless Involve general rows on programmes with a stored
   page. The count is over the `Deeplink` model (`deeplinks` collection): rows with
   no `destination_hash`, an empty or missing `destination_url`, and a `source` of
   `involve` or none, on those programmes' `offer_id` and `merchant_id`. Each such
   member's only default link is legacy, and the fallback reaches it only through
   the legacy read. Use the count to size check 3.

Turning it off stops page mints on the next request, and links already minted
stay valid.

## Related

[commission-parsing](./commission-parsing.md), [rate-display](./rate-display.md),
[conversion-net](../ledger/conversion-net.md)

> **Correction, 2026-07-26.** This concept originally attributed `offerId`,
> `networkMerchantId`, and `commissions` all to the GoGoTrack search route.
> None of those three appear in that response. Caught by a verification pass.

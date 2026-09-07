---
type: Entity
title: Offer
description: The admin catalog offer, which owns Involve commissions and optional Max cap. Not the GoGoTrack merchant.
tags: [audience:public, cashback]
timestamp: 2026-07-27T00:00:00Z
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

## Related

[commission-parsing](./commission-parsing.md), [rate-display](./rate-display.md),
[conversion-net](../ledger/conversion-net.md)

> **Correction, 2026-07-26.** This concept originally attributed `offerId`,
> `networkMerchantId`, and `commissions` all to the GoGoTrack search route.
> None of those three appear in that response. Caught by a verification pass.

---
type: Policy
title: Rate display
description: Customer-facing cashback labels are compact, with no "Up to " prefix.
tags: [audience:public, cashback]
timestamp: 2026-07-26T00:00:00Z
---

# Rate display

Customer-facing `cashback` labels render compact:

```
2.02%
```

**Not** `Up to 2.02%`, and not `2.02 %`.

## Rule

Normalisation happens in three places — API, admin, and mobile. All three must
agree. An agent quoting a rate to a user follows the same format.

## Member rate only (#3129)

Founder decision, 2026-10-21: the app never shows the partner's raw rate
(`Offer.commissions`, e.g. `commissions[0].Commission`) as the member rate.
A member rate is `commission_store` above 0, or `product_type` rows with a
member % or a THB/USD fixed amount. In the customer app every shown member
rate goes through `memberCashbackRate` (`apps/app/src/api/memberCashbackRate.ts`):
the shop page (legacy and v2 bodies, the drawn brand page) and the GoGoLink
result. Catalog cards use the same headline rule (`formatCatalogCashback`).
With no member rate the shop page's hero says "Earn cashback" with no figure.

The API follows the same rule. Every rate label it derives goes through
`memberCashbackRate` in `apps/api/src/offer/member-cashback-rate.ts`, a
line-for-line port of the app's rule (`member-cashback-rate-api-parity.test.ts`
in the app runs both over one corpus). It feeds `resolveOfferCashbackLabel`
(top brands, landing rails, home feed, flash sale, the GoGoTrack catalogue,
share cards, the admin rail previews), GoGoCompare's rate and the GoGoTrack
mapping script. With no member rate the label is empty: cards say "Earn
cashback" with no figure, and GoGoCompare returns the offer as
`zero_commission`, never the winner. No API label reads `commissions`, and
the projections behind them no longer select it.

The admin follows it too. Its own label (`formatOfferCashbackLabel` in
`apps/admin/src/lib/offerDeeplink.ts`, behind the Top Brands panel and mock
mode) goes through `memberCashbackRate` in
`apps/admin/src/lib/memberCashbackRate.ts`, a copy of the API's rule, because
admin code must not import the API package. `memberCashbackRate.parity.test.ts`
in the admin checks it against the API's `resolveOfferCashbackLabel` over one
corpus, so an admin never previews a figure members will not see.

## Related

Pending amounts in the wallet are summed and shown in the user's **local
currency** — see [wallet-state](../ledger/wallet-state.md). How those amounts
are computed (system fee + Max-cap gate) is
[conversion-net](../ledger/conversion-net.md). Shop **Max cap** labels are
disclosure (#955), not a substitute for quoting the rate format above.

## Source

`AGENTS.md` → Learned Workspace Facts.

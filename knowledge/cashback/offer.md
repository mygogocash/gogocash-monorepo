---
type: Entity
title: Offer
description: The admin catalog offer, which owns Involve commissions. Not the GoGoTrack merchant.
tags: [audience:public, cashback]
timestamp: 2026-07-26T00:00:00Z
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

> **Correction, 2026-07-26.** This concept originally attributed `offerId`,
> `networkMerchantId`, and `commissions` all to the GoGoTrack search route.
> None of those three appear in that response. Caught by a verification pass.

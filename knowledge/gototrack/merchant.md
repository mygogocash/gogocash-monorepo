---
type: Entity
title: Merchant
description: A trackable brand. Collections are still named gogosense_*, not gototrack_*.
resource: https://api.gogocash.co/agent/v1/gototrack/merchants/search
tags: [audience:public, gototrack]
timestamp: 2026-07-26T00:00:00Z
---

# Merchant

A brand GoGoTrack can detect and activate cashback for — Shopee, Lazada, and so on.

## Naming trap

GoGoSense was renamed GoGoTrack **on the `dev` branch only — `main` still says
GoGoSense.** On `dev`, routes and code use `gototrack`. **Mongo collections did
not move on either branch.**

| Layer | Name |
| --- | --- |
| Routes / code | `gototrack` |
| Mongo collection | `gogosense_merchants` |

Seeding must upsert `gogosense_merchants` with a `brand_id`. Writing to
`gototrack_merchants` creates a silently empty collection.

## Fields

| Field | Notes |
| --- | --- |
| `merchantId` | GoGoCash's own id. Not the network's. |
| `brand_id` | Links the merchant to its brand record. |
| `packageName` | Android package, e.g. `com.shopee.th`. |

## Customer catalogue: every live brand (2026-10-19)

`GET /gototrack/merchants?country=XX` (and `/merchants/search`) lists:

1. every **enabled, mapped** row from `gogosense_merchants` (detection-ready:
   verified Android packages and an Involve-proven offer), then
2. every **live offer** in that market with no mapped row, alphabetically and
   one entry per brand name. "Live" is the customer catalogue's own rule
   (`src/offer/customer-live-offer-filter.ts`, shared with
   `OfferService.findAll`); the market defaults to `TH`.

Offer-derived entries (`merchant_id` `offer-<source>-<offer_id>`) carry **no
Android packages**: the native detector cannot match them, and they never enter
`listMerchants`, which detect and activate read. Members start them in
GoGoLink, which attributes any live offer by store URL. In the Play build
(catalog mode) every brand starts in GoGoLink anyway. In internal builds the
merchant page sends packageless brands to GoGoLink instead of tracking settings.

Automatic detection for a brand still needs a seeded, mapped row (verified
package, Involve-proven offer); see `seeds/default-gototrack-merchants.ts`.

## Source

`AGENTS.md` → Learned Workspace Facts (GoGoTrack section).

---
name: gogocash-activation
description: >
  Change Shop Now / Activate, Xtra shops, GoGoLink, or GoGoTrack mint without
  breaking attribution or analytics. Use when editing involve mint, xtra-click,
  golink resolution, gototrack activate, or cashback_activation_* events.
---

# Activate returns a tracked deeplink — never compose one

Canonical: [knowledge/gototrack/activation.md](../../../knowledge/gototrack/activation.md),
[knowledge/cashback/golink.md](../../../knowledge/cashback/golink.md),
[knowledge/cashback/offer.md](../../../knowledge/cashback/offer.md).

Offer (Involve catalog) ≠ GoGoTrack merchant (`gogosense_*` collections).

## Mint identity is the server's

`GototrackService.resolveMintIdentity` re-derives `offer_id` /
`network_merchant_id` from the **merchant record**. The caller still sends
match ids (DTO + app deeplink), but money identity is not the client's.

An agent **never composes** an Involve URL by hand — a hand-built link has no
tracking params, so the purchase earns nothing.

## Surfaces

| Kind | Start event | Opened event | Names |
| --- | --- | --- | --- |
| Shop Now offer | `cashback_activation_started` | `affiliate_link_opened` | `brand_name` from catalog |
| Xtra shop | client start + server `affiliate_deeplink_generated` `source_flow=xtra_click` | opened | `shop_name` from **server** lookup — shop detail often has no shop name |
| GoGoLink | start **after** `resolveGoLinkClickTarget` so destination facets use the expanded product URL | opened | `product_title` from OG, not Involve SKU |
| GoGoTrack | `trackGoGoTrackActivationStarted` after prompt accept, before `openUrl` | opened `inventory_kind=gototrack` | `brand_name` |

Analytics: `gogocash-posthog` + `activationDetailProperties()`. Never put the
destination URL on the event. Coupon destinations must ride a ref through to
**opened** or the host/kind drop.

## HTTP must survive analytics failure

`POST /involve/xtra-click` upserts then captures. Capture is `try/catch` so a
PostHog failure cannot 500 a written click. Response stays `{ deeplink }`.

Same idea on mint paths: money write wins; telemetry is best-effort after.

## Rate limit

Both activate routes share one budget
(`knowledge/gototrack/rate-limit-budget.md`). Do not add a second limiter
that can drift.

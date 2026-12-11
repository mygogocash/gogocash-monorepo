---
type: Index
title: Cashback
description: Offers, commission shapes, rate rendering, and brand logo resolution.
tags: [audience:public, cashback]
timestamp: 2026-07-27T00:00:00Z
---

# Cashback

How GoGoCash represents a cashback offer and how its rate and branding must be
rendered. Read this before quoting any percentage to a user.

The activation mechanics live in [gototrack](../gototrack/index.md); this domain
covers what an offer *is*, plus the catalog first-shop path
([first-shop](./first-shop.md)), homepage CTA ([homepage-cta](./homepage-cta.md)),
and order-ID claim backstop ([order-id-claim](./order-id-claim.md)).

## Concepts

- [first-shop](./first-shop.md) — login then mint on session; guest shop is not the default
- [homepage-cta](./homepage-cta.md) — pick a shop then Shop Now; Paste and Go is not the homepage default
- [order-id-claim](./order-id-claim.md) — missing-conversion claim is a recovery backstop, not a homepage CTA
- [offer](./offer.md) — the Offer entity, commissions, and per-offer Max cap
- [affiliate-networks](./affiliate-networks.md) — Asia platform inventory; env names only; credentials in the password manager
- [impact-source](./impact-source.md) — `source=impact` skeleton; mint/postback gated until ≥1 Active contract
- [commission-parsing](./commission-parsing.md) — Involve-shaped objects, not strings
- [rate-display](./rate-display.md) — compact `2.02%`, no "Up to " prefix
- [logo-resolution](./logo-resolution.md) — `resolvePublicOfferLogo` fallback order
- [golink](./golink.md) — paste-a-link → match offer → mint tracked deeplink
- [gogocompare](./gogocompare.md) — paste shop URLs, rank by จ่ายสุทธิ vs Shopback admin rates, mint via GoLink
- [webmcp](./webmcp.md) — catalog site tools on customer web; not GoGoTrack MCP
- [sponsor-subid-map](./sponsor-subid-map.md) — sponsored `/go` click_id overlay; never overwrite mint identity slots
- [sponsor-mvp-e-quest-board](./sponsor-mvp-e-quest-board.md) — Quest-board SponsoredMission cards + badge live gate (#2465)
- [sponsor-mvp-s-openquok-webhook](./sponsor-mvp-s-openquok-webhook.md) — OpenQuok `POST /v1/partner/events` Bearer+HMAC + SY-7 (#2467)
- [rejection-reason-types](./rejection-reason-types.md) — seven reason types on rejected orders; members get the type, never the partner's note (#3131, #5455)

Wallet / withdrawable nets (fee + Max-cap gate) live in
[conversion-net](../ledger/conversion-net.md), not here.

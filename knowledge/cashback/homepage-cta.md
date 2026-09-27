---
type: Policy
title: Homepage CTA
description: Homepage primary CTA is pick a shop then Shop Now. Paste and Go stays available, not the default.
tags: [audience:public, cashback, money-path]
timestamp: 2026-09-27T00:00:00Z
---

# Homepage CTA

Week A ([GGC-283](https://linear.app/gogocash/issue/GGC-283) /
[GGC-280](https://linear.app/gogocash/issue/GGC-280)).

The homepage primary CTA is **pick a shop, then tap Shop Now**. Thai copy is
locked: `เลือกร้าน แล้วกดช้อปเลย`. English source is
`Pick a shop, then tap Shop Now`. The action is All Shops (`/shops`), then
existing Shop Now mint-on-session.

Paste and Go / GoGoLink stays reachable. It is not the homepage default. That
paste path is the bulk of `unattributed_manual_link` orphans.

## Required

- Primary homepage control is the shop-pick CTA, not Paste and Go.
- Shop-pick is the **only filled primary**. Desktop home Paste and Go is
  outline/secondary (not the same green+glow fill). Hierarchy is visual, not
  position-only.
- Inside the desktop GoLink banner, Paste and Go stays **beside** the paste
  input (row). Do not restack Paste above the input.
- Mobile/tablet header GoLink paste box starts covered. The chevron still
  reveals it. Desktop keeps the paste banner **below** the shop-pick CTA.
- Desktop mounts the shop-pick CTA above the GoLink banner. Phone/tablet
  header does **not** show the pill (founder hide 2026-09-07) — covered
  GoLink stays the small-screen chrome. Do not put Paste and Go back as a
  filled homepage primary on desktop. MyCashBack linking stays on Profile
  (no recovery nudge on home).
- v2 phone/tablet Home (Gojek shell) has **no** shop-pick CTA either
  (founder removal 2026-09-27): the Shop service tile, Top Brands and the
  Promotions grid lead to shops. Desktop keeps the CTA as above.
- GoGoLink tab, `/golink`, and the paste box remain for members who already
  have a merchant URL.

## Forbidden

- Do not make Paste and Go the first-shop homepage CTA.
- Do not "fix" logged-out GoGoLink paste — it is inert by design.
- Do not rebuild MyCashback linking.
- Order-ID claim is a backstop, not a homepage CTA — see
  [order-id-claim](./order-id-claim.md).

## Source

`apps/app/src/features/homePrimaryCta.ts`,
`apps/app/src/screens/home/HomePrimaryShopCta.tsx`,
`apps/app/src/screens/CustomerHomeScreen.tsx`,
`apps/app/src/screens/home/MobileTabletHomeHeader.tsx`

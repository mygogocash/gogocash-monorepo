---
type: Policy
title: Order-ID claim
description: Missing-conversion order-ID claim is a recovery backstop only, not a homepage CTA.
tags: [audience:public, cashback, money-path]
timestamp: 2026-09-04T00:00:00Z
---

# Order-ID claim

Week A ([GGC-282](https://linear.app/gogocash/issue/GGC-282) /
[GGC-280](https://linear.app/gogocash/issue/GGC-280)). Placement only. The
intake already exists as [GGC-136](https://linear.app/gogocash/issue/GGC-136)
Missing Conversions: customer submits a claim; support triages. Approval
resolves the case only — it does **not** post cashback, wallet funds, or
points.

Order-ID claim is a **recovery backstop**, not a first-shop path. First shop
is login → mint on session → shop ([first-shop](./first-shop.md)). Homepage
primary CTA is pick a shop then Shop Now
([homepage-cta](./homepage-cta.md)).

## Required

- The claim flow stays at `/missing-orders` (`CustomerMissingOrdersScreen`).
- Members who need it reach it from **secondary** surfaces: My Wallet (post-shop,
  after the transaction list), FAQs (help), Withdraw, and the desktop profile
  rail ("Missing Orders").
- Homepage primary remains shop-pick. Paste and Go stays secondary. Claim is
  not a homepage CTA and does not compete with shop-pick.

## Forbidden

- Do not put order-ID claim on the homepage as a primary or competing CTA.
- Do not treat claim as a substitute for mint-on-session. A missing-order
  claim cannot invent a click that never minted.
- Do not make claim post cashback. GGC-136 stays workflow-only.
- Do not rebuild MyCashback linking. Week B wallet stays parked.
- Do not "fix" logged-out GoGoLink paste — it is inert by design.

## Source

`apps/app/src/features/orderIdClaim.ts`,
`apps/app/src/screens/CustomerMissingOrdersScreen.tsx`,
`apps/app/src/components/ShortcutCardGroup.tsx`,
`apps/app/src/screens/CustomerWalletScreen.tsx`,
`apps/app/src/screens/CustomerFaqsScreen.tsx`

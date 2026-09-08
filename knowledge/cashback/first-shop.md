---
type: Policy
title: First-shop path
description: Login then mint tracking link on session. Guest and continued_without_cashback are not the default first shop.
tags: [audience:public, cashback, money-path]
timestamp: 2026-09-04T00:00:00Z
---

# First-shop path

Week A ([GGC-280](https://linear.app/gogocash/issue/GGC-280/week-a-login-then-mint-is-the-only-first-shop-path) /
[GGC-281](https://linear.app/gogocash/issue/GGC-281/week-a-mint-on-session-kill-continued-without-cashback-as-default)).
The only first-shop path is:

1. Login
2. Mint a tracking link on the GoGoCash session
3. Open the tracked shop

Phone at register is GoGoCash identity, not MyCashback linking.

## Required

- Logged-in Shop Now mints on session (`mintUserTrackingLink`, manual
  activate, or Xtra register). Do not consume a pending post-login Shop Now
  intent until session identity exists — `isAuthed` alone is not enough.
- Guest Shop Now is login-then-mint: store the intent, send the member to
  login, resume mint after identity hydrates. Guest shop is not the happy path.
- `continued_without_cashback` is not a
  `cashback_activation_abandoned.last_stage`. Shop Now never opens an
  unattributed merchant URL. Mint failure stays on GoGoCash (Stay / retry /
  Review Terms).

## Forbidden

- Do not build MyCashback linking. ToS §5.7 closed MyCashback new signups and
  account-linking from 2 Aug 2026. The MyCashback records are not a user pool.
- Do not "fix" logged-out GoGoLink paste — it is inert by design. Week A is
  mint-after-login.
- Stack is Railway + Cloudflare. Do not migrate or invent AWS.

## Follow-ups (not this policy)

- GGC-283: homepage primary CTA is "เลือกร้าน แล้วกดช้อปเลย", not Paste and Go.
  See [homepage-cta](./homepage-cta.md).
- GGC-282: order-ID claim is a backstop, not a homepage CTA. See
  [order-id-claim](./order-id-claim.md).
- #2515 / GGC-284: Week B is unparked. Phone wallet hero is the withdraw
  entry; frozen/risk copy is overlay-translated. See
  [wallet-state](../ledger/wallet-state.md).

## Source

`apps/app/src/features/firstShopPath.ts`,
`apps/app/src/screens/CustomerShopDetailScreen.tsx`

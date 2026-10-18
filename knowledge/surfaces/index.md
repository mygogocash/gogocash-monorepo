---
type: Index
title: Surfaces
description: Which file owns which UI area, and the duplications that must stay in sync.
tags: [audience:internal, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Surfaces

Where a given screen actually lives. The customer app has real duplication that
is intentional but dangerous — editing one copy and not the other is a recurring
bug class.

## Concepts

- [account-page-shell](./account-page-shell.md) — the desktop profile shell and its rail
- [bottom-nav-duplication](./bottom-nav-duplication.md) — two nav implementations, one behaviour
- [foldable-dual-pane](./foldable-dual-pane.md) — Fold / Flip dual-pane + hinge plan (customer app)
- [theme-scope](./theme-scope.md) — dark mode is customer-app only; control vs decorative outlines
- [v2-home-engagement](./v2-home-engagement.md) — design-mix Home engagement cards: Daily Rewards, More feed, Flash Sale, floating widget; three switches each, server flag is the brake

Related: [GoGoSpend](../product/gogospend.md) lives at `/spend` (Profile + Home
strip). It is not a tab. Homepage first-shop CTA is
[homepage-cta](../cashback/homepage-cta.md). Order-ID claim is a backstop, not a
homepage CTA — [order-id-claim](../cashback/order-id-claim.md).

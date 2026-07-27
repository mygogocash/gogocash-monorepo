---
type: Policy
title: Bottom nav duplication
description: Two mobile bottom-nav implementations exist and must stay in sync.
tags: [audience:internal, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Bottom nav duplication

The customer app has **two** mobile bottom-nav implementations:

| File | Used by |
| --- | --- |
| `apps/app/src/components/CustomerMobileBottomNav.tsx` | `AccountPageShell` pages |
| `apps/app/src/screens/home/CustomerMobileBottomNav.tsx` | Home |

**Guards must be kept in sync across both.** Fixing one and not the other is a
recurring bug.

## Auth guarding

Logged-out taps on **Wallet** or **Profile** must redirect to
`/login?callbackUrl=…` via `buildProtectedLoginRedirect`, using
`protectedBottomNavPress` while the session is `ready: false` — **no silent
no-op**.

Never use `<Link href="/profile">` for these. It renders a blank tab.

Gate favorites and my-offers API prefetch until authenticated, to avoid
logged-out 401 noise.

## GoGoLink

Both bottom-nav implementations must stay wired to the same helpers:

- `filterHiddenBottomNavItems()` — drops the tab only when mode is `hidden`
- `isGoLinkComingSoonTab()` — keeps the tab visible but disabled + "Soon" badge
  when mode is `comingSoon`

When **enabled**, pressing GoGoLink from Quest / Wallet / Profile opens
`CustomerGoLinkScreen` as a sheet overlay (`presentation="homeSheet"`) via
`onGoLinkPress` / local sheet state. The standalone `/golink` route only renders
the live screen when `isGoLinkEnabled()` is true — otherwise it redirects home
(`app/golink.tsx`).

Mode resolution: [golink](../cashback/golink.md).

## Related

[account-page-shell](./account-page-shell.md), [golink](../cashback/golink.md)

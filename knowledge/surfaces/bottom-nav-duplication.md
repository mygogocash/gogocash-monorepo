---
type: Policy
title: Bottom nav duplication
description: Mobile bottom nav is a single shared component; home re-exports it.
tags: [audience:internal, surfaces]
timestamp: 2026-07-29T00:00:00Z
---

# Bottom nav (single implementation)

The customer app has **one** mobile bottom-nav implementation:

| File | Role |
| --- | --- |
| `apps/app/src/components/CustomerMobileBottomNav.tsx` | Canonical chrome (AccountPageShell, Home, discovery, shop, auth) |
| `apps/app/src/screens/home/CustomerMobileBottomNav.tsx` | Thin re-export of the shared component (compat for older imports) |

Do **not** reintroduce a second implementation. Auth guards, GoLink
coming-soon, a11y labels, and motion must live only in the shared file.

## Auth guarding

Logged-out taps on **Wallet** or **Profile** must redirect to
`/login?callbackUrl=…` via `buildProtectedLoginRedirect`, using
`protectedBottomNavPress` while the session is `ready: false` — **no silent
no-op**.

Never use `<Link href="/profile">` for these. It renders a blank tab.

Gate favorites and my-offers API prefetch until authenticated, to avoid
logged-out 401 noise.

## GoGoLink

The shared bottom nav must stay wired to:

- `filterHiddenBottomNavItems()` — drops the tab only when mode is `hidden`
- `isGoLinkComingSoonTab()` — keeps the tab visible but disabled + "Soon" badge
  when mode is `comingSoon`

When **enabled**, pressing GoGoLink from Quest / Wallet / Profile opens
`CustomerGoLinkScreen` as a sheet overlay (`presentation="homeSheet"`) via
`onGoLinkPress` / local sheet state. The standalone `/golink` route only renders
the live screen when `isGoLinkEnabled()` is true — otherwise it redirects home
(`app/golink.tsx`).

Mode resolution: [golink](../cashback/golink.md).

## Accessibility

Every tab pressable must set `accessibilityLabel={tc(item.label)}` and
`accessibilityState.selected`. Thai labels may wrap to two lines — do not
reintroduce a hard `maxWidth: 96` clip.

## Related

[account-page-shell](./account-page-shell.md), [golink](../cashback/golink.md)

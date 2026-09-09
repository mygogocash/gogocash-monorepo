---
type: Surface
title: AccountPageShell
description: The desktop profile shell used by Wallet, GoGoTrack, GoGoPass, and account pages.
tags: [audience:internal, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# AccountPageShell

Profile-area pages use `AccountPageShell` on desktop: **Wallet**, **GoGoTrack**,
**GoGoPass**, and account sub-pages.

## Layout

A profile sidebar rail plus a centred **~878px** content column. This is **not**
a standalone full-width `phoneFrame`.

## Rail detection

Pass `showProfileRail` explicitly when pathname rail detection may fail. Use
`normalizePathname` for profile-section routes.

Rail visibility uses `shouldShowProfileRail` — desktop (`width >= 1024`) **or**
early medium rail (`canEarlyProfileRail`: medium size class + height ≥ 600) on
profile hubs. Bottom nav hides whenever the rail shows. Desktop header chrome
(`CustomerDesktopRouteChrome`) stays gated on `desktopBreakpoint` alone.

See [foldable-dual-pane](./foldable-dual-pane.md).

## Desktop footer

Footers share `CustomerDesktopFooter` via `CustomerDesktopFooterSlot` plus
`getDesktopFooterHorizontalPadding()` for the full-bleed breakout. Do not
hand-roll a second footer.

## Rendering when the profile API is slow

The signed-in Profile hub renders **from the session** when the profile API is
slow or failing — gated by `isProfileResourceBlocking`. Do not block the hub on
that request.

After the profile does load, `syncProfileSessionFields` merges username, wallet,
`membership_tier`, and `avatar_url` into the session — see
[wallet-state](../ledger/wallet-state.md).

## Sticky header

`stickyHeader` is an **opt-in** slot on `AccountPageShell`. Default is nothing,
so other account screens keep scrolling as one. It renders as a **sibling of
the page ScrollView**, never a child of it — react-native-web's ScrollView
sets `transform: translateZ(0)` and becomes the containing block for
`position: fixed` / sticky descendants (the same trap as `overlay`).

`ProfileSubPageFrame` forwards it on phone and inlines it in the sheet on
desktop, so a pin cannot sit above the profile rail. First caller: GoGoSpend
`/spend/all` (#2526).

## Header search

The desktop header **⌘K search must remain visible on every desktop route**,
including `/brand` and `/category/*`.

## Related

[bottom-nav-duplication](./bottom-nav-duplication.md), [theme-scope](./theme-scope.md)

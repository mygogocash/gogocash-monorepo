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

## Header search

The desktop header **⌘K search must remain visible on every desktop route**,
including `/brand` and `/category/*`.

## Related

[bottom-nav-duplication](./bottom-nav-duplication.md), [theme-scope](./theme-scope.md)

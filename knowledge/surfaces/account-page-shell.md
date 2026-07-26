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

## Header search

The desktop header **⌘K search must remain visible on every desktop route**,
including `/brand` and `/category/*`.

## Related

[bottom-nav-duplication](./bottom-nav-duplication.md), [theme-scope](./theme-scope.md)

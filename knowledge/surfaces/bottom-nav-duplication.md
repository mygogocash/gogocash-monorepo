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

## V2 navigation pattern

The 2026-09-26 owner request selects the supplied Gojek navigation pattern for
the v2 shell: an opaque, full-width bottom bar, four equal targets, filled icons
above persistent labels, and a green top marker plus a fading green wash on the
selected destination. The selected label is bold. Colours follow GoGoCash's
light/dark theme; competitor assets are not bundled.

V2 stays the same size while scrolling and fills the bottom safe area. Its
destinations remain Home, Deals, Activity and Me. The shared auth, routing,
reselect and profile-avatar behavior still owns every press. Legacy retains its
floating glass pill and scroll-collapse behavior; desktop retains legacy chrome.

The owner's follow-up puts switching motion in the v2 controls: the selection
marker expands/fades over 220ms, and the newly selected icon lifts/scales and
settles over 300ms. Only opacity/transform animate, with native-driver support
and Reduce Motion snapping to the final state. Rapid changes cancel an unfinished
icon pulse. V2 tab/stack page transitions are immediate, and Activity skips the
legacy Wallet reveal while retaining the same authentication guard.

V2 menu switches use `customerV2Navigation.ts`: return from a stack screen to
Home/Me with `dismissTo`, and replace when moving between Deals, Activity and
guest sign-in. A plain `navigate` in the installed Expo router appends another
stack entry; using it for every menu press accumulates hidden screens and makes
each successive switch slower. Preserve the existing tab host and auth callback.
V2 warms the public Deals query alongside Home resources. Reanimated dependency
arrays are web-only; passing them on native emits a warning on every nav render.

The v2 menu routes use `CustomerMenuScreen` to paint a skeleton before mounting
heavy content. It yields across two animation frames, with no minimum loading
timer, and cancels pending work on unmount. A retained screen keeps its content.
`HostedBottomNav` is shared by the tab layout and these stack loading shells;
the same dock stays mounted when skeletons become content. Auth and account
shells must skip their own dock whenever `useBottomNavHosted()` is true.
Cached account/catalog content stays visible during background refreshes.

Home is memoized and its theme-context value stays stable to avoid repainting
the entire retained Home tree on every menu switch. Its banner timer pauses on
blur; looping dot offsets are an Animated native graph rather than a per-frame
JS scroll listener. Preserve these when changing menu or carousel behavior.

## Related

[account-page-shell](./account-page-shell.md), [golink](../cashback/golink.md)

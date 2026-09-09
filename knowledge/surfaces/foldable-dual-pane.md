---
type: Surface
title: Foldable dual-pane customer UI
description: Customer-app plan for Galaxy Z Fold / Flip and future Apple foldables — hinge-aware dual-pane, not width-only tablet chrome.
tags: [audience:internal, surfaces, delivery]
timestamp: 2026-09-09T00:00:00Z
---

# Foldable dual-pane customer UI

**Status:** in progress — Phases 0–4 implemented (foundation, shops dual-pane,
GoGoTrack dual-pane, FoldingFeature bridge, early profile rail).

**Scope lock (founder):** customer app only (`apps/app`). Ambition is
**dual-pane / hinge-aware** layouts, not single-window polish alone.

**Non-goals this program:** admin web/native, enabling iOS `supportsTablet` /
App Store iPad screenshots, inventing Apple dual-screen APIs that do not ship
yet.

## Problem

Today the customer shell is **width-only**:

| Band | Rule | Chrome |
| --- | --- | --- |
| mobile | `< 768` | bottom nav |
| tablet | `768–1023` | still bottom nav; capped ~720 column |
| desktop | `≥ 1024` | desktop header + profile rail; no bottom nav |

Source of truth: [`webDesignParity.ts`](../../apps/app/src/design/webDesignParity.ts)
(`mobileShellLayout`, `getDeviceClass`),
[`useDeviceClass.ts`](../../apps/app/src/hooks/useDeviceClass.ts),
[`AccountPageShell.tsx`](../../apps/app/src/components/AccountPageShell.tsx).

Android already unlocks resize/orientation for foldables via
[`withPlayAndroidWindow.js`](../../apps/app/plugins/withPlayAndroidWindow.js).
That stops Play Console rejects; it does **not** place UI around a hinge or
keep list+detail visible together.

Failures on real folds:

1. **Cover / outer display** — tall narrow phone; bottom nav + fixed clearances
   crush vertical budget.
2. **Unfolded inner (~7–8")** — often lands in tablet band (bottom nav + capped
   column) or flips hard to desktop rail at 1024 with no master–detail.
3. **Book / tabletop posture** — hinge separates two regions; we draw one column
   across the fold.
4. **Flip half-open (tabletop)** — short height; carousels + sticky chrome fight.
5. **Future Apple foldable** — no public hinge API; must keep layouts driven by
   **window size class + aspect**, with Android FoldingFeature as an enhancement
   layer.

## Target UX

```mermaid
flowchart LR
  subgraph detect [Detection]
    W[width height aspect]
    F[Android FoldingFeature]
    W --> C[WindowLayoutClass]
    F --> C
  end
  subgraph chrome [Chrome policy]
    C -->|compact| BN[bottom nav]
    C -->|medium_expanded| DP[dual pane or early rail]
    C -->|expanded| DR[desktop header plus rail]
  end
  subgraph panes [DualPaneLayout]
    DP --> L[list pane]
    DP --> R[detail pane]
    F -.->|isSeparating| G[hinge gutter]
  end
```

**Observable success**

- Unfolded Z Fold (book / flat): shop list stays visible while shop detail opens
  beside it; interactive controls avoid the hinge gutter when `isSeparating`.
- Cover screen and Flip closed: phone chrome stays usable (no clipped CTAs).
- Tabletop Flip: primary content above fold, secondary controls below when
  posture is half-open horizontal.
- Expo web / large phone: dual-pane may activate from **size class alone** so QA
  does not require a fold device for every iteration.
- iOS stays phone-first (`supportsTablet: false`) until a separate store decision.

## Architecture

### 1. Window layout model (cross-platform)

Extend design tokens beside existing `DeviceClass` — do **not** replace
mobile/tablet/desktop overnight. Add a parallel layout class used by shell and
dual-pane:

```ts
type WindowSizeClass = "compact" | "medium" | "expanded";
type FoldPosture = "flat" | "book" | "tabletop" | "closed" | "unknown";

type WindowLayoutState = {
  sizeClass: WindowSizeClass;
  posture: FoldPosture;
  /** When true, reserve gutter from FoldingFeature.bounds */
  isSeparating: boolean;
  hingeBounds: { x: number; y: number; width: number; height: number } | null;
  /** Dual pane allowed for this window */
  canDualPane: boolean;
};
```

**Size-class defaults (starting point — pin in tests):**

| Class | Heuristic | Typical device |
| --- | --- | --- |
| compact | shortest side &lt; 600 **or** width &lt; 768 | cover, Flip closed, phone |
| medium | width 768–1199 and not desktop chrome intent | unfolded Fold, large tablet portrait |
| expanded | width ≥ 1200 **or** existing desktop ≥ 1024 with height budget | desktop web, Fold landscape + desktop mode |

`canDualPane` = `sizeClass !== "compact"` **and** width ≥ ~840 **and**
height ≥ ~500 (rejects short landscape Flip for list|detail).

Keep `getDeviceClass(width)` for existing callers; new chrome reads
`useWindowLayout()` so hinge posture can override (e.g. force dual-pane in book
even if width alone would stay tablet-single).

### 2. Android FoldingFeature bridge

Expo 57 has no first-party fold API. Add a **thin native module + config
plugin** (prefer in-repo Expo module under `apps/app/modules/` over a low-traffic
npm wrapper) that subscribes to Jetpack WindowManager `WindowLayoutInfo` and
emits:

- `state`: FLAT | HALF_OPENED
- `orientation`: VERTICAL | HORIZONTAL → map to `book` / `tabletop`
- `isSeparating`, `occlusionType`, `bounds`

Web / iOS: posture `unknown`, `isSeparating: false`; dual-pane from size class
only.

Do **not** gate dual-pane solely on FoldingFeature — emulators and web must work.

### 3. `DualPaneLayout` primitive

New shared component (suggested path
`apps/app/src/components/layout/DualPaneLayout.tsx`):

- Props: `list`, `detail`, `hasDetail`, `listWidth` (default ~360–420),
  `hingeGutter`, `collapseToStack` when `!canDualPane`.
- Navigation contract: list selection updates route/search params; detail pane
  renders the **same screen component** as the full-page detail route so deep
  links and compact mode stay one code path.
- When `!hasDetail`, detail pane shows an empty state (pick a shop / merchant).
- Hinge: apply `padding` / spacer equal to `hingeBounds` when `isSeparating`.

### 4. Chrome policy changes

| Window | Bottom nav | Profile rail | Desktop header |
| --- | --- | --- | --- |
| compact | yes | no | no |
| medium + dual-pane surface | optional hide when detail focused; default keep until expanded | no (unless profile hub) | no |
| medium profile hubs | yes or compact top bar | **early rail** optional phase | no |
| expanded | no | yes on profile paths | yes |

Reconcile the home **1024 vs 1200** split in home layout helpers when touching
chrome so medium foldables do not get desktop header with tablet home tokens.

## Phased delivery

### Phase 0 — Foundation (no user-visible dual-pane yet)

1. Add `WindowLayoutState` + `getWindowLayoutState(width, height, fold?)` in
   `webDesignParity.ts`; mirror tokens in
   [`packages/brand-shell/src/tokens.ts`](../../packages/brand-shell/src/tokens.ts)
   if breakpoints move.
2. `useWindowLayout()` hook wrapping dimensions + fold bridge stub.
3. Contract tests: cover (~360×800), Fold open flat (~1812×2176 logical dp
   scaled), Fold book separating, Flip tabletop short height, desktop 1280.
4. Keep
   [`withPlayAndroidWindow.js`](../../apps/app/plugins/withPlayAndroidWindow.js)
   as the resize/orientation unlock; do not regress it.

**Exit:** unit tests green; no screen behavior change.

### Phase 1 — Dual-pane shops (highest traffic)

1. Wire shop directory
   ([`CustomerShopDirectoryScreen.tsx`](../../apps/app/src/screens/discovery/CustomerShopDirectoryScreen.tsx))
   + shop detail
   ([`CustomerShopDetailScreen.tsx`](../../apps/app/src/screens/CustomerShopDetailScreen.tsx))
   into `DualPaneLayout` when `canDualPane`.
2. Reuse directory aside patterns
   ([`ShopDirectoryCategoryAside.tsx`](../../apps/app/src/screens/discovery/ShopDirectoryCategoryAside.tsx))
   for filters inside the list pane — do not confuse category aside with entity
   dual-pane.
3. Compact: unchanged full-page push navigation.
4. Render tests + Expo web at 900×700 and 1200×800; Android Fold emulator smoke.

**Exit:** list stays mounted while detail changes; back on compact still pops.

### Phase 2 — Dual-pane GoGoTrack merchants

1. Hub list | merchant detail inside account content column
   ([`CustomerGoGoTrackScreen.tsx`](../../apps/app/src/screens/CustomerGoGoTrackScreen.tsx)).
2. Reuse `AccountPageShell` outer chrome; dual-pane is **inner**.
3. Same route-param contract as shops.

**Exit:** merchant deep link fills detail pane on medium+; stack on compact.

### Phase 3 — Fold bridge + postures

1. Ship Jetpack WindowManager module; map book/tabletop.
2. Hinge gutter in `DualPaneLayout`.
3. Tabletop: optional split for media-heavy surfaces later (home hero not
   required in v1).
4. Cover/Flip compact polish: bottom-nav clearance, single-column grids, no
   desktop rail below expanded.

**Exit:** Fold emulator shows gutter; Flip tabletop does not clip primary CTA.

### Phase 4 — Profile early rail (optional)

Lower rail gate from 1024 → medium size class for profile hubs only, with height
guard. Separate from entity dual-pane; do not ship if Phase 1–2 absorb capacity.

## Test and proof matrix

| Proof | Command / device | Pass means |
| --- | --- | --- |
| Layout math | vitest on `getWindowLayoutState` | cover/Fold/Flip/desktop fixtures match table |
| Shops dual-pane | render test + Expo web resize | list+detail both present at medium |
| GoGoTrack dual-pane | render test | same |
| Android Fold | emulator or device with WindowManager | posture events update gutter |
| Regression | existing tablet/desktop parity tests | 768/1024 contracts still hold |
| iOS | unchanged | `supportsTablet: false` preserved until explicit decision |

Manual GUI proof on Cloud: Expo web width drags for dual-pane; Fold hardware is
a Play device-acceptance follow-up (agents cannot fold a physical hinge in CI).

## Dependency and risk notes

- **Native module cost:** Expo config plugin + EAS rebuild (not OTA). Schedule
  with a native bin release; Phase 1 can ship size-class dual-pane first.
- **Desktop threshold tension:** dual-pane at ~840–1023 must not suddenly mount
  `CustomerDesktopRouteChrome` — keep desktop header at expanded/1024 until
  Phase 4 explicitly changes it.
- **Apple foldable:** treat as large `medium`/`expanded` window; revisit when
  Apple publishes APIs. Do not block Android on Apple rumor timelines.
- **Surface Duo / dual-screen:** `isSeparating` path covers hinge; no separate
  Duo SDK.
- **Admin:** out of scope (decision 1A).

## File touch map (implementation)

| Area | Files |
| --- | --- |
| Tokens / math | `apps/app/src/design/webDesignParity.ts`, `packages/brand-shell/src/tokens.ts` |
| Hook | `apps/app/src/hooks/useWindowLayout.ts` (new), evolve `useDeviceClass.ts` |
| Primitive | `apps/app/src/components/layout/DualPaneLayout.tsx` (new) |
| Shops | `CustomerShopDirectoryScreen.tsx`, `CustomerShopDetailScreen.tsx` |
| GoGoTrack | `CustomerGoGoTrackScreen.tsx` + merchant route |
| Shell | `AccountPageShell.tsx`, `CustomerDesktopRouteChrome.tsx`, bottom nav clearance |
| Native | `apps/app/modules/folding-feature/` + app config plugin registration |
| Tests | `*-window-layout*.test.ts`, directory/GoGoTrack render tests, Play window contract stays |

## Decision needed to start Phase 0

**None for architecture** — this document is the approved direction (1A / 2B).

**Gate only for:** enabling iOS tablet / `supportsTablet: true`, or expanding
scope to admin.

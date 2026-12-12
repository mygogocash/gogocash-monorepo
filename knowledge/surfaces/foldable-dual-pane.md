---
type: Surface
title: Foldable dual-pane customer UI
description: Customer-app plan for Galaxy Z Fold / Flip and future Apple foldables — hinge-aware dual-pane, not width-only tablet chrome.
tags: [audience:internal, surfaces, delivery]
timestamp: 2026-12-12T00:00:00Z
---

# Foldable dual-pane customer UI

**Status:** in progress. On `main` as of 11 Dec 2026: the window layout state
and `useWindowLayout()` (Phase 0), the GoGoTrack dual pane (Phase 2), the
Android FoldingFeature module on `androidx.window` 1.2.0 (Phase 3) and the
early profile rail on medium windows (Phase 4). The shops dual pane (Phase 1)
is built but switched off in `CustomerShopDetailScreen.tsx`
(`embeddedInDualPane = false && ...`) because its list showed a mock "All
Shops" directory; slice 3.4 turns it back on. New work follows the December
2026 plan at the end of this page.

**Scope lock (founder):** customer app only (`apps/app`). Ambition is
**dual-pane / hinge-aware** layouts, not single-window polish alone.

**Non-goals this program:** admin web/native, enabling iOS `supportsTablet` /
App Store iPad screenshots, inventing Apple dual-screen APIs that do not ship
yet. iPhone Duo support is in scope since decision D1 of 11 Dec 2026.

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

Expo SDK 58 bundles `expo-hinge`, but it reports only the hinge angle and a
coarse status: no fold bounds and no `isSeparating`. The app therefore keeps
its own **thin native module**, an in-repo Expo module at
`apps/app/modules/folding-feature/`, that subscribes to Jetpack WindowManager
`WindowLayoutInfo` and emits:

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
| expanded | no | yes on profile paths | website only; the native app shows a navigation rail instead (D2) |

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

## December 2026 plan

The plan of 11 Dec 2026 targets Google Play's adaptive app quality standards
(Tier 3 first: an app keeps its state when a fold, a rotation or a resize
changes the window) and Apple's iPhone Duo. It is a list of small slices
numbered 0.1 to 5.3. These numbers are not the phases above. Each slice is one
concern, at most about 400 changed lines, and opens as a Draft PR.

### Founder decisions (D1 to D8, all option A, 11 Dec 2026)

| ID | Decision |
| --- | --- |
| D1 | iPhone Duo is in scope (slices 4.1 to 4.3 and 5.2). |
| D2 | At 1024 dp and wider the native app shows a navigation rail, not the website's desktop header. The website keeps its header. |
| D3 | The rail starts at 600 dp wide and 480 dp tall, the Android window size class lines. |
| D4 | The shops dual pane is for tablet and foldable widths only, not the desktop website. |
| D5 | New layouts sit behind a PostHog UI flag (`useUiFlag`) that defaults to off. UI flags stay out of money paths. `analytics-flag-money-path-ban.test.ts` checks the API's `withdraw`, `point`, `involve` and `involve-xtra` folders, the app's `withdraw` folder and the five money screens it names; a flag in a money module outside that list is not caught. |
| D6 | `androidx.window` moves from 1.2.0 to 1.5.1 in the slice 2.2 native build. |
| D7 | The half-open tabletop posture shows one pane. |
| D8 | The iOS portrait lock is tested in Xcode's Device Hub simulator before anything changes. |

### Slice 1.4 triage decisions (11 Dec 2026)

The slice 1.4 triage numbers its own questions, separate from D1 to D8
above. The founder answered three of them: "D1 c, D2 ok, D4 phone". On
12 Dec 2026 the founder answered D3: "Above the layout switch, keep typing."

| ID | Decision |
| --- | --- |
| Triage D1 | The withdraw page keeps one MyCashback value and one payout destination for the whole visit; a width change alters neither, and the page asks the member to confirm before it replaces a destination. Today the phone guide always adds linked MyCashback while the desktop form uses the opt-in toggle, and on a phone a crypto destination is swapped for a payable method without asking. |
| Triage D2 | The desktop withdraw page takes the profile frame: one `ProfileSubPageFrame` at both widths, with the profile rail only on desktop, so the wallet step-up sheet keeps a typed password or code across 1024. The PR carries before and after screenshots. |
| Triage D4 | Changing the password asks for the current password first at both widths (the phone's two-step flow). The desktop section that sets a new password in one step goes. |
| Triage D3 | The profile detail sheets live above the layout switch, so an open sheet and what is typed in it outlast a crossing of 1024 in either direction. Personal Information's change-password, change-email and change-phone pop-ups sit in one host above the screen's switch, keyed on the account (`ProfileInfoSheetHost`). Account Settings draws its change-password pop-up after the page, above its switch (#9183). Personal Information's open edit is one draft per account in the screen (`useProfileInfoEditDraft`): the open card and each field the member changed, held in memory only, never in device or browser storage. Switching cards keeps the other card's typing. Today's page taking the edit over at the line follows. |

### Slices

| Slice | Change | Ships as |
| --- | --- | --- |
| 0.1 | Tier 3 run on foldable emulator sizes (802×802, 768×1024 and 1024×768, 480×768, split screen) with the emulator's fold, rotate and posture commands: is the activity restarted, and are the scroll position, typed text and screen stack kept? | no code |
| 0.2 | This page brought up to date | docs |
| 1.0 | Playwright checks at 600, 767, 802, 840, 1023, 1024 and 1024×768 | test only |
| 1.1 | The root route chrome keeps one component tree on both sides of the 1024 line, so routed screens keep their state when the window crosses it (#9006) | OTA |
| 1.2 | Folded into 3.4: the `DualPaneLayout` collapse path has no production caller yet, and the shops dual pane is off. The GoGoTrack merchant pane keeps no state, but its list keeps a scroll position: below 840 dp the screen shows only the merchant, so crossing that line and back remounts the list at the top (`CustomerGoGoTrackScreen.tsx`) | none |
| 1.3 | `AccountPageShell` keeps the page body mounted when the profile rail appears or goes (#9012) | OTA |
| 1.4 | The same fix for the screens that still swap layouts at 1024. The triage found 7 HIGH rows (money or account security), 19 MEDIUM rows and 5 LOW groups: one PR per concern, money and account security first. The MyCashback flag, the payout destination and the password flow follow the triage decisions above. The first PR keeps a Missing orders claim across the line (#9022). Money screens get a full review | OTA, about 26 PRs |
| 1.5 | Hinge geometry, first part: one pane in the half-open tabletop posture (D7); no hinge gutter for a horizontal hinge, which runs across both panes rather than between them; the fold bounds converted from window pixels to dp in JS; and a failed first fold read handled (#9019). The list edge at the hinge in book posture moves to 3.5 and an honest minimum height to 3.1 | OTA |
| 1.6 | Thai and Vietnamese for the dual pane's empty line and the GoGoTrack cashback line (#9014) | OTA |
| 2.1 | Fold module: re-subscription after the activity restarts, and `occlusionType`. The module keeps sending `FoldingFeature.bounds` in window pixels; the JS converts them to dp (1.5) | native build |
| 2.2 | `androidx.window` 1.2.0 to 1.5.1 (D6) | native build |
| 2.3 | Only if 0.1 shows a restart on fold: `density` added to the handled configuration changes | native build |
| 3.1 | Window size class helper on Android's lines (width 600, 840, 1200, 1600; height 480, 900), unused at first, and an honest dual-pane minimum height: the 600 dp compact line hides today's 500 dp token | OTA |
| 3.2 | One shared rule for the bottom bar, the rail, the desktop header and the profile rail | OTA, two PRs |
| 3.3 | Navigation rail on medium and wider windows, built from the bottom bar's items, behind the D5 flag | OTA, three PRs |
| 3.4 | Shops dual pane back on with live data, behind the D5 flag; takes in slice 1.2, including the GoGoTrack list's scroll position across 840 dp | OTA |
| 3.5 | No profile rail on dual-pane screens at 840 to 1023 dp, and the list edge at the hinge in book posture | OTA |
| 3.6 | Width caps at 600 to 767 dp, dialog and sheet widths, 48 dp touch targets, keyboard and mouse basics | OTA, two or three PRs |
| 4.1 | The iOS build image pinned to one with the iOS 27.1 SDK | native build |
| 4.2 | An Xcode 27.1 build checked against Apple's current app setup rules (UIScene, launch screen) | native build |
| 4.3 | iPhone Duo pass in the Device Hub simulator: side safe areas, bottom nav, rotation | OTA |
| 5.1 | Foldable screenshots in Play Console | store, founder |
| 5.2 | iPhone Duo screenshots | store, founder |
| 5.3 | Target Android 17 (API 37) | native build |

An OTA slice reaches phones only after the founder's go for a production
update; a native build slice waits for a store build.

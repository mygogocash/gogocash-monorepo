# Premium stage-change motion for every menu and button

## Context

Founder request 2026-08-15: every state change behind a button or menu should
move like the Apple marketing site — content glides between stages, nothing
snaps. The GoLink cover transition (#1859) set the pattern and the lesson:

**The lesson that shapes this plan.** A per-component animation was built for
the GoLink cover and failed live on the simulator: three siblings reflow on
that state flip, and animating one of them desynchronized the other two. The
fix was one native `LayoutAnimation` at the state flip. The general rule:

> Animate at the STATE CHANGE, not at the component. If a press reflows
> layout, configure one native layout transition and flip the state. Reserve
> per-component `Animated` values for transform/opacity accents (chevrons,
> press scale, selection pills) that never move layout.

## What already exists (reuse, do not reinvent)

- `motion.ts` tokens — durations, cubic-bezier easings, press scales. Every
  new animation draws from here; no literal durations in components.
- `MotionPressable` — press scale/opacity on every button already.
- `bottomNavScrollCollapse` — scroll-driven bottom-nav hide.
- `LayoutAnimation` precedent + reduced-motion guard shape (#1859).
- `useReducedMotion` — every stage change must snap when it is on.
- Guard tests: `motion-120hz.test.ts` pins animation contracts as source
  scans. Every slice below adds its pin there.

## Inventory of stage changes (audit before build)

Slice 0 walks the app and tags each interactive stage change with its
mechanism. Expected classes:

| Class | Examples | Mechanism |
| --- | --- | --- |
| Layout reflow | GoLink cover (done), wallet filter sections, missing-orders claim filters, quest period chips revealing different lists | `LayoutAnimation.configureNext` at the state flip |
| Selection indicator | bottom nav active pill, `CustomerSectionTabs`, `ListFilterBar` chips | Animated transform of ONE indicator element (slide/scale), native driver |
| Content swap, same footprint | tab panel content, quest rank rows, wallet list pages | cross-fade + small translateY (`runFadeSlideTiming`), native driver |
| Overlay entry/exit | sheets, dialogs, region selector | spring/decel translateY + backdrop fade (largely exists; audit for snaps) |

## Slices

1. **Audit + tokens.** Walk every screen; produce the table above with file
   references. Add missing tokens (`stageChange`, `selectionSlide`) to
   `motion.ts` in one place. No behavior change.
2. **Bottom nav + section tabs.** The most-touched menus. Selection pill
   slides between items (native-driver transform); icon+label get the press
   scale they already have. Pin in `motion-120hz.test.ts`.
3. **Filter chips and list stage changes.** `ListFilterBar`, wallet filter
   sections, missing-orders claim filters: `LayoutAnimation` at each filter
   flip so result lists glide. One shared helper
   (`configureStageChange(reducedMotion)`) so the reduced-motion guard cannot
   be forgotten — promote the #1859 inline pattern into it.
4. **Tab/panel content swaps.** Cross-fade + 8pt translateY on panel change
   where footprint is stable; `LayoutAnimation` where it is not.
5. **Polish pass on overlays.** Audit sheets/dialogs for single-frame
   entries; align to `motion.easing.out` + spring where the design wants it.

Each slice: RED source-scan pin first, live simulator verification (the
Debug build loop from #1731's smoke recipe), screenshots on the PR.

## Do not

- Do not animate layout with compositor transforms (#1122's ghost).
- Do not put literal durations/easings in components — tokens only.
- Do not animate anything when `useReducedMotion()` is true.
- Do not add a dependency (reanimated etc.) without a Gate 1 decision — the
  built-in Animated + LayoutAnimation cover every class above.

## Verification

- `motion-120hz.test.ts` grows one pin per slice.
- Live simulator cycle per slice: cover/uncover, tab hops, filter flips —
  settled layout correct AND mid-transition frame captured.
- `npm test` + `npm run test:render` in `apps/app` per slice.

# Guide Motion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every interaction in the new design (presses, selection, open/close
boxes, sheets, chip-set amounts) moves with the menu bar's feel: option B.

**Architecture:**
- **Press.** One press primitive serves the whole app: the existing
  `MotionPressable`, which today snaps its scale on phones. It gets a
  Reanimated phone path and a crossfaded pressed tint. Kit controls and guide
  screens move onto it.
- **Sheets.** `GuideSheet` animates its own entrance and exit inside a
  `Modal animationType="none"`. A `GuideSheetPresence` wrapper gives the
  sheets that are closed by removal a chance to slide out.
- **Open and close.** A `GuideCollapse` / `GuideChevron` pair animates inline
  open and close.
- Everything reads the existing `motion` tokens and respects Reduce Motion.

**Tech Stack:** Expo SDK 58, React Native 0.88 RC, react-native-reanimated
4.7.0, react-native-worklets 0.13.0 (`scheduleOnRN`), react-native-web,
vitest + @testing-library (happy-dom render suite).

**Spec:** `docs/superpowers/specs/2026-10-23-guide-motion-design.md`

**Deviation from the spec, deliberate:**
- **What the spec named:** a new `GuidePressable` in `src/design/guide/`.
- **What exists:** `src/components/MotionPressable.tsx` (99 callers) already
  is that primitive. It animates on web via a CSS transition and snaps on
  phones.
- **The plan:** upgrade it in place instead of adding a second press component.
  The old-design screens that use it get smoother presses too. The spec
  already accepts that for shared components, because the old design is
  opt-out only.

**Second deviation:** a selected state's fill and border crossfade, through
`GuideSelectedFill`. Its text colour still switches instantly, because
animating text colour would need every `GText` to become animated. The fill
carries the feel.

## Global Constraints

**Timing values.** All of these come from `motion`:
- press-in: `motion.duration.micro` = 90 ms, `out`;
- press release: `motion.spring.press` = `{ damping: 36, stiffness: 520, mass: 0.6 }`;
- colour crossfades: `motion.duration.base` = 220 ms, `out`;
- collapse: `motion.duration.accordionExpand` = 300 ms, `out`. The content
  rises 6 dp as it opens;
- chevron: `motion.duration.accordionChevron` = 280 ms, a 0° to 180° turn;
- sheet open: `motion.spring.sheet` = `{ damping: 36, stiffness: 300, mass: 1 }`.
  The dim fades in over `motion.duration.base`;
- sheet close: a timing animation (not a spring) of `motion.duration.base`
  (220 ms), `in` easing.

**Scales:**
- ordinary controls: `motion.scale.press` = 0.97;
- tiles: `motion.scale.tilePress` = 0.94;
- full-width rows: `motion.scale.subtlePress` = 0.98;
- disabled: 1 (no scale).

**Constraints:**
- **Reduce Motion** (`useReducedMotion()` true): every press, tint, collapse,
  chevron, sheet and count-up lands on its end state at once.
- **Transform and opacity only,** except `GuideCollapse`'s clipped height.
- **No new dependencies.** Import `scheduleOnRN` from `react-native-worklets`,
  never `runOnJS`.
- **Haptics unchanged.** No `lib/haptics` call is added or removed.
- **`onPress` timing unchanged.** Nothing waits on an animation before acting,
  except a sheet's unmount.
- **Accessibility unchanged.** `accessibilityRole`, `accessibilityState`,
  `aria-expanded` and labels stay on the same element. Collapsed content is
  not in the tree.
- **Never run the unit and render vitest suites at the same time.** Read the
  `Tests` line, not the exit code: vitest exits 0 on a red run here.
- **Test configs pin `EXPO_PUBLIC_DESIGN_MIX: "none"`.** A guide render test
  sets the pieces it needs, as the existing `design-guide-*.render.test.tsx`
  files do.
- **`Platform.OS` is `"web"` under both vitest configs** (react-native-web
  alias), so phone-only paths are exported for direct testing.
- Ships JS-only (OTA-capable). One PR per task group (1-2, 3-4, 5-7, 8-12,
  13-14), each to preview first.

## Review Focus

1. **Rapid close-then-reopen of a sheet.** Tapping a trigger again while the
   sheet is still sliding out should end with the sheet open, `onDismissed`
   not fired, and no flash. Test in Task 3.
2. **Navigating away while a sheet is closing.** The screen unmounts mid-exit.
   There should be no React "state update on an unmounted component" error,
   no stuck `Modal` swallowing touches, and no late `onDismissed`. Test in
   Task 3.
3. **Press then slide the finger off.** The button should spring back and
   `onPress` should not fire. `onPressIn` and `onPressOut` still reach the
   caller. Test in Task 1.
4. **Content growing inside an open box.** A coupon error appearing under the
   input should make the box follow its new height, and it should stay open.
   Test in Task 5.
5. **Two answers swapping in a one-at-a-time accordion** (Invite FAQ). The old
   answer collapses while the new one opens, and both end in the right state.
   Test in Task 6.

---

### Task 1: `MotionPressable` animates on phones and crossfades a pressed tint

**Files:**
- Create: `apps/app/src/theme/motionPressModel.ts`
- Modify: `apps/app/src/components/MotionPressable.tsx`
- Test: `apps/app/src/__tests__/motion-press-model.test.ts`
- Test: `apps/app/src/__tests__/motion-pressable-native.render.test.tsx`

**Interfaces:**
- Produces: `motionPressPlan(input: { disabled: boolean; pressScale: number; reducedMotion: boolean }): { inMs: number; release: "press" | null; scale: number; tintMs: number }`.
- Produces: `MotionPressable` gains `pressedTint?: string`, the colour of an
  absolutely filled layer that fades in while pressed. Its radius is the
  resolved style's `borderRadius`. Existing props keep their meaning:
  `pressScale` (default `motion.scale.press`), `hoverLift` (default `true`),
  `style` (object, or a function of `{ pressed, hovered }`).
- Produces: `NativeMotionPressable` (same props), the phone path, exported for
  tests. `MotionPressable` renders it when `Platform.OS !== "web"` and keeps
  today's CSS-transition path on web.

- [ ] **Step 1: Write the failing model test** `motion-press-model.test.ts`:
  - `motionPressPlan({ disabled: false, pressScale: 0.97, reducedMotion: false })`
    equals `{ inMs: 90, release: "press", scale: 0.97, tintMs: 220 }`;
  - the same with `pressScale: 0.94` gives `scale: 0.94`;
  - `reducedMotion: true` gives `{ inMs: 0, release: null, scale: 1, tintMs: 0 }`;
  - `disabled: true` gives `scale: 1`, with `tintMs` still 220.
- [ ] **Step 2: Run it and confirm it fails.** Run `cd apps/app && npx vitest run --config vitest.config.ts src/__tests__/motion-press-model.test.ts`.
  Expected: FAIL, cannot resolve `@mobile/theme/motionPressModel`.
- [ ] **Step 3: Implement `motionPressPlan` in `motionPressModel.ts`.** Read
  `motion.duration.micro`, `motion.duration.base` and the input scale. No
  literals except 1.
- [ ] **Step 4: Run it and confirm it passes.** Same command. Expected: 4 passed.
- [ ] **Step 5: Write the failing render test** `motion-pressable-native.render.test.tsx`.
  Render `NativeMotionPressable` with `onPress`, `onPressIn`, `onPressOut`
  spies, `pressedTint="#123456"`, `style={({ pressed }) => ({ borderRadius: 12, opacity: pressed ? 0.5 : 1 })}`
  and `testID="p"`. Assert:
  - a press fires `onPressIn`, `onPressOut` and `onPress` once each;
  - pressing down, then leaving and cancelling (the Review Focus 3 path),
    fires `onPressIn` and `onPressOut` but not `onPress`;
  - the style function receives `pressed: true` while held, so the
    `opacity: 0.5` style is applied;
  - the tint layer `testID="p-press-tint"` exists, with `borderRadius: 12`
    and `pointerEvents="none"`;
  - with `disabled`, no handler fires.
- [ ] **Step 6: Run it and confirm it fails.** Run `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/motion-pressable-native.render.test.tsx`.
  Expected: FAIL, `NativeMotionPressable` is not exported.
- [ ] **Step 7: Implement `NativeMotionPressable` in `MotionPressable.tsx`.**
  - Base it on `Animated.createAnimatedComponent(Pressable)`.
  - Keep pressed state in React state, set from `onPressIn` / `onPressOut`.
    Call the caller's handlers first. Resolve a function `style` with
    `{ pressed, hovered: false }`, and pass `[resolvedStyle, animatedScale]`.
  - Shared value `p`, from 0 to 1:
    - press-in: `withTiming(1, timingConfig(plan.inMs, "out"))`;
    - release: `withSpring(0, springConfig("press"))`, or an instant
      assignment when `plan.release` is null.
  - Scale: `1 - (1 - plan.scale) * p`.
  - Tint layer: an `Animated.View` with `StyleSheet.absoluteFill`, its
    `backgroundColor` set to `pressedTint`, `pointerEvents="none"`, the
    resolved `borderRadius`, and its own shared value timed over
    `plan.tintMs`. Render it as the first child so content sits above it.
  - The web path also renders the tint layer, as a plain `View` whose opacity
    follows `pressed` with a CSS `transition` of
    `opacity ${motion.cssTransition.duration} ${motion.cssTransition.timingFunction}`.
- [ ] **Step 8: Run it and confirm it passes.** Same command. Expected: all
  passed.
- [ ] **Step 9: Run the regression.** Run
  `cd apps/app && npx vitest run --config vitest.config.ts src/__tests__/motion-interaction-parity.test.ts`
  first. Then, separately, run
  `npx vitest run --config vitest.render.config.ts src/__tests__/customer-account-setup.render.test.tsx src/__tests__/design-guide-invite-route.render.test.tsx`.
  Expected: all pass. These cover existing `MotionPressable` callers.
- [ ] **Step 10: Commit.** `feat(app): MotionPressable animates presses on phones and crossfades a pressed tint`

### Task 2: Kit controls move onto `MotionPressable`, guarded

**Files:**
- Modify: `apps/app/src/design/guide/GuideControls.tsx`: `GuideButton`,
  `GuideRoundButton`, `GuideTextLink`, `GuideMenuRow`, `GuideShopNowButton`.
- Modify: `apps/app/src/design/guide/GuideBlocks.tsx`: `GuideSegmented`
  options, `GuidePill`, `GuideCopyPill`.
- Modify: `GuideCouponCard.tsx`, `GuideServiceTile.tsx` (tile),
  `GuideShareSheet.tsx` (tile and channel row), `GuideShops.tsx`. All are in
  `apps/app/src/design/guide/`.
- Modify: `apps/app/src/design/guide/GuideMotion.tsx`: add `GuideSelectedFill`.
- Create: `apps/app/src/__tests__/guide-motion-guard.test.ts`
- Create: `apps/app/src/__tests__/design-guide-selected-fill.render.test.tsx`

**Interfaces:**
- Consumes: `MotionPressable` (`pressedTint`, `pressScale`, `hoverLift`) from Task 1.
- Produces: `GUIDE_RAW_PRESSABLE_ALLOWLIST`, a `ReadonlyMap<string, string>`
  from repo-relative path to reason, exported from the guard test file. Task
  13 extends it.
- Produces: `GuideSelectedFill({ borderColor, color, radius, selected, testID }: { borderColor?: string; color: string; radius: number; selected: boolean; testID?: string })`.
  - It is an absolutely filled layer with `pointerEvents="none"`, carrying
    `color` (and `borderColor` with width 1 when given).
  - Its opacity animates to `selected ? 1 : 0` over `motion.duration.base`
    on `out`. Reduce Motion snaps it.

**Conversion rule, used here and in Tasks 8-12:**
- **Replace:** `<Pressable` becomes `<MotionPressable hoverLift={false}`.
- **Background colour:** a `pressed ? A : B` background becomes resting `B`
  plus `pressedTint={A}`. The colour stays identical at rest and at the end
  of the press.
- **Opacity:** a pressed opacity tweak (`opacity: pressed ? 0.9 : 1`) is
  dropped. The tint and scale replace it.
- **Scale by role:**
  - tiles and images: `pressScale={motion.scale.tilePress}`;
  - full-width rows and list items: `pressScale={motion.scale.subtlePress}`;
  - everything else keeps the default.
- **Hover:** `hoverLift={false}` keeps web hover exactly as today, which is none.
- **Selected state:** a `selected ? A : B` background (also `active`,
  `chosen`, `on`; 19 sites in guide screens at `245d4c2e`) becomes resting
  `B` plus `<GuideSelectedFill selected={selected} color={A} radius={<the element's borderRadius>} />`
  as its first child. A selected border colour moves into the fill's
  `borderColor`. The text colour keeps its instant swap.

- [ ] **Step 1: Write the failing guard test** `guide-motion-guard.test.ts`.
  Read every `.tsx` under `src/design/guide/` and expect no `<Pressable`
  outside `GUIDE_RAW_PRESSABLE_ALLOWLIST`. The allowlist starts with:
  - `src/design/guide/GuideSheet.tsx`: "the dim backdrop is not a control";
  - `src/design/guide/GuideDock.tsx`: "the menu bar keeps its own motion".

  On failure, the message lists each offending file with its count.
- [ ] **Step 2: Run it and confirm it fails.** Run `cd apps/app && npx vitest run --config vitest.config.ts src/__tests__/guide-motion-guard.test.ts`.
  Expected: FAIL listing `GuideControls.tsx` (5), `GuideBlocks.tsx` (3),
  `GuideShops.tsx` (2), `GuideCouponCard.tsx`, `GuideServiceTile.tsx` and
  `GuideShareSheet.tsx` (1 each).
- [ ] **Step 3: Convert each listed kit file** by the conversion rule.
  `GuideButton` `kind="main"` keeps `backgroundColor: disabled ? g.surface : g.button`
  and gets `pressedTint={disabled ? undefined : g.greenPressed}`.
- [ ] **Step 4: Run it and confirm it passes.** Same command. Expected: PASS.
- [ ] **Step 5: Write the failing `GuideSelectedFill` test.** Assert:
  - `selected` true renders the layer at opacity 1 with `color` and
    `borderRadius: radius`;
  - false gives opacity 0;
  - `pointerEvents` is `"none"`;
  - with `borderColor`, `borderWidth` is 1.

  Run `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-selected-fill.render.test.tsx`.
  Expected: FAIL, not exported.
- [ ] **Step 6: Implement `GuideSelectedFill`** in `GuideMotion.tsx`, in the
  file's existing style (`useReducedMotion`, `timingConfig`). Run the same
  command. Expected: PASS.
- [ ] **Step 7: Run the kit regression,** one suite at a time. Run
  `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-kit.render.test.tsx src/__tests__/design-guide-kit-fixes.render.test.tsx src/__tests__/design-guide-home.render.test.tsx src/__tests__/design-guide-withdraw-route.render.test.tsx`.
  Expected: all pass. A test that asserted a pressed `backgroundColor` now
  asserts the `press-tint:<testID>` layer's colour instead. Change the assertion, not
  the behaviour.
- [ ] **Step 8: Commit.** `feat(app): guide kit controls press like the menu bar`

### Task 3: `GuideSheet` slides in and out

**Files:**
- Modify: `apps/app/src/test-support/reanimatedStub.ts`
- Create: `apps/app/src/test-support/workletsStub.ts`
- Modify: `apps/app/vitest.config.ts`, `apps/app/vitest.render.config.ts`:
  alias `react-native-worklets` to the new stub, next to the reanimated alias.
- Modify: `apps/app/src/design/guide/GuideSheet.tsx`
- Test: `apps/app/src/__tests__/design-guide-sheet-motion.render.test.tsx`

**Interfaces:**
- Produces (stub): `withTiming(to, config?, callback?)` and
  `withSpring(to, config?, callback?)` call `callback?.(true)` synchronously.
  `holdAnimationCallbacks(): () => void` queues callbacks until the returned
  flush runs; it is test-only.
- Produces (stub): `scheduleOnRN(fn, ...args)` calls `fn(...args)`.
- Produces: `GuideSheet` keeps every current prop. `onDismissed` now fires on
  every platform, exactly once per close, after the exit:
  - on iOS, after the `Modal`'s native `onDismiss`;
  - elsewhere, right after the exit animation's callback.
- Produces: `GUIDE_SHEET_CLOSE_MS = motion.duration.base`, exported for Task 4.

- [ ] **Step 1: Write the failing test** `design-guide-sheet-motion.render.test.tsx`.
  Use a host component with a `visible` prop. Assert:
  - `visible` true renders `guide-sheet-panel`.
  - Under `holdAnimationCallbacks()`, setting `visible` false keeps the
    panel rendered. After flush it is gone, and `onDismissed` was called once.
  - Rapid reopen (Review Focus 1): hold, `visible` false, then true, then
    flush. The panel is still rendered and `onDismissed` was not called.
  - Unmount mid-exit (Review Focus 2): hold, `visible` false, unmount the
    host, flush. No `console.error`, and `onDismissed` was not called.
  - With `useReducedMotion` mocked true, `visible` false removes the panel
    with no hold needed.
  - The Android-back path calls `onClose`, as it does today.
- [ ] **Step 2: Run it and confirm it fails.** Run `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-sheet-motion.render.test.tsx`.
  Expected: FAIL, `holdAnimationCallbacks` is not exported, then the panel
  vanishes before the flush.
- [ ] **Step 3: Add the stub changes.** `holdAnimationCallbacks`, the callback
  arguments, `workletsStub.ts`, and the two aliases.
- [ ] **Step 4: Rework `GuideSheet`.**
  - `Modal animationType="none"`. Its `visible` is an internal `mounted` state.
  - On `visible` true: mount, then animate
    - the panel `translateY` from its measured height to 0, on
      `springConfig("sheet")`. Until it is measured, use the window height;
    - the dim opacity from 0 to 1, on `timingConfig(motion.duration.base, "out")`.
  - On `visible` false: animate the panel to its height and the dim to 0, on
    `timingConfig(GUIDE_SHEET_CLOSE_MS, "in")`. The finish callback calls
    `scheduleOnRN(finishExit)`.
  - `finishExit` sets `mounted` false. If an `isMounted` ref is false, it
    returns. If the sheet has been reopened, it does nothing.
  - On iOS, `Modal onDismiss` calls `onDismissed`. Elsewhere, `finishExit`
    calls it.
  - The dim becomes an `Animated.View` behind the existing
    `guide-sheet-dim` Pressable.
  - Reduce Motion: snap the values and finish synchronously.
- [ ] **Step 5: Run it and confirm it passes.** Same command. Expected: all
  passed.
- [ ] **Step 6: Run the regression.** Run
  `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-signin.render.test.tsx src/__tests__/design-guide-withdraw-route.render.test.tsx src/__tests__/design-guide-invite-route.render.test.tsx`.
  Expected: all pass, including the held sign-in tests.
- [ ] **Step 7: Run the full unit suite, then the full render suite,** never
  both at once. They prove the stub callback change broke no
  existing animation test. Expected: 0 failed in each `Tests` line.
- [ ] **Step 8: Commit.** `feat(app): guide sheets slide up and down instead of fading`

### Task 4: Sheets closed by removal slide out too; no fading `Modal` left

**Files:**
- Modify: `apps/app/src/design/guide/GuideSheet.tsx`: add `GuideSheetPresence`.
- Modify: every caller that removes a `<GuideSheet visible …>` to close it.
  Find them by `git grep -n -A14 "<GuideSheet" -- 'apps/app/src/**/*.tsx'`,
  then follow each component up to where it is conditionally rendered. As of
  `245d4c2e` that is:
  - `GuideShareSheet.tsx` (`useGuideShareSheet`), `AgeGuide`,
    `BrandCashbackSheet`'s parent, `InviteInfoSheets` (3),
    `InviteShareSheet`, `MethodGuide`;
  - `MissingClaimsGuide`, `MissingFillGuide` (3), `ProfileInfoGuideEdit`,
    `ProfileInfoGuideParts`, `QuestGuideParts`, `QuestShareSheet`;
  - `ScoreGuideLevels`, `SettingsGuideParts`, `SettingsGuideSheets` (2),
    `ShopsGuide`, `WalletGuide` (2), `WithdrawGuide` (2).
- Modify: `apps/app/src/screens/guide/profileInfo/ProfileInfoPasswordSheet.tsx`:
  onto `GuideSheet`.
- Modify: `apps/app/src/components/PushPermissionPrimer.tsx`: onto
  `GuideSheet` and `GuideSheetPresence`.
- Test: `apps/app/src/__tests__/design-guide-sheet-presence.render.test.tsx`
- Modify: `apps/app/src/__tests__/guide-motion-guard.test.ts`

**Interfaces:**
- Consumes: `GuideSheet` (Task 3) and the stub's `holdAnimationCallbacks`.
- Produces: `GuideSheetProps`, the existing prop type, now exported, and
  `GuideSheetPresence({ children }: { children: ReactElement<GuideSheetProps> | null | false })`.
  - When the child goes from an element to null or false, it keeps rendering
    the last element, cloned with `visible: false`.
  - It drops that element after the sheet's exit. `GuideSheet` signals the
    exit through an internal context callback; `onDismissed` stays the
    caller's own.

- [ ] **Step 1: Write the failing presence test.** Render
  `<GuideSheetPresence>{open ? <GuideSheet visible …>{text}</GuideSheet> : null}</GuideSheetPresence>`
  with `open` true and `text` "A". Then, under `holdAnimationCallbacks()`, set
  `open` false and `text` "B". Assert:
  - the panel is still rendered and still shows "A", so the last element is
    frozen;
  - after flush it is gone;
  - reopening then mounts a fresh sheet (child state resets, as today).
- [ ] **Step 2: Extend the guard test.**
  - Fail when a file under `src/design/guide/` or `src/screens/guide/`, or
    `src/components/PushPermissionPrimer.tsx`, contains `animationType="fade"`.
  - Fail when a file with a bare `visible` `<GuideSheet` (`visible` with no
    `=`) does not import `GuideSheetPresence` and is not in a new
    `GUIDE_SHEET_PRESENCE_EXEMPT` set. That set is for components whose
    `visible` prop is threaded through to a toggled parent.
- [ ] **Step 3: Run both and confirm they fail.** Run
  `npx vitest run --config vitest.config.ts src/__tests__/guide-motion-guard.test.ts`,
  then separately
  `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-sheet-presence.render.test.tsx`.
  Expected: FAIL, `GuideSheetPresence` is not exported, and the guard lists
  the callers.
- [ ] **Step 4: Implement `GuideSheetPresence`, then wrap each listed
  caller's conditional.** Move `ProfileInfoPasswordSheet` and
  `PushPermissionPrimer` onto `GuideSheet`, keeping their layouts and testIDs.
- [ ] **Step 5: Run both and confirm they pass.** Same commands, one at a time.
  Expected: PASS.
- [ ] **Step 6: Run the regression on each touched area's suite.** Run
  `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-*.render.test.tsx src/__tests__/*push-permission*.render.test.tsx`.
  Expected: 0 failed.
- [ ] **Step 7: Commit.** `feat(app): sheets closed by removal slide out as well`

### Task 5: `GuideCollapse` and `GuideChevron`

**Files:**
- Create: `apps/app/src/design/guide/GuideCollapse.tsx`
- Test: `apps/app/src/__tests__/design-guide-collapse.render.test.tsx`

**Interfaces:**
- Produces: `GuideCollapse({ children, open, testID }: { children: ReactNode; open: boolean; testID?: string })`.
  - Children are rendered only while open, or while the close animation is
    running.
  - Height comes from `onLayout` on an inner measuring view. Height and
    opacity animate over `motion.duration.accordionExpand` on `out`, with
    `translateY` going from -6 to 0.
  - A content size change while open re-targets the height, so it follows
    without jumping.
- Produces: `GuideChevron({ color, open, size }: { color: string; open: boolean; size?: 16 | 20 })`.
  It draws one `ChevronDown` rotated by `guideChevronAngle(open)` over
  `motion.duration.accordionChevron`.
- Produces: `guideChevronAngle(open: boolean): 0 | 180`.

- [ ] **Step 1: Write the failing test.** Assert:
  - `open` false renders no children;
  - `open` true renders them;
  - under hold, `open` false keeps them until flush, then removes them;
  - after Reduce Motion, `open` false removes them at once;
  - a child that grows after opening keeps the collapse open, with the new
    child visible (Review Focus 4);
  - `guideChevronAngle(true)` is 180 and `guideChevronAngle(false)` is 0.
- [ ] **Step 2: Run it and confirm it fails.** Run `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-collapse.render.test.tsx`.
  Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement both components** in `GuideCollapse.tsx`, using
  `timingConfig` and `scheduleOnRN` for the unmount after close.
- [ ] **Step 4: Run it and confirm it passes.** Same command. Expected: all
  passed.
- [ ] **Step 5: Commit.** `feat(app): GuideCollapse and GuideChevron for smooth open and close`

### Task 6: Open/close boxes use `GuideCollapse`

**Files:**
- Modify: `apps/app/src/screens/guide/withdraw/WithdrawGuide.tsx`:
  - The account menu (`menuOpen`) goes inside a `GuideCollapse`, and the
    `withdraw-guide-menu-room` spacer animates with it. The menu uses
    `GuideChevron`.
  - `CouponBox` keeps its plus and up-arrow icons, swapped with `GuideSpinIn`
    from `GuideMotion.tsx`.
- Modify: `apps/app/src/screens/guide/faqs/FaqsGuide.tsx`
- Modify: `MissingFillGuide.tsx`, `SettingsGuideRoute.tsx` and `MethodGuide.tsx`,
  each in its own `apps/app/src/screens/guide/` folder.
- Modify: `apps/app/src/screens/guide/pass/PassGuide.tsx`: plus and minus via
  `GuideSpinIn`.
- Modify: `apps/app/src/screens/guide/invite/InviteInfoSheets.tsx`: one open
  at a time. The closing and opening `GuideCollapse`s run together.
- Modify: `apps/app/src/screens/guide/age/AgeGuide.tsx`
- Modify: `apps/app/src/components/LearnCenterViewer.tsx`
- Test: extend `apps/app/src/__tests__/design-guide-withdraw-route.render.test.tsx`
  and `apps/app/src/__tests__/design-guide-invite-route.render.test.tsx`.

**Interfaces:**
- Consumes: `GuideCollapse`, `GuideChevron` (Task 5) and `GuideSpinIn`
  (existing: `{ children, spin, testID }`).

- [ ] **Step 1: Write the failing tests.** They use `holdAnimationCallbacks()`,
  so they fail on today's instant unmount.
  - Withdraw: tap the account field; the method rows render and the field's
    `aria-expanded` is true. Under hold, tap a method. The chosen account
    shows at once, `aria-expanded` is false, and the rows are still rendered.
    After flush the rows are gone.
  - Invite FAQ (Review Focus 5): open answer 1. Under hold, tap question 2.
    Answer 2 renders, question 1's `aria-expanded` is false, and answer 1 is
    still rendered. After flush, answer 1 is gone and answer 2 remains.
- [ ] **Step 2: Run them and confirm they fail.** The rows and answer 1
  disappear before the flush. Run `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-withdraw-route.render.test.tsx src/__tests__/design-guide-invite-route.render.test.tsx`.
- [ ] **Step 3: Convert each listed file.**
  - Replace `open ? (<content>) : null` with `<GuideCollapse open={open}>`.
  - Replace `open ? <ChevronUp/> : <ChevronDown/>` with `<GuideChevron open={open}/>`.
  - Where two different glyphs are drawn, wrap them in
    `<GuideSpinIn key={open ? "a" : "b"} spin>`.
  - Keep `aria-expanded` and the testIDs on the same elements.
- [ ] **Step 4: Run every touched area's suite and confirm they pass.** Run
  `npx vitest run --config vitest.render.config.ts src/__tests__/design-guide-*.render.test.tsx`.
  Expected: 0 failed.
- [ ] **Step 5: Commit.** `feat(app): dropdowns, coupon box and FAQ answers open and close smoothly`

### Task 7: Chip-set Withdraw amount counts up

**Files:**
- Modify: `apps/app/src/design/guide/countUpModel.ts`, `apps/app/src/design/guide/useCountUp.ts`
  and `apps/app/src/design/guide/GuideAnimatedNumber.tsx`: add a duration
  option.
- Modify: `apps/app/src/screens/guide/withdraw/WithdrawGuide.tsx`: the amount row.
- Modify: `apps/app/src/screens/guide/withdraw/withdrawGuideModel.ts`
- Create: `apps/app/src/__tests__/design-guide-count-up.test.ts`
- Test: `apps/app/src/__tests__/design-guide-withdraw-route.render.test.tsx`

**Interfaces:**
- Produces: `countUpDurationFor(from: number, to: number, durationMs?: number): number`.
  It returns 0 when `from === to`, `durationMs` when given, and otherwise
  `countUpDurationMs(from, to)`. `useCountUp` uses it.
- Produces: `useCountUp(target, { durationMs?, memoryKey? })` and
  `GuideAnimatedNumber`'s new `durationMs?: number` prop, passed through.
- Produces: `WITHDRAW_CHIP_COUNT_MS = 320`, exported from `withdrawGuideModel.ts`.

- [ ] **Step 1: Write the failing tests.**
  - Unit (`design-guide-count-up.test.ts`):
    - `countUpDurationFor(0, 500, 320)` is 320;
    - `countUpDurationFor(500, 500, 320)` is 0;
    - `countUpDurationFor(0, 500)` equals `countUpDurationMs(0, 500)`.
  - Render: tap `฿500`. The amount input's value is `"500"` at once (form
    state set once, at the start), and the amount's accessibility label reads
    the final figure.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - Add `countUpDurationFor`, and thread `durationMs` through `useCountUp`
    and `GuideAnimatedNumber`.
  - In `WithdrawGuide`, when a quick-amount chip is tapped, set the amount
    once and start a count. While the count runs, overlay a
    `GuideAnimatedNumber` (with `durationMs`) on the input's text, and give
    the input's text `color: "transparent"`. Remove the overlay when it
    settles.
  - Typing never starts a count. Reduce Motion: no overlay.
- [ ] **Step 4: Run them and confirm they pass.** Then run
  `design-guide-withdraw-route.render.test.tsx` again.
- [ ] **Step 5: Commit.** `feat(app): a chip-set withdraw amount counts up to its value`

### Tasks 8-12: Guide screen sweep, one area per task

Same shape for each task. Apply the conversion rule from Task 2 to every raw
`<Pressable` in the listed files, then run that area's render suites.

| Task | Area | Files (`apps/app/src/screens/guide/…`, raw `Pressable` count at `245d4c2e`) | Suites |
| --- | --- | --- | --- |
| 8 | Money | `withdraw/WithdrawGuide` 9, `wallet/WalletGuide` 5, `method/MethodGuide` 3, `method/MethodFields` 1, `method/MethodListGuide` 1, `missing/MissingFillGuide` 6, `missing/MissingClaimsGuide` 3, `missing/MissingGuideParts` 2, `missing/MissingDateBox` 1 | `design-guide-{withdraw,wallet,method,method-list,missing}*.render.test.tsx` |
| 9 | Account | `profile/ProfileGuide` 5, `profileInfo/ProfileInfoGuideParts` 6, `profileInfo/ProfileInfoGuideHeader` 2, `profileInfo/ProfileInfoGuide` 1, `settings/SettingsGuideParts` 5, `settings/SettingsGuideCommunity` 1, `settings/DeleteAccountGuide` 1, `signin/SignInGuide` 3, `signin/SignInCodeStep` 2, `signin/SignInEmailFields` 2, `signin/SignInResetStep` 1, `signin/SignInAgreeSheet` 1, `signin/SignInCountrySheet` 1, `newMember/NewMemberGuide` 3, `age/AgeGuide` 1, `age/AgeWheel` 1; plus `src/components/LineMiniAppSignInSetupCard.tsx` | `design-guide-{profile,settings,signin,new-member,age,reset-link}*.render.test.tsx`, `customer-auth-live.render.test.tsx` |
| 10 | Discovery | `search/SearchGuide` 7, `shops/ShopsGuide` 5, `home/HomeGuide` 4, `home/GuideFlashSaleBar` 1, `brand/BrandGuide` 4, `brand/BrandCashbackSheet` 1, `services/ServicesGuide` 3, `categories/CategoriesGuide` 2, `discover/DiscoverGuide` 1 | `design-guide-{search,shops,home,brand,services,categories,category-page,discover,saved}*.render.test.tsx` |
| 11 | Rewards | `quest/QuestGuideTasks` 4, `quest/QuestGuideParts` 1, `quest/QuestGuideHistory` 1, `quest/QuestShareSheet` 1, `score/ScoreGuideLevels` 2, `score/ScoreGuideEarn` 1, `pass/PassGuide` 2, `invite/InviteGuide` 2, `invite/InviteShareSheet` 2, `invite/InviteFriendsTab` 1, `invite/InviteInfoSheets` 1 | `design-guide-{score,pass,invite}*.render.test.tsx`, `quest-share-sheet.render.test.tsx` |
| 12 | Help | `faqs/FaqsGuide` 4, `notifications/NotificationsGuide` 1, `widget/WidgetCustomizeScreen` 1; plus `src/components/LearnCenterViewer.tsx` | `design-guide-faqs*.render.test.tsx`, `*notifications*.render.test.tsx`, `*widget*.render.test.tsx` |

**Exempt from conversion:**
- `accessible={false}` full-area dim backdrops;
- a `Pressable` whose only child is a `TextInput` (focus wrappers);
- `AgeWheel` and other gesture surfaces whose press is a drag.

Record each exemption in `GUIDE_RAW_PRESSABLE_ALLOWLIST` with its reason.

For each of Tasks 8-12:
- [ ] **Step 1: Convert the listed files** by the conversion rule, adding any
  exemptions to the allowlist.
- [ ] **Step 2: Run the area's suites** with
  `cd apps/app && npx vitest run --config vitest.render.config.ts <globs from the table>`.
  Expected: 0 failed in the `Tests` line. Where a test asserted a pressed
  colour, assert the `press-tint:<testID>` layer instead.
- [ ] **Step 3: Commit.** `feat(app): <area> screens press like the menu bar`

### Task 13: Guard covers every guide screen and the shared files

**Files:**
- Modify: `apps/app/src/__tests__/guide-motion-guard.test.ts`

**Interfaces:**
- Consumes: `GUIDE_RAW_PRESSABLE_ALLOWLIST` (Tasks 2 and 8-12) and
  `GUIDE_SHEET_PRESENCE_EXEMPT` (Task 4).

- [ ] **Step 1: Widen the scan.** The no-raw-`<Pressable` check covers
  `src/screens/guide/**/*.tsx` and the named shared files:
  `src/components/PushPermissionPrimer.tsx`, `LearnCenterViewer.tsx` and
  `LineMiniAppSignInSetupCard.tsx`.
  - Add a check that every allowlist entry still exists and still contains
    a raw `<Pressable`, so stale entries fail.
  - `ListPagination` and `BrandDetailLink` already use `MotionPressable` or a
    router `Link`, and need no entry.
- [ ] **Step 2: Run it.** Run `npx vitest run --config vitest.config.ts src/__tests__/guide-motion-guard.test.ts`.
  Expected: PASS. A failure names a file that Tasks 8-12 missed; convert it.
- [ ] **Step 3: Run the full unit suite, then the full render suite,**
  separately. Then run `npm run typecheck` in `apps/app`. Expected: 0 failed
  in each, and 0 TS errors.
- [ ] **Step 4: Commit.** `test(app): guard every guide screen onto the shared motion parts`

### Task 14: Device and preview verification

No code. This is the release gate for the last PR.

- [ ] **Step 1: iOS simulator** (dev client, `gogocash-ios-build` skill). Check
  Withdraw, Wallet, Sign in, FAQs and Invite:
  - press-and-hold shows the shrink at once;
  - release eases back with no overshoot;
  - chips crossfade, and ฿500 counts up;
  - the account menu and coupon box glide;
  - every sheet slides up and down;
  - after "Agree" on the sign-in sheet, LINE opens without a hang.
- [ ] **Step 2: Turn on Settings, Accessibility, Reduce Motion** and repeat.
  Expected: everything snaps, and nothing breaks.
- [ ] **Step 3: Android emulator** `GoGoCash_Pixel_9_API_36`. Repeat Step 1
  with Developer options, Profile HWUI rendering, on bars. Expected: no
  sustained bars over the 16 ms line while presses, collapses and sheets
  animate.
- [ ] **Step 4: Web.** After the PR reaches preview, open
  `https://preview.gogocash.co` in Safari and Chrome and repeat the
  Withdraw checks. Expected: the same feel, and no hover lift on guide
  controls.
- [ ] **Step 5: Hand to the founder.** Give an OTA to `production` at runtime
  1.0.11 (only after the stores serve 1.0.11), or a TestFlight build, for
  their own phone. Record the result in the PR.

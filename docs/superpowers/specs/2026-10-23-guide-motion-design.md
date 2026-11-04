# Guide motion: every interaction feels like the menu bar

Date: 2026-10-23. Owner: founder. Status: design, awaiting approval.

## Why

The founder tapped through the new-design Withdraw screen (ถอนเงิน) on TestFlight
and found nothing moves smoothly: buttons change colour in one frame, the
account dropdown and coupon box pop open, and sheets fade in as a whole page.
It reads as cheap next to the bottom menu bar, whose highlight glides and
settles. The goal is for every tap in the new design to feel like the menu bar.

The founder compared three feels in an interactive mock and chose **B, the menu
bar feel**:

- presses shrink slightly the instant the finger lands, then ease back softly;
- colours fade between states;
- boxes open and close smoothly while the arrow turns;
- sheets slide up while the backdrop dims, and slide down to close;
- an amount picked from a chip counts up to its new value.

B uses values the app's own motion tokens already define (`apps/app/src/theme/motion.ts`),
so this work wires up existing timings rather than inventing new ones.

## What exists today

- `src/theme/motion.ts` holds the rulebook: durations (`micro` 90, `base` 220,
  `accordionChevron` 280, `accordionExpand` 300), easings (`out` =
  cubic-bezier(0.16, 1, 0.3, 1)), springs (`press`, `snappy`, `sheet`, `gentle`,
  `bouncy` rationed to good news), scales (`press` 0.97, `subtlePress` 0.98,
  `tilePress` 0.94), and the haptic language (silent by default).
- `src/theme/reanimatedMotion.ts` turns them into Reanimated configs
  (`springConfig`, `timingConfig`), each with `reduceMotion: ReduceMotion.System`.
- `src/hooks/useReducedMotion.ts` reads the phone's Reduce Motion setting (web:
  `prefers-reduced-motion`).
- The menu bar (`src/components/CustomerMobileBottomNav.tsx`) animates selection
  with `motion.duration.bottomNavSelection` (220 ms) on `easing.out`.
- The new-design kit lives in `src/design/guide/`. Some parts already animate:
  `useSlidingThumb` (segmented control), `GuideAnimatedNumber` / `useCountUp`,
  `GuideMotion.tsx` (`GuideFadeIn`, `GuidePopIn`, `GuideSpinIn`, `useGuideRing`).
- What does **not** animate:
  - Kit controls in `GuideControls.tsx` (`GuideButton`, `GuideRoundButton`,
    `GuideMenuRow`, `GuideShopNowButton`, and others) swap `backgroundColor` or
    `opacity` on `pressed`, with no scale and no easing.
  - 137 raw `<Pressable>`s across 57 files in `src/screens/guide/**` and
    `src/design/guide/*.tsx` do their own instant `pressed` styling.
  - `GuideSheet.tsx` is a React Native `Modal` with `animationType="fade"`. It has
    29 call sites:
    - 7 toggle `visible`;
    - 22 pass `visible` as always true and close by removing the sheet from the
      tree. These include Withdraw's check and rules, the Method bank list, the
      Age wheel, Missing orders, Settings, Invite and `useGuideShareSheet`.

    `ProfileInfoPasswordSheet.tsx` builds its own fading `Modal`.
  - On iOS, sign-in holds LINE / reCAPTCHA until the agree sheet has left the
    screen (`useHeldSignIn`), with an 800 ms fallback (`HELD_SIGN_IN_FALLBACK_MS`).
  - Open/close blocks mount and unmount in one frame (`menuOpen ? (...) : null`)
    and swap `ChevronUp` / `ChevronDown` icons instead of rotating one. They
    appear in Withdraw (account menu, coupon box), FAQs, Missing orders,
    Settings, Pass, Method, Invite info sheets and Age.
- Page transitions are already handled: the root stack uses the platform's
  native push, and the tabs layout uses `animation: "shift"` with the dock
  hoisted.
- Tests: both vitest configs alias `react-native-reanimated` to
  `src/test-support/reanimatedStub.ts`. `withTiming` / `withSpring` return the
  target at once, `useAnimatedStyle` returns its end state, and there are no
  layout animations (`entering`, `exiting`, `LinearTransition`). Completion
  callbacks are ignored today.
- `src/__tests__/motion-interaction-parity.test.ts` pins the motion tokens and
  the static `getPressedScaleStyle` / `getInteractionTransformStyle` helpers.

## Goals

1. **Press.** Every pressable in the new design shrinks to its press scale on
   press-in over `motion.duration.micro` (90 ms, `out`), and returns to 1 on
   release with `motion.spring.press`.
   - Ordinary controls use 0.97. Large tiles use `tilePress` 0.94, and
     full-width rows use `subtlePress` 0.98.
   - The pressed colour change becomes a crossfade: an overlay's opacity, or
     `interpolateColor`, over `motion.duration.base`.
2. **Selection.** Chips, segmented options, toggles and selected rows crossfade
   their selected fill, border and text colour over `motion.duration.base` on
   `out`.
3. **Open and close.** Dropdowns, the coupon box, FAQ answers and every other
   inline expandable block open and close smoothly:
   - height and opacity over `motion.duration.accordionExpand` (300 ms, `out`),
     with the content rising about 6 dp as it fades in;
   - one chevron that rotates 180° over `motion.duration.accordionChevron` (280 ms).
4. **Sheets.** Every guide sheet slides up from the bottom on
   `motion.spring.sheet` while the dim layer fades in over `motion.duration.base`.
   - Closing (the close button, a dim tap, Android back) slides it down and
     fades the dim before the `Modal` unmounts. `onDismissed` fires after the
     exit animation on **both** platforms; it fires on iOS only today.
5. **Amounts.** When a quick-amount chip (฿100, ฿500, ฿1,000, ทั้งหมด) sets the
   Withdraw amount, the displayed number counts up from the previous value over
   about 320 ms on `out`. Typing never animates.
6. **Reduce Motion.** With the phone's setting on, every one of the above lands
   on its end state at once: no scale, no slide, no height tween, no count-up.
   Opacity changes may stay as instant swaps.
7. **Web.** The same behaviour on react-native-web (Reanimated runs there), with
   the existing hover behaviour unchanged.
8. **Haptics unchanged.** The haptic language in `motion.haptic` stays exactly
   as it is. No new buzz on press.

## Non-goals

- Old-design screens: anything reached only when `EXPO_PUBLIC_DESIGN_MIX=none`.
  Shared components that also appear inside new-design screens are the one
  exception (see the builder's calls).
- Page and tab transitions beyond verifying they still behave. They already animate.
- Drag-to-dismiss on sheets. A later round.
- Shared-element or hero transitions between screens.
- New dependencies. Reanimated 4.7.0 and react-native-worklets 0.13.0 are
  already in the binary, so this ships as JS only (OTA-capable).
- Changing what any screen does. Only how it moves.

## Anti-goals (failure even if it "works")

- **A tap that feels slower.** Press-in starts on the first frame of the
  touch, and `onPress` timing is unchanged. Nothing waits for an animation
  before acting, except a sheet's unmount, which the user cannot see.
- **Overshoot on ordinary controls.** `bouncy` stays rationed to good news, as
  `motion.ts` already says.
- **Stutter on cheaper Android phones.** Animate on the UI thread via
  Reanimated shared values. Never re-render a whole screen per frame (this
  rules out driving the count-up through the Withdraw screen's state).
- **A busy screen.** One coordinated motion per interaction. In a
  one-open-at-a-time accordion (the Invite FAQ), the closing answer and the
  opening one run together as that one motion. No staggered lists, no idle
  loops added by this work.
- **Slower sign-in.** No sheet exit may delay `useHeldSignIn` past what it waits
  today, and none may let its 800 ms fallback fire first.
- **Broken accessibility.** `accessibilityRole`, `accessibilityState`,
  `aria-expanded` and labels stay on the same element. Collapsed content stays
  out of the accessibility tree and out of tab order.

## Decided (by the founder)

- The feel is option B, matching the menu bar.
- Scope is every interaction in the new design: buttons, chips, rows, round
  buttons, dropdowns, the coupon box and other expandables, and sheets.
- Buzzing stays as it is. Reduce Motion is respected.
- Old-design screens are out of scope.

## Builder's calls (made in this design; the founder can override)

- **One press primitive.** `GuidePressable` in `src/design/guide/GuidePressable.tsx`:
  - drop-in props compatible with `Pressable` (style may still be a function of
    `{ pressed }`);
  - a `press` prop: `"control" | "tile" | "row" | "none"` → 0.97 / 0.94 / 0.98 / no scale;
  - built on `Animated.createAnimatedComponent(Pressable)` with a shared
    value driven from `onPressIn` / `onPressOut`.

  Disabled pressables do not scale. Every kit control switches to it, then
  every raw `<Pressable>` in the guide screens.
- **Exempt from press scale.** The `accessible={false}` full-area dim
  backdrops (`guide-sheet-dim`), and wrappers whose only child is a text input.
  A guard test keeps an explicit allowlist.
- **Colour transitions.** Prefer an absolutely positioned overlay whose opacity
  animates, which keeps to the transform/opacity contract in `motion.ts`. Use
  `interpolateColor` only for text or border colour, where an overlay cannot
  work.
- **Open/close primitive.** `GuideCollapse` (open, children) and
  `GuideChevron` (open) in `src/design/guide/GuideCollapse.tsx`:
  - The collapse measures its content with `onLayout`, animates a clipped
    height plus opacity and a small rise, and keeps children mounted only while
    open or animating closed.
  - Height animation is the one deliberate exception to the transform/opacity
    rule. It is the only way to move the content below the box.
  - Withdraw's absolutely positioned account menu and its `withdraw-guide-menu-room`
    spacer animate together.
- **Icons on open/close boxes.**
  - A box drawn with one arrow (down when closed, up when open) gets one
    `GuideChevron` that rotates 180°.
  - A box whose drawn icon changes kind keeps its owner-drawn icons. That
    means the Withdraw coupon box (plus when closed, up arrow when open) and
    the Pass FAQ (plus and minus). The swap uses the existing `GuideSpinIn`, the
    owner-approved quarter-turn for an icon that changes. No drawing changes.
- **Shared components that appear inside new-design screens are in scope.**
  `PushPermissionPrimer` (a fading `Modal` on Settings), `LearnCenterViewer`
  (FAQs), `LineMiniAppSignInSetupCard` (Profile info), `ListPagination`
  (Invite) and `BrandDetailLink` get the same press, sheet and open/close motion.
  - It applies unconditionally, without checking which design is showing. The
    old design is opt-out only now, and smoother motion there is not a
    regression.
  - The guard test lists these files by name in addition to the guide folders.
- **Sheets.** `GuideSheet` keeps its `Modal` but uses `animationType="none"`:
  - It keeps an internal `mounted` flag. `visible` true mounts and animates in;
    `visible` false animates out, then unmounts and calls `onDismissed`.
  - The panel starts translated by its measured height. Until that is
    measured, it starts at the window height.
  - **Opening** uses `motion.spring.sheet`. **Closing** is a timing animation
    of `motion.duration.base` (220 ms, `in` easing), not a spring, so it ends on
    a known schedule.
  - `onDismissed` fires once that exit has finished and the `Modal` has been
    hidden. On iOS, that means after the native `onDismiss` for the now-instant
    native hide. Sign-in's held release therefore lands at roughly 220 ms plus
    one frame, well inside its 800 ms fallback.
  - **The 22 sheets closed by removal.** They get a presence wrapper,
    `GuideSheetPresence`, in `GuideSheet.tsx`. Callers wrap their existing
    conditional (`<GuideSheetPresence>{open ? <GuideSheet visible … /> : null}</GuideSheetPresence>`).
    When the child disappears, the wrapper keeps rendering the last child
    element with `visible={false}` until the exit finishes, then drops it.
    - Callers keep today's semantics: state resets on each opening, and the
      share sheet's content stays frozen, not blank, while it slides out.
    - No caller is rewritten to a `visible={state}` toggle.
  - `ProfileInfoPasswordSheet` moves onto `GuideSheet`, or the same mechanism,
    so no fading `Modal` remains in the guide.
- **Count-up.** Reuse `useCountUp` / `GuideAnimatedNumber`. While a chip-driven
  count runs, show the animated number as an overlay and hide the input's own
  text, then hand back to the input with the final committed string. The amount
  value in form state is set once, at the start, to the final string.
- **Tests.**
  - Extend `reanimatedStub.ts` so `withTiming` / `withSpring` invoke a
    completion callback synchronously with `finished = true`. This lets render
    tests prove the sheet unmounts after its exit and calls `onDismissed` on
    every platform.
  - Keep the "tests assert end states" rule.
  - Pure config helpers, such as which scale and which duration under Reduce
    Motion, get unit tests.
  - A source guard test fails on a raw `<Pressable` in guide files outside
    the allowlist, and on `animationType="fade"` in the guide.
  - `motion-interaction-parity.test.ts` keeps pinning the tokens. The old
    static helpers stay for old-design callers.
- **Rollout.** One PR per slice, in this order:
  1. press primitive and kit controls;
  2. sheets;
  3. open/close;
  4. guide screen sweep, grouped by area: money (Withdraw, Wallet, Method,
     Missing), account (Profile, Profile info, Settings, Sign in, New member,
     Age, Reset link), discovery (Home, Shops, Brands, Categories, Search,
     Discover, Saved, Services), rewards (Quest, Score, Pass, Invite), and
     help (FAQs, Notifications, Widget);
  5. guard test and device pass.

  Each slice ships to preview first. No feature flag: the change is visual,
  reversible by revert, and Reduce Motion is the user's own off switch.

## Left to the builder

- Exact component APIs and file split beyond the names above, provided they
  stay inside `src/design/guide/`.
- Whether a given raw `Pressable` is a "control", "tile" or "row".
- How `GuideCollapse` handles content whose height changes while open (it
  should follow without a jump).

## Verification

- Unit and render suites green after each slice, run separately (two vitest
  suites at once give phantom failures in this repo). Check the `Tests:` line,
  not the exit code.
- On device, in the iOS simulator and the Android emulator (AVD
  `GoGoCash_Pixel_9_API_36`), tap through Withdraw, Wallet, Sign in, FAQs and a
  sheet-heavy screen (Invite or Missing orders). Then:
  - press and hold to check the press starts instantly;
  - toggle Reduce Motion and check everything snaps;
  - on Android, watch for dropped frames with the GPU profiling bars.
- Web: the same taps on the preview web build after the slice reaches preview.
- The founder's final check is a TestFlight or OTA build on their own phone.

/**
 * Layout, control and motion tokens. No colours, no React, no RN imports.
 *
 * DENSITY: BASE 4, not brand-shell's 6/10/16.
 *
 * Measured from this app before the migration: `gap` used 2, 4, 6, 8, 10, 12, 16,
 * 20, 24 and `padding` used 10, 12, 14, 16, 20, 24. `brandSpacing` cannot express
 * 4, 8, 12 or 20 — 41 of the 67 measured gutter values. Base 4 expresses all of
 * them except `gap: 2`, which is 15 label-over-value stacks and gets the named
 * `hair` step. Base 6 would round all 41 up or down.
 *
 * WHY TIGHTER THAN THE CUSTOMER APP: `MoneyPathListScreen` renders 5 columns per
 * row. At the customer default of 16 a 5-column row spends 64pt of a 390pt
 * viewport on gutter — 16% of the screen. At 12 it spends 48, which buys one more
 * readable row on a screen whose entire job is scanning rows.
 */

export const space = {
  /** Label → value inside one cell. The only sub-4 step; do not add another. */
  hair: 2,
  xs: 4,
  sm: 8,
  /** Gutter INSIDE a card and between columns. The admin default. */
  md: 12,
  /** Screen gutter and card padding. */
  lg: 16,
  xl: 24,
  xxl: 32,
  section: 40,
} as const;

export const radii = {
  /** Chart bars — `BarChart` already uses 4. */
  bar: 4,
  chip: 6,
  /** Inputs and buttons — 20 existing sites already use 8. */
  control: 8,
  /** Cards — `ConfirmWriteSheet` already uses 12. */
  card: 12,
  sheet: 16,
  /** Fully rounded. Matches `brandRadii.chip`; see docs/UI_DESIGN_SYSTEM.md §2. */
  pill: 999,
} as const;

/**
 * THE 44pt FLOOR IS LAW — docs/UI_DESIGN_SYSTEM.md §1.
 *
 * The owner set 40pt on 2026-08-05 and reversed it the same day once the
 * accessibility cost was clear: "Never lower an interactive control below 44pt
 * for visual compactness."
 *
 * That sweep covered `apps/app`. THIS app was created on 2026-08-09 and was never
 * swept — it has no height declaration outside `BarChart`, and all 34 Pressables
 * size intrinsically, so `ConfirmWriteSheet`'s Cancel/Approve land near 34pt on
 * the money path. The migration INTRODUCES the floor; it does not inherit it.
 *
 * The line is about what you TOUCH, not what you look at:
 *
 *   May be shorter than 44          | Must be >= 44
 *   --------------------------------|---------------------------------------
 *   Text, labels, values, timestamps| Anything with onPress / onChangeText /
 *   Status chips with no handler    |   onValueChange
 *   Chart bars, tracks, dividers    | Every <Pressable>, incl. "text buttons"
 *   A cell inside a row where the   | Every expo-router <Link> (it is a tap
 *     WHOLE ROW is the one target   |   target even though it renders as text)
 *   Boxes nested in a pressable     | Icon-only buttons (44x44 around the glyph)
 *
 * There is deliberately NO `compactButtonHeight` token. Density comes from type,
 * gutters, hairline dividers and non-interactive row heights — never from
 * shrinking a tap target.
 */
export const control = {
  minTouch: 44,
  inputHeight: 44,
  buttonHeight: 44,
  /** 44x44 box around a glyph of at most 20pt. */
  iconButton: 44,
  /** Non-interactive display rows — where the density actually comes from. */
  displayRow: 32,
  displayRowDense: 28,
  /** Row chrome inside a 44pt interactive row. */
  rowPaddingVertical: 6,
  hairline: 1,
  /**
   * Native-only enlargement for a genuinely small glyph. This ADDS to a 44pt
   * box; it is never a licence to draw a 28pt button. react-native-web does not
   * honour hitSlop reliably, which is the other reason it cannot substitute.
   */
  iconHitSlop: { top: 10, bottom: 10, left: 10, right: 10 },
} as const;

/**
 * Faster than the customer app's 140/220/320 (`apps/app/src/theme/motion.ts`).
 *
 * An operator taps a few hundred times per session; 220ms x 300 taps is 66
 * seconds of animation. Ops tooling should feel instant, marketing surfaces
 * considered. The curves are the same, so the two apps still feel related.
 *
 * `knowledge/practice/latency-budget.md` owns the 120Hz target and the rule that
 * only compositor properties (transform, opacity) are animated.
 */
export const motion = {
  duration: {
    instant: 0,
    fast: 120,
    base: 180,
    emphasis: 260,
    toast: 3200,
  },
  easing: {
    standard: [0.4, 0, 0.2, 1],
    out: [0.16, 1, 0.3, 1],
    in: [0.4, 0, 1, 1],
  },
  press: { scale: 0.98, opacity: 0.9 },
} as const;

export const zIndex = {
  base: 0,
  sticky: 10,
  sheet: 100,
  toast: 200,
} as const;

# GoGoSpend premium foundations — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the tokens an expressive, tactile, editorial GoGoSpend needs — motion springs, a haptic policy, elevation and materials, a display type scale, and category colour triples — without changing a single existing token value.

**Architecture:** New keys in the token modules that already exist (`theme/motion.ts`, `theme/tokens.ts`, `spend/spendFrontPage.ts`), plus derived colour helpers built on `spend/colourDarkening.ts`, which already ships. Nothing any of the 149 files importing those modules reads today changes, so no screen can regress. Visual adoption is piece 2 and is **not** in this plan.

**Tech Stack:** react-native-reanimated 4.5.3, expo-haptics, expo-blur, react-native-svg — all already installed. Vitest (`vitest.config.ts` logic, `vitest.render.config.ts` RTL/happy-dom).

**Spec:** `docs/superpowers/specs/2026-09-11-gogospend-premium-foundations-design.md`

## Global Constraints

- **Purely additive.** No existing token value may change. A task that needs an existing value to move is out of scope and should stop and ask.
- Money is **integer satang**; `formatBaht` / `formatSummaryBaht` are the only renderers.
- Every user-facing string goes through `tc(...)` and lands in `apps/app/src/messages/mobile-overlay.{en,th,vi}.json` **in the same edit**, pinned by a `translateCopy` assertion. Copy is keyed by its English text, so a string with no entry silently falls back to English.
- **44pt minimum** for anything a finger touches (`CONTROL_HEIGHT`, UI_DESIGN_SYSTEM §1).
- No new npm dependency.
- Only `transform` and `opacity` may animate — `theme/motion.ts` states this contract and `motion-120hz` enforces it.
- Every animation added is gated on `useReducedMotion`.
- Colour and depth attach to **surfaces and categories, never to figures**.
- Contrast is **computed, not eyeballed**, wherever a test can compute it. Reuse `contrastAgainst` / `parseHex` / `toHex` / `leastDarkeningWhere` from `spend/colourDarkening.ts` rather than writing a fourth copy.
- Commands run from `apps/app` unless stated. Never reindent `spendStyles.ts` wholesale — review with `git diff -w`.

**A note on scope.** This plan stops at tokens and the two guards that need no visual work. It deliberately does **not** restyle any screen: that is piece 2, and doing it here would make "no existing value changes" untestable.

---

## Task 1: `motion.spring` — physics for reanimated

**Files:**
- Modify: `apps/app/src/theme/motion.ts`
- Test: `apps/app/src/__tests__/motion-spring.test.ts`

**Interfaces:**
- Produces: `motion.spring.{snappy,gentle,bouncy}` — each `{ damping: number; stiffness: number; mass: number }`, the shape `withSpring` takes.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/motion-spring.test.ts
import { describe, expect, it } from "vitest";

import { motion } from "@mobile/theme/motion";

/*
 * `motion.easing.spring` is a cubic-bezier — right for CSS and `Animated`, and
 * unusable by reanimated's `withSpring`, which takes physics. A bezier cannot
 * express damping. Without a token every author invents their own numbers and
 * nothing in the app feels related to anything else.
 */
describe("motion.spring", () => {
  it.each(["snappy", "gentle", "bouncy"] as const)(
    "%s carries the three fields withSpring reads",
    (name) => {
      const spring = motion.spring[name];
      expect(typeof spring.damping).toBe("number");
      expect(typeof spring.stiffness).toBe("number");
      expect(typeof spring.mass).toBe("number");
    },
  );

  it("keeps the bezier easings untouched for the web and Animated paths", () => {
    // Additive: `MotionPressable` and every CSS transition still read these.
    expect(typeof motion.easing.spring).toBe("function");
    expect(motion.cssTransition.property).toBe("transform, opacity");
  });

  it("only bouncy overshoots", () => {
    /*
     * Overshoot on an ordinary control is the clearest tell of an app imitating
     * premium rather than being it. Under-damped means damping below the
     * critical point for its stiffness — 2*sqrt(k*m).
     */
    const critical = (s: { stiffness: number; mass: number }) =>
      2 * Math.sqrt(s.stiffness * s.mass);
    expect(motion.spring.snappy.damping).toBeGreaterThanOrEqual(
      critical(motion.spring.snappy),
    );
    expect(motion.spring.gentle.damping).toBeGreaterThanOrEqual(
      critical(motion.spring.gentle),
    );
    expect(motion.spring.bouncy.damping).toBeLessThan(
      critical(motion.spring.bouncy),
    );
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/motion-spring.test.ts`
Expected: FAIL — `Cannot read properties of undefined (reading 'snappy')`.

- [ ] **Step 3: Add the tokens**

In `apps/app/src/theme/motion.ts`, inside the `motion` object after `easing`:

```ts
  /*
   * Physics for reanimated's `withSpring`, which cannot read the bezier
   * easings above — a cubic-bezier has no damping to give it.
   *
   * `bouncy` is RATIONED to moments that are genuinely good news (a save
   * landing, cashback arriving). Overshoot on an ordinary control is the
   * clearest tell of an app imitating premium rather than being it, so the
   * test beside this asserts the other two are critically damped or stiffer.
   */
  spring: {
    /*
     * Controls, chips, segments — arrives and stops.
     *
     * 38, not 26: critical damping for stiffness 340 is 2*sqrt(340) = 36.88,
     * and anything below that overshoots. "Arrives and stops" has to mean it.
     */
    snappy: { damping: 38, stiffness: 340, mass: 1 },
    /** Sheets, cards, layout — travels further, settles softly. */
    gentle: { damping: 30, stiffness: 180, mass: 1 },
    /** Celebratory only. Under-damped on purpose. */
    bouncy: { damping: 14, stiffness: 260, mass: 1 },
  },
```

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/motion-spring.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Confirm nothing else moved**

Run: `npx vitest run --config vitest.config.ts src/__tests__/motion-120hz.test.ts src/__tests__/motion-interaction-parity.test.ts`
Expected: PASS — these pin the existing motion contract and must be untouched.

- [ ] **Step 6: Commit**

```bash
git add apps/app/src/theme/motion.ts apps/app/src/__tests__/motion-spring.test.ts
git commit -m "feat(theme): spring physics for reanimated, beside the bezier easings"
```

---

## Task 2: `motion.haptic` — when to fire which verb

**Files:**
- Modify: `apps/app/src/theme/motion.ts`
- Test: `apps/app/src/__tests__/motion-haptic-policy.test.ts`

**Interfaces:**
- Consumes: `haptics.{success,impact,selection,error}` from `@mobile/lib/haptics`.
- Produces: `motion.haptic` — `Record<SpendHapticMoment, "success" | "impact" | "selection" | "error" | "none">`, where `SpendHapticMoment` is `"segmentChange" | "sheetOpen" | "primaryPress" | "saveLanded" | "saveFailed" | "scroll" | "navigate" | "listPage"`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/motion-haptic-policy.test.ts
import { describe, expect, it } from "vitest";

import { haptics } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";

/*
 * The four verbs already ship. What did not exist is WHEN to fire which, and
 * that is the whole difference between tactile and irritating.
 *
 * The "none" rows carry the most weight. Silence by default, feedback only
 * where something COMMITTED — a haptic on every touch is what makes an app
 * feel cheap rather than expensive.
 */
describe("motion.haptic policy", () => {
  it("fires selection when the member changes what they are looking at", () => {
    expect(motion.haptic.segmentChange).toBe("selection");
  });

  it("fires impact when something is raised or pressed", () => {
    expect(motion.haptic.sheetOpen).toBe("impact");
    expect(motion.haptic.primaryPress).toBe("impact");
  });

  it("fires success and error only on a committed write", () => {
    expect(motion.haptic.saveLanded).toBe("success");
    expect(motion.haptic.saveFailed).toBe("error");
  });

  it.each(["scroll", "navigate", "listPage"] as const)(
    "stays silent on %s",
    (moment) => {
      expect(motion.haptic[moment]).toBe("none");
    },
  );

  it("names only verbs the wrapper actually has", () => {
    const verbs = new Set([...Object.keys(haptics), "none"]);
    for (const verb of Object.values(motion.haptic)) {
      expect(verbs.has(verb)).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/motion-haptic-policy.test.ts`
Expected: FAIL — `motion.haptic` undefined.

- [ ] **Step 3: Add the policy**

In `apps/app/src/theme/motion.ts`, after `spring`:

```ts
  /*
   * WHICH verb a moment gets. `lib/haptics` has had the four verbs since the
   * bottom nav shipped; what it never had was a policy, and a policy is the
   * difference between tactile and irritating.
   *
   * `"none"` is a real answer and the most important one here. Silence by
   * default, feedback only where something COMMITTED — a phone that buzzes on
   * every touch feels cheap, not expensive.
   */
  haptic: {
    segmentChange: "selection",
    sheetOpen: "impact",
    primaryPress: "impact",
    saveLanded: "success",
    saveFailed: "error",
    scroll: "none",
    navigate: "none",
    listPage: "none",
  },
```

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/motion-haptic-policy.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/app/src/theme/motion.ts apps/app/src/__tests__/motion-haptic-policy.test.ts
git commit -m "feat(theme): a haptic policy, including where to stay silent"
```

---

## Task 3: `elevation` and `material`

**Files:**
- Create: `apps/app/src/theme/elevation.ts`
- Test: `apps/app/src/__tests__/elevation-tokens.test.ts`

**Interfaces:**
- Produces:
  - `type ElevationLevel = "ground" | "card" | "raised" | "floating"`
  - `elevationFor(colors: ThemeColors, level: ElevationLevel): ViewStyle` — returns `shadowColor/shadowOffset/shadowOpacity/shadowRadius` plus `elevation` for Android.
  - `materialGlass(colors: ThemeColors): { backgroundColor: string; blurAmount: number }` — the opaque fallback colour and the blur intensity for `expo-blur`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/elevation-tokens.test.ts
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { elevationFor, materialGlass } from "@mobile/theme/elevation";

/*
 * Depth becomes the hierarchy. GoGoSpend had two levels — flat cards and one
 * gradient-washed panel — so border and radius were spent on every block and
 * nothing was ever lifted.
 *
 * Shadows are theme-aware because a dark ground cannot show a light shadow:
 * light leans on soft spread, dark on darker and tighter.
 */
const LEVELS = ["ground", "card", "raised", "floating"] as const;

describe("elevationFor", () => {
  it("gives the ground no shadow at all", () => {
    for (const colors of [lightColors, darkColors]) {
      expect(elevationFor(colors, "ground").shadowOpacity).toBe(0);
    }
  });

  it.each(LEVELS)("returns a style for %s in both themes", (level) => {
    for (const colors of [lightColors, darkColors]) {
      const style = elevationFor(colors, level);
      expect(typeof style.shadowRadius).toBe("number");
      expect(typeof style.elevation).toBe("number");
    }
  });

  it("lifts each level further than the one below it", () => {
    for (const colors of [lightColors, darkColors]) {
      const radii = LEVELS.map((l) => elevationFor(colors, l).shadowRadius ?? 0);
      for (let i = 1; i < radii.length; i += 1) {
        expect(radii[i]).toBeGreaterThan(radii[i - 1]);
      }
    }
  });

  it("carries a darker shadow on the dark theme than the light one", () => {
    // A light shadow is invisible on a near-black ground.
    expect(elevationFor(darkColors, "floating").shadowOpacity ?? 0).toBeGreaterThan(
      elevationFor(lightColors, "floating").shadowOpacity ?? 0,
    );
  });
});

describe("materialGlass", () => {
  it("gives an opaque fallback colour for where blur is unavailable", () => {
    for (const colors of [lightColors, darkColors]) {
      const glass = materialGlass(colors);
      // The three screens already using expo-blur degrade this way.
      expect(glass.backgroundColor).toMatch(/^(#|rgba)/);
      expect(glass.blurAmount).toBeGreaterThan(0);
    }
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/elevation-tokens.test.ts`
Expected: FAIL — cannot resolve `@mobile/theme/elevation`.

- [ ] **Step 3: Write `elevation.ts`**

Implement `elevationFor` as a lookup keyed by `colors.isDark`, with `ground` at `shadowOpacity: 0` and `shadowRadius` strictly increasing across `card` → `raised` → `floating`. Set `elevation` (Android) alongside each. `materialGlass` returns the theme's card colour at ~70% alpha plus a blur amount around 18. Use `pickThemed(colors, light, dark)` from `@mobile/theme/colorPalettes` — light first, which is the argument order that module actually uses.

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/elevation-tokens.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/app/src/theme/elevation.ts apps/app/src/__tests__/elevation-tokens.test.ts
git commit -m "feat(theme): elevation levels and a glass material, both theme-aware"
```

---

## Task 4: the display type scale

**Files:**
- Modify: `apps/app/src/theme/tokens.ts`
- Test: `apps/app/src/__tests__/display-type-scale.test.ts`

**Interfaces:**
- Produces: `typography.display` and `typography.displayLg`, each `{ size: number; line: number; lineTh: number }`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/display-type-scale.test.ts
import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";

/*
 * The shipped scale stops at `pageTitle` 32/40, which is a HEADING size.
 * Editorial numbers need a size that cannot be mistaken for a title.
 *
 * THAI LEADING IS A CORRECTNESS REQUIREMENT, not a refinement. Anuphan carries
 * marks above and below the line that DM Sans has no equivalent for, so a line
 * box measured against Latin clips them. This is the same failure as #2630,
 * where a 36px amount field with no line box of its own clipped the top of its
 * own digits on iOS and the placeholder nought rendered as a bare "u" — and
 * happy-dom lays text out with NO font metrics, so no render test can ever
 * catch it. Display sizes make that failure bigger, not smaller.
 */
const DISPLAY_STEPS = ["display", "displayLg"] as const;

describe("the display scale", () => {
  it.each(DISPLAY_STEPS)("%s sits above the heading scale", (step) => {
    expect(typography[step].size).toBeGreaterThan(typography.pageTitle);
  });

  it.each(DISPLAY_STEPS)("%s carries a Thai leading above its Latin one", (step) => {
    const { line, lineTh } = typography[step];
    expect(lineTh).toBeGreaterThan(line);
    // Anuphan needs roughly 1.12x; below 1.08 the marks start to clip.
    expect(lineTh / line).toBeGreaterThanOrEqual(1.08);
  });

  it.each(DISPLAY_STEPS)("%s gives its type room to breathe", (step) => {
    const { size, line } = typography[step];
    expect(line).toBeGreaterThan(size);
  });

  it("changes nothing in the shipped scale", () => {
    // Additive only — 149 files import this module.
    expect(typography.pageTitle).toBe(32);
    expect(typography.pageTitleLineHeight).toBe(40);
    expect(typography.headline).toBe(28);
    expect(typography.title).toBe(20);
    expect(typography.titleLineHeight).toBe(28);
    expect(typography.body).toBe(15);
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/display-type-scale.test.ts`
Expected: FAIL — `typography.display` undefined.

- [ ] **Step 3: Add the tokens**

In `typographyScale` in `apps/app/src/theme/tokens.ts`:

```ts
  /*
   * Above the heading scale, for figures that must read as figures.
   *
   * `lineTh` is the Thai leading and is NOT optional. Anuphan carries marks
   * above and below the line that DM Sans has no equivalent for, so a box
   * measured against Latin clips them — the #2630 failure, one scale step
   * larger. happy-dom has no font metrics, so only a device can see it.
   */
  display: { size: 44, line: 52, lineTh: 58 },
  displayLg: { size: 56, line: 64, lineTh: 72 },
```

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/display-type-scale.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the 149 importers still typecheck**

Run: `npx tsc --noEmit`
Expected: No errors found. `typographyScale` is `as const`, so a badly shaped addition breaks every consumer at once — which is the point.

- [ ] **Step 6: Commit**

```bash
git add apps/app/src/theme/tokens.ts apps/app/src/__tests__/display-type-scale.test.ts
git commit -m "feat(theme): a display scale for figures, with its Thai leading"
```

---

## Task 5: tabular figures across the spend surface

**Files:**
- Modify: `apps/app/src/spend/spendStyles.ts`
- Test: `apps/app/src/__tests__/spend-tabular-figures.test.ts`

**Interfaces:** none — a style-level change with a source guard.

**Background:** `fontVariant: ["tabular-nums"]` already ships on `CustomerSpendAllScreen` and two MyCashback screens. In `spendStyles.ts` only `frameValue` has it. These nine do not: `amountCurrency`, `amountInput`, `amountHint`, `deltaDown`, `deltaUp`, `metric`, `cashbackValue`, `duoValueIn`, `duoValueOut`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/spend-tabular-figures.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Proportional digits drift. Down a column of money — which is exactly what a
 * spend diary is — the decimal points stop lining up and the figures stop
 * being comparable at a glance.
 *
 * The app already knows this: `tabular-nums` ships on the records page and the
 * MyCashback screens. It was simply missing from the figures people compare
 * most.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const styles = fs.readFileSync(
  path.resolve(testDir, "../spend/spendStyles.ts"),
  "utf8",
);

const FIGURE_STYLES = [
  "amountCurrency",
  "amountInput",
  "amountHint",
  "deltaDown",
  "deltaUp",
  "metric",
  "cashbackValue",
  "frameValue",
  "duoValueIn",
  "duoValueOut",
] as const;

function styleBody(name: string): string {
  const match = styles.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in spendStyles`);
  return match[2];
}

describe("every spend figure uses tabular digits", () => {
  it.each(FIGURE_STYLES)("%s", (name) => {
    expect(styleBody(name)).toContain('fontVariant: ["tabular-nums"]');
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-tabular-figures.test.ts`
Expected: FAIL on nine of the ten; `frameValue` passes.

- [ ] **Step 3: Add the property to the nine styles**

Add `fontVariant: ["tabular-nums"],` to each of the nine in `apps/app/src/spend/spendStyles.ts`, keeping alphabetical order within each block. Change nothing else — no sizes, no weights, no colours.

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-tabular-figures.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 5: Prove no other spend test moved**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-*.test.ts && npx vitest run --config vitest.render.config.ts`
Expected: PASS. Several tests read `spendStyles` for style blocks; adding a property must not disturb them.

- [ ] **Step 6: Commit**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/__tests__/spend-tabular-figures.test.ts
git commit -m "fix(spend): line the digits up in every figure, not just one"
```

---

## Task 6: category colour triples

**Files:**
- Create: `apps/app/src/spend/spendCategoryPaint.ts`
- Test: `apps/app/src/__tests__/spend-category-paint.test.ts`

**Interfaces:**
- Consumes: `contrastAgainst`, `parseHex`, `toHex`, `leastDarkeningWhere` from `@mobile/spend/colourDarkening`; `CATEGORY_HUES_IN_USE` from `@mobile/spend/spendCategoryLine`.
- Produces: `spendCategoryPaint(hue: string, isDark: boolean): { hue: string; tint: string; onTint: string }`.

**Background:** each hue is one value doing two jobs — a 1px border when a chip is unpicked and the fill behind the label when picked. That forces every hue to be dark enough to read as a hairline *and* pale enough to carry dark text, which is exactly why they come out pastel rather than expressive. The triple frees the hue by giving the surface and its text their own values. `hue` is returned unchanged; `SPEND_CATEGORY_HUES` records that the pastels are light **on purpose** and the owner's "dark purple" was pulled a step lighter for that reason.

- [ ] **Step 1: Write the failing test**

```ts
// apps/app/src/__tests__/spend-category-paint.test.ts
import { SPEND_CATEGORY_HUES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  contrastAgainst,
  luminanceOf,
  parseHex,
} from "@mobile/spend/colourDarkening";
import { CATEGORY_HUES_IN_USE } from "@mobile/spend/spendCategoryLine";
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";

/*
 * The triple exists so one value stops doing two jobs. `hue` keeps its shipped
 * value — it is the donut arc and the picked fill, and the pastels are light on
 * purpose — while `tint` becomes a surface and `onTint` the text guaranteed
 * against it.
 *
 * This is the test the shipped dark-hue confusion would have failed: it
 * computes contrast for all twelve hues in BOTH themes rather than trusting a
 * colour chosen against one card.
 */
const TEXT_MINIMUM = 4.5;
const EVERY_HUE = [
  ...new Set([...CATEGORY_HUES_IN_USE, ...SPEND_CATEGORY_HUES]),
];

/** `contrastAgainst` takes a LUMINANCE, not a second colour. */
function ratio(a: string, b: string): number {
  const left = parseHex(a);
  const right = parseHex(b);
  if (!left || !right) throw new Error(`unparseable: ${a} / ${b}`);
  return contrastAgainst(left, luminanceOf(right));
}

describe("spendCategoryPaint", () => {
  it.each(EVERY_HUE)("%s keeps its hue untouched", (hue) => {
    for (const isDark of [false, true]) {
      expect(spendCategoryPaint(hue, isDark).hue).toBe(hue);
    }
  });

  it.each(EVERY_HUE)("%s carries readable text on its tint", (hue) => {
    for (const isDark of [false, true]) {
      const paint = spendCategoryPaint(hue, isDark);
      expect(ratio(paint.onTint, paint.tint)).toBeGreaterThanOrEqual(
        TEXT_MINIMUM,
      );
    }
  });

  it("gives the two themes different tints", () => {
    // A tint chosen against a white card is the wrong surface on #0F1110.
    const light = spendCategoryPaint("#F0A868", false).tint;
    const dark = spendCategoryPaint("#F0A868", true).tint;
    expect(light).not.toBe(dark);
  });

  it("passes a malformed hue straight back", () => {
    const paint = spendCategoryPaint("not-a-colour", false);
    expect(paint.hue).toBe("not-a-colour");
    expect(paint.tint).toBe("not-a-colour");
  });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-category-paint.test.ts`
Expected: FAIL — cannot resolve `@mobile/spend/spendCategoryPaint`.

- [ ] **Step 3: Write `spendCategoryPaint.ts`**

Derive rather than table, for the reason `SPEND_CATEGORY_HUES` gives in its own comment — it worries that "a future addition cannot quietly break it", and a hand-kept table of thirty values would be forgotten. Return `hue` unchanged. Build `tint` by mixing the hue toward the theme's card colour (a pale wash on light, a deep one on dark). Build `onTint` with `leastDarkeningWhere` against the tint's luminance until it clears 4.5:1, exactly as `brandMarkFill` does against white. Return the input for all three fields when `parseHex` returns null.

- [ ] **Step 4: Run it to confirm it passes**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-category-paint.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/app/src/spend/spendCategoryPaint.ts apps/app/src/__tests__/spend-category-paint.test.ts
git commit -m "feat(spend): category triples, so one hue stops doing two jobs"
```

---

## Task 7: the guard that keeps colour off the figures

**Files:**
- Test: `apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts`

**Interfaces:** none — a source guard over `spendStyles.ts`.

**Background:** expressive was the riskiest direction on a screen full of figures, and this is the constraint that makes it safe. Colour and depth attach to surfaces and categories; the numbers stay near-monochrome and let the colour happen around them. A gradient on a balance reads as a promo, not as money. This is the rule most likely to erode one reasonable-looking change at a time, so it is pinned rather than trusted.

- [ ] **Step 1: Write the test (it should pass immediately)**

```ts
// apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Expressive colour, on a screen full of money, is only safe under one rule:
 * it attaches to SURFACES and CATEGORIES, never to the figures. A gradient on a
 * balance reads as a promo rather than as money.
 *
 * This guard passes the day it is written. That is the point — it exists to
 * fail later, when someone reaches for a category hue on a figure because it
 * looked good in isolation.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const styles = fs.readFileSync(
  path.resolve(testDir, "../spend/spendStyles.ts"),
  "utf8",
);

const FIGURE_STYLES = [
  "amountCurrency",
  "amountInput",
  "amountHint",
  "deltaDown",
  "deltaUp",
  "metric",
  "cashbackValue",
  "frameValue",
  "duoValueIn",
  "duoValueOut",
] as const;

/**
 * The only colours a figure may take. SEMANTIC, never categorical.
 *
 * `primary` and `primaryDark` are here because green-means-positive is a
 * meaning, not a decoration — `deltaDown` and `cashbackValue` already carry it.
 * What the rule bars is a CATEGORY hue or a gradient reaching a figure.
 */
const ALLOWED = [
  "colors.ink",
  "colors.muted",
  "colors.primary",
  "colors.primaryDark",
  "colors.danger",
  "colors.textSoft",
  "pickThemed(",
];

function styleBody(name: string): string {
  const match = styles.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in spendStyles`);
  return match[2];
}

describe("figures stay monochrome", () => {
  it.each(FIGURE_STYLES)("%s takes no category hue or gradient", (name) => {
    const body = styleBody(name);
    // No raw hex: a category hue reaching a figure arrives as a literal.
    expect(body).not.toMatch(/color:\s*"#[0-9a-fA-F]{6}"/);
    expect(body).not.toContain("spendCategoryPaint");
    expect(body).not.toContain("spendCategoryLine");
    expect(body).not.toContain("Gradient");
  });

  it.each(FIGURE_STYLES)("%s takes its colour from the allowed set", (name) => {
    const body = styleBody(name);
    const colour = /color:\s*([^,\n]+)/.exec(body);
    if (!colour) return; // a figure that inherits its colour is fine
    expect(ALLOWED.some((token) => colour[1].includes(token))).toBe(true);
  });
});
```

- [ ] **Step 2: Run it**

Run: `npx vitest run --config vitest.config.ts src/__tests__/spend-figures-stay-monochrome.test.ts`
Expected: PASS, 20 tests. If any fails today, a figure is **already** carrying a categorical colour — stop and report it rather than widening `ALLOWED`.

- [ ] **Step 3: Run everything**

```bash
npx tsc --noEmit
npx vitest run --config vitest.config.ts
npx vitest run --config vitest.render.config.ts
```
Expected: all PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts
git commit -m "test(spend): pin colour to surfaces, never to the figures"
```

---

## Self-Review

**Spec coverage.** Section 1 (motion) → Tasks 1 and 2. Section 2 (haptic policy) → Task 2. Section 3 (materials) → Task 3. Section 4 (display scale, tabular figures) → Tasks 4 and 5. Section 5 (category triples) → Task 6. "The rule that keeps expressive from reading cheap" → Task 7. The spec's `reduced motion` requirement is a Global Constraint rather than a task, because nothing in this plan animates anything — that starts in piece 2.

**Deliberately not covered.** The spec's two open questions are carried forward unanswered: whether a save landing counts as "genuinely good news" for `bouncy`, and whether the donut arcs should follow the hue if it becomes more saturated once freed. Both are product calls, and Task 1 rations `bouncy` by test so the first cannot be answered accidentally.

**Type consistency.** `ElevationLevel` is spelled the same in Task 3's interface and test. `spendCategoryPaint` returns `{ hue, tint, onTint }` in Task 6's interface, test and description. `FIGURE_STYLES` is the same ten names in Tasks 5 and 7 — if one is renamed, both lists move together.

**One trap worth naming.** `contrastAgainst` takes a **luminance**, not a second colour — passing it a colour compiles and silently returns nonsense. Task 6's `ratio` helper wraps it with `luminanceOf` for exactly that reason, and every contrast assertion in this plan goes through a named helper rather than calling `contrastAgainst` inline.

**No task changes an existing token value**, which is the plan's own definition of done: `npx tsc --noEmit` plus the two full suites should be green after every single task, not merely at the end.

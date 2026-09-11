# GoGoSpend premium foundations — expressive, tactile, editorial

| Field | Value |
| --- | --- |
| Status | Draft (design approved in chat 2026-09-11; not implemented) |
| Author | GoGoCash CTO (design) |
| Date | 2026-09-11 |
| Baseline | `main` @ `86be8be5` |
| Surface | Customer app (`apps/app`) — tokens and components, piloted on GoGoSpend |
| Money-path class | Presentation only. No ledger, contract or write path is touched. |
| Visual reference | `https://claude.ai/code/artifact/42cbf997-f3c8-4018-acf0-4219a28f33f9` — the five surface levels, display scale and category palette, drawn in the shipped tokens |
| Founder locks | Expressive + tactile, with editorial numbers. Colour attaches to surfaces and categories, **never to figures**. The brand mint stays reserved for Cashback (2026-09-07). |

---

## Overview

This is **piece 1 of 4** of an app-wide premium direction, piloted on GoGoSpend.

The expensive part is already paid for. `react-native-reanimated` 4.5.3, `expo-haptics`,
`expo-blur` and `react-native-svg` are installed; `src/theme/motion.ts` is already a real
motion system with durations, four easing curves and an explicit high-refresh contract; and
`src/lib/haptics.ts` is a four-verb wrapper that is web-safe and cannot throw. They are used
in 5, 5 and 3 files respectively. **GoGoSpend uses none of them.**

So this spec is mostly about spending capability the app already owns, plus four small
additive token groups. **It changes no existing token value**, which is what keeps the other
149 importing files untouched.

**Success condition:** GoGoSpend reads as a considered, expensive product — depth carries
hierarchy, figures are unmistakably figures, every control answers with motion and haptics —
and no other screen in the app changes by a pixel until it opts in.

---

## Decomposition

"Premium, app-wide" is a programme, not a feature. Four independently shippable pieces:

| # | Piece | Breaking? |
| --- | --- | --- |
| 1 | **Foundations** — elevation, materials, motion springs, haptic policy, display scale, category triples | No. Purely additive. **This spec.** |
| 2 | Motion & feel adoption across GoGoSpend | No |
| 3 | Rollout to the other frame screens | No |
| 4 | Type & rhythm evolution — the shared scale, radii and spacing 149 files import | **Yes** |

Sequenced 1 → 2 → 3 → 4. The breaking change goes last, once the new language has been seen
working on a device and we know what the scale actually needs to be. Doing 4 first means
guessing the scale, then repainting 30 screens twice.

---

## Background & Motivation

### What already exists (must be used, not rebuilt)

| Capability | Where | Used by |
| --- | --- | --- |
| Durations, easing, press/hover scales, native-driver flag, high-refresh contract | `src/theme/motion.ts` | `MotionPressable`, bottom nav |
| `success` / `impact` / `selection` / `error`, web-guarded and non-throwing | `src/lib/haptics.ts` | bottom nav only |
| Reduced-motion preference | `src/hooks/useReducedMotion.ts` | `MotionPressable` |
| Blur | `expo-blur` | 3 files |
| Ten category hues + the reserved-mint rule | `spendFrontPage.ts` `CATEGORY_LOOKS` | spend chips, donut |
| `fontVariant: ["tabular-nums"]` | — | `CustomerSpendAllScreen`, 2 MyCashback screens |

### The shipped bug this uncovered — and the claim it corrected

This spec first asserted that the category hues, chosen against a white card, **broke on the
dark ground**. Measuring them showed that was backwards, and the corrected finding is recorded
here rather than quietly replaced, because the wrong version was approved in conversation.

| | Measured |
| --- | --- |
| Border on the dark card | 6.70:1 – 10.94:1 — **never a failure**, well past the 3:1 a UI boundary needs |
| Picked-chip label on its fill | 6.68:1 worst case against a 4.5:1 bar — **already handled deliberately**; `chipLabelOn` uses `onPrimaryDark` in both themes |
| **Border on the light card** | **1.53:1 – 2.49:1 — every hue below 3:1** |

The real defect is the **light** theme. An unpicked chip's 1px border is invisible on white —
Fun and Bonus at 1.53:1 — on the one control in GoGoSpend that never got the treatment
`panelLine` (3.00:1) and `controlLine` (3.76:1) were each tuned to.

Shipped separately and ahead of this spec, as PR #2634, which also brings the dark borders
down from 6.7–10.9:1 to about 5.1:1 — that half is **taste, not contrast**: they were the
brightest objects on a near-black screen rather than illegible.

What remains for this spec is unchanged: each hue is still a single value doing two jobs, and
the triple below is still the fix for that.

---

## Design

### 1 · Motion — `motion.spring`

`motion.easing.spring` is a cubic-bezier: correct for CSS and `Animated`, and unusable by
reanimated's `withSpring`, which takes `damping` / `stiffness` / `mass`. A bezier cannot
express those. Without a token every author invents their own numbers and nothing feels
related to anything else.

```ts
spring: {
  snappy: { damping: 26, stiffness: 340, mass: 1 },   // controls, chips, segments
  gentle: { damping: 30, stiffness: 180, mass: 1 },   // sheets, cards, layout
  bouncy: { damping: 14, stiffness: 260, mass: 1 },   // celebratory only
}
```

The existing bezier easings stay exactly as they are — the web and `Animated` paths already
read them.

**`bouncy` is deliberately rationed** to moments that are genuinely good news (a save landing,
cashback arriving). Overshoot on an ordinary control is the single clearest tell of an app
imitating premium rather than being it.

### 2 · Haptics — `motion.haptic`

The four verbs exist. What does not exist is *when to fire which*, and that is the whole
difference between tactile and irritating.

| Moment | Verb |
| --- | --- |
| Segment, filter or category change | `selection` |
| Sheet opens; FAB pressed | `impact` |
| Save lands | `success` |
| Save fails | `error` |
| Scroll, render, navigation, list paging | **nothing** |

The last row carries the most weight. Silence by default, feedback only where something
*committed*. A haptic on every touch is what makes an app feel cheap.

Haptics remain fire-and-forget and never throw — `haptics.ts` already guarantees this, and new
code must not be the first to break it.

### 3 · Materials — `elevation` and `material`

Today GoGoSpend has two levels: flat cards, and one gradient-washed panel. Border and radius
are spent on every block, so nothing is lifted and everything reads as the same object. Depth
becomes the hierarchy.

| Level | Token | Carries |
| --- | --- | --- |
| Ground | `elevation.ground` | the page — unchanged, and must stay the quietest thing |
| Card | `elevation.card` | month frames, records rows |
| Raised | `elevation.raised` | the cashback card and the hero |
| Floating | `elevation.floating` | the add sheet, the FAB |
| Glass | `material.glass` | the section strip, the sheet scrim |

Each elevation is a theme-aware shadow set: light leans on soft spread, dark on darker and
tighter, because a dark ground cannot show a light shadow.

**Why depth and not stronger lines.** `panelLine` measures exactly 3.00:1 because at 4.5:1
"the outlines start competing with the Save button and the panel stops reading as a soft lit
surface", and it was faded again on the owner's call on 2026-09-07. `controlLine` sits at
3.76:1 for the same reason. The lines are already where they were wanted, twice. Depth is the
axis still free.

Glass degrades to an opaque surface wherever blur is unavailable, which is how the three
screens already using `expo-blur` behave.

### 4 · The display scale

The shipped scale stops at `pageTitle` 32/40 — a *heading* size. Editorial numbers need a size
that cannot be mistaken for a title.

```ts
display:    { size: 44, line: 52, lineTh: 58 },
displayLg:  { size: 56, line: 64, lineTh: 72 },
```

Nothing in the existing scale moves.

**Thai leading is a correctness requirement, not a refinement.** Anuphan carries marks above
and below the line that DM Sans has no equivalent for, so a line box measured against Latin
clips them — roughly 1.12× the Latin leading is needed. This is the same failure as #2630,
where a 36px amount field with no line box of its own clipped the top of its own digits on iOS
and the grey placeholder nought rendered as a bare "u". **happy-dom lays text out with no font
metrics, so no render test can catch it**; display sizes make the failure bigger, not smaller.
Every display token therefore carries its Thai leading beside its Latin one, and the scale is
pinned by a source assertion with simulator verification in both locales.

**Every figure gets `fontVariant: ["tabular-nums"]`.** It already ships on the records page and
the MyCashback screens; it is missing from exactly the figures people compare down a column.

### 5 · Category triples

Ten hues ship today, and **the 2026-09-07 rule stands unchanged: the brand mint belongs to
Cashback and nothing else.** No hue is being replaced. What changes is what each is asked to do.

**One value is doing two jobs.** Each hue is a 1px border when a chip is unpicked and the fill
behind the label when picked. That forces every hue to be dark enough to read as a hairline
*and* pale enough to carry dark text — which is precisely why they come out pastel rather than
expressive.

```ts
type SpendCategoryLook = {
  emoji: string;
  hue: string | null;      // borders, donut arcs, dots — unchanged values
  tint: string | null;     // a surface
  onTint: string | null;   // text, guaranteed >= 4.5:1 against tint
};
```

Resolved per theme, the way `ThemeColors` already resolves everything else. Freeing the hue
from having to be a background is what lets it become as saturated as the direction wants.

### The rule that keeps expressive from reading cheap

**Colour and depth attach to surfaces and categories. Never to the figures.** The numbers stay
near-monochrome and let the colour happen around them. A gradient on a balance reads as a promo,
not as money — the visual reference shows the pass/fail pair side by side.

This is the single constraint most likely to be eroded one reasonable-looking change at a time,
so it is pinned by a test: no figure style may carry a category hue, a gradient, or any colour
other than `ink`, `muted`, `primaryDark` (positive) or `danger` (negative).

---

## Testing

| Area | What pins it |
| --- | --- |
| Spring + haptic tokens | Plain values — unit tests. |
| Haptic *policy* | Render tests injecting `loadModule`, which `haptics.ts` already accepts as an option, asserting the verb each moment fires — and asserting scroll and navigation fire **nothing**. |
| Elevation / material | Source assertions that each level is theme-aware, plus the existing `control-line-contrast` guard, which must keep passing untouched. |
| Display scale | Source assertion that every display token carries a Thai leading, and that no figure style sets a size above `pageTitle` without one. |
| `tabular-nums` | Source assertion on every figure style in the spend surface. |
| Category triples | Unit test computing contrast of `onTint` against `tint` for all ten, both themes, asserting >= 4.5:1. This is the test the shipped bug would have failed. |
| The colour rule | A test that no figure style carries a category hue or gradient. |
| Reduced motion | Every new animation gated on `useReducedMotion`; asserted per component. |

Stated limits, not papered over:

- **No render test can see a glyph clip or a shadow.** Type fitting its line box, and whether
  depth reads, are simulator checks in both `en` and `th`, by hand.
- A green Vitest run is not E2E proof — `knowledge/testing/` and `gogocash-app-testing` both
  say so.
- Contrast is computed, not eyeballed, wherever a test can compute it.

## Rollout

Everything here is additive, so there is no flag and nothing to stage: a token nothing reads
changes nothing. GoGoSpend adopts them in piece 2 and is the only screen affected until piece 3.

**The chip border contrast did not wait** — it shipped as PR #2634 ahead of this spec, since it
is a live accessibility defect on the light theme and its fix needed none of the tokens here.

## Open questions

- `bouncy` is rationed to "genuinely good news". Is a save landing good news, or is only
  cashback arriving? Over-applying it is the fastest way to undo the premium.
- The category hues are currently shared with the donut arcs. If the hue becomes more saturated
  once freed from being a background, the donut gets louder too — is that wanted, or should the
  ring keep today's values and only the chips move?

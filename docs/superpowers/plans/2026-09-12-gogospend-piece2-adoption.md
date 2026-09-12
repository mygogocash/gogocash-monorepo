# GoGoSpend Piece 2 — Adoption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give piece 1's five design primitives their first production consumers across GoGoSpend's three tabs, and fix the defects that surfaced while surveying them.

**Architecture:** Three tabs, three stylesheets. `CustomerSpendScreen` (ภาพรวม) reads the shared `spend/spendStyles.ts`; `CustomerSpendAllScreen` (รายการ) and `CustomerSpendImportScreen` (เพิ่ม) each own a private stylesheet and do not import the shared one. Streams run in dependency order: the de-duplication moves shared styles into a new module, so it lands before the guard that enumerates stylesheets.

**Tech Stack:** Expo / React Native 0.86.3, expo-router, react-native-web 0.21.2, Vitest (two projects: node/logic and happy-dom/RTL).

**Spec:** `docs/superpowers/specs/2026-09-11-gogospend-premium-foundations-design.md` — piece 2 of the 4-piece decomposition in its §Decomposition.

**Streams:** 
- Stream D — Dead code, duplication and feedback tone — 4 tasks
- Stream B — Figures, the monochrome rule and guard coverage — 6 tasks
- Stream A — Elevation and materials — 5 tasks
- Stream C — Spring motion and haptics — 5 tasks
- Stream E — The เพิ่ม tab's own defects, and touch targets — 7 tasks

## Global Constraints

Every task's requirements implicitly include this section.

- **Colour and depth attach to surfaces and categories. NEVER to the figures.** Figures stay `ink` / `muted` / `primaryDark` (positive) / `danger` (negative). Express direction with an explicit SIGN and, where space allows, a swapped LABEL — the compliant model already in the tree is `CustomerSpendScreen.tsx:1326-1335` ("Short by" vs "Left over"). Do NOT copy `frameValuePos`; it is the violation this plan removes, and it exists in BOTH `spendStyles.ts:962` and `CustomerSpendAllScreen.tsx:928`.
- **Use `elevationCss`, never `elevationFor`.** `elevationFor` (`theme/elevation.ts:111`) returns the per-prop `shadow*` form that react-native-web 0.21.2 deprecates and that `__tests__/web-style-deprecation-parity.test.ts` exists to keep out of the console. Both vitest projects alias `react-native` → `react-native-web`, so the warning is live in the suites. `elevationCss` (`theme/elevation.ts:132`) is the boxShadow counterpart and already ships here (`Toast.tsx:236`, `spendStyles.ts:568`).
- **Use `Animated.spring`, not reanimated.** `motion.spring` presets are `{stiffness, damping, mass}` triples, which RN's and react-native-web's `Animated.spring` accept directly (`react-native-web/dist/vendor/react-native/Animated/animations/SpringAnimation.js:33-59`). Piece 1's comment claiming reanimated is required is wrong; this plan corrects it. Do not introduce a second animation system.
- **`Animated.createAnimatedComponent(Pressable)` cannot take a function style.** Never pass Pressable's `({ pressed }) => …` form to an `AnimatedPressable`; it silently mis-renders. Use an array style.
- **Honour the silent moments.** `motion.haptic` maps scroll, navigate and list paging to `"none"`. Firing a haptic there is as much a defect as omitting one elsewhere.
- **happy-dom has no font metrics and paints no shadow.** No mounted test can prove a glyph is unclipped or a shadow is drawn. Depth and type-size rules are pinned as SOURCE assertions; say so in each such test's own comment.
- **i18n is keyed by English text.** Rewording a user-facing string silently orphans its Thai and Vietnamese translation. Any new or changed copy adds `en`/`th`/`vi` together in `src/messages/mobile-overlay.{en,th,vi}.json` and is pinned with a `translateCopy` test.
- **Commands.** `npm test -w @gogocash/mobile -- --run src/__tests__/<f>.test.ts` (logic) · `npm run test:render -w @gogocash/mobile -- --run src/__tests__/<f>.render.test.tsx` (render) · `npm run typecheck -w @gogocash/mobile`.
- **Never run** `git stash`, `git checkout`, `git reset`, `git clean`, or force-push. An unrelated user stash (`stash@{0}: wip-before-impact-ops`) must survive.

---


---

## Stream D — Dead code, duplication and feedback tone

### Task 1: Extract the duplicated segment control into `spend/spendSharedControlStyles.ts`

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendSharedControlStyles.ts`
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-shared-controls.test.ts`
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (delete 888–935, insert one spread; add import after line 4)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (delete 854–901, insert one spread; add import after line 15)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/on-primary-label.test.ts` (lines 107 and 117 collapse into one entry)

**Interfaces:**
- Produces: `createSpendSharedControlStyles(colors: ThemeColors): { segmentRow: ViewStyle; segmentButton: ViewStyle; segmentButtonActive: ViewStyle; segmentButtonLabel: TextStyle; segmentButtonLabelActive: TextStyle; framesRow: ViewStyle }`
- Consumes: `ThemeColors` from `@mobile/theme/colorPalettes`; `radii, spacing, typography` from `@mobile/theme/tokens`
- Unchanged for callers: every `styles.segmentRow` / `styles.segmentButton` / `styles.segmentButtonActive` / `styles.segmentButtonLabel` / `styles.segmentButtonLabelActive` / `styles.framesRow` reference in both screens keeps its exact spelling, so `spend-uiux-round.test.ts:85,101` and the JSX are untouched.

**Why a new module and not `import { createSpendStyles }` into `CustomerSpendAllScreen`:**
I measured the two stylesheets rather than guessing. `spendStyles.ts` declares 145 top-level keys, `CustomerSpendAllScreen.tsx` declares 63, and **34 names collide**. Of those 34, **27 are byte-identical** and **7 share a name with a different body**: `amountCurrency`, `amountInput`, `amountRow`, `chip`, `input`, `monthDropdown`, `primaryButton`. Spreading `createSpendStyles(colors)` into the records page would silently repaint seven controls with the front page's versions — a visual regression with no failing test anywhere. Wholesale import is the wrong call, and the reason is those seven keys, not the 1148 lines.

- [ ] **Step 1: Write the divergence guard first (RED).** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-shared-controls.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * The direction segment — All / Income / Expense — and the totals row are
 * rendered by BOTH GoGoSpend tabs. They were two byte-identical copies, and on
 * 2026-09-12 the owner's brand-green call had to be typed into both by hand,
 * including the fourteen-line comment recording what that green costs.
 *
 * The copies did not diverge only because someone remembered. This guard is
 * the thing that remembers.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

const FRONT = "spend/spendStyles.ts";
const RECORDS = "screens/CustomerSpendAllScreen.tsx";
const SHARED = "spend/spendSharedControlStyles.ts";

/** The keys that now have exactly one declaration, in `SHARED`. */
const MOVED = [
  "segmentRow",
  "segmentButton",
  "segmentButtonActive",
  "segmentButtonLabel",
  "segmentButtonLabelActive",
  "framesRow",
] as const;

/** Every top-level `name: { ... },` block in a `StyleSheet.create` body. */
function styleBlocks(source: string): Map<string, string> {
  const found = new Map<string, string>();
  const pattern = /\n(\s{4})(\w+): \{([\s\S]*?)\n\1\},/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) found.set(match[2], match[3].trim());
  return found;
}

describe("the shared spend controls have one declaration", () => {
  it.each(MOVED)("%s is declared in the shared module", (name) => {
    expect(styleBlocks(read(SHARED)).has(name)).toBe(true);
  });

  it.each(MOVED)("%s is not re-declared by either tab", (name) => {
    expect(styleBlocks(read(FRONT)).has(name), `${FRONT} re-declares ${name}`).toBe(false);
    expect(styleBlocks(read(RECORDS)).has(name), `${RECORDS} re-declares ${name}`).toBe(false);
  });

  it.each([FRONT, RECORDS])("%s spreads the shared factory", (file) => {
    expect(read(file)).toContain("...createSpendSharedControlStyles(colors),");
  });
});

/*
 * The wider sweep. 27 style blocks were byte-identical across the two files
 * before this branch; six of them are now shared. The rest are recorded here
 * WITH their reason rather than quietly tolerated, so a 28th copy cannot be
 * added without this list being edited and the reason being stated.
 */
const KNOWN_REMAINING_DUPLICATES: ReadonlyMap<string, string> = new Map([
  // `frameValue` is read out of spendStyles.ts by name in
  // test-support/spendFigureStyles.ts (FIGURE_STYLES), which two guards share.
  // Moving the frame tiles means teaching that helper about a second source
  // first — a separate change from this one.
  ["frameCard", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameLabel", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["frameValue", "read by name out of spendStyles.ts by spendFigureStyles.ts"],
  ["frameValuePos", "frame tiles move with frameValue; see spendFigureStyles.ts"],
  ["card", "generic card surface; shared only by coincidence of values"],
  ["chipEmoji", "category chip row — its own extraction"],
  ["chipLabel", "category chip row — its own extraction"],
  ["chipLabelOn", "category chip row — its own extraction"],
  ["chipLabelOnNeutral", "category chip row — its own extraction"],
  ["chipOnNeutral", "category chip row — its own extraction"],
  ["chipRow", "category chip row — its own extraction"],
  ["monthDropdownLabel", "month picker — its own extraction"],
  ["monthMenu", "month picker — its own extraction"],
  ["monthMenuItem", "month picker — its own extraction"],
  ["monthMenuItemActive", "month picker — its own extraction"],
  ["monthMenuItemSub", "month picker — its own extraction"],
  ["monthMenuItemText", "month picker — its own extraction"],
  ["monthMenuItemTextActive", "month picker — its own extraction"],
  ["monthSection", "month picker — its own extraction"],
  ["placeholder", "one colour read as a prop, not a style"],
  ["primaryLabel", "Save label; its button `primaryButton` already differs"],
]);

describe("no NEW byte-identical style is copied between the two tabs", () => {
  it("every identical block is either shared or recorded with a reason", () => {
    const front = styleBlocks(read(FRONT));
    const records = styleBlocks(read(RECORDS));
    const identical = [...records]
      .filter(([name, body]) => front.get(name) === body)
      .map(([name]) => name)
      .sort();

    const unrecorded = identical.filter((name) => !KNOWN_REMAINING_DUPLICATES.has(name));
    expect(
      unrecorded,
      `copied byte-for-byte into both tabs with no recorded reason: ${unrecorded.join(", ")}`,
    ).toEqual([]);
  });

  it("the recorded list has not gone stale", () => {
    const front = styleBlocks(read(FRONT));
    const records = styleBlocks(read(RECORDS));
    for (const name of KNOWN_REMAINING_DUPLICATES.keys()) {
      expect(
        front.get(name) === records.get(name) && front.has(name),
        `${name} is no longer duplicated — drop it from KNOWN_REMAINING_DUPLICATES`,
      ).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run it and watch it fail for the right reason.**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-shared-controls.test.ts
```

Expected: the `is declared in the shared module` cases fail with `ENOENT ... spend/spendSharedControlStyles.ts`, and after the module exists the `is not re-declared by either tab` cases fail with `spend/spendStyles.ts re-declares segmentRow`. That is the duplication being named, not a typo.

- [ ] **Step 3: Create the shared module with the bodies moved verbatim.** Write `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendSharedControlStyles.ts`:

```ts
import type { TextStyle, ViewStyle } from "react-native";

import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * The controls BOTH GoGoSpend tabs render, declared once.
 *
 * Overview (`CustomerSpendScreen` via `spendStyles.ts`) and Records
 * (`CustomerSpendAllScreen`, which keeps its own stylesheet) each draw the
 * All / Income / Expense segment and the three totals above their list. The
 * rules were two byte-identical copies, comment included, and the owner's
 * 2026-09-12 brand-green call had to be typed into both.
 *
 * ONLY THESE SIX MOVED. The two stylesheets share 34 key NAMES, and seven of
 * them — `amountCurrency`, `amountInput`, `amountRow`, `chip`, `input`,
 * `monthDropdown`, `primaryButton` — have DIFFERENT bodies. That is why the
 * records page must not simply import `createSpendStyles`: it would repaint
 * seven controls with the front page's versions and no test would notice.
 *
 * Returns plain objects, not `StyleSheet.create` output, so both callers can
 * spread it into their own `StyleSheet.create`.
 */
export function createSpendSharedControlStyles(colors: ThemeColors): {
  segmentRow: ViewStyle;
  segmentButton: ViewStyle;
  segmentButtonActive: ViewStyle;
  segmentButtonLabel: TextStyle;
  segmentButtonLabelActive: TextStyle;
  framesRow: ViewStyle;
} {
  return {
    segmentRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    segmentButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flex: 1,
      justifyContent: "center",
      minHeight: 40,
      paddingHorizontal: spacing.xs,
    },
    /*
     * The BRAND green, one colour for every button in the app (owner call 2026-09-12).
     *
     * This pill briefly carried a deeper per-theme green (`accent` on light, #007D5E on
     * dark) chosen on 2026-09-11 so a white label could clear 4.5:1. The owner replaced
     * that with brand consistency: a GoGoSpend pill must not be a different green from
     * every other button, even a more readable one.
     *
     * THE COST, recorded rather than hidden: white on #00CC99 is 2.08:1, under the 4.5:1
     * normal-text bar. That is the same figure the app already accepts on ~100 other brand
     * buttons — see `onPrimary` in `colorPalettes` — so this pill now fails exactly as they
     * do rather than differently. `on-primary-label` pins the label token; the ratio is
     * asserted as a measured fact in `quest-period-chip-contrast`.
     */
    segmentButtonActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    segmentButtonLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12.5,
      fontWeight: typography.captionWeight,
      lineHeight: 16,
    },
    segmentButtonLabelActive: {
      /** 7.91:1 on light, 5.13:1 on dark. See the fill for why it moved. */
      color: colors.onPrimary,
      fontWeight: typography.actionWeight,
    },
    framesRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
  };
}
```

- [ ] **Step 4: Point `spendStyles.ts` at it.** Add after line 4 (`import { radii, spacing, typography } from "@mobile/theme/tokens";`):

```ts
import { createSpendSharedControlStyles } from "@mobile/spend/spendSharedControlStyles";
```

Then delete lines 888–935 (`segmentRow: {` through the closing `},` of `framesRow`) and put in their place:

```ts
    ...createSpendSharedControlStyles(colors),
```

- [ ] **Step 5: Point `CustomerSpendAllScreen.tsx` at it.** Add after line 15 (`import { radii, spacing, typography } from "@mobile/theme/tokens";`):

```ts
import { createSpendSharedControlStyles } from "@mobile/spend/spendSharedControlStyles";
```

Then delete lines 854–901 (`segmentRow: {` through the closing `},` of `framesRow` — byte-for-byte the same 48 lines just deleted from `spendStyles.ts`; I confirmed with `diff` that the two ranges are identical) and put in their place:

```ts
    ...createSpendSharedControlStyles(colors),
```

- [ ] **Step 6: Follow the moved key in `on-primary-label.test.ts`.** That guard reads `segmentButtonLabelActive` out of a named file with `styleBody()`, and it currently names both copies. Replace line 107:

```ts
  ["screens/CustomerSpendAllScreen.tsx", "segmentButtonLabelActive"],
```

with nothing, and replace line 117:

```ts
  ["spend/spendStyles.ts", "segmentButtonLabelActive"],
```

with:

```ts
  ["spend/spendSharedControlStyles.ts", "segmentButtonLabelActive"],
```

(The list is sorted by path; `spend/spendSharedControlStyles.ts` sorts before `spend/spendStyles.ts`, so it stays in position 117 with nothing else moved.) `styleBody`'s indentation backreference matches the four-space keys in the new module unchanged.

- [ ] **Step 7: Run the guard and every test that reads these two files (GREEN).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-shared-controls.test.ts src/__tests__/on-primary-label.test.ts src/__tests__/spend-uiux-round.test.ts src/__tests__/display-type-scale.test.ts src/__tests__/control-line-contrast.test.ts
```

Expected: all pass. `spend-uiux-round.test.ts` matters most here — its `expect(body).not.toContain("styles.segmentButton")` at line 101 only means anything while the front page still writes `styles.segmentButton` in its JSX, which this task deliberately leaves alone.

- [ ] **Step 8: Prove the two tabs still render the pill.**

```
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

Expected: render suite passes (it clicks "Money in" on the front page and the three-way filter on the records page), typecheck clean. A widened `flexDirection: string` would surface here as `Type 'string' is not assignable to type 'FlexDirection'` — the explicit `ViewStyle`/`TextStyle` return annotation is what prevents it.

- [ ] **Step 9: Commit.**

```
git add apps/app/src/spend/spendSharedControlStyles.ts apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-shared-controls.test.ts apps/app/src/__tests__/on-primary-label.test.ts
git commit -m "$(cat <<'EOF'
refactor(spend): one declaration for the controls both tabs draw

The direction segment and the totals row were byte-identical in
spendStyles.ts and CustomerSpendAllScreen.tsx, comment included, and the
owner's brand-green call had to be typed into both by hand.

The records page does not import spendStyles wholesale: the two
stylesheets share 34 key names and seven of them differ, so a spread
would silently repaint seven controls.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Give the records tab the tone and placement the Overview tab already has

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendSharedControlStyles.ts` (add `message` / `messageBad` to the factory)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (delete 722–733, now supplied by the spread)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (state 105; the ten `setMessage` calls at 171, 179, 193, 196, 207, 212, 227, 230, 262, 265; three render nodes)
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-records-message-tone.test.ts`
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-records-message-tone.render.test.tsx`

**Interfaces:**
- Consumes: `createSpendSharedControlStyles` from Task 1
- Produces: `createSpendSharedControlStyles` additionally returns `message: TextStyle` and `messageBad: TextStyle`
- Produces (records tab, internal): `useState<{ text: string; tone: "good" | "bad"; at: "add" | "row" | "page" } | null>`
- Produces (DOM contract, identical to the Overview tab): `testID={`spend-message-${tone}`}` → `data-testid="spend-message-good" | "spend-message-bad"`, and `accessibilityRole="alert"` on `bad` only

**The eight messages, verified against the file.** All ten call sites reach the single node at line 739, which renders in `styles.empty` (declared at line 1223, `color: colors.muted`) — the same rules as the "Nothing here yet" copy at line 561.

| # | line | string | kind | control that caused it | tone | lands at |
|---|------|--------|------|------------------------|------|----------|
| 1 | 171 | `Type an amount first.` | validation | row editor **Save changes** (713) | bad | `row` |
| 2 | 179 | `Give the category a name.` | validation | row editor **Save changes** (713) | bad | `row` |
| 3 | 193 | `Changed.` | success | row editor **Save changes**; row closes (192) | good | `page` |
| 4 | 196 | `Could not change that. Try again.` | failure | row editor **Save changes**; row stays open | bad | `row` |
| 5 | 207 | `Type an amount first.` | validation | add panel **Save** (553) | bad | `add` |
| 6 | 212 | `Give the category a name.` | validation | add panel **Save** (553) | bad | `add` |
| 7 | 227 | `Saved.` | success | add panel **Save**; panel closes (226) | good | `page` |
| 8 | 230 | `Could not save that. Try again.` | failure | add panel **Save**; panel stays open | bad | `add` |
| 9 | 262 | `Deleted.` | success | **Tap again to delete for good** (727); row closes (260) | good | `page` |
| 10 | 265 | `Could not delete that. Try again.` | failure | **Tap again to delete for good**; row stays open | bad | `row` |

Eight distinct strings, ten call sites, **three** kinds. The rule that falls out of the code rather than being imposed on it: **a failure or a validation message lands on the control that produced it, because that control is still on screen; a success message lands on the page, because its control has just closed.** Steps 192, 226 and 260 are what make that true, and the Overview tab records the same reasoning in its own comment at `CustomerSpendScreen.tsx:456-461` ("Closes on success only. A failed save keeps the sheet up with the amount still in it, because closing would throw away what they typed AND hide the reason").

- [ ] **Step 1: Write the source-level table test first (RED).** Ten call sites and only two render at the same spot, so a render test alone cannot cover the table. Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-records-message-tone.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Every status line on the records tab used to render in `styles.empty` —
 * colours.muted, the same rules as "Nothing here yet" — at the very foot of
 * the page. "Could not delete that. Try again." looked like the empty state,
 * and it landed a screenful below the delete button that produced it.
 *
 * That is the defect the Overview tab fixed on 2026-09-11 (see
 * spend-honest-states.render.test.tsx). This is the same fix on the other tab,
 * and this table is the part a render test cannot reach: ten call sites, only
 * three landing places.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerSpendAllScreen.tsx"),
  "utf8",
);

/** In source order. Text, tone, and the control the line is anchored to. */
const EXPECTED: ReadonlyArray<readonly [string, string, string]> = [
  ["Type an amount first.", "bad", "row"],
  ["Give the category a name.", "bad", "row"],
  ["Changed.", "good", "page"],
  ["Could not change that. Try again.", "bad", "row"],
  ["Type an amount first.", "bad", "add"],
  ["Give the category a name.", "bad", "add"],
  ["Saved.", "good", "page"],
  ["Could not save that. Try again.", "bad", "add"],
  ["Deleted.", "good", "page"],
  ["Could not delete that. Try again.", "bad", "row"],
];

function calls(): Array<readonly [string, string, string]> {
  const out: Array<readonly [string, string, string]> = [];
  const pattern = /setMessage\(\{([\s\S]*?)\}\);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const body = match[1];
    const text = /tc\("([^"]+)"\)/.exec(body);
    const tone = /tone: "(good|bad)"/.exec(body);
    const at = /at: "(add|row|page)"/.exec(body);
    if (!text || !tone || !at) {
      throw new Error(`setMessage call is missing text, tone or at: ${body.trim()}`);
    }
    out.push([text[1], tone[1], at[1]] as const);
  }
  return out;
}

describe("the records tab says what kind of message it is", () => {
  it("every setMessage carries a tone and a landing place, in order", () => {
    expect(calls()).toEqual(EXPECTED);
  });

  it("a failure or a validation line lands on the control that caused it", () => {
    // The rule, derived from the code rather than imposed on it: onSave,
    // onAdd and onDelete each close their control on success only, so a
    // success has no control left to sit under and a failure always does.
    for (const [text, tone, at] of calls()) {
      if (tone === "bad") expect(at, text).not.toBe("page");
      else expect(at, text).toBe("page");
    }
  });

  it("no status line renders in the empty-state rules any more", () => {
    // `styles.empty` still draws the real empty state at the top of the list.
    expect(source).not.toContain("<Text style={styles.empty}>{message}");
    expect(source).toContain("styles.messageBad");
  });

  it("failure is announced, success is not", () => {
    expect(source).toContain('accessibilityRole={message.tone === "bad" ? "alert" : undefined}');
  });
});
```

- [ ] **Step 2: Run it and watch it fail with the real shape (RED).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-records-message-tone.test.ts
```

Expected: `Error: setMessage call is missing text, tone or at: setMessage(tc("Type an amount first."))` — thrown from the first call site at line 171, because today the state is a bare `string | null`.

- [ ] **Step 3: Move `message` / `messageBad` into the shared module.** They are `colors.ink` + `colors.danger`, already correct, already the shape the Overview tab uses — and the records tab needs exactly them, so declaring a second copy would re-create the problem Task 1 just fixed. In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendSharedControlStyles.ts`, extend the return type with:

```ts
  message: TextStyle;
  messageBad: TextStyle;
```

and add to the returned object, after `framesRow`:

```ts
    /*
     * The feedback line, on both tabs. It renders next to the control that set
     * it — never at the foot of the page, which is how "Could not save that"
     * ended up a screenful below Save on the simulator on 2026-09-11.
     */
    message: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
      paddingTop: spacing.xs,
    },
    /** Failure has to look unlike success; both were `colors.ink` before. */
    messageBad: {
      color: colors.danger,
    },
```

Then delete `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` lines 722–733 (`message: {` through the closing `},` of `messageBad`, comment included) — the spread added in Task 1 now supplies both. Add `"message"` and `"messageBad"` to the `MOVED` list in `spend-shared-controls.test.ts`.

- [ ] **Step 4: Widen the state.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, replace line 105:

```ts
  const [message, setMessage] = useState<string | null>(null);
```

with:

```ts
  /*
   * Text, kind, and WHERE it belongs. `at` is not decoration: onSave, onAdd
   * and onDelete each close their control on success, so a success line has
   * nothing left to sit under and goes to the page, while a failure or a
   * validation line always still has its control on screen.
   */
  const [message, setMessage] = useState<{
    text: string;
    tone: "good" | "bad";
    at: "add" | "row" | "page";
  } | null>(null);
```

- [ ] **Step 5: Rewrite the ten call sites.** Each is a one-line replacement; line numbers are before any edits shift them.

```ts
// 171
        setMessage({ text: tc("Type an amount first."), tone: "bad", at: "row" });
// 179
        setMessage({ text: tc("Give the category a name."), tone: "bad", at: "row" });
// 193
        setMessage({ text: tc("Changed."), tone: "good", at: "page" });
// 196
        setMessage({ text: tc("Could not change that. Try again."), tone: "bad", at: "row" });
// 207
      setMessage({ text: tc("Type an amount first."), tone: "bad", at: "add" });
// 212
      setMessage({ text: tc("Give the category a name."), tone: "bad", at: "add" });
// 227
      setMessage({ text: tc("Saved."), tone: "good", at: "page" });
// 230
      setMessage({ text: tc("Could not save that. Try again."), tone: "bad", at: "add" });
// 262
        setMessage({ text: tc("Deleted."), tone: "good", at: "page" });
// 265
        setMessage({ text: tc("Could not delete that. Try again."), tone: "bad", at: "bad" });
```

Correction to the last one — it is `at: "row"`, not `"bad"`:

```ts
// 265
        setMessage({ text: tc("Could not delete that. Try again."), tone: "bad", at: "row" });
```

The three `setMessage(null)` calls at lines 150, 216 and 479 stay exactly as they are.

- [ ] **Step 6: Add the shared node helper and the three landing places.** Immediately above the `return (` of the component (after the guards, alongside the other derived values), add:

```tsx
  const messageNode = (where: "add" | "row" | "page") =>
    message && message.at === where ? (
      <Text
        accessibilityRole={message.tone === "bad" ? "alert" : undefined}
        style={[styles.message, message.tone === "bad" && styles.messageBad]}
        testID={`spend-message-${message.tone}`}
      >
        {message.text}
      </Text>
    ) : null;
```

Insert `{messageNode("add")}` after line 554 (`</Pressable>`, closing the add panel's Save) and before line 555 (`</View>`, closing `styles.addBody`):

```tsx
              <Text style={styles.primaryLabel}>{tc("Save")}</Text>
            </Pressable>
            {messageNode("add")}
          </View>
```

Insert `{messageNode("row")}` after line 730 (`</Pressable>`, closing the delete button) and before line 731 (`</View>`, closing `styles.editor`):

```tsx
                    </Pressable>
                    {messageNode("row")}
                  </View>
```

Replace line 739 entirely:

```tsx
      {messageNode("page")}
```

- [ ] **Step 7: Run the table test (GREEN).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-records-message-tone.test.ts src/__tests__/spend-shared-controls.test.ts
```

Expected: all pass, including `every setMessage carries a tone and a landing place, in order`.

- [ ] **Step 8: Write the render proof.** The source test cannot show that the failure line actually lands inside the add panel. Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-records-message-tone.render.test.tsx` — the mock block is lifted from `spend-uiux-round.render.test.tsx` lines 18–76, which already mounts this screen:

```tsx
import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend/all",
  };
});
vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

const spendApi = vi.hoisted(() => ({
  addSpendTx: vi.fn(async () => ({ id: "tx-new" })),
  deleteSpendTx: vi.fn(async () => undefined),
  fetchSpendCategories: vi.fn(async () => [] as unknown[]),
  fetchSpendMonths: vi.fn(async () => [] as unknown[]),
  fetchSpendSummary: vi.fn(async () => null),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({ trackSpendTxAdded: vi.fn() }));

import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderRecordsPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockClear();
  router.push.mockClear();
});

describe("records tab > the reason lands on the control that caused it", () => {
  it("given Save with no amount > then the line sits inside the add panel, marked bad", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    // A Pressable that has just become enabled drops a click sent in the same
    // tick under loop contention (#2219) — let the tree settle first.
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const line = await screen.findByText("Type an amount first.");
    expect(line.getAttribute("data-testid")).toBe("spend-message-bad");

    // Containment, not document order: the Save button and the reason must
    // share an ancestor, or the reason is somewhere the thumb is not.
    const save = screen.getByText("Save");
    const panel = save.closest('[class*="css-view"]')?.parentElement ?? null;
    expect(panel).not.toBeNull();
    expect(panel?.contains(line)).toBe(true);

    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });

  it("given the save fails > then it does not read like the empty state", async () => {
    spendApi.addSpendTx.mockRejectedValueOnce(new Error("428"));
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1);
    });
    const failure = await screen.findByText("Could not save that. Try again.");
    expect(failure.getAttribute("data-testid")).toBe("spend-message-bad");
  });

  it("given the save succeeds > then the confirmation is good, not an alert", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const done = await screen.findByText("Saved.");
    expect(done.getAttribute("data-testid")).toBe("spend-message-good");
    // Success is not announced — an alert role on every saved row would talk
    // over a screen reader for the whole session.
    expect(done.getAttribute("role")).not.toBe("alert");
  });
});
```

- [ ] **Step 9: Run the render proof and the neighbours it could disturb.**

```
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-records-message-tone.render.test.tsx src/__tests__/spend-uiux-round.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

Expected: all three suites pass. `spend-honest-states.render.test.tsx` is the Overview tab's version of this contract and must be untouched by the change; if it goes red, `message`/`messageBad` did not survive the move into the shared module.

- [ ] **Step 10: Commit.**

```
git add apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/spend/spendSharedControlStyles.ts apps/app/src/spend/spendStyles.ts apps/app/src/__tests__/spend-records-message-tone.test.ts apps/app/src/__tests__/spend-records-message-tone.render.test.tsx apps/app/src/__tests__/spend-shared-controls.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): the records tab says which kind of message it just gave

Ten call sites reached one node in styles.empty — colours.muted, the same
rules as "Nothing here yet" — at the foot of the page, while all three
controls that set them sit above it.

Failures and validation now land on the control that caused them and read
as danger; successes land on the page, because their control has just
closed. Same shape the Overview tab has carried since 2026-09-11.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Remove thirteen style keys with zero consumers

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-dead-style-keys.test.ts`
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (6 keys)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (6 keys)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` (1 key)

**Interfaces:** none. Nothing outside these three files reads any of the thirteen; none of the three uses computed style access (`grep -n "styles\[" ` over all four spend files returns nothing), so a name search is a complete consumer search.

**The greps I ran, and what came back.** Every line number below is confirmed against the file, not taken from the survey.

```
for k in cameraGlyph bigNumber summaryTop summaryOut summaryIn cardLabel; do grep -rn "\b$k\b" apps/app/src packages; done
```
- `cameraGlyph` → `spend/spendStyles.ts:406` only (declaration)
- `bigNumber` → `spend/spendStyles.ts:645` only; the two other hits are `packages/*/node_modules/@types/node/util.d.ts:622,629`, a JSDoc example for `util.inspect`
- `summaryTop` → `spend/spendStyles.ts:631` only
- `summaryOut` → `spend/spendStyles.ts:637` only
- `summaryIn` → `spend/spendStyles.ts:641` only
- `cardLabel` → `spend/spendStyles.ts:82` only

```
for k in dayHeader dayDate dayTotals dayOut dayIn rowTitle; do grep -rn "\b$k\b" apps/app/src; done
```
- `dayHeader` → `screens/CustomerSpendAllScreen.tsx:995` only
- `dayDate` → `screens/CustomerSpendAllScreen.tsx:1003` only
- `dayTotals` → `screens/CustomerSpendAllScreen.tsx:1010` only
- `dayOut` → `screens/CustomerSpendAllScreen.tsx:1014` only
- `dayIn` → `screens/CustomerSpendAllScreen.tsx:1021` only
- `rowTitle` → `CustomerSpendAllScreen.tsx:1195` is the only declaration with no `styles.rowTitle` beside it. The other hits belong to other screens with their own stylesheets and their own consumers: `CustomerLegalIndexScreen.tsx:121` uses `CustomerLegalIndexScreen.tsx:292`, and `CustomerGoGoTrackScreen.tsx:515,650` use `CustomerGoGoTrackScreen.tsx:914` (pinned by `customer-gototrack.render.test.tsx:255`). Only the GoGoSpend one is dead.

```
grep -rn "styles.lead\|\blead:" apps/app/src
```
- `screens/CustomerSpendImportScreen.tsx:512` is a declaration with no consumer. `components/shop/CashbackTipHighlightCard.tsx:81` is a different `lead`, used at `:27`. The `referral/*` and `spend/spendFrontPage.ts` hits are a data field of that name, not a style.

- [ ] **Step 1: Write the guard first (RED).** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-dead-style-keys.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Thirteen GoGoSpend style blocks had no consumer at all. Two of them —
 * `summaryTop` / `bigNumber` — describe a summary layout the front page has
 * not rendered since the card was rebuilt, and `dayHeader` and its four
 * neighbours describe a day-by-day diary header the records list does not
 * draw. A stylesheet that still carries them reads as if it does.
 *
 * Removed, and pinned removed: a dead block is cheap to re-add by copying a
 * neighbour and expensive to notice.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

const REMOVED: ReadonlyArray<readonly [string, string]> = [
  ["spend/spendStyles.ts", "cardLabel"],
  ["spend/spendStyles.ts", "cameraGlyph"],
  ["spend/spendStyles.ts", "summaryTop"],
  ["spend/spendStyles.ts", "summaryOut"],
  ["spend/spendStyles.ts", "summaryIn"],
  ["spend/spendStyles.ts", "bigNumber"],
  ["screens/CustomerSpendAllScreen.tsx", "dayHeader"],
  ["screens/CustomerSpendAllScreen.tsx", "dayDate"],
  ["screens/CustomerSpendAllScreen.tsx", "dayTotals"],
  ["screens/CustomerSpendAllScreen.tsx", "dayOut"],
  ["screens/CustomerSpendAllScreen.tsx", "dayIn"],
  ["screens/CustomerSpendAllScreen.tsx", "rowTitle"],
  ["screens/CustomerSpendImportScreen.tsx", "lead"],
];

describe("GoGoSpend carries no style block nothing renders", () => {
  it.each(REMOVED)("%s no longer declares %s", (file, name) => {
    expect(read(file)).not.toMatch(new RegExp(`\\n\\s{4}${name}: \\{`));
  });

  it.each(REMOVED)("%s does not read styles.%s either", (file, name) => {
    // The other half: a block may only come back WITH a consumer, and a
    // consumer with no block would be a runtime undefined rather than a
    // type error only if someone reached for it dynamically.
    expect(read(file)).not.toContain(`styles.${name}`);
  });
});
```

- [ ] **Step 2: Run it and watch all thirteen fail (RED).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-dead-style-keys.test.ts
```

Expected: thirteen failures of the form `spend/spendStyles.ts no longer declares cardLabel`, and thirteen passes of the `does not read styles.X` half — which is the proof that they are dead rather than merely unfashionable.

- [ ] **Step 3: Delete the six blocks in `spendStyles.ts`.** Work bottom-up so earlier line numbers stay valid.
  - 645–651: `bigNumber: { ... },`
  - 641–644: `summaryIn: { ... },`
  - 637–640: `summaryOut: { ... },`
  - 631–636: `summaryTop: { ... },`
  - 405–408: the doc line `/** Colour only — react-native-svg needs it as a prop, not a style. */` **and** `cameraGlyph: { ... },` — the comment describes only this block and goes with it
  - 82–88: `cardLabel: { ... },`

- [ ] **Step 4: Delete the six blocks in `CustomerSpendAllScreen.tsx`,** again bottom-up. Line numbers here are as the file stands after Tasks 1 and 2; re-locate each with `grep -n "^    <name>: {"` before cutting.
  - `rowTitle: { ... },` (1195 before Tasks 1–2)
  - `dayIn: { ... },` (1021)
  - `dayOut: { ... },` (1014)
  - `dayTotals: { ... },` (1010)
  - `dayDate: { ... },` (1003)
  - `dayHeader: { ... },` (995)

- [ ] **Step 5: Delete `lead` in `CustomerSpendImportScreen.tsx`,** lines 512–518. It is the first key inside `createStyles`, so the block that follows (`/* Eight 67pt squares is the shelf's whole width ... */` above `shelf:`) becomes the first — keep that comment, it belongs to `shelf`.

- [ ] **Step 6: Run the guard and everything that reads these files whole (GREEN).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-dead-style-keys.test.ts src/__tests__/display-type-scale.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-tabular-figures.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-import-shelf.test.ts
npm run typecheck -w @gogocash/mobile
```

Expected: all pass. `display-type-scale.test.ts` sweeps **every** block in `spendStyles.ts` with a `fontSize:` above `pageTitle` and asserts its count is non-zero; `bigNumber` is `typography.headline` (28) which is below `pageTitle` (32), so removing it cannot take that count to zero — `introSumBig` at `INTRO_FIGURE_SIZE` (58) is what keeps it honest. `spend-figures-stay-monochrome` and `spend-tabular-figures` both read `FIGURE_STYLES` out of `test-support/spendFigureStyles.ts`; none of the thirteen is in that list, so neither should move.

- [ ] **Step 7: Commit.**

```
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/__tests__/spend-dead-style-keys.test.ts
git commit -m "$(cat <<'EOF'
refactor(spend): drop thirteen style blocks nothing renders

summaryTop/summaryOut/summaryIn/bigNumber describe a summary layout the
front page stopped drawing when the card was rebuilt, and dayHeader and
its four neighbours a day-by-day diary header the records list does not
draw. Each verified to have exactly one hit in the tree: its own
declaration.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Put three orphaned comments back above what they describe

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (361–364 → above `cameraButton`)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendLayout.ts` (line 36 gains a doc line)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx` (89–101 removed)
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-comments-sit-on-what-they-describe.test.ts`

**Interfaces:** none — comments only. No executable behaviour changes, so this task is verified by the guard plus `typecheck`, not by RED/GREEN on behaviour; the guard itself still goes RED first.

**What is actually wrong, confirmed by reading each site:**

1. `spendStyles.ts:361-364` reads *"Same 38 height as Save, so the amount line ends on a control that lines up with the panel's other edges instead of a stray icon."* It sits directly above the `slipMenu` block comment at 365–369 and therefore above `slipMenu:` at 370. `slipMenu` has no height at all. The block it describes is `cameraButton:` at 391, whose `height: SAVE_BUTTON_HEIGHT` is `38` (`spendLayout.ts:52`). Thirty lines away.

2. `CustomerSpendScreen.tsx:90-101` is a band marker `/* ── the first look's rhythm ── */` plus a doc comment about `introPage`, `PAIR` and `GROUP`. `introPage` is declared in `spendStyles.ts:91` (with its own one-liner *"The intro's whole rhythm. See INTRO_GROUP_GAP for why it lives here."*) and rendered by `spend/SpendIntroScreen.tsx`. The screen file it sits in declares neither. It dangles above `type SlipSource` at 103.

3. `CustomerSpendScreen.tsx:89` — *"Gradient ids are module constants — see the Quest card for why."* — also dangles above `type SlipSource`. `PANEL_BASE_GRADIENT_ID` and `PANEL_GLOW_GRADIENT_ID` moved to `spendLayout.ts:36,40`, where they are the only two exports in that file with no doc comment at all. This is the survey's "both comments" and it is right: there are two, one per constant group.

- [ ] **Step 1: Write the guard first (RED).** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-comments-sit-on-what-they-describe.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Three comments in GoGoSpend documented something that was not under them.
 * A comment describing a 38pt camera button sat above a menu with no height;
 * a comment describing the intro's spacing sat above a slip-source union in a
 * screen that declares neither.
 *
 * Anchored by adjacency rather than by presence: "the file contains the text"
 * is exactly the assertion that stayed green while the styles moved out from
 * under it.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

/** The comment must end within `gap` characters of where the symbol begins. */
function sitsAbove(source: string, comment: string, symbol: string, gap = 40) {
  const at = source.indexOf(comment);
  const target = source.indexOf(symbol);
  expect(at, `comment not found: ${comment.slice(0, 40)}…`).toBeGreaterThan(-1);
  expect(target, `symbol not found: ${symbol}`).toBeGreaterThan(-1);
  const distance = target - (at + comment.length);
  expect(
    distance >= 0 && distance <= gap,
    `"${comment.slice(0, 40)}…" is ${distance} characters from ${symbol}`,
  ).toBe(true);
}

describe("a comment sits on the thing it describes", () => {
  it("the 38pt note is above cameraButton, not above slipMenu", () => {
    const styles = read("spend/spendStyles.ts");
    sitsAbove(styles, "instead of a stray icon.\n     */", "cameraButton: {");
  });

  it("the gradient-id note is above the gradient ids", () => {
    const layout = read("spend/spendLayout.ts");
    sitsAbove(
      layout,
      "/** Gradient ids are module constants — see the Quest card for why. */",
      "export const PANEL_BASE_GRADIENT_ID",
    );
  });

  it("the intro rhythm is documented where introPage is declared", () => {
    const screen = read("screens/CustomerSpendScreen.tsx");
    const styles = read("spend/spendStyles.ts");
    // The screen renders no intro and declares no rhythm — SpendIntroScreen
    // does, off spendStyles.ts.
    expect(screen).not.toContain("the first look's rhythm");
    expect(screen).not.toContain("PAIR, and the groups themselves");
    sitsAbove(styles, "why it lives here. */", "introPage: {");
  });
});
```

- [ ] **Step 2: Run it and watch the three anchors fail (RED).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-comments-sit-on-what-they-describe.test.ts
```

Expected: `"instead of a stray icon.…" is 1094 characters from cameraButton: {`, `symbol not found`-style failure for the gradient note (it is in the screen file, not in `spendLayout.ts`), and `expect(screen).not.toContain("the first look's rhythm")` failing. The third case's `sitsAbove(styles, …, "introPage: {")` already passes — `spendStyles.ts:90` is correct today, and that half of the test is there so the fix cannot be "delete the one that works".

- [ ] **Step 3: Move the 38pt note onto `cameraButton`.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, delete lines 361–364:

```ts
    /*
     * Same 38 height as Save, so the amount line ends on a control that lines
     * up with the panel's other edges instead of a stray icon.
     */
```

and re-insert it immediately above `cameraButton: {` (line 391 before the deletion, 387 after), so the block reads:

```ts
    /*
     * Same 38 height as Save, so the amount line ends on a control that lines
     * up with the panel's other edges instead of a stray icon.
     */
    cameraButton: {
      alignItems: "center",
```

The `slipMenu` comment at 365–369 keeps its position and becomes the first thing above `slipMenu:`, which is where it always belonged.

- [ ] **Step 4: Move the gradient note to the constants.** Delete `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx` line 89:

```ts
/** Gradient ids are module constants — see the Quest card for why. */
```

and add it to `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendLayout.ts` above line 36:

```ts
/** Gradient ids are module constants — see the Quest card for why. */
export const PANEL_BASE_GRADIENT_ID = "spendPanelBase";
```

`PANEL_GLOW_GRADIENT_ID` at line 40 is covered by the same line — they are one group, and `PANEL_RADIUS` sitting between them already carries its own doc.

- [ ] **Step 5: Delete the intro-rhythm comment from the screen.** Delete `CustomerSpendScreen.tsx` lines 90–101 entirely:

```ts
/* ── the first look's rhythm ─────────────────────────────────────── */
/**
 * The intro's own spacing (owner call 2026-08-30, previewed as "A · Pairs").
 * …
 * PAIR, and the groups themselves are pushed apart at GROUP.
 */
```

It is not moved, it is dropped: `spendStyles.ts:90` already says *"The intro's whole rhythm. See INTRO_GROUP_GAP for why it lives here."* above the block it describes, and `INTRO_GROUP_GAP` / `INTRO_PAIR_GAP` in `spendLayout.ts` carry the PAIR-versus-GROUP shape in their own names. Re-siting twelve lines of prose that duplicate a one-liner already sitting in the right place would make the file longer without making it truer. `type SlipSource` at 103 keeps its own doc line at 102 and becomes the first declaration after the imports.

- [ ] **Step 6: Run the guard and the suites that read these files as text (GREEN).**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-comments-sit-on-what-they-describe.test.ts src/__tests__/spend-uiux-round.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-intro.test.ts src/__tests__/display-type-scale.test.ts
npm run typecheck -w @gogocash/mobile
```

Expected: all pass. These are the suites that slice `CustomerSpendScreen.tsx` and `spendStyles.ts` by `indexOf` on marker strings — `spend-uiux-round.test.ts:183` joins the screen and the stylesheet into one haystack — so a deleted comment could in principle move a slice boundary. None of the three comments is used as a marker; this run is what proves it rather than assumes it.

- [ ] **Step 7: Run the whole spend surface once, before handoff.**

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-*.test.ts src/__tests__/on-primary-label.test.ts src/__tests__/display-type-scale.test.ts src/__tests__/control-line-contrast.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-*.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

Expected: green across all three. This is the first run that covers Tasks 1–4 together.

- [ ] **Step 8: Commit.**

```
git add apps/app/src/spend/spendStyles.ts apps/app/src/spend/spendLayout.ts apps/app/src/screens/CustomerSpendScreen.tsx apps/app/src/__tests__/spend-comments-sit-on-what-they-describe.test.ts
git commit -m "$(cat <<'EOF'
docs(spend): three comments back onto what they describe

A note about a 38pt camera button sat above a menu with no height; a note
about the intro's spacing sat above a slip-source union in a screen that
declares neither, and the gradient-id note outlived the constants it
describes by two files.

Anchored by adjacency, not by presence: "the file contains the text" is
the assertion that stayed green while the code moved out from under it.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```


---

## Stream B — Figures, the monochrome rule and guard coverage

### Task 5: Derive the figure-style set from the source, in every spend file

The hand-kept list is what failed. Replace it with a scanner that answers *"is this style on a baht figure?"* from the source itself, over all four spend files, and prove it against the two verified evasions.

The scanner derives a sheet's figure styles three ways, unioned:

- **D1 — consumption.** Every `styles.X` applied to a `<Text>`/`<TextInput>` whose opening tag or children contain a baht formatter call. This is the derivation that would have caught `frameValuePos`: it is *defined* as a figure style by the fact that it paints a number.
- **D2 — declaration.** Every style block carrying `fontVariant: ["tabular-nums"]` — the file's own marker for "this renders digits". Keeps `amountCurrency`/`amountInput`/`deltaUp` in scope; they type or label money without passing through a formatter.
- **D3 — cross-sheet name parity.** A name that is a figure style in any sheet is a figure style in every sheet that declares it. This is what pulls `CustomerSpendAllScreen`'s own `amountCurrency`/`amountInput` in.

Tag parsing is brace-depth aware, not regex-greedy: `leftOver >= 0 && styles.frameValuePos` contains a `>` inside the style expression, and a naive `<Text[\s\S]*?>` truncates the attribute list there and loses the style reference entirely.

**Files:**
- Modify (full rewrite): `/Users/kunanonjarat/Developer/gogocash/apps/app/src/test-support/spendFigureStyles.ts` (lines 1-39 — the whole file)
- Create: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figure-scanner.test.ts`

**Interfaces:**
- Consumes: `node:fs`, `node:path`; the source text of `src/spend/spendStyles.ts`, `src/screens/CustomerSpendScreen.tsx`, `src/screens/CustomerSpendAllScreen.tsx`, `src/screens/CustomerSpendImportScreen.tsx`, `src/spend/SpendIntroScreen.tsx`
- Produces:
  - `SPEND_STYLE_SHEETS: readonly string[]`
  - `SPEND_STYLE_CONSUMERS: ReadonlyArray<readonly [consumer: string, sheet: string]>`
  - `readSpendSources(mobileRoot: string): Record<string, string>`
  - `styleBlocks(source: string): Map<string, string>`
  - `styleBody(styles: string, name: string): string` (kept — same signature as today)
  - `textElements(source: string): Array<{ tag: string; attrs: string; children: string }>`
  - `styleExpression(attrs: string): string | null`
  - `figureColour(body: string): string | null`
  - `type SpendFigureScan = { all: Set<string>; money: Set<string>; overlays: Set<string> }`
  - `scanSpendFigures(sources: Record<string, string>): Map<string, SpendFigureScan>`
- Removed: `FIGURE_STYLES`, `readSpendStylesSource` (both callers are rewritten in Tasks 2 and 4)

- [ ] **Step 1: Write the scanner's failing test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figure-scanner.test.ts`. It covers the derivation against the real tree and both mutations against synthetic sources.

```ts
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  figureColour,
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
  styleExpression,
  textElements,
  SPEND_STYLE_SHEETS,
} from "../test-support/spendFigureStyles";

/*
 * The guard this feeds used to read a HAND-KEPT list of style names in ONE
 * file. Both halves of that failed at once: `frameValuePos` was missing from
 * the list (so the scanned file's own violation was invisible) AND
 * CustomerSpendAllScreen.tsx was never opened at all. A list a human maintains
 * is a list that goes stale silently, so this derives the set from the source
 * and this file is the proof that the derivation actually sees what it claims.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

describe("the scanner reads the real tree", () => {
  it("finds every spend stylesheet's top-level blocks", () => {
    for (const sheet of SPEND_STYLE_SHEETS) {
      // A scanner that silently read nothing would make every downstream
      // guard pass for the wrong reason.
      expect(styleBlocks(sources[sheet]).size, sheet).toBeGreaterThan(20);
    }
  });

  it("derives the figure styles the hand-kept list used to name", () => {
    const spendStyles = scan.get("src/spend/spendStyles.ts")!;
    for (const name of [
      "amountCurrency",
      "amountInput",
      "cashbackValue",
      "deltaDown",
      "deltaUp",
      "metric",
      "frameValue",
      "duoValueIn",
      "duoValueOut",
    ]) {
      expect(spendStyles.all, name).toContain(name);
    }
  });

  it("derives the figure styles the hand-kept list MISSED", () => {
    const spendStyles = scan.get("src/spend/spendStyles.ts")!;
    // The live violation, in the file the old guard DID scan.
    expect(spendStyles.all).toContain("frameValuePos");
    expect(spendStyles.all).toContain("duoBalanceLeft");
    expect(spendStyles.all).toContain("duoBalanceShort");
    expect(spendStyles.all).toContain("introSumBig");

    // The file the old guard never opened.
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    expect(allScreen.all).toContain("frameValuePos");
    expect(allScreen.all).toContain("rowIn");
    expect(allScreen.all).toContain("rowOut");
    // D3: a figure style in spendStyles.ts is a figure style here too.
    expect(allScreen.all).toContain("amountCurrency");
    expect(allScreen.all).toContain("amountInput");
  });

  it("separates the styles that paint a formatted baht amount", () => {
    const allScreen = scan.get("src/screens/CustomerSpendAllScreen.tsx")!;
    expect(allScreen.money).toContain("rowIn");
    // Typed into, not formatted out — it is a figure, but not a rendered amount.
    expect(allScreen.money).not.toContain("amountInput");
  });

  it("reads a style expression past a `>` that is not the tag's end", () => {
    // `leftOver >= 0 && styles.frameValuePos` — a non-greedy `<Text...>` match
    // ends at the `>` of `>=` and loses every style after it.
    const el = textElements(
      '<Text\n  style={[\n    styles.frameValue,\n    leftOver >= 0 && styles.frameValuePos,\n  ]}\n>\n  {formatBaht(x)}\n</Text>',
    );
    expect(el).toHaveLength(1);
    expect(styleExpression(el[0].attrs)).toContain("styles.frameValuePos");
  });
});

describe("the scanner sees through the two known evasions", () => {
  // Both of these pass the guard as it shipped. Verified by running its exact
  // logic over these same strings: (a) captures the bare text "pickThemed("
  // because `.` stops at the newline, (b) matches `colors.ink` in ALLOWED and
  // carries no hex at all.
  const WRAPPED_HEX = `
    frameValue: {
      color: pickThemed(
        colors,
        "#F0A868",
        "#33D9AD",
      ),
      fontSize: 14,
    },
`;
  const NAMED_HUE = `
    frameValue: {
      color: pickThemed(colors, colors.ink, CATEGORY_FUN_HUE),
      fontSize: 14,
    },
`;

  it("captures a prettier-wrapped colour whole, newlines and all", () => {
    const body = styleBlocks(`${WRAPPED_HEX}\n`).get("frameValue")!;
    const colour = figureColour(body)!;
    expect(colour).toContain("#F0A868");
    expect(colour).toContain("#33D9AD");
  });

  it("captures a colour passed as a named token whole", () => {
    const body = styleBlocks(`${NAMED_HUE}\n`).get("frameValue")!;
    expect(figureColour(body)).toContain("CATEGORY_FUN_HUE");
  });

  it("still reads an ordinary single-line colour", () => {
    const body = styleBlocks("\n    frameValue: {\n      color: colors.ink,\n    },\n\n").get(
      "frameValue",
    )!;
    expect(figureColour(body)).toBe("colors.ink");
  });

  it("returns null for a figure that inherits its colour", () => {
    const body = styleBlocks("\n    rowSubNote: {\n      flexShrink: 1,\n    },\n\n").get(
      "rowSubNote",
    )!;
    expect(figureColour(body)).toBeNull();
  });

  it("does not mistake backgroundColor for color", () => {
    const body = styleBlocks(
      "\n    duoFillIn: {\n      backgroundColor: colors.danger,\n    },\n\n",
    ).get("duoFillIn")!;
    expect(figureColour(body)).toBeNull();
  });
});

describe("an overlay style is not a base", () => {
  it("classifies a `&&`-guarded style as an overlay", () => {
    const sheet = "sheet.ts";
    const scanned = scanSpendFigures({
      [sheet]:
        "\n    base: {\n      fontVariant: [\"tabular-nums\"],\n    },\n\n    pos: {\n      color: colors.ink,\n    },\n\n" +
        '<Text style={[styles.base, up && styles.pos]}>{formatBaht(n)}</Text>',
    });
    const found = scanned.get(sheet)!;
    expect(found.all).toContain("pos");
    expect(found.overlays).toContain("pos");
    expect(found.overlays).not.toContain("base");
  });
});
```

- [ ] **Step 2: Run it and watch it fail for the right reason.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts
```
Expected: every test fails at import — `Error: Failed to load url .../test-support/spendFigureStyles` is not the shape we want; the module exists, so the actual failure is `SyntaxError: The requested module '../test-support/spendFigureStyles' does not provide an export named 'scanSpendFigures'`. Nothing runs. That is RED for "the scanner does not exist yet".

- [ ] **Step 3: Rewrite the test-support module.** Replace the whole of `/Users/kunanonjarat/Developer/gogocash/apps/app/src/test-support/spendFigureStyles.ts`:

```ts
import fs from "node:fs";
import path from "node:path";

/**
 * WHO the spend guards read, and HOW they decide a style is a figure.
 *
 * The list this replaced was a hand-kept array of style NAMES in ONE file, and
 * it failed in both directions at once: `frameValuePos` was never added to it,
 * and CustomerSpendAllScreen.tsx — which keeps its own stylesheet and does not
 * import spendStyles at all — was never opened. A `colors.primary` on a baht
 * figure survived in BOTH files for exactly as long as the list was the only
 * thing looking.
 *
 * So nothing here is hand-kept. A style is a figure style because the source
 * says so, three ways:
 *
 *   D1  it is applied to a <Text>/<TextInput> that renders a formatted baht
 *       amount — the definition that matters, and the one that catches a style
 *       whose only job is to recolour a number;
 *   D2  it declares `fontVariant: ["tabular-nums"]` — the file's own marker
 *       for "this renders digits", which keeps the typed-amount field and the
 *       delta captions in scope even though no formatter runs through them;
 *   D3  a name that is a figure style in ANY sheet is a figure style in EVERY
 *       sheet that declares it, so a second copy of `amountInput` cannot drift
 *       away from the first.
 */

/** Files that DECLARE spend styles. Each keeps its own StyleSheet.create. */
export const SPEND_STYLE_SHEETS = [
  "src/spend/spendStyles.ts",
  "src/screens/CustomerSpendAllScreen.tsx",
  "src/screens/CustomerSpendImportScreen.tsx",
] as const;

/** Files that APPLY spend styles, paired with the sheet they apply from. */
export const SPEND_STYLE_CONSUMERS: ReadonlyArray<readonly [string, string]> = [
  ["src/screens/CustomerSpendScreen.tsx", "src/spend/spendStyles.ts"],
  ["src/spend/SpendIntroScreen.tsx", "src/spend/spendStyles.ts"],
  [
    "src/screens/CustomerSpendAllScreen.tsx",
    "src/screens/CustomerSpendAllScreen.tsx",
  ],
  [
    "src/screens/CustomerSpendImportScreen.tsx",
    "src/screens/CustomerSpendImportScreen.tsx",
  ],
];

/** Every way this codebase turns minor units into baht on screen. */
const MONEY_CALL = /\bformat(?:Compact|Summary|Intro)?Baht\s*\(/;

export function readSpendSources(mobileRoot: string): Record<string, string> {
  const sources: Record<string, string> = {};
  const files = new Set<string>([
    ...SPEND_STYLE_SHEETS,
    ...SPEND_STYLE_CONSUMERS.map(([consumer]) => consumer),
  ]);
  for (const file of files) {
    sources[file] = fs.readFileSync(path.join(mobileRoot, file), "utf8");
  }
  return sources;
}

/**
 * Every top-level `name: { ... },` inside a StyleSheet.create, by name.
 *
 * Same indentation-backreference shape display-type-scale.test.ts already
 * walks, plus one guard it does not need: only the SHALLOWEST indentation is
 * kept, so a nested object literal (`shadowOffset: { ... }`) can never be
 * mistaken for a style of its own or shadow a real one.
 */
export function styleBlocks(source: string): Map<string, string> {
  // The trailing `\n` is a lookahead, not consumed: adjacent blocks share the
  // blank line between them, and eating it skips every other block.
  const pattern = /\n(\s*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;
  const found: Array<{ indent: number; name: string; body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    found.push({ indent: match[1].length, name: match[2], body: match[3] });
  }
  if (found.length === 0) return new Map();
  const top = Math.min(...found.map((entry) => entry.indent));
  return new Map(
    found
      .filter((entry) => entry.indent === top)
      .map((entry) => [entry.name, entry.body]),
  );
}

/** The body of one named style block. Throws rather than returning nothing. */
export function styleBody(styles: string, name: string): string {
  const body = styleBlocks(styles).get(name);
  if (body === undefined) throw new Error(`no ${name} style in this sheet`);
  return body;
}

/**
 * Every <Text>/<TextInput> element, split into its attributes and children.
 *
 * The opening tag ends at the first `>` OUTSIDE a JSX brace expression. A
 * non-greedy `<Text[\s\S]*?>` ends at the `>` in `leftOver >= 0` instead, and
 * silently drops every style listed after it — which is precisely the
 * expression the Left-over frame uses on both tabs.
 */
export function textElements(
  source: string,
): Array<{ tag: string; attrs: string; children: string }> {
  const out: Array<{ tag: string; attrs: string; children: string }> = [];
  const opening = /<(Text|TextInput)(?=[\s/>])/g;
  let match: RegExpExecArray | null;
  while ((match = opening.exec(source))) {
    const tag = match[1];
    const attrsFrom = match.index + match[0].length;
    let i = attrsFrom;
    let depth = 0;
    let quote: string | null = null;
    let selfClosing = false;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        selfClosing = source[i - 1] === "/";
        break;
      }
    }
    const attrs = source.slice(attrsFrom, i);
    let children = "";
    if (!selfClosing) {
      const edge = new RegExp(`<${tag}(?=[\\s/>])|</${tag}>`, "g");
      edge.lastIndex = i + 1;
      let open = 1;
      let edgeMatch: RegExpExecArray | null;
      while ((edgeMatch = edge.exec(source))) {
        if (edgeMatch[0].startsWith("</")) {
          if (--open === 0) {
            children = source.slice(i + 1, edgeMatch.index);
            break;
          }
        } else open++;
      }
    }
    out.push({ tag, attrs, children });
  }
  return out;
}

/** The inside of `style={...}`, brace-balanced so a nested literal survives. */
export function styleExpression(attrs: string): string | null {
  const at = attrs.indexOf("style={");
  if (at < 0) return null;
  const from = at + "style={".length;
  let depth = 1;
  let quote: string | null = null;
  for (let i = from; i < attrs.length; i++) {
    const c = attrs[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return attrs.slice(from, i);
  }
  return null;
}

/**
 * The WHOLE right-hand side of a block's `color:`, or null if it sets none.
 *
 * Paren-balanced and newline-tolerant, which the guard this replaced was
 * neither. `/color:\s*(.+)/` stops at the first newline, so a prettier-wrapped
 *
 *     color: pickThemed(
 *       colors,
 *       "#F0A868",
 *
 * captured the four characters `pickThemed(` and nothing else — every argument,
 * hex literals included, hid behind the line break.
 *
 * The leading `[^A-Za-z]` is what keeps `backgroundColor:` / `shadowColor:`
 * out; they differ only by case today, and a lowercase alias would not.
 */
export function figureColour(body: string): string | null {
  const at = body.search(/(?:^|[^A-Za-z])color:/);
  if (at < 0) return null;
  let i = body.indexOf("color:", at) + "color:".length;
  let depth = 0;
  let value = "";
  for (; i < body.length; i++) {
    const c = body[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) break;
    value += c;
  }
  return value.trim();
}

export type SpendFigureScan = {
  /** Every figure style this sheet declares (D1 ∪ D2 ∪ D3). */
  all: Set<string>;
  /** The subset applied to a Text that renders a formatted baht amount. */
  money: Set<string>;
  /** Applied only behind `&&` — layered over a base, never alone. */
  overlays: Set<string>;
};

export function scanSpendFigures(
  sources: Record<string, string>,
): Map<string, SpendFigureScan> {
  const scans = new Map<string, SpendFigureScan>();
  const bases = new Map<string, Set<string>>();
  const guarded = new Map<string, Set<string>>();
  const sheets = SPEND_STYLE_SHEETS.filter((sheet) => sheet in sources);
  const consumers =
    sheets.length > 0
      ? SPEND_STYLE_CONSUMERS.filter(([consumer]) => consumer in sources)
      : // A synthetic single-file source: it is both sheet and consumer.
        Object.keys(sources).map((file) => [file, file] as const);
  const sheetList = sheets.length > 0 ? [...sheets] : Object.keys(sources);

  for (const sheet of sheetList) {
    scans.set(sheet, { all: new Set(), money: new Set(), overlays: new Set() });
    bases.set(sheet, new Set());
    guarded.set(sheet, new Set());
  }

  // D1 — applied to a rendered baht amount.
  for (const [consumer, sheet] of consumers) {
    const scan = scans.get(sheet);
    if (!scan) continue;
    for (const element of textElements(sources[consumer])) {
      if (!MONEY_CALL.test(element.attrs + element.children)) continue;
      const expression = styleExpression(element.attrs);
      if (!expression) continue;
      for (const ref of expression.matchAll(/(&&\s*)?styles\.(\w+)/g)) {
        scan.all.add(ref[2]);
        scan.money.add(ref[2]);
        (ref[1] ? guarded : bases).get(sheet)!.add(ref[2]);
      }
    }
  }

  // D2 — declares tabular digits.
  for (const sheet of sheetList) {
    for (const [name, body] of styleBlocks(sources[sheet])) {
      if (!body.includes('fontVariant: ["tabular-nums"]')) continue;
      scans.get(sheet)!.all.add(name);
      bases.get(sheet)!.add(name);
    }
  }

  // D3 — a figure name anywhere is a figure name everywhere it is declared.
  const everyName = new Set(
    [...scans.values()].flatMap((scan) => [...scan.all]),
  );
  for (const sheet of sheetList) {
    const blocks = styleBlocks(sources[sheet]);
    for (const name of everyName) {
      if (blocks.has(name)) scans.get(sheet)!.all.add(name);
    }
  }

  for (const sheet of sheetList) {
    for (const name of guarded.get(sheet)!) {
      if (!bases.get(sheet)!.has(name)) scans.get(sheet)!.overlays.add(name);
    }
  }
  return scans;
}
```

- [ ] **Step 4: Run it and see it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts
```
Expected: `Test Files  1 passed (1)` / `Tests  11 passed (11)`.

- [ ] **Step 5: Confirm the two old guards are now broken, and typecheck.** They still import `FIGURE_STYLES` / `readSpendStylesSource`, which are gone. This is the expected intermediate state; Tasks 2 and 4 rewrite them.

```bash
npm run typecheck -w @gogocash/mobile
```
Expected: errors only in `src/__tests__/spend-figures-stay-monochrome.test.ts` and `src/__tests__/spend-tabular-figures.test.ts` — `TS2305: Module '"../test-support/spendFigureStyles"' has no exported member 'FIGURE_STYLES'`.

- [ ] **Step 6: Commit.**

```bash
git add apps/app/src/test-support/spendFigureStyles.ts apps/app/src/__tests__/spend-figure-scanner.test.ts
git commit -m "$(cat <<'EOF'
test(spend): derive the figure-style set instead of hand-keeping it

The hand-kept list failed in both directions at once: frameValuePos was
never added to it, and CustomerSpendAllScreen.tsx — which keeps its own
stylesheet — was never opened. Derive the set from the source across all
four spend files, and pin the two evasions that passed the old guard: a
prettier-wrapped colour whose hex hid behind a newline, and a category hue
passed as a named token with no hex to find.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Stop expressing direction with colour on the frame and row figures

The live violation. `colors.primary` is `#00CC99` in **both** palettes — ~2:1 on a white card, which this repo already fenced for icons (`customer-credit-score.render.test.tsx:201`). It is on a baht figure in four places.

The replacement for the colour is already on screen and already shipped: every one of these figures is prefixed with `+` or `−`, and each sits under its own label (`Income` / `Expense` / `Left over`). The Overview's duo-balance block goes further and swaps the label itself (`"Short by"` vs `"Left over"`, `CustomerSpendScreen.tsx:1327`). Sign plus label is the compliant mechanism; the colour on top is redundant, and being redundant is exactly why removing it is safe.

The guard rule this adds is derived, not a name list: **a figure style whose only property is a colour is a style that exists to recolour a number**, which is the banned shape stated directly. `frameValuePos` in both sheets is the only style of that shape.

**Files:**
- Modify (full rewrite): `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts` (lines 1-68)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (delete 962-964)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx` (lines 1229, 1240-1244, 1247)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (lines 424, 436-438; delete 928-930; merge 1209-1222; line 664)

**Interfaces:**
- Consumes: `scanSpendFigures`, `readSpendSources`, `styleBlocks`, `figureColour`, `SPEND_STYLE_SHEETS` from Task 1
- Produces: no new exports. Removes the style `frameValuePos` from both sheets; renames `rowIn`/`rowOut` to a single `rowAmount`.

- [ ] **Step 1: Write the failing guard.** Replace the whole of `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts`:

```ts
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  figureColour,
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
} from "../test-support/spendFigureStyles";

/*
 * Expressive colour, on a screen full of money, is only safe under one rule:
 * it attaches to SURFACES and CATEGORIES, never to the figures. A gradient on
 * a balance reads as a promo rather than as money.
 *
 * The version of this guard that shipped read a hand-kept list of names in one
 * file, and a `colors.primary` on a baht figure lived in BOTH spend
 * stylesheets the whole time it was green. This one derives its subjects (see
 * spendFigureStyles.ts) and covers every spend file.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

/**
 * The only colours a figure may take. SEMANTIC, never categorical.
 *
 * `colors.primary` is NOT here, and its absence is the point. It is #00CC99 in
 * BOTH palettes — roughly 2:1 on a white card, below even AA Large — which is
 * the same finding customer-credit-score.render.test.tsx already fences for
 * icons. Green-means-positive is a meaning worth keeping; `colors.accentSoft`
 * (#007D5E light, ~5.1:1) is how it is kept legible, and it is the token
 * duoValueIn and duoFillIn already use.
 */
const LIGHT_SAFE = new Set([
  "colors.ink",
  "colors.muted",
  "colors.textSoft",
  "colors.primaryDark",
  "colors.accentSoft",
  "colors.danger",
]);
/** The dark palette sits on a dark card, where the brand green is legible. */
const DARK_SAFE = new Set([...LIGHT_SAFE, "colors.primary"]);

/**
 * Returns the offending sub-expression, or null.
 *
 * This checks the SHAPE of the whole expression rather than searching it for
 * known-bad substrings, which is what closes the two holes the old guard had.
 * Substring matching whitelisted the head of a call (`pickThemed(`) and let
 * anything ride inside it; and searching for a hex literal cannot see a
 * category hue that arrives as a NAMED TOKEN and carries no hex at all. Here
 * every argument has to be a token from the allowed set by name — an unknown
 * identifier fails on the grounds that it is unknown.
 */
function colourViolation(value: string | null): string | null {
  if (value === null) return null;
  const flat = value.replace(/\s+/g, " ").trim();
  const themed = /^pickThemed\(\s*colors\s*,\s*([^,]+?)\s*,\s*([^,)]+?)\s*,?\s*\)$/.exec(
    flat,
  );
  if (themed) {
    if (!LIGHT_SAFE.has(themed[1])) return themed[1];
    if (!DARK_SAFE.has(themed[2])) return themed[2];
    return null;
  }
  return LIGHT_SAFE.has(flat) ? null : flat;
}

const everyFigure = [...scan].flatMap(([sheet, found]) =>
  [...found.all].sort().map((name) => [sheet, name] as const),
);

describe("figures stay monochrome, in every spend file", () => {
  it("has figures to check in more than one sheet", () => {
    // A derivation that quietly matched nothing would pass for the wrong reason.
    expect(everyFigure.length).toBeGreaterThan(15);
    expect(new Set(everyFigure.map(([sheet]) => sheet)).size).toBeGreaterThan(1);
  });

  it.each(everyFigure)("%s / %s takes no category hue or gradient", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    expect(body).not.toContain("spendCategoryPaint");
    expect(body).not.toContain("spendCategoryLine");
    expect(body).not.toContain("Gradient");
  });

  it.each(everyFigure)("%s / %s takes an allowed colour", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    const offender = colourViolation(figureColour(body));
    expect(
      offender,
      `${sheet} ${name}: "${offender}" is not a colour a figure may take`,
    ).toBeNull();
  });
});

/*
 * A figure style whose ONLY property is a colour exists for one reason: to
 * recolour a number. That is the banned shape stated directly, and it is the
 * shape `frameValuePos` had in BOTH sheets.
 *
 * Direction is already on screen without it. Every one of these figures is
 * prefixed `+` or `−` and sits under its own label, and the duo balance swaps
 * the label too ("Short by" / "Left over").
 */
describe("no figure style exists only to recolour a number", () => {
  it.each(everyFigure)("%s / %s carries more than a colour", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    const properties = body
      .split("\n")
      .map((line) => /^\s*([A-Za-z]+):/.exec(line)?.[1])
      .filter((key): key is string => key !== undefined);
    expect(
      properties,
      `${sheet} ${name} sets nothing but a colour — direction belongs to the sign and the label`,
    ).not.toEqual(["color"]);
  });
});

/*
 * Once colour is off the figure the SIGN is the only thing carrying direction,
 * so it has to be one glyph. CustomerSpendScreen.tsx used an ASCII hyphen in
 * the Left-over frame while both other sites used U+2212.
 */
describe("the minus sign is one glyph across the tabs", () => {
  it.each([
    "src/screens/CustomerSpendScreen.tsx",
    "src/screens/CustomerSpendAllScreen.tsx",
  ])("%s never renders a bare ASCII hyphen before an amount", (file) => {
    expect(sources[file]).not.toMatch(/["'`]-\$\{format/);
    expect(sources[file]).not.toMatch(/\? "-" :|: "-"/);
  });
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts
```
Expected RED, seven named failures:
- `src/spend/spendStyles.ts / frameValuePos takes an allowed colour` — `"colors.primary" is not a colour a figure may take`
- `src/screens/CustomerSpendAllScreen.tsx / frameValuePos takes an allowed colour` — same
- `src/screens/CustomerSpendAllScreen.tsx / rowIn takes an allowed colour` — same
- `src/screens/CustomerSpendAllScreen.tsx / rowRef takes an allowed colour` — same
- `src/spend/spendStyles.ts / cashbackValue takes an allowed colour` — same
- `src/spend/spendStyles.ts / deltaDown takes an allowed colour` — same
- `src/spend/spendStyles.ts / introSumBig takes an allowed colour` — `"SPEND_INTRO_FRAME.figure" is not a colour a figure may take`

plus `... frameValuePos carries more than a colour` in both sheets, and `CustomerSpendScreen.tsx never renders a bare ASCII hyphen`. The last four (`rowRef`, `cashbackValue`, `deltaDown`, `introSumBig`) are Task 3's; this task clears the first three and the hyphen.

- [ ] **Step 3: Delete `frameValuePos` from the shared sheet.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, remove lines 962-964 entirely:

```ts
    frameValuePos: {
      color: colors.primary,
    },
```

- [ ] **Step 4: Drop it from the Overview, and normalise the sign.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx`, replace lines 1227-1248:

```tsx
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Income")}</Text>
              <Text style={styles.frameValue}>
                +{formatSummaryBaht(came)}
              </Text>
            </View>
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Expense")}</Text>
              <Text style={styles.frameValue}>{formatSummaryBaht(spent)}</Text>
            </View>
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Left over")}</Text>
              {/*
               * The sign carries the direction, not a colour: the brand green
               * on a figure was #00CC99 on a white card at ~2:1, and the frame
               * is already labelled. U+2212, matching the records tab and the
               * duo balance — an ASCII hyphen sat here while both of those
               * used the typographic minus.
               */}
              <Text style={styles.frameValue}>
                {leftOver >= 0
                  ? `+${formatSummaryBaht(leftOver)}`
                  : `−${formatSummaryBaht(Math.abs(leftOver))}`}
              </Text>
            </View>
```

- [ ] **Step 5: Drop it from the records tab.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, line 424 becomes `<Text style={styles.frameValue}>`, and lines 434-439 become:

```tsx
          <Text style={styles.frameValue}>
            {came - spent >= 0 ? "+" : "−"}
            {formatCompactBaht(Math.abs(came - spent))}
          </Text>
```

Then delete lines 928-930 from its stylesheet:

```ts
    frameValuePos: {
      color: colors.primary,
    },
```

- [ ] **Step 6: Collapse `rowIn`/`rowOut` into one monochrome amount style.** With the green gone, `rowIn` and `rowOut` would be byte-identical. In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, replace lines 1209-1222 with:

```ts
    /*
     * One style for both directions. Income used the brand green — #00CC99 on
     * a white card, ~2:1 — and the row already prefixes `+`, so the colour was
     * carrying nothing the sign did not. Two identical styles would only be a
     * place for them to drift apart again.
     */
    rowAmount: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
```

(`fontVariant` is added here rather than in Task 4 because this block is being rewritten anyway; Task 4's guard then finds it already satisfied.)

And line 663-665 becomes:

```tsx
                  <Text style={styles.rowAmount}>
                    {row.type === "income" ? "+" : ""}
                    {formatBaht(row.amount_minor)}
                  </Text>
```

- [ ] **Step 7: Run the guard again — three of the seven clear.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts
```
Expected: still RED, now exactly four failures, all named by Task 3 — `rowRef`, `cashbackValue`, `deltaDown` (`"colors.primary"`) and `introSumBig` (`"SPEND_INTRO_FRAME.figure"`). No `frameValuePos` failure, no "carries more than a colour" failure, no hyphen failure.

- [ ] **Step 8: Prove nothing else moved.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-records-list.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-figure-scanner.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx
```
Expected: typecheck clean apart from the two not-yet-rewritten guards from Task 1 Step 5; all listed suites pass. `spend-uiux-round.render.test.tsx:173` queries the text `"Left over"`, which is untouched.

- [ ] **Step 9: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendScreen.tsx apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): let the sign carry direction, not the brand green

frameValuePos existed only to paint a baht figure colors.primary — #00CC99
in both palettes, ~2:1 on a white card, the same finding already fenced for
icons on the credit-score screen. Both tabs already prefix + or − and label
the frame, so the colour was carrying nothing the sign did not. Same for the
records amount column, where rowIn and rowOut collapse into one style.

The Overview's Left-over frame used an ASCII hyphen while the records tab
and the duo balance used U+2212; with the colour gone the sign is the only
carrier, so it is one glyph now.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Retire bare `colors.primary` from the remaining figures, and name the one exception

Three figures still wear `#00CC99` on a white card, and one wears a category-adjacent orange hex. The first three migrate to the accessible pair this codebase already uses; the fourth is a deliberate, reasoned exception and is recorded as exactly one.

**Files:**
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (lines 653, 677)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (line 967)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts` (add the exception block)

**Interfaces:**
- Consumes: `pickThemed` from `@mobile/theme/colorPalettes` — already imported by both files
- Produces: no signature changes

- [ ] **Step 1: Add the exception, and pin it at one.** Append to `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts`, and make the "takes an allowed colour" test consult it:

```ts
/**
 * The ONE figure allowed a colour outside the set, by name and with a reason.
 *
 * `introSumBig` is the first-look illustration's headline figure: ฿60 × 365,
 * a number nobody owns, painted on its own dark brown gradient frame
 * (#2F1F14 → #3E2A1B) where SPEND_INTRO_FRAME.figure reads at high contrast.
 * SPEND_INTRO_FRAME's own comment records why it is deliberately NOT the brand
 * green — "that belongs to the button alone". The monochrome rule protects a
 * member's own money from reading as a promo; this figure IS the promo.
 *
 * Pinned by count, not just by name: a second entry is a rule being eroded,
 * and has to be argued for rather than appended to.
 */
const COLOUR_EXCEPTIONS = new Map<string, string>([
  [
    "src/spend/spendStyles.ts::introSumBig",
    "first-look illustration figure on its own dark frame, not a member's money",
  ],
]);

describe("the monochrome rule has exactly one exception", () => {
  it("and it is the intro illustration's figure", () => {
    expect([...COLOUR_EXCEPTIONS.keys()]).toEqual([
      "src/spend/spendStyles.ts::introSumBig",
    ]);
  });

  it("still points at a style that exists", () => {
    for (const key of COLOUR_EXCEPTIONS.keys()) {
      const [sheet, name] = key.split("::");
      expect(styleBlocks(sources[sheet]).has(name), key).toBe(true);
    }
  });
});
```

and change the assertion body inside `it.each(everyFigure)("%s / %s takes an allowed colour", ...)` to:

```ts
    const body = styleBlocks(sources[sheet]).get(name)!;
    const offender = colourViolation(figureColour(body));
    const excused = COLOUR_EXCEPTIONS.get(`${sheet}::${name}`);
    if (excused) {
      // An excused style must still BE the thing that was excused.
      expect(offender, `${sheet} ${name} no longer needs its exception`).not.toBeNull();
      return;
    }
    expect(
      offender,
      `${sheet} ${name}: "${offender}" is not a colour a figure may take`,
    ).toBeNull();
```

- [ ] **Step 2: Run it — `introSumBig` clears, three remain.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts
```
Expected RED with exactly three failures: `rowRef`, `cashbackValue`, `deltaDown`, each `"colors.primary" is not a colour a figure may take`. Plus two new passes in `the monochrome rule has exactly one exception`.

- [ ] **Step 3: Migrate the three.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, line 653 (`deltaDown`) and line 677 (`cashbackValue`) each become:

```ts
      // #00CC99 is ~2:1 on this card. accentSoft (#007D5E, ~5.1:1) is the
      // legible brand green and the pair duoValueIn / duoFillIn already use.
      color: pickThemed(colors, colors.accentSoft, colors.primary),
```

In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, line 967 (`rowRef`) becomes the same expression, with its own note:

```ts
      // The masked reference reads as a control, so it keeps a brand colour —
      // but the light arm has to be the legible one.
      color: pickThemed(colors, colors.accentSoft, colors.primary),
```

Confirm the import exists in the records screen:
```bash
rtk proxy grep -n "pickThemed" apps/app/src/screens/CustomerSpendAllScreen.tsx
```
Expected: at least one `import { pickThemed` line. If absent, add `pickThemed` to the existing `@mobile/theme/colorPalettes` import.

- [ ] **Step 4: Run it and see it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts
```
Expected: `Test Files  1 passed (1)`, every figure in every sheet green.

- [ ] **Step 5: Check nothing that reads these colours broke.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-summary-card.test.ts src/__tests__/spend-panel-line-contrast.test.ts src/__tests__/spend-category-line-contrast.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-cashback-card.render.test.tsx
```
Expected: all pass. `spend-summary-card.test.ts:206` asserts the brand green belongs to the *Cashback category hue*, which is untouched — it reads `spendCategoryLook`, not the style sheet.

- [ ] **Step 6: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-figures-stay-monochrome.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): use the legible brand green on the figures that keep one

colors.primary is #00CC99 in both palettes — about 2:1 on a white card, below
AA Large — and cashbackValue, deltaDown and the masked reference all wore it.
accentSoft (#007D5E, ~5.1:1) is the light arm duoValueIn and duoFillIn
already pair with it.

introSumBig keeps its own colour as the single named exception: it is the
first-look illustration on its own dark frame, not a member's money. Pinned
by count so a second entry has to be argued for.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Tabular digits on every figure, an explicit line box on every rendered amount

Two rules, each derived from a different half of the scan, each landing exactly where it should.

**Tabular digits** apply to every figure style that is not an overlay — `all` minus `overlays`. Gaps found: `duoBalanceLeft`, `duoBalanceShort` (the brief's item 4) plus `amountCurrency` and `amountInput` in `CustomerSpendAllScreen.tsx`, whose same-named twins in `spendStyles.ts` already have it. `rowAmount` was fixed in Task 2.

**An explicit line box** applies only to the `money` set — styles painting a *formatted* baht amount. That restriction is deliberate: a forced line height is the #2630 failure class, fixed on a device and invisible to happy-dom, so it is not something to add blind to a field whose current leading ships fine. Applied to `money`, the only gaps are `duoBalanceLeft` and `duoBalanceShort` — precisely the two the brief names, with no hand-kept list anywhere.

**Files:**
- Modify (full rewrite): `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-tabular-figures.test.ts` (lines 1-28)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (lines 1060-1071)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` (lines 1094-1110)

**Interfaces:**
- Consumes: `scanSpendFigures`, `readSpendSources`, `styleBlocks` from Task 1; `typography.bodyLineHeight` (23) from `@mobile/theme/tokens`
- Produces: no new exports

- [ ] **Step 1: Write the failing guard.** Replace the whole of `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-tabular-figures.test.ts`:

```ts
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
} from "../test-support/spendFigureStyles";

/*
 * Proportional digits drift. Down a column of money — which is exactly what a
 * spend diary is — the decimal points stop lining up and the figures stop
 * being comparable at a glance.
 *
 * The version of this that shipped checked a hand-kept list against one file,
 * so it never saw the records tab's own amount column or its inline editor.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

/** Overlays layer over a base; the base is what sets the digit rendering. */
const bases = [...scan].flatMap(([sheet, found]) =>
  [...found.all]
    .filter((name) => !found.overlays.has(name))
    .sort()
    .map((name) => [sheet, name] as const),
);

/** Styles that paint a FORMATTED baht amount, as opposed to typing or labelling one. */
const amounts = [...scan].flatMap(([sheet, found]) =>
  [...found.money].sort().map((name) => [sheet, name] as const),
);

describe("every spend figure uses tabular digits", () => {
  it("has figures to check", () => {
    expect(bases.length).toBeGreaterThan(15);
  });

  it.each(bases)("%s / %s", (sheet, name) => {
    expect(
      styleBlocks(sources[sheet]).get(name),
      `${sheet} ${name} renders digits without tabular-nums`,
    ).toContain('fontVariant: ["tabular-nums"]');
  });
});

/*
 * A rendered amount needs a line box of its own. #2630: a 36px field with no
 * explicit lineHeight clipped the top of its own digits on iOS — the
 * placeholder nought rendered as a bare "u". happy-dom has NO font metrics, so
 * no render test can ever see this; a source assertion is the only guard there
 * is.
 *
 * Scoped to the amounts, not to every figure. Forcing a line box onto a field
 * whose current leading ships fine is the same class of change that caused
 * #2630, and it would be made blind.
 */
describe("every rendered baht amount has a line box of its own", () => {
  it("has amounts to check", () => {
    expect(amounts.length).toBeGreaterThan(8);
  });

  it.each(amounts)("%s / %s", (sheet, name) => {
    expect(
      styleBlocks(sources[sheet]).get(name),
      `${sheet} ${name} renders an amount with no explicit lineHeight`,
    ).toMatch(/lineHeight:/);
  });
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-tabular-figures.test.ts
```
Expected RED, exactly six failures:
- `src/spend/spendStyles.ts / duoBalanceLeft renders digits without tabular-nums`
- `src/spend/spendStyles.ts / duoBalanceShort renders digits without tabular-nums`
- `src/screens/CustomerSpendAllScreen.tsx / amountCurrency renders digits without tabular-nums`
- `src/screens/CustomerSpendAllScreen.tsx / amountInput renders digits without tabular-nums`
- `src/spend/spendStyles.ts / duoBalanceLeft renders an amount with no explicit lineHeight`
- `src/spend/spendStyles.ts / duoBalanceShort renders an amount with no explicit lineHeight`

- [ ] **Step 3: Fix the month balance.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, replace lines 1060-1071:

```ts
    /*
     * The month's answer, so it gets what every other amount on this card
     * already has: tabular digits, so it lines up under the two bar totals it
     * is the difference of, and a line box of its own — the #2630 clipping
     * class, which happy-dom cannot see.
     */
    duoBalanceLeft: {
      color: pickThemed(colors, colors.accentSoft, colors.primary),
      fontFamily: typography.family,
      fontSize: typography.body,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    duoBalanceShort: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
```

- [ ] **Step 4: Fix the records tab's inline editor.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, replace lines 1094-1110:

```ts
    amountCurrency: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.title,
      // Matches the add sheet's own amountCurrency, which has had this since
      // it shipped — the two copies of this style had drifted apart.
      fontVariant: ["tabular-nums"],
      fontWeight: typography.titleWeight,
    },
    amountInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.headline,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.titleWeight,
      // Without this the field keeps its intrinsic width and pushes the row
      // past the card's right edge.
      minWidth: 0,
      paddingVertical: spacing.xs,
    },
```

- [ ] **Step 5: Run it and see it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-tabular-figures.test.ts
```
Expected: `Test Files  1 passed (1)`, no failures.

- [ ] **Step 6: Full spend sweep plus typecheck.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-tabular-figures.test.ts src/__tests__/display-type-scale.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-direction-bars.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-add-sheet.render.test.tsx src/__tests__/spend-uiux-round.render.test.tsx
```
Expected: typecheck clean, every suite passes.

- [ ] **Step 7: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-tabular-figures.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): tabular digits and a line box on the amounts that lacked them

duoBalanceLeft and duoBalanceShort render the month's balance with neither
tabular digits nor a lineHeight, directly under two bar totals that have
both. The records tab's inline editor had drifted away from the add sheet's
same-named styles the same way.

The tabular rule now covers every derived figure style in every spend file;
the line-box rule covers the styles that paint a FORMATTED amount, which is
the #2630 clipping class and is the only half happy-dom cannot check.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: Delete the two dead figure styles

`amountHint` (`spendStyles.ts:426-435`) has no consumer. Neither does `bigNumber` (`spendStyles.ts:645-651`) — the same finding, in the same file, which the brief did not name. Both verified by repo-wide search. `amountHint`'s guard entries disappeared with `FIGURE_STYLES` in Task 1; `bigNumber` never had any, because it lacks `fontVariant` and no `<Text>` applies it, so the derivation excludes it on both counts.

**Files:**
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (delete 426-435 and 645-651)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figure-scanner.test.ts` (add the dead-style guard)

**Interfaces:**
- Consumes: `styleBlocks`, `scanSpendFigures` from Task 1
- Produces: removes the styles `amountHint` and `bigNumber`

- [ ] **Step 1: Prove they are dead, once, on the record.**

```bash
rtk proxy grep -rn "amountHint\|bigNumber" apps packages --include='*.ts' --include='*.tsx' 2>/dev/null | grep -v node_modules
```
Expected, before the deletion — only the two declarations:
```
apps/app/src/spend/spendStyles.ts:426:    amountHint: {
apps/app/src/spend/spendStyles.ts:645:    bigNumber: {
```

- [ ] **Step 2: Write the guard that keeps them from coming back.** Append to `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-figure-scanner.test.ts`:

```ts
/*
 * `amountHint` sat in the hand-kept FIGURE_STYLES with two tests defending it
 * and zero consumers anywhere. `bigNumber` had no consumer either. A style
 * nothing renders is a style nobody checks against a screen, and a guard
 * pointed at one spends its evidence on nothing.
 */
describe("no spend style is declared and never used", () => {
  const DELETED = ["amountHint", "bigNumber"] as const;

  it.each(DELETED)("%s is gone", (name) => {
    for (const sheet of SPEND_STYLE_SHEETS) {
      expect(styleBlocks(sources[sheet]).has(name), `${sheet} ${name}`).toBe(
        false,
      );
    }
  });

  it.each(DELETED)("%s has no consumer to come back for", (name) => {
    for (const source of Object.values(sources)) {
      expect(source).not.toContain(`styles.${name}`);
    }
  });
});
```

This needs `SPEND_STYLE_SHEETS` in the import list at the top of that file — it is already imported by Task 1 Step 1.

- [ ] **Step 3: Run it and see it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts
```
Expected RED, two failures in `no spend style is declared and never used`:
```
AssertionError: src/spend/spendStyles.ts amountHint: expected true to be false
AssertionError: src/spend/spendStyles.ts bigNumber: expected true to be false
```
The `has no consumer` pair passes already — that is the proof they are dead.

- [ ] **Step 4: Delete both blocks.** From `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, remove lines 426-435:

```ts
    amountHint: {
      color: colors.textSoft,
      // The input beside it is flex:1, so without this the hint is squeezed to
      // one word per line.
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.captionWeight,
    },
```

and lines 645-651:

```ts
    bigNumber: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.headline,
      fontWeight: typography.pageTitleWeight,
      lineHeight: typography.pageTitleLineHeight,
    },
```

Note the stale comment left behind in `amountInput` at `spendStyles.ts:339-340` — *"shoves the hint beside it off the panel's right edge"* — the hint it names is the block just deleted. Reword to *"shoves the currency mark off the panel's right edge"*.

- [ ] **Step 5: Run it and see it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts
```
Expected: `Test Files  1 passed (1)`.

- [ ] **Step 6: Typecheck and re-sweep the guards.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-tabular-figures.test.ts src/__tests__/display-type-scale.test.ts
```
Expected: typecheck clean; all three pass. `display-type-scale.test.ts` is unaffected — `bigNumber` was 28px, below its `pageTitle` 32 threshold, and its `stylesWithLargeFontSize > 0` floor rests on `introSumBig`.

- [ ] **Step 7: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/__tests__/spend-figure-scanner.test.ts
git commit -m "$(cat <<'EOF'
refactor(spend): delete two figure styles nothing renders

amountHint had zero consumers and two tests defending it. bigNumber had zero
consumers and none. Guard entries pointed at a style nobody renders spend
their evidence on nothing, so both go, with a guard against their return.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: The intro figure adopts `displayLg`, which is also a Thai leading fix

One application of the display scale, and it earns its place twice over.

`introSumBig` is the only figure in GoGoSpend that is genuinely the hero of its own surface: `SpendIntroScreen` is built around it, inside a fixed 214px frame with two small captions. It is also the only one carrying a real defect — `INTRO_FIGURE_SIZE`/`INTRO_FIGURE_LINE` are 58/61, a ratio of **1.052**, below the **1.08** Anuphan floor this repo's own `display-type-scale.test.ts:42` enforces for every display token. `typography.displayLg` is 56/64/**72**: a hair smaller glyph inside a line box 11px taller, which is strictly less clipping risk, not more.

`lineTh` is used unconditionally. No helper picks Latin-vs-Thai leading anywhere in the app, and the styles are memoized per theme rather than per locale, so a locale-sensitive read would go stale on a language switch. The looser Latin leading is a cosmetic cost; a clipped Thai mark is a correctness one.

Deliberately **not** applied elsewhere, and each refusal has a reason: the add sheet's `amountInput` is documented as its surface's hero but is engineered around a device-verified iOS line box from 2026-09-11 (`spendStyles.ts:348-359`) that happy-dom cannot re-verify — the display scale would re-open a fixed bug blind. The Overview and records frame values (14px) and the duo balance (15px) are not heroes of anything; those surfaces are led by the chart and the bars, and enlarging a figure there would make it compete with the surface that owns the attention.

**Files:**
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` (lines 17-18, 162-169)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendLayout.ts` (delete 29-34)
- Modify: `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/display-type-scale.test.ts` (lines 8-12, 95-110, 160-164)

**Interfaces:**
- Consumes: `typography.displayLg: { size: 56; line: 64; lineTh: 72 }` from `@mobile/theme/tokens`
- Produces: removes `INTRO_FIGURE_SIZE` and `INTRO_FIGURE_LINE` from `spendLayout.ts`

- [ ] **Step 1: Write the failing assertion.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/display-type-scale.test.ts`, append inside the final `describe`:

```ts
  it("the intro figure takes its leading from the display scale", () => {
    // 58/61 is a ratio of 1.05 — below the 1.08 Anuphan floor this same file
    // enforces on every display token. The hero figure of the first-look
    // screen was the one place that floor was not actually applied.
    const body = /\n(\s*)introSumBig: \{([\s\S]*?)\n\1\},/.exec(
      spendStylesSource,
    )?.[2];
    expect(body, "introSumBig is missing from spendStyles").toBeDefined();
    expect(body).toContain("fontSize: typography.displayLg.size");
    expect(body).toContain("lineHeight: typography.displayLg.lineTh");
  });

  it("leaves no orphaned intro figure tokens behind", () => {
    const layout = fs.readFileSync(
      path.resolve(testDir, "../spend/spendLayout.ts"),
      "utf8",
    );
    expect(layout).not.toContain("INTRO_FIGURE_SIZE");
    expect(layout).not.toContain("INTRO_FIGURE_LINE");
  });
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/display-type-scale.test.ts
```
Expected RED, two failures:
```
AssertionError: expected '...fontSize: INTRO_FIGURE_SIZE,...' to contain 'fontSize: typography.displayLg.size'
AssertionError: expected '...export const INTRO_FIGURE_SIZE = 58;...' not to contain 'INTRO_FIGURE_SIZE'
```

- [ ] **Step 3: Apply the token.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts`, replace lines 162-169:

```ts
    introSumBig: {
      color: SPEND_INTRO_FRAME.figure,
      fontFamily: typography.family,
      fontSize: typography.displayLg.size,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
      /*
       * The THAI leading, unconditionally. 58/61 was a ratio of 1.05, under
       * the 1.08 Anuphan floor display-type-scale.test.ts enforces on every
       * display token — the marks Anuphan carries above and below the line had
       * 3px to live in. A slightly loose Latin line is the cost; a clipped
       * Thai mark is not a cost, it is a bug, and happy-dom cannot see either.
       *
       * Not read per-locale: these styles are memoized per THEME, so a
       * locale-sensitive leading would go stale on a language switch.
       */
      lineHeight: typography.displayLg.lineTh,
    },
```

and drop `INTRO_FIGURE_LINE` / `INTRO_FIGURE_SIZE` from the `@mobile/spend/spendLayout` import at lines 17-18.

- [ ] **Step 4: Remove the orphaned tokens.** From `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendLayout.ts`, delete lines 29-34:

```ts
/**
 * Bigger than `typography.pageTitle`, which is the point — the figure has to
 * beat the headline under it, or the eye lands on the headline first.
 */
export const INTRO_FIGURE_SIZE = 58;
export const INTRO_FIGURE_LINE = 61;
```

The reasoning in that comment survives in the token: `displayLg.size` is 56, still well above `pageTitle` 32 and above `INTRO_HEADLINE_SIZE` (20), so the figure still beats the headline under it.

- [ ] **Step 5: Teach the fontSize resolver the new token.** `display-type-scale.test.ts` throws loudly on an identifier it cannot resolve — by design. In its `KNOWN_VALUES` (lines 96-110) replace `INTRO_FIGURE_SIZE,` with:

```ts
    "typography.displayLg.size": typography.displayLg.size,
```

and drop `INTRO_FIGURE_SIZE` from the import at lines 8-12 (keep `INTRO_HEADLINE_SIZE` and `AMOUNT_TYPE_LIFT`). Update the comment at line 162 to name the token rather than the deleted constant:

```ts
    // `introSumBig` (typography.displayLg.size, 56) is always in this file, so
    // this can never legitimately read 0.
```

- [ ] **Step 6: Run it and see it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/display-type-scale.test.ts
```
Expected: `Test Files  1 passed (1)`. In particular `holds for every style block spendStyles.ts defines` must still pass — it resolves 56 > 32 for `introSumBig` and finds `lineHeight:` present, and `stylesWithLargeFontSize` stays above 0.

- [ ] **Step 7: Full verification of the whole stream.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figure-scanner.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-tabular-figures.test.ts src/__tests__/display-type-scale.test.ts src/__tests__/spend-intro.test.ts src/__tests__/subpage-content-rhythm.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.render.test.tsx src/__tests__/spend-add-sheet.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx src/__tests__/spend-section-tabs.render.test.tsx src/__tests__/spend-cashback-card.render.test.tsx
git diff --check
```
Expected: typecheck clean, every suite passes, `git diff --check` silent.

Then the full node suite, since the scanner reads files the guards did not touch before:
```bash
npm test -w @gogocash/mobile -- --run
```
Expected: no new failures against the baseline.

- [ ] **Step 8: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/spend/spendLayout.ts apps/app/src/__tests__/display-type-scale.test.ts
git commit -m "$(cat <<'EOF'
feat(spend): give the intro figure the display scale, and its Thai leading

introSumBig is the one figure in GoGoSpend that is the hero of its own
surface, and it was the one place the Anuphan leading floor was not applied:
58/61 is a ratio of 1.05, under the 1.08 that display-type-scale.test.ts
enforces on every display token. displayLg is 56/72 — a slightly smaller
glyph in a line box 11px taller, so strictly less clipping risk.

lineTh unconditionally: these styles memoize per theme, not per locale, so a
locale-sensitive leading would go stale on a language switch.

Not applied to the add sheet's amount field, which is engineered around a
device-verified iOS line box happy-dom cannot re-check, nor to the frame and
row values, which are not the heroes of their surfaces.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```


---

## Stream A — Elevation and materials

**The API decision, settled once, up front.** `elevationFor` (`/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/elevation.ts:111`) returns the per-prop form — `shadowColor` / `shadowOffset` / `shadowOpacity` / `shadowRadius` / `elevation`. That is exactly the form react-native-web 0.21.2 deprecates and warns on *once per prop*, which `elevation.ts:119-131` says in its own words and which `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/web-style-deprecation-parity.test.ts` exists to keep out of the Expo-web console. Both vitest projects alias `react-native` → `react-native-web` (`vitest.config.ts` resolve.alias, same in `vitest.render.config.ts`), so the warning is live in the suites too. **Every task below uses `elevationCss` (`elevation.ts:132`), the boxShadow counterpart** — the same cross-platform form `shadows.cardCss` already ships in `Toast.tsx:236` and `spendStyles.ts:568`. `elevationFor` stays unconsumed by these three screens, and this is the reason.

`materialGlass` (`elevation.ts:180`) is wired in Task 2 only — the add sheet is the only spend surface with anything behind it worth blurring.

---

### Task 11: The FAB becomes the one floating surface on ภาพรวม

The highest-visibility surface, landing first so it can be seen on device before anything else moves.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` — import block (lines 1-3), `addFab` (lines 752-764)
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`

**Interfaces:**
- Consumes: `elevationCss(colors: ThemeColors, level: "ground" | "card" | "raised" | "floating"): string` from `@mobile/theme/elevation`; `FIGURE_STYLES`, `readSpendStylesSource(mobileRoot: string): string`, `styleBody(styles: string, name: string): string` from `../test-support/spendFigureStyles`
- Produces: no new exports. `createSpendStyles(colors: ThemeColors)` keeps its signature — `elevationCss` takes the same `colors` the factory already has, so no hook or call-site change anywhere.

- [ ] **Step 1: Write the failing test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`:

```ts
// apps/app/src/__tests__/spend-depth-ladder.test.ts
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { elevationCss, type ElevationLevel } from "@mobile/theme/elevation";
import {
  FIGURE_STYLES,
  readSpendStylesSource,
  styleBody,
} from "../test-support/spendFigureStyles";

/*
 * GoGoSpend had two depths — flat bordered blocks, and one gradient-washed
 * panel — so nothing on any of the three tabs was ever in front of anything.
 * theme/elevation.ts shipped the four-level ladder in piece 1 with no
 * consumer at all; this is what holds the consumers to it.
 *
 * These are SOURCE pins, for the reason spend-uiux-round.test.ts already
 * states about the amount field: happy-dom has no font metrics and
 * react-native-web paints no shadow under it, so NO mounted test can see a
 * shadow. What a test can hold is that the screens read their depth from the
 * one ladder instead of hand-tuned numbers, that the level named is one that
 * actually draws something, and that no figure ever gets any.
 */
const mobileRoot = new URL("../..", import.meta.url).pathname;
const spendStyles = readSpendStylesSource(mobileRoot);

/** The level a style block names, e.g. `floating` from `elevationCss(colors, "floating")`. */
function levelOf(styles: string, name: string): ElevationLevel {
  const match = /elevationCss\(colors, "(\w+)"\)/.exec(styleBody(styles, name));
  if (!match) throw new Error(`${name} reads no level from the elevation ladder`);
  return match[1] as ElevationLevel;
}

describe("the add button is the one floating surface on the overview", () => {
  /*
   * Seen on the iPhone 17 Pro simulator: the FAB is absolute over a scrolling
   * list of cards (CustomerSpendScreen.tsx:1526) with nothing but its own
   * primary fill to say it is in front. Over a pale card in light theme the
   * edge disappears entirely.
   */
  it("gives addFab the ladder's top level, not a hand-rolled shadow", () => {
    expect(styleBody(spendStyles, "addFab")).toContain(
      'boxShadow: elevationCss(colors, "floating")',
    );
  });

  it("names a level that actually draws a shadow in both themes", () => {
    const level = levelOf(spendStyles, "addFab");
    for (const colors of [lightColors, darkColors]) {
      expect(elevationCss(colors, level)).not.toBe("none");
    }
  });
});

describe("depth attaches to surfaces, never to a figure", () => {
  /*
   * The non-negotiable rule, extended from colour to depth. A drop shadow
   * under a baht total makes it a badge; the figures stay flat text on a
   * surface that is lifted around them.
   */
  it.each(FIGURE_STYLES)("%s carries no shadow of any kind", (name) => {
    const body = styleBody(spendStyles, name);
    expect(body).not.toContain("boxShadow");
    expect(body).not.toContain("elevationCss");
    expect(body).not.toMatch(/\bshadow(Color|Offset|Opacity|Radius):/);
    expect(body).not.toMatch(/^\s*elevation: \d/m);
  });
});
```

- [ ] **Step 2: Run it and watch it fail for the right reason.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts
```

Expected: the figures block PASSES (nothing has depth yet — that guard is written green on purpose, exactly like `spend-figures-stay-monochrome.test.ts` says of itself). The two `addFab` tests FAIL. First with `expected '...' to contain 'boxShadow: elevationCss(colors, "floating")'`; second with `Error: addFab reads no level from the elevation ladder`. If instead you see `no addFab style in spendStyles`, the `styleBody` backreference regex missed — check indentation, not the assertion.

- [ ] **Step 3: Add the import to spendStyles.ts.** Replace lines 1-3:

```ts
import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
```

with:

```ts
import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
```

- [ ] **Step 4: Lift the FAB.** Replace `addFab` (lines 752-764):

```ts
    addFab: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: FAB_SIZE / 2,
      height: FAB_SIZE,
      justifyContent: "center",
      position: "absolute",
      right: spacing.md,
      width: FAB_SIZE,
      /* Over the page's own cards, under the modal the sheet opens in. */
      zIndex: 2,
    },
```

with:

```ts
    addFab: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: FAB_SIZE / 2,
      /*
       * `floating` — the top of theme/elevation.ts's ladder, and the only
       * surface on this page that earns it. The button is absolute over a
       * scrolling list of cards and had no depth at all: on the light theme
       * its edge against a pale card was the only thing saying it was in
       * front, and a card scrolling under it read as a collision.
       *
       * `zIndex` alone cannot say this. It settles paint order; it draws
       * nothing.
       */
      boxShadow: elevationCss(colors, "floating"),
      height: FAB_SIZE,
      justifyContent: "center",
      position: "absolute",
      right: spacing.md,
      width: FAB_SIZE,
      /* Over the page's own cards, under the modal the sheet opens in. */
      zIndex: 2,
    },
```

- [ ] **Step 5: Run it green, plus the guards this touches.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-uiux-round.test.ts src/__tests__/web-style-deprecation-parity.test.ts
npm run typecheck -w @gogocash/mobile
```

Expected: all four files PASS, typecheck exits 0. `spend-uiux-round.test.ts` slices `spendStyles.ts` between `"    amountInput: {"` and `"slipMenu: {"` (line 183-199 of that file) — `addFab` sits at 752, well past `slipMenu` at 370, so that slice is untouched. Watch for it anyway; if it fails, the slice moved and the plan is wrong, not the test.

- [ ] **Step 6: See it on device.** The FAB is the point of landing this first.

```bash
npm run ios -w @gogocash/mobile
```

Then open ภาพรวม and scroll the month's cards under the button, in **both** themes. Expected: in light the button now sits on a soft 20px spread; in dark a tighter, darker one. happy-dom proved nothing here and cannot — this step is the actual verification.

- [ ] **Step 7: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/__tests__/spend-depth-ladder.test.ts
git commit -m "feat(spend): lift the add button onto the elevation ladder

The FAB is absolute over a scrolling list of cards and had no depth at
all — no shadow, no elevation — so a card scrolling under it read as a
collision rather than as passing behind. It now takes \`floating\`, the top
of theme/elevation.ts's ladder, through \`elevationCss\`: the boxShadow
form, because the per-prop shape \`elevationFor\` returns is what
react-native-web 0.21 deprecates and warns on once per prop.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 12: The add sheet becomes glass, and its scrim stops fighting the blur

**This task contains the one deliberate visual change in the stream beyond adding depth** — see Step 1's note on the backdrop. It is isolated in its own commit so it can be reverted alone.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` — import line 1, `sheetBackdrop` (768-772), `sheet` (773-785)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx` — react-native import (lines 3-12), add `expo-blur` import, sheet markup (line 638)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`

**Interfaces:**
- Consumes: `materialGlass(colors: ThemeColors): { backgroundColor: string; blurIntensity: number; blurCssPx: number }` from `@mobile/theme/elevation`; `BlurView` from `expo-blur` (`~57.0.2`, already a dependency, `package.json:64`); `Platform`, `StyleSheet`, `type ViewStyle` from `react-native`
- Produces: two new entries in `createSpendStyles` — `sheetGlass`, `sheetGlassWeb`

- [ ] **Step 1: Write the failing test.** Append to `spend-depth-ladder.test.ts`:

```ts
describe("the add sheet is a material, not a flat card behind a scrim", () => {
  /*
   * The survey called this sheet "lifted only by a scrim". True, and the
   * scrim is the problem: sheetBackdrop was `#00000099` on LIGHT (60% black —
   * heavier than dark's `#00000066`, and no comment ever said why). A drop
   * shadow under a pane resting on 60% black is invisible, and so is a blur,
   * because 60% black leaves nothing behind the pane to blur. So depth alone
   * was never going to fix this surface; the scrim had to come down with it.
   */
  it("gives the sheet the glass fallback colour, not a flat card fill", () => {
    const body = styleBody(spendStyles, "sheet");
    expect(body).toContain("backgroundColor: materialGlass(colors).backgroundColor");
    expect(body).not.toContain("backgroundColor: colors.card");
    // A radius with no clip lets the blur layer paint square corners over it.
    expect(body).toContain('overflow: "hidden"');
  });

  it("lifts the sheet to floating as well", () => {
    expect(styleBody(spendStyles, "sheet")).toContain(
      'boxShadow: elevationCss(colors, "floating")',
    );
    expect(levelOf(spendStyles, "sheet")).toBe("floating");
  });

  it("leaves the scrim light enough for the glass to have something to do", () => {
    const body = styleBody(spendStyles, "sheetBackdrop");
    for (const opaque of ["#00000099", "#00000066"]) {
      expect(body).not.toContain(opaque);
    }
  });

  it("drives web frost with backdrop-filter, not expo-blur's web build", () => {
    /*
     * CustomerMobileBottomNav.tsx:452-459 learned this the hard way:
     * expo-blur's web build ties a ~0.7 darkening scrim to `intensity`, which
     * is heavier than the tint and buries the blur it just produced. Web gets
     * a bare backdrop-filter at materialGlass's own px value instead.
     */
    const body = styleBody(spendStyles, "sheetGlassWeb");
    expect(body).toContain("materialGlass(colors).blurCssPx");
    expect(body).toContain("WebkitBackdropFilter");
    // Style, not the deprecated prop — web-style-deprecation-parity guards it.
    expect(body).toContain('pointerEvents: "none"');
  });
});
```

Add `materialGlass` to the `@mobile/theme/elevation` import at the top of the file:

```ts
import {
  elevationCss,
  type ElevationLevel,
  materialGlass,
} from "@mobile/theme/elevation";
```

(`materialGlass` is imported here so a future assertion on its resolved value has it; if lint flags it unused at this step, add it in Step 5 instead.)

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts
```

Expected: Task 1's tests still PASS. Four new failures — `expected '...' to contain 'backgroundColor: materialGlass(colors).backgroundColor'`, the `floating` pin, the scrim still containing `#00000099`, and `Error: no sheetGlassWeb style in spendStyles`.

- [ ] **Step 3: Widen the react-native import in spendStyles.ts.** Replace line 1:

```ts
import { StyleSheet } from "react-native";
```

with:

```ts
import { StyleSheet, type ViewStyle } from "react-native";
```

and extend the elevation import added in Task 1:

```ts
import { elevationCss, materialGlass } from "@mobile/theme/elevation";
```

- [ ] **Step 4: Replace `sheetBackdrop` and `sheet` (lines 768-785).** Current:

```ts
    sheetBackdrop: {
      backgroundColor: pickThemed(colors, "#00000099", "#00000066"),
      flex: 1,
      justifyContent: "flex-end",
    },
    sheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: radii.lg,
      borderTopRightRadius: radii.lg,
      gap: spacing.sm,
```

New:

```ts
    /*
     * Lighter than the `#00000099` / `#00000066` it replaces (light was the
     * HEAVIER of the two, at 60% black, with nothing on record saying why).
     * The sheet is glass now, and a 60%-black scrim leaves nothing behind the
     * pane for the blur to blur — the material would read as a flat grey card
     * and the `floating` shadow under it would be invisible. The separation
     * moves off the scrim and onto the sheet itself.
     */
    sheetBackdrop: {
      backgroundColor: pickThemed(colors, "#00000059", "#00000040"),
      flex: 1,
      justifyContent: "flex-end",
    },
    /** The blur layer under the sheet's content — never a touch target. */
    sheetGlass: {
      pointerEvents: "none",
    },
    /*
     * Web frost. expo-blur's web build drags a ~0.7 darkening scrim along
     * with `intensity` (CustomerMobileBottomNav.tsx:452-459), so web drives
     * backdrop-filter directly at materialGlass's own px value instead.
     * `saturate(150%)` matches the bottom nav's frost exactly, so GoGoSpend
     * gains no second glass recipe.
     */
    sheetGlassWeb: {
      backdropFilter: `blur(${materialGlass(colors).blurCssPx}px) saturate(150%)`,
      pointerEvents: "none",
      WebkitBackdropFilter: `blur(${materialGlass(colors).blurCssPx}px) saturate(150%)`,
    } as ViewStyle,
    sheet: {
      /*
       * The translucent fallback, not `colors.card`. On a path where the blur
       * cannot render — an Android Modal is its own window, so
       * dimezisBlurView may have nothing behind it to sample — this alone
       * still reads as a tinted pane over the month rather than a clear one.
       */
      backgroundColor: materialGlass(colors).backgroundColor,
      borderTopLeftRadius: radii.lg,
      borderTopRightRadius: radii.lg,
      boxShadow: elevationCss(colors, "floating"),
      gap: spacing.sm,
      /*
       * Load-bearing with the glass: the blur layer is an absolute fill, and
       * without a clip it paints square corners straight over the two top
       * radii above it.
       */
      overflow: "hidden",
```

Leave the rest of `sheet` (the `maxHeight: "88%"` comment block, `paddingHorizontal`, `paddingTop`, closing brace) exactly as it is.

- [ ] **Step 5: Mount the blur in the screen.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx`, replace the react-native import (lines 3-12):

```ts
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from "react-native";
```

with:

```ts
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
```

Add after the `useThemeColors` import (line 21):

```ts
import { BlurView } from "expo-blur";
import { materialGlass } from "@mobile/theme/elevation";
```

Then replace line 638-639:

```tsx
          <View style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}>
            <View style={styles.sheetHead}>
```

with:

```tsx
          <View style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}>
            {/*
             * The glass under the sheet's content, branched exactly as the
             * bottom nav branches it (CustomerMobileBottomNav.tsx:452-468):
             * a bare backdrop-filter on web, BlurView on native. No GlassView
             * branch — iOS 26 Liquid Glass is the nav's own call and
             * materialGlass does not model it.
             */}
            {Platform.OS === "web" ? (
              <View style={[StyleSheet.absoluteFill, styles.sheetGlassWeb]} />
            ) : (
              <BlurView
                experimentalBlurMethod="dimezisBlurView"
                intensity={materialGlass(themeColors).blurIntensity}
                style={[StyleSheet.absoluteFill, styles.sheetGlass]}
                tint={themeColors.isDark ? "dark" : "light"}
              />
            )}
            <View style={styles.sheetHead}>
```

- [ ] **Step 6: Run the pins, the sheet's own render suite, and the deprecation guard.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts src/__tests__/web-style-deprecation-parity.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-add-sheet.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

Expected: all PASS, typecheck 0. `expo-blur` is globally mocked to a plain `View` in `vitest.render.setup.ts:75-78`, so nothing reaches expo-modules-core — the same mock the bottom nav already renders through with `intensity` and `tint`. If `spend-add-sheet.render.test.tsx` fails on a query, the new first child shifted a positional lookup; fix the query, do not move the blur below the content.

- [ ] **Step 7: See it on device, both themes, and on web.**

```bash
npm run ios -w @gogocash/mobile
```

Open ภาพรวม → the add button → the sheet. Expected: the month's cards are visible and blurred through the pane, not blacked out. Then `npm run web -w @gogocash/mobile` and confirm the console carries **no** `shadow* style props are deprecated` line.

- [ ] **Step 8: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendScreen.tsx apps/app/src/__tests__/spend-depth-ladder.test.ts
git commit -m "feat(spend): make the add sheet glass instead of a card behind a scrim

The sheet was lifted by its scrim alone, and the scrim was the problem:
60% black on light (heavier than dark's 40%, with nothing on record
saying why) leaves nothing behind the pane for either a shadow or a blur
to work with. It now takes materialGlass's translucent fill plus a real
blur — BlurView on native, bare backdrop-filter on web for the reason
the bottom nav documents — and \`floating\` depth, with the scrim brought
down to let all three read.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 13: Popover surfaces stop being flat inline blocks, on all three tabs

Four menus across three stylesheets, all at `raised`. **Correction to the survey:** neither `slipMenu` nor either `monthMenu` is a floating popover — `slipMenu`'s own comment (`spendStyles.ts:365-369`) says it "sits in the flow under the amount rather than floating" because an absolute menu was clipped by the row below, and both `monthMenu`s follow their dropdown in flow with a `marginTop`. They still earn `raised`; nobody should expect them to overlay anything.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` — `slipMenu` (370-376), `monthMenu` (851-858)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — imports (line 13), `monthMenu` (817-824)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — imports (line 15), `selectMenu` (604-609)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`

**Interfaces:**
- Consumes: `elevationCss` from `@mobile/theme/elevation`. Both other screens already take `colors: ThemeColors` in a `createStyles(colors)` factory (`CustomerSpendAllScreen.tsx:781`, `CustomerSpendImportScreen.tsx:510`) driven by `useThemedStyles` — no signature or hook change in either.
- Produces: nothing new.

- [ ] **Step 1: Write the failing test.** Append to `spend-depth-ladder.test.ts`, and add the two screen readers just under the existing `spendStyles` const:

```ts
import fs from "node:fs";
import path from "node:path";

/** The other two tabs keep their own stylesheets and do not import spendStyles. */
function readScreen(relative: string): string {
  return fs.readFileSync(path.join(mobileRoot, relative), "utf8");
}
const allScreen = readScreen("src/screens/CustomerSpendAllScreen.tsx");
const importScreen = readScreen("src/screens/CustomerSpendImportScreen.tsx");

describe("menus read as a layer over the block that opened them", () => {
  /*
   * None of these four float — slipMenu says so in its own comment, and both
   * monthMenus follow their dropdown in the flow. `raised` is still the right
   * level: it is what distinguishes a menu that OPENED from the card it
   * opened inside, which a 1px border on a near-identical fill does not.
   */
  it.each([
    ["slipMenu", () => spendStyles],
    ["monthMenu", () => spendStyles],
  ] as const)("%s on ภาพรวม takes raised", (name, source) => {
    expect(levelOf(source(), name)).toBe("raised");
  });

  it("monthMenu on รายการ takes raised", () => {
    expect(levelOf(allScreen, "monthMenu")).toBe("raised");
  });

  it("selectMenu on เพิ่ม takes raised", () => {
    expect(levelOf(importScreen, "selectMenu")).toBe("raised");
  });

  it("selectMenu also gains the ground its shadow needs", () => {
    /*
     * Survey gap: selectMenu (CustomerSpendImportScreen.tsx:604) has NO
     * backgroundColor at all — border and overflow only. A shadow around a
     * transparent box draws a halo with the page showing through the middle.
     */
    expect(styleBody(importScreen, "selectMenu")).toContain(
      "backgroundColor: colors.card",
    );
  });
});
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts
```

Expected: five failures, each `Error: <name> reads no level from the elevation ladder`, plus the `selectMenu` background assertion. Tasks 1 and 2 stay green.

- [ ] **Step 3: `slipMenu` in spendStyles.ts (lines 370-376).** Replace:

```ts
    slipMenu: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      overflow: "hidden",
    },
```

with:

```ts
    slipMenu: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      /*
       * `raised`, not `floating`: the comment above is right that this sits in
       * the flow rather than over anything. What the depth buys is that an
       * OPEN menu stops looking like one more bordered row in the panel it
       * opened inside.
       */
      boxShadow: elevationCss(colors, "raised"),
      overflow: "hidden",
    },
```

- [ ] **Step 4: `monthMenu` in spendStyles.ts (lines 851-858).** Replace:

```ts
    monthMenu: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      marginTop: spacing.xs,
      overflow: "hidden",
    },
```

with:

```ts
    monthMenu: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      /* Same level as slipMenu — one treatment for one idea across the tabs. */
      boxShadow: elevationCss(colors, "raised"),
      marginTop: spacing.xs,
      overflow: "hidden",
    },
```

- [ ] **Step 5: `monthMenu` on รายการ.** In `CustomerSpendAllScreen.tsx`, add after line 13 (`import { pickThemed, type ThemeColors } ...`):

```ts
import { elevationCss } from "@mobile/theme/elevation";
```

Then replace lines 817-824 with the identical block used in Step 4. The two `monthMenu`s are already property-for-property copies (`filterCard`'s comment at `CustomerSpendAllScreen.tsx:783-786` says the whole section was copied from the summary card); keeping them identical is the point.

- [ ] **Step 6: `selectMenu` on เพิ่ม.** In `CustomerSpendImportScreen.tsx`, add after line 15:

```ts
import { elevationCss } from "@mobile/theme/elevation";
```

Replace lines 604-609:

```ts
    selectMenu: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
```

with:

```ts
    selectMenu: {
      /*
       * It had no fill at all — border and clip only — so it took the page's
       * ground and a shadow would have drawn a halo with the page showing
       * through the middle of it. `colors.card` is what every other menu on
       * these three tabs stands on.
       */
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      boxShadow: elevationCss(colors, "raised"),
      overflow: "hidden",
    },
```

- [ ] **Step 7: Run green.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts src/__tests__/control-line-contrast.test.ts src/__tests__/spend-import-shelf.test.ts src/__tests__/spend-all-sticky-filters.test.ts src/__tests__/web-style-deprecation-parity.test.ts
npm run typecheck -w @gogocash/mobile
```

Expected: all PASS. `control-line-contrast.test.ts:173` reads `spendStyles.ts` for `input` / `cameraButton` / `segment` only, none of them touched here; it is in the list because `selectMenu` sits beside `selectBar`, which that file's sibling entry (`CustomerSpendImportScreen.tsx`, line 121) does read.

- [ ] **Step 8: Look at `selectMenu` on device.** It is the one that changed fill, not just depth.

```bash
npm run ios -w @gogocash/mobile
```

Open เพิ่ม → the app picker → confirm the open list now stands on a card fill in both themes rather than on the page.

- [ ] **Step 9: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/__tests__/spend-depth-ladder.test.ts
git commit -m "feat(spend): give the four menus the raised level across all three tabs

slipMenu, both monthMenus and selectMenu were flat inline blocks — an
open menu looked like one more bordered row in whatever it opened
inside. All four take \`raised\`. selectMenu also gains colors.card: it
had no fill at all, and a shadow around a transparent box is a halo.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 14: Resting cards take the ladder's bottom rung, on all three tabs

**Correction to the survey:** `cashbackCard` (`spendStyles.ts:806-808`) is `{ gap: spacing.sm }` and nothing else; `summaryHeroCard` (817-820) is `{ borderColor, gap }`. Neither is a standalone surface — both are modifiers applied as `[styles.card, styles.<mod>]` at `CustomerSpendScreen.tsx:1043`, `:1082` and `:1100`, and take their fill, border and radius from `card`. They need no depth of their own; raising `card` raises all three at once, and adding a shadow to either would double-apply it.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` — `card` (67-73)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — `filterCard` (787-794), `card` (987-994), `addCard` (1059-1066)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — `offerCard` (707-714), `card` (772-779)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`

**Interfaces:** Consumes `elevationCss`, already imported in all three files by Task 3. Produces nothing new.

- [ ] **Step 1: Write the failing test.** Append:

```ts
describe("resting cards sit on the ladder, nested tiles do not", () => {
  it.each(["card"] as const)("%s on ภาพรวม takes the card level", (name) => {
    expect(levelOf(spendStyles, name)).toBe("card");
  });

  it.each(["filterCard", "card", "addCard"] as const)(
    "%s on รายการ takes the card level",
    (name) => {
      expect(levelOf(allScreen, name)).toBe("card");
    },
  );

  it.each(["offerCard", "card"] as const)(
    "%s on เพิ่ม takes the card level",
    (name) => {
      expect(levelOf(importScreen, name)).toBe("card");
    },
  );

  it("cashbackCard and summaryHeroCard add no depth of their own", () => {
    /*
     * Survey correction: neither is a surface. cashbackCard is `{ gap }` and
     * summaryHeroCard is `{ borderColor, gap }` — both are applied as
     * [styles.card, styles.<mod>] (CustomerSpendScreen.tsx:1043, 1082, 1100)
     * and inherit fill, border, radius AND now depth from `card`. A shadow
     * here would stack a second one on the same box.
     */
    for (const name of ["cashbackCard", "summaryHeroCard"]) {
      expect(styleBody(spendStyles, name)).not.toContain("boxShadow");
    }
  });

  it("does not raise a tile nested inside a card, or a list row", () => {
    /*
     * frameCard (CustomerSpendAllScreen.tsx:902) holds `frameValue`, a figure,
     * and sits INSIDE filterCard. A card-within-a-card with its own shadow
     * reads as a rendering fault. rowDivider is a hairline, not a surface.
     */
    for (const name of ["frameCard", "rowDivider", "rowBlock"]) {
      expect(styleBody(allScreen, name)).not.toContain("boxShadow");
    }
    expect(styleBody(importScreen, "bankSlot")).not.toContain("boxShadow");
  });
});
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts
```

Expected: six `reads no level from the elevation ladder` failures (one per card style). The two "does not" tests PASS already — written green, as guards against a later mistake.

- [ ] **Step 3: `card` in spendStyles.ts (lines 67-73).** Replace:

```ts
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
```

with:

```ts
    /*
     * `card` — the ladder's resting rung, one step off the page and no more.
     * This block is also the base for `cashbackCard` and `summaryHeroCard`,
     * which are gap/border modifiers applied beside it rather than surfaces of
     * their own, so all three lift together from here. Do not add a second
     * shadow to either of them.
     */
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: elevationCss(colors, "card"),
      gap: spacing.sm,
      padding: spacing.md,
    },
```

- [ ] **Step 4: The three cards on รายการ.** In `CustomerSpendAllScreen.tsx`, insert `boxShadow: elevationCss(colors, "card"),` into each of `filterCard` (after `borderWidth: 1,` at line 791), `card` (after `borderWidth: 1,` at line 991) and `addCard` (after `borderWidth: 1,` at line 1063), keeping alphabetical key order. For example `card` (987-994) becomes:

```ts
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: elevationCss(colors, "card"),
      gap: spacing.sm,
      padding: spacing.md,
    },
```

Note `filterCard` keeps its `borderColor: pickThemed(colors, "#3B4A44", colors.borderStrong)` untouched — that is the copy of `summaryHeroCard`'s edge its comment at 783-786 describes.

- [ ] **Step 5: The two cards on เพิ่ม.** In `CustomerSpendImportScreen.tsx`, same insertion into `offerCard` (after `borderWidth: 1,` at line 711) and `card` (after `borderWidth: 1,` at line 776). `offerCard` keeps `backgroundColor: colors.primarySoft` — its comment at 704-706 says the tinted ground is what makes it read as an offer beside the two plain cards.

- [ ] **Step 6: Run green, including every render suite that mounts these cards.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-records-list.test.ts src/__tests__/spend-import-shelf.test.ts src/__tests__/subpage-content-rhythm.test.ts src/__tests__/web-style-deprecation-parity.test.ts
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-cashback-card.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx src/__tests__/spend-uiux-round.render.test.tsx
npm run typecheck -w @gogocash/mobile
```

Expected: all PASS, typecheck 0.

- [ ] **Step 7: See the whole ladder on device.** This is the step that proves the *hierarchy*, not any one shadow.

```bash
npm run ios -w @gogocash/mobile
```

Walk ภาพรวม → รายการ → เพิ่ม in both themes. Expected reading order by depth: page → cards → open menus → the FAB and the sheet. Specifically check `frameCard` still looks flat inside `filterCard` on รายการ — a tile with its own shadow inside a shadowed card is the failure mode this task guards against.

- [ ] **Step 8: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/__tests__/spend-depth-ladder.test.ts
git commit -m "feat(spend): put the resting cards on the ladder's bottom rung

Six card surfaces across the three tabs were border-only, so a page of
them was a page of outlines with no order to read. All six take \`card\`.
cashbackCard and summaryHeroCard get nothing of their own: they are gap
and border modifiers applied beside \`card\`, not surfaces, and lift with
it. Nested tiles and list rows stay flat, with a guard saying so.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 15: One shadow API in the spend stylesheet

Closes the two-API split. `addPanel` is the last per-prop holdout.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendStyles.ts` — `addPanel` (52-66)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-depth-ladder.test.ts`

**Interfaces:** Consumes `elevationCss`. Produces nothing new.

**Decision this task encodes.** `addPanel` currently carries `elevation: 10` + `shadowOffset {0,12}` / `shadowOpacity 0.34` / `shadowRadius 24` — one hand-tuned pair used unchanged in both themes. `floating` is light `0 10px 20px rgba(0,0,0,0.14)`, dark `0 6px 14px rgba(0,0,0,0.46)`. So light gets **noticeably softer** and dark gets **darker and tighter**. That is the ladder doing its job — a single opacity cannot be right on both a `#FFFFFF` and a `#1A1F1D` ground — but it is a visible change to a panel the owner signed off on 2026-08-30, so it lands last and alone. `historyCard` (`spendStyles.ts:562-573`) is **not** converted: its `boxShadow: "0 4px 16px rgba(16, 53, 34, 0.10)"` is a green-tinted shadow copied property-for-property from `FavoriteBrandsHero` (its own comment at 561 says so), and it is already the correct API. Two boxShadow *sources* is not two boxShadow *APIs*.

- [ ] **Step 1: Write the failing test.** Append:

```ts
describe("one shadow API in the spend stylesheet", () => {
  /*
   * react-native-web 0.21 deprecates the per-prop shadow* form and warns once
   * per prop — the whole point of web-style-deprecation-parity.test.ts. It is
   * also precisely the shape `elevationFor` returns, which is why these
   * screens read `elevationCss` (theme/elevation.ts:132) instead, and why
   * `elevationFor` has no consumer on any of the three tabs.
   */
  it("keeps no per-prop RN shadow anywhere in spendStyles.ts", () => {
    expect(spendStyles).not.toMatch(/\bshadowColor:/);
    expect(spendStyles).not.toMatch(/\bshadowOffset:/);
    expect(spendStyles).not.toMatch(/\bshadowOpacity:/);
    expect(spendStyles).not.toMatch(/\bshadowRadius:/);
    expect(spendStyles).not.toMatch(/^\s*elevation: \d/m);
  });

  it("puts the add panel on the same floating rung as the sheet", () => {
    expect(levelOf(spendStyles, "addPanel")).toBe("floating");
  });

  it("leaves historyCard's borrowed banner shadow alone", () => {
    /*
     * Already the right API, and its numbers are FavoriteBrandsHero's — a
     * green-tinted shadow the ladder does not model. Converting it would
     * break a deliberate copy to satisfy a tidiness the rule never asked for.
     */
    expect(styleBody(spendStyles, "historyCard")).toContain(
      'boxShadow: "0 4px 16px rgba(16, 53, 34, 0.10)"',
    );
  });
});
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts
```

Expected: two failures. `expected '...' not to match /\bshadowColor:/` (and the three siblings), and `Error: addPanel reads no level from the elevation ladder`. The `historyCard` test PASSES now and must keep passing.

- [ ] **Step 3: Convert `addPanel` (lines 52-66).** Replace:

```ts
    addPanel: {
      // Under the gradient, not instead of it — the wash covers this entirely.
      // It only shows if the Svg fails to draw, and then the panel still reads.
      backgroundColor: colors.panelRaised,
      borderColor: pickThemed(colors, colors.borderStrong, "#34544A"),
      borderRadius: PANEL_RADIUS,
      borderWidth: 1,
      elevation: 10,
      gap: spacing.sm,
      padding: spacing.md,
      shadowColor: "#000000",
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.34,
      shadowRadius: 24,
    },
```

with:

```ts
    addPanel: {
      // Under the gradient, not instead of it — the wash covers this entirely.
      // It only shows if the Svg fails to draw, and then the panel still reads.
      backgroundColor: colors.panelRaised,
      borderColor: pickThemed(colors, colors.borderStrong, "#34544A"),
      borderRadius: PANEL_RADIUS,
      borderWidth: 1,
      /*
       * Was `elevation: 10` plus four `shadow*` props: five keys that
       * react-native-web 0.21 deprecates and warns on once per prop, and the
       * second shadow API in this one file — the other surfaces here all use
       * the CSS string. `floating` is the rung this panel always meant.
       *
       * The numbers move, deliberately. 0.34 opacity at radius 24 was one
       * hand-tuned pair used unchanged on a #FFFFFF ground and a #1A1F1D one;
       * it cannot have been right on both. Light gets softer, dark gets
       * darker and tighter, which is the whole reason the ladder is
       * theme-aware (theme/elevation.ts:48-98).
       */
      boxShadow: elevationCss(colors, "floating"),
      gap: spacing.sm,
      padding: spacing.md,
    },
```

The `borderColor: pickThemed(colors, colors.borderStrong, "#34544A")` line stays exactly as written — `spend-panel-line-contrast.test.ts:190-193` pins that string verbatim under a describe named "What the owner did NOT ask to change".

- [ ] **Step 4: Run green, with that pin explicitly in the list.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-depth-ladder.test.ts src/__tests__/spend-panel-line-contrast.test.ts src/__tests__/spend-add-panel-date.test.ts src/__tests__/spend-uiux-round.test.ts src/__tests__/web-style-deprecation-parity.test.ts
npm run typecheck -w @gogocash/mobile
```

Expected: all PASS. If `spend-panel-line-contrast.test.ts` fails, the `borderColor` line was reflowed — restore it byte-for-byte.

- [ ] **Step 5: Full mobile suite, both projects.** The stream touched three screens and a shared stylesheet; this is the blast-radius check.

```bash
npm test -w @gogocash/mobile -- --run
npm run test:render -w @gogocash/mobile -- --run
npm run typecheck -w @gogocash/mobile
```

Expected: 0 failures in both projects, typecheck 0. Run the render project on a quiet machine — per the vitest config's own note, its timeouts were raised because load, not defect, decides which test crosses the line.

- [ ] **Step 6: Look at the add panel on device, both themes.** This is the one surface whose existing look changes.

```bash
npm run ios -w @gogocash/mobile
```

Open ภาพรวม. Expected: light theme's panel shadow is softer and wider than before; dark theme's is closer and darker. If light now reads flat, `floating` is genuinely too light for the gradient wash and the honest fix is a new level in `theme/elevation.ts` — not a hand-tuned override back in this file.

- [ ] **Step 7: Commit.**

```bash
git add apps/app/src/spend/spendStyles.ts apps/app/src/__tests__/spend-depth-ladder.test.ts
git commit -m "refactor(spend): one shadow API in the spend stylesheet

addPanel was the last per-prop holdout: elevation + four shadow* keys
that react-native-web 0.21 deprecates and warns on once per prop, beside
surfaces already using the CSS string. It reads \`floating\` from the
ladder now. The numbers move on purpose — 0.34 at radius 24 was one
hand-tuned pair used unchanged on a #FFFFFF ground and a #1A1F1D one.

historyCard keeps its own boxShadow: those numbers are
FavoriteBrandsHero's, a green-tinted shadow the ladder does not model,
and it was already the right API.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```


---

## Stream C — Spring motion and haptics

Five tasks. Tasks 1–2 build the two consumers the primitives are missing; Tasks 3–4 wire the three tabs and carry the render test the spec already claims exists; Task 5 stops the whole thing from decaying.

**The design decision that drives every task below:** call sites name the **moment**, never the verb. If twelve `onPress` handlers each call `haptics.selection()` directly, `motion.haptic` stays exactly what it is today — a string table nothing reads — and the three `"none"` rows can never be honoured by construction, because a silent moment has no call to make. So Piece 2's first file is a policy reader, `playHaptic(moment)`, and the "fires nothing" half of the render test is only meaningful because of it.

---

### Task 16: `playHaptic` — the first real consumer of the haptic policy

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/lib/hapticMoment.ts`
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/haptic-moments.test.ts`

**Interfaces:**
- Consumes: `motion.haptic` (`/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/motion.ts:152-161`), `haptics` (`/Users/kunanonjarat/Developer/gogocash/apps/app/src/lib/haptics.ts:69-95`)
- Produces:
  - `type HapticMoment = keyof typeof motion.haptic`
  - `type HapticEngine = { selection(): Promise<void>; impact(): Promise<void>; success(): Promise<void>; error(): Promise<void> }`
  - `function playHaptic(moment: HapticMoment, engine?: HapticEngine): void`

- [ ] **Step 1: write the failing test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/haptic-moments.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";

import { playHaptic, type HapticEngine } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";

/*
 * `motion-haptic-policy.test.ts` pins the TABLE — that segmentChange reads
 * "selection", that scroll reads "none". It can only compare strings, because
 * until now nothing read the table. This pins the READING of it: a call site
 * names the moment, and the policy alone decides whether anything fires.
 *
 * That is what makes "none" a real answer rather than a comment. A call site
 * that reached for `haptics.selection()` directly could not express silence.
 */
function fakeEngine() {
  return {
    error: vi.fn(async () => {}),
    impact: vi.fn(async () => {}),
    selection: vi.fn(async () => {}),
    success: vi.fn(async () => {}),
  } satisfies HapticEngine;
}

function calls(engine: ReturnType<typeof fakeEngine>) {
  return Object.entries(engine)
    .filter(([, fn]) => fn.mock.calls.length > 0)
    .map(([verb]) => verb);
}

describe("playHaptic", () => {
  it.each([
    ["segmentChange", "selection"],
    ["sheetOpen", "impact"],
    ["primaryPress", "impact"],
    ["saveLanded", "success"],
    ["saveFailed", "error"],
  ] as const)("fires %s as %s, and nothing else", (moment, verb) => {
    const engine = fakeEngine();

    playHaptic(moment, engine);

    expect(calls(engine)).toEqual([verb]);
    expect(engine[verb]).toHaveBeenCalledTimes(1);
  });

  it.each(["scroll", "navigate", "listPage"] as const)(
    "stays silent on %s",
    (moment) => {
      const engine = fakeEngine();

      playHaptic(moment, engine);

      expect(calls(engine)).toEqual([]);
    },
  );

  it("covers every moment the policy names", () => {
    // A moment added to the table with no verb the engine has would throw here
    // rather than at a member's thumb.
    const engine = fakeEngine();
    for (const moment of Object.keys(motion.haptic) as Array<
      keyof typeof motion.haptic
    >) {
      expect(() => playHaptic(moment, engine)).not.toThrow();
    }
  });

  it("swallows a failing engine — feedback never breaks the press", async () => {
    const engine = fakeEngine();
    engine.success.mockRejectedValueOnce(new Error("no native module"));

    expect(() => playHaptic("saveLanded", engine)).not.toThrow();
    // An unhandled rejection here would fail the run, which is the point.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
```

- [ ] **Step 2: run it and watch it fail for the right reason.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/haptic-moments.test.ts
```

Expected: `Failed to resolve import "@mobile/lib/hapticMoment"` — the module does not exist yet. Not a syntax error, not a missing export.

- [ ] **Step 3: write the module.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/lib/hapticMoment.ts`:

```ts
import { haptics } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";

/*
 * The policy, read out loud.
 *
 * `lib/haptics` has had the four verbs since the bottom nav shipped, and
 * ~20 screens call them directly. What none of them read is `motion.haptic`,
 * which says WHICH verb a moment gets — so every author picked one by feel and
 * the three "none" moments could not be expressed at all.
 *
 * A call site here names the MOMENT. The table decides the verb, including
 * deciding that the answer is nothing. That is the only arrangement in which
 * silence is enforceable: `playHaptic("navigate")` is a call that provably
 * fires no motor, and a later author who changes the table changes every
 * call site with it.
 */
export type HapticMoment = keyof typeof motion.haptic;

/** The verbs the table can name — `lib/haptics` minus its options argument. */
export type HapticEngine = {
  [Verb in Exclude<
    (typeof motion.haptic)[HapticMoment],
    "none"
  >]: () => Promise<void>;
};

export function playHaptic(
  moment: HapticMoment,
  engine: HapticEngine = haptics,
): void {
  const verb = motion.haptic[moment];
  if (verb === "none") return;
  /*
   * Fire-and-forget, and caught here as well as inside the wrapper: a press
   * must never wait on the haptics engine, and must never fail because of it.
   */
  engine[verb]().catch(() => {});
}
```

- [ ] **Step 4: run it and watch it pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/haptic-moments.test.ts
```

Expected: `Test Files 1 passed`, `Tests 10 passed` (5 firing moments + 3 silent + 2 others).

- [ ] **Step 5: typecheck.**

```bash
npm run typecheck -w @gogocash/mobile
```

Expected: exit 0, no output. In particular `engine[verb]` must narrow cleanly after the `"none"` guard.

- [ ] **Step 6: commit.**

```bash
git add apps/app/src/lib/hapticMoment.ts apps/app/src/__tests__/haptic-moments.test.ts
git commit -m "feat(spend): read the haptic policy instead of only declaring it

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 17: spring flights on the house Animated path

The presets land on `Animated.spring`, **not** reanimated. See Corrections — `motion.ts:131` says the physics are "for reanimated's `withSpring`", and that is narrower than the truth: React Native's and react-native-web's `Animated.spring` take the identical `{stiffness, damping, mass}` triple (`node_modules/react-native-web/dist/vendor/react-native/Animated/animations/SpringAnimation.js:33-59`). Neither spend screen imports reanimated, the repo's only reanimated consumer is `CustomerMobileBottomNav.tsx:22-24`, and `src/test-support/reanimatedStub.ts` has no `withSpring` at all — so a reanimated implementation would mean a second animation system in these screens *and* a stub change in two vitest configs. `Animated` is what the house already uses.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/animatedMotion.ts` (append after `runFadeSlideTiming`, which ends at line 136; change the import on line 1)
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/useSpringPop.ts`
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spring-motion.render.test.tsx`

**Interfaces:**
- Consumes: `motion.spring` (`theme/motion.ts:130-142`), `motion.useNativeDriver` (`theme/motion.ts:85`), `useReducedMotion` (`hooks/useReducedMotion.ts:12`)
- Produces:
  - `const AnimatedPressable` — `Animated.createAnimatedComponent(Pressable)`
  - `function runSpringTransform(value: Animated.Value, config: { toValue: number; spring?: SpringPhysics; reducedMotion?: boolean }): Animated.CompositeAnimation`
  - `const SPRING_POP_FROM = 0.94`
  - `function useSpringPop(token: unknown, spring?: SpringPhysics): { transform: [{ scale: Animated.Value }] }`

- [ ] **Step 1: write the failing test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spring-motion.render.test.tsx`. It lives in the render suite because it drives a real `Animated.Value`, and react-native-web is only aliased in for happy-dom:

```tsx
import { Animated } from "react-native";
import { describe, expect, it } from "vitest";

import { runSpringTransform } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

/*
 * The Piece-1 spring presets, proven spendable.
 *
 * `motion-spring.test.ts` asserts the three fields exist and that only `bouncy`
 * overshoots. It cannot assert that anything can USE them: Animated.spring
 * validates stiffness/damping/mass at construction and throws an invariant on
 * a bad triple, so "does not throw" is a real assertion, not a tautology.
 */
function readValue(value: Animated.Value): number {
  let seen = Number.NaN;
  value.stopAnimation((current) => {
    seen = current;
  });
  return seen;
}

describe("runSpringTransform", () => {
  it.each(["snappy", "gentle", "bouncy"] as const)(
    "%s is a triple Animated.spring accepts",
    (name) => {
      const scale = new Animated.Value(1);

      expect(() =>
        runSpringTransform(scale, { spring: motion.spring[name], toValue: 1 }),
      ).not.toThrow();
    },
  );

  it("leaves the value alone until the flight is started", () => {
    const scale = new Animated.Value(0.94);

    runSpringTransform(scale, { toValue: 1 });

    expect(readValue(scale)).toBe(0.94);
  });

  it("snaps to the end state when the member asked for less motion", async () => {
    const scale = new Animated.Value(0.94);

    const flight = runSpringTransform(scale, { reducedMotion: true, toValue: 1 });

    // Snapped at construction, before anything is started: a reduced-motion
    // member must never see the dip, not even for one frame.
    expect(readValue(scale)).toBe(1);
    const finished = await new Promise<boolean>((resolve) => {
      flight.start(({ finished: done }) => resolve(done));
    });
    expect(finished).toBe(true);
  });

  it("defaults to snappy — overshoot is rationed to bouncy", () => {
    // Guards the default argument, which is the one an author never passes.
    expect(motion.spring.snappy.damping).toBeGreaterThanOrEqual(
      2 * Math.sqrt(motion.spring.snappy.stiffness * motion.spring.snappy.mass),
    );
  });
});
```

- [ ] **Step 2: run it and watch it fail for the right reason.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spring-motion.render.test.tsx
```

Expected: `No "runSpringTransform" export is defined on the "@mobile/theme/animatedMotion" module`.

- [ ] **Step 3: add the flight.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/animatedMotion.ts`, change line 1 from `import { Animated, type EasingFunction } from "react-native";` to:

```ts
import { Animated, Pressable, type EasingFunction } from "react-native";
```

and append at the end of the file:

```ts
/**
 * A Pressable whose own style can carry an Animated value.
 *
 * The house pattern so far wraps a pressable's CONTENT in an `Animated.View`
 * (CustomerAuthScreen's checkmarks, CustomerHomeScreen's chevron). That works
 * for a glyph inside a fixed box and is wrong for a segment pill or a category
 * chip, where the thing that should move is the pill itself — scaling only its
 * label leaves the border sitting still around a shrinking word.
 *
 * One shared animated component rather than one per screen: Animated caches
 * per wrapped component, and two wrappers of Pressable is two caches.
 */
export const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** The three fields `motion.spring.*` carries; also what Animated.spring reads. */
type SpringPhysics = {
  readonly damping: number;
  readonly mass: number;
  readonly stiffness: number;
};

type SpringTransformConfig = {
  toValue: number;
  /** Defaults to `snappy` — arrives and stops. Overshoot is opt-in. */
  spring?: SpringPhysics;
  reducedMotion?: boolean;
};

/**
 * One spring flight on a transform value.
 *
 * `motion.spring`'s doc comment names reanimated's `withSpring`, which is where
 * the numbers came from — but Animated.spring reads the same three fields, and
 * these screens have no reanimated. Same physics, the house's own driver.
 *
 * Reduced motion snaps at CONSTRUCTION, not at start: the caller sets the dip
 * before starting the flight, so deferring the snap would show the dip for a
 * frame to exactly the member who asked not to see it.
 */
export function runSpringTransform(
  value: Animated.Value,
  {
    toValue,
    spring = motion.spring.snappy,
    reducedMotion = false,
  }: SpringTransformConfig,
): Animated.CompositeAnimation {
  if (reducedMotion) {
    value.setValue(toValue);
    return Animated.parallel([]);
  }

  return Animated.spring(value, {
    damping: spring.damping,
    mass: spring.mass,
    stiffness: spring.stiffness,
    toValue,
    useNativeDriver: motion.useNativeDriver,
  });
}
```

- [ ] **Step 4: run it and watch it pass.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spring-motion.render.test.tsx
```

Expected: `Tests 6 passed`.

- [ ] **Step 5: add the hook the screens will call.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/useSpringPop.ts`:

```ts
import { useEffect, useMemo, useRef } from "react";
import { Animated } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { runSpringTransform } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";

/** How far a control dips before the spring returns it. */
export const SPRING_POP_FROM = 0.94;

/**
 * A control acknowledging that it is now the chosen one.
 *
 * ONE value per ROW, not one per item. Chips and segments are rendered by
 * `.map`, so a hook per item would be a rules-of-hooks violation the moment the
 * member adds a category. The row holds a single value and hands it to
 * whichever item is currently picked; the item losing the selection has nothing
 * to animate, because it is not arriving anywhere.
 *
 * `token` is whatever identifies the current selection — a category name, a
 * filter key, a save counter. The pop fires when that changes to something
 * truthy, and deliberately NOT on mount: the default chip is already picked
 * when the panel opens, and a page that pops as it appears reads as a glitch.
 */
export function useSpringPop(
  token: unknown,
  spring: (typeof motion.spring)[keyof typeof motion.spring] = motion.spring
    .snappy,
) {
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const previous = useRef(token);

  useEffect(() => {
    if (token === previous.current) return;
    previous.current = token;
    // Leaving a selection is not an arrival, and neither is clearing one.
    if (!token) return;

    scale.setValue(SPRING_POP_FROM);
    const flight = runSpringTransform(scale, {
      reducedMotion,
      spring,
      toValue: 1,
    });
    flight.start();
    return () => flight.stop();
  }, [reducedMotion, scale, spring, token]);

  return useMemo(() => ({ transform: [{ scale }] }), [scale]);
}
```

- [ ] **Step 6: typecheck.**

```bash
npm run typecheck -w @gogocash/mobile
```

Expected: exit 0.

- [ ] **Step 7: confirm nothing else that reads this file broke.** `motion-120hz.test.ts:43-52` asserts on `animatedMotion.ts`'s source:

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/motion-120hz.test.ts src/__tests__/motion-spring.test.ts src/__tests__/motion-interaction-parity.test.ts
```

Expected: all pass. The edits are additive; `useNativeDriver: config.useNativeDriver ?? motion.useNativeDriver` is untouched.

- [ ] **Step 8: commit.**

```bash
git add apps/app/src/theme/animatedMotion.ts apps/app/src/theme/useSpringPop.ts apps/app/src/__tests__/spring-motion.render.test.tsx
git commit -m "feat(spend): spend the spring presets on the house Animated path

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 18: ภาพรวม — wire the Overview tab, and prove a moment fires

This is the test the spec claims exists. It mocks `@mobile/lib/haptics`, presses real controls, and asserts both halves: a firing moment fires exactly one verb, and a silent moment fires none.

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-haptic-moments.render.test.tsx`
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx` — imports (after line 87), hook (after line 133), `onSwitchType` (349-358), `onSave` (426-467), segment presses (714, 744), month toggle (1106), month pick (1127), filter presses (1158, 1175, 1192), chip press (883), FAB (1525)

**Interfaces:**
- Consumes: `playHaptic` (Task 1), `useSpringPop` / `AnimatedPressable` (Task 2), `configureStageChange(reducedMotion)` (`theme/stageChange.ts:20`), `useReducedMotion`
- Produces: no new exports

**Verb assignments, and one judgement call.** `segmentChange → selection` for the Expense/Income switch, the All/Income/Expense filter, and the month *pick*. `sheetOpen → impact` for the FAB. `saveLanded → success`, `saveFailed → error`. The judgement call: **opening the month menu fires nothing.** The policy's own rule is "feedback only where something COMMITTED" (`motion.ts:148-150`); opening a menu commits nothing, and a buzz on open followed by a buzz on pick is the double-tap that makes a phone feel cheap. Opening gets *motion* instead — `configureStageChange`, because the menu is in normal flow (`spendStyles.ts:851-857`, no `position: absolute`) and pushes the whole card down when it appears.

- [ ] **Step 1: write the failing test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-haptic-moments.render.test.tsx`. The mock preamble is lifted from `spend-add-sheet.render.test.tsx:24-66`, which is the working shape for mounting this screen:

```tsx
import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The first test in this app that asserts a MOMENT fires a VERB.
 *
 * `motion-haptic-policy.test.ts` could only ever compare strings, because
 * nothing read the table. `haptic-moments.test.ts` proves the reader. This
 * proves the wiring: press the control a member presses, and see the motor
 * the policy names — and, for the moments the policy silences, see nothing.
 *
 * The silent half is the half that rots. Nobody notices a haptic that was
 * never added; everybody notices one that was.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const haptics = vi.hoisted(() => ({
  error: vi.fn(async () => {}),
  impact: vi.fn(async () => {}),
  selection: vi.fn(async () => {}),
  success: vi.fn(async () => {}),
}));
vi.mock("@mobile/lib/haptics", () => ({ haptics }));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend",
  };
});
vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

const spendApi = vi.hoisted(() => ({
  addSpendTx: vi.fn(async () => ({ id: "tx-new" })),
  deleteSpendTx: vi.fn(async () => undefined),
  fetchSpendCategories: vi.fn(async () => [] as unknown[]),
  fetchSpendMonths: vi.fn(async () => [] as unknown[]),
  fetchSpendSummary: vi.fn(async (_month: string) => null as unknown),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({ trackSpendTxAdded: vi.fn() }));

import { CustomerSpendScreen } from "@mobile/screens/CustomerSpendScreen";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { spendMonthLabel } from "@mobile/spend/spendFrontPage";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/** Which motors ran, in no particular order — the assertion every test makes. */
function fired() {
  return Object.entries(haptics)
    .filter(([, fn]) => fn.mock.calls.length > 0)
    .map(([verb]) => verb)
    .sort();
}

function renderOverview() {
  spendApi.fetchSpendSummary.mockImplementation(async (month: string) => ({
    month,
    expense_minor: 123_456,
    income_minor: 20_000,
    pie: [{ category: "Food", amount_minor: 123_456 }],
    pie_in: [],
    tx_count: 1,
    successful_import_count: 0,
  }));
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockReset();
  for (const fn of Object.values(haptics)) fn.mockReset();
  spendApi.addSpendTx.mockResolvedValue({ id: "tx-new" });
  spendApi.fetchSpendCategories.mockResolvedValue([]);
  spendApi.fetchSpendMonths.mockResolvedValue([]);
  spendApi.fetchSpendTxs.mockResolvedValue([]);
  router.push.mockClear();
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("GoGoSpend overview > moments that fire", () => {
  it("given the direction filter changes > then it fires selection, once", async () => {
    renderOverview();

    fireEvent.click(await screen.findByText("Income"));

    expect(fired()).toEqual(["selection"]);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it("given the add button is pressed > then the sheet rises on an impact", async () => {
    renderOverview();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));

    expect(fired()).toEqual(["impact"]);
  });

  it("given the sheet's Expense/Income switch > then it fires selection", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.impact.mockClear();

    // The panel's own switch, inside the sheet — the same words as the filter
    // above, so scope the query to the sheet's copy by picking the second one.
    const switches = await screen.findAllByText("Income");
    fireEvent.click(switches[switches.length - 1]);

    expect(fired()).toEqual(["selection"]);
  });

  it("given a category chip is picked > then it fires selection", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a save lands > then it fires success and never error", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    // #2219: a just-enabled Pressable drops a click sent in the same tick.
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.success).toHaveBeenCalledTimes(1);
    });
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it("given the save fails > then it fires error and never success", async () => {
    renderOverview();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.error).toHaveBeenCalledTimes(1);
    });
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it("given a month is picked > then it fires selection", async () => {
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: "2026-09", expense_minor: 123_456, income_minor: 0 },
      { month: "2026-08", expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel("2026-09", "en")),
    );
    haptics.selection.mockClear();
    fireEvent.click(await screen.findByText(spendMonthLabel("2026-08", "en")));

    expect(fired()).toEqual(["selection"]);
  });
});

describe("GoGoSpend overview > moments the policy silences", () => {
  it("given the month menu is opened > then nothing fires", async () => {
    /*
     * Opening a menu commits nothing. The policy's rule is feedback only where
     * something COMMITTED, and a buzz on open followed by a buzz on pick is the
     * double-tap that makes a phone feel cheap rather than expensive.
     */
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: "2026-09", expense_minor: 123_456, income_minor: 0 },
      { month: "2026-08", expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel("2026-09", "en")),
    );

    expect(fired()).toEqual([]);
  });

  it("given View all navigates away > then nothing fires (motion.haptic.navigate)", async () => {
    renderOverview();

    fireEvent.click(await screen.findByText("View all"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/spend/all");
    });
    expect(fired()).toEqual([]);
  });
});
```

- [ ] **Step 2: run it and watch it fail for the right reason.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-haptic-moments.render.test.tsx
```

Expected: the two "silences" tests PASS immediately (nothing is wired, so nothing fires — that is the honest starting state), and all seven "fire" tests fail with `expected [] to deeply equal [ 'selection' ]` / `expected "spy" to be called 1 times, but got 0 times`. If a *silence* test fails at this point, something already fires there and the survey is wrong — stop and report it.

- [ ] **Step 3: add the imports and the two new hooks.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendScreen.tsx`, after line 87 (`import { createSpendStyles } from "@mobile/spend/spendStyles";`) add:

```ts
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { AnimatedPressable } from "@mobile/theme/animatedMotion";
import { configureStageChange } from "@mobile/theme/stageChange";
import { useSpringPop } from "@mobile/theme/useSpringPop";
```

Then, immediately after line 133 (`const { isAuthed } = useAuthGuardSession();`) add:

```ts
  /*
   * ABOVE the four early returns at 586-589, like every other hook on this
   * screen. The comment at 118-127 records what happens otherwise: the hook
   * count grew on the render where `introSeen` resolved — the render every
   * member reaches — and React threw "Rendered more hooks than during the
   * previous render", so GoGoSpend came up blank.
   */
  const reducedMotion = useReducedMotion();
  const typePop = useSpringPop(txType);
  const filterPop = useSpringPop(summaryFilter);
  const categoryPop = useSpringPop(category);
```

Note the ordering constraint: these three read state declared at lines 136, 138 and 183, so they must sit *below* those `useState` calls rather than at 133. Place the `useReducedMotion()` call at 133 and the three `useSpringPop` calls immediately after line 187 (`const [summary, setSummary] = ...`), still far above the guards.

- [ ] **Step 4: wire the handlers.** Four edits in the callback block:

`onSwitchType` (line 349) — add the verb as the first statement:

```ts
  const onSwitchType = useCallback((next: SpendTxType) => {
    playHaptic("segmentChange");
    // Either segment answers the ring's question, including the one already on.
    setSlipHint((hint) => (hint?.ok ? null : hint));
```

`onSave` (line 426) — the success branch at 452-462 gains the landing, the catch at 463 gains the failure:

```ts
      setMessage({
        text: txType === "expense" ? tc("Saved.") : tc("Money in saved."),
        tone: "good",
      });
      playHaptic("saveLanded");
      /*
       * Closes on success only. ...
       */
      setAddOpen(false);
      void refresh();
    } catch {
      setMessage({ text: tc("Could not save that. Try again."), tone: "bad" });
      playHaptic("saveFailed");
    } finally {
```

Month dropdown toggle (line 1106) — motion, no verb:

```tsx
            onPress={() => {
              // The menu is in normal flow (spendStyles.ts:851), so opening it
              // pushes the whole card down — one native layout pass for the
              // tree, per stageChange.ts. No verb: opening commits nothing.
              configureStageChange(reducedMotion);
              setMonthDropdownOpen((open) => !open);
            }}
```

Month pick (line 1127):

```tsx
                    onPress={() => {
                      playHaptic("segmentChange");
                      configureStageChange(reducedMotion);
                      setSelectedMonth(m.month);
                      setMonthDropdownOpen(false);
                    }}
```

The three filter presses (1158, 1175, 1192) — each becomes, with `"all"` / `"in"` / `"out"` respectively:

```tsx
            onPress={() => {
              playHaptic("segmentChange");
              // Swapping the duo bars for the donut reflows the card beneath.
              configureStageChange(reducedMotion);
              setSummaryFilter("all");
            }}
```

Chip press (line 883):

```tsx
                  onPress={() => {
                    playHaptic("segmentChange");
                    setCategory(name);
                  }}
```

FAB (line 1525):

```tsx
        onPress={() => {
          playHaptic("sheetOpen");
          setAddOpen(true);
        }}
```

- [ ] **Step 5: attach the springs.** Three `Pressable` → `AnimatedPressable` swaps, each taking the row's pop only while it is the chosen one:

- Segment options at lines 711 and 741: `<Pressable` → `<AnimatedPressable`, closing tag `</Pressable>` → `</AnimatedPressable>`, and append to the style array `txType === "expense" ? typePop : null` (and `txType === "income" ? typePop : null` on the second).
- Filter buttons at 1156, 1173, 1190: same swap, appending `summaryFilter === "all" ? filterPop : null` etc.
- Category chip at 880: same swap, appending `picked ? categoryPop : null` after the existing `picked && !look.hue ? styles.chipOnNeutral : null` entry.

Leave the `＋ New` chip (line 920) and the FAB as plain `Pressable`: neither is a selection, and the FAB already hands off to the Modal's own slide.

- [ ] **Step 6: run the new test and watch it pass.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-haptic-moments.render.test.tsx
```

Expected: `Tests 9 passed`. If "given a category chip is picked" fails with `Unable to find an element with the text: Travel`, the starter list changed — read `STARTER_EXPENSE_CATEGORIES` in `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendFrontPage.ts` and use its first non-default entry.

- [ ] **Step 7: run every test that reads this screen, source-string ones included.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-add-sheet.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx src/__tests__/spend-uiux-round.render.test.tsx src/__tests__/spend-cashback-card.render.test.tsx
npm test -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.test.ts src/__tests__/spend-summary-card.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-donut-layout.test.ts src/__tests__/spend-add-panel-date.test.ts src/__tests__/subpage-content-rhythm.test.ts
```

Expected: all pass. The one to watch is `spend-uiux-round.test.ts:87-101`, which slices the source between `style={styles.summaryBody}` and `style={styles.viewAll}` and asserts the slice does **not** contain `setSummaryFilter` or `styles.segmentButton` — the filters must stay outside the navigating Pressable, which this change does not move.

- [ ] **Step 8: typecheck.**

```bash
npm run typecheck -w @gogocash/mobile
```

Expected: exit 0. `AnimatedPressable` accepts `accessibilityRole`, `accessibilityState`, `onPress` and an array `style`; it does **not** accept a function style, and none of these six call sites uses one.

- [ ] **Step 9: commit.**

```bash
git add apps/app/src/screens/CustomerSpendScreen.tsx apps/app/src/__tests__/spend-haptic-moments.render.test.tsx
git commit -m "feat(spend): the overview tab answers the thumb

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 19: รายการ — the Records tab, and the one place overshoot is earned

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — imports (after line 41), hooks (after line 105 and after line 121), `onAdd` (204-241), `onSave` (161-201), month toggle (338), month pick (359), filter press (399), add toggle (478), chip press (513), message (739)
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-haptic-moments.render.test.tsx` (extend)

**Interfaces:** same as Task 3. Additionally consumes `motion.spring.bouncy`.

- [ ] **Step 1: extend the test.** Append to `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-haptic-moments.render.test.tsx` — add `import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";` beside the existing screen import, a renderer, and the block:

```tsx
function renderRecords() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

describe("GoGoSpend records > moments that fire", () => {
  it("given the add panel is opened > then it rises on an impact", async () => {
    renderRecords();

    fireEvent.click(await screen.findByText("＋ Add expense"));

    expect(fired()).toEqual(["impact"]);
  });

  it("given the add panel is cancelled > then nothing fires", async () => {
    /*
     * Closing is not a commit. The policy names `sheetOpen`, not "sheetToggle",
     * and abandoning a half-typed expense is not a moment to celebrate.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Cancel"));

    expect(fired()).toEqual([]);
  });

  it("given the direction filter changes > then it fires selection", async () => {
    renderRecords();

    fireEvent.click(await screen.findByText("Expense"));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a category chip is picked > then it fires selection", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a save lands > then it fires success, and a failure fires error", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.success).toHaveBeenCalledTimes(1);
    });
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it("given a rejected save > then it fires error only", async () => {
    renderRecords();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.error).toHaveBeenCalledTimes(1);
    });
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it("given an amount that is not a number > then nothing fires before the write", async () => {
    /*
     * `onAdd` returns early on a bad amount. A member who typed nothing has
     * committed nothing, so the buzz belongs after the guards, not before.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Save"));

    expect(await screen.findByText("Type an amount first.")).toBeTruthy();
    expect(fired()).toEqual([]);
    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: run it and watch the new block fail.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-haptic-moments.render.test.tsx
```

Expected: the nine Overview tests still pass; of the seven new ones, "cancelled", "amount that is not a number" pass already (nothing fires anywhere yet) and the other five fail with `expected [] to deeply equal [ 'impact' ]` / zero calls.

- [ ] **Step 3: imports and hooks.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, after line 41 (`import { copyToClipboard } from "@mobile/lib/clipboard";`) add:

```ts
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { AnimatedPressable } from "@mobile/theme/animatedMotion";
import { motion } from "@mobile/theme/motion";
import { configureStageChange } from "@mobile/theme/stageChange";
import { useSpringPop } from "@mobile/theme/useSpringPop";
```

After line 105 (`const [message, setMessage] = useState<string | null>(null);`) add:

```ts
  /*
   * A counter, not the message text: two saves in a row produce the same
   * "Saved." string, and a pop that fires only when the words change would
   * skip the second one.
   */
  const [savedCount, setSavedCount] = useState(0);
```

After line 121 (`const [newCategory, setNewCategory] = useState<string>(...)`, closing on line 123) add:

```ts
  const reducedMotion = useReducedMotion();
  const directionPop = useSpringPop(direction);
  const categoryPop = useSpringPop(newCategory);
  /*
   * The one earned overshoot on these three tabs.
   *
   * `motion.spring.bouncy` is rationed by its own doc comment to moments that
   * are genuinely good news — "a save landing" is the example it gives. Every
   * other control here arrives and stops.
   */
  const savedPop = useSpringPop(savedCount, motion.spring.bouncy);
```

Both guards sit at lines 316-319, well below all of these.

- [ ] **Step 4: wire the handlers.**

`onAdd` (line 204) — after the two early-return guards, in the success and catch branches:

```ts
      trackSpendTxAdded("manual");
      setNewAmount("");
      setAdding(false);
      setMessage(tc("Saved."));
      setSavedCount((count) => count + 1);
      playHaptic("saveLanded");
      await refresh();
    } catch {
      setMessage(tc("Could not save that. Try again."));
      playHaptic("saveFailed");
    } finally {
```

`onSave` (line 161, the row editor) — same pair, on `setMessage(tc("Changed."))` (line 192) and its catch (line 194). A row edit is a committed write too.

Add toggle (line 478):

```tsx
          onPress={() => {
            setMessage(null);
            // Opening raises a form; closing abandons one. Only the first is a
            // commitment, so only the first gets a verb.
            if (!adding) playHaptic("sheetOpen");
            configureStageChange(reducedMotion);
            setAdding((open) => !open);
          }}
```

Filter press (line 399):

```tsx
            onPress={() => {
              playHaptic("segmentChange");
              configureStageChange(reducedMotion);
              setDirection(value);
              setOpenId(null);
            }}
```

Month toggle (line 338) — motion only, matching the Overview tab exactly:

```tsx
          onPress={() => {
            configureStageChange(reducedMotion);
            setMonthDropdownOpen((open) => !open);
          }}
```

Month pick (line 359) — `playHaptic("segmentChange"); configureStageChange(reducedMotion);` before the three setters.

Chip press (line 513):

```tsx
                    onPress={() => {
                      playHaptic("segmentChange");
                      setNewCategory(name);
                    }}
```

- [ ] **Step 5: attach the springs.** `Pressable` → `AnimatedPressable` at line 396 (filter, appending `direction === value ? directionPop : null` to the style array) and line 509 (chip, appending `picked ? categoryPop : null`). Then line 739 gains the bouncy landing — swap the plain `Text` for `Animated.Text`, adding `Animated` to the `react-native` import on line 4:

```tsx
      {message ? (
        <Animated.Text style={[styles.empty, savedPop]}>{message}</Animated.Text>
      ) : null}
```

Leave the add toggle, the row rows, and the delete pair as plain `Pressable` — a two-step destructive control that springs is a control that looks playful while arming a delete.

- [ ] **Step 6: run it and watch it pass.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-haptic-moments.render.test.tsx
```

Expected: `Tests 16 passed`.

- [ ] **Step 7: run everything that touches this screen.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.render.test.tsx
npm test -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.test.ts src/__tests__/spend-all-sticky-filters.test.ts src/__tests__/spend-records-list.test.ts src/__tests__/spend-row-second-line.test.ts src/__tests__/spend-direction-bars.test.ts src/__tests__/spend-segment-selected-contrast.test.ts src/__tests__/spend-panel-line-contrast.test.ts
```

Expected: all pass. Two to watch: `spend-uiux-round.test.ts:128-134` slices `onAdd` between `const onAdd` and the `/*\n   * The conversion id` comment and requires `await refresh()` and `trackSpendTxAdded` inside — both survive; and `spend-uiux-round.render.test.tsx:113-160`, which drives the same add flow and must still see exactly one `addSpendTx` call.

- [ ] **Step 8: typecheck, then commit.**

```bash
npm run typecheck -w @gogocash/mobile
git add apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-haptic-moments.render.test.tsx
git commit -m "feat(spend): the records tab answers the thumb, and lands a save

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 20: the guard that stops the policy being routed around

Wiring decays one `haptics.impact()` at a time. The moment one spend call site reaches past `playHaptic` for a verb it liked better, the table is decorative again — and the three `"none"` rows become unenforceable, because a direct call has no moment to silence.

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-motion-adoption.test.ts`
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/motion.ts` (doc comment on lines 121-129 only)

**Interfaces:** consumes the three screen sources and `theme/useSpringPop.ts` as text. Produces nothing.

- [ ] **Step 1: write the guard.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-motion-adoption.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Piece 2 made `motion.haptic` load-bearing on three screens. This keeps it
 * that way.
 *
 * The failure mode is not a missing haptic — nobody ships a buzz by accident.
 * It is a call site reaching past the policy for a verb it preferred, which
 * silently re-opens the two things the policy exists to settle: which moment
 * gets which verb, and which moments get nothing at all. A direct
 * `haptics.impact()` has no moment, so it can never be silenced by the table.
 *
 * Scoped to the three GoGoSpend tabs on purpose. ~20 other screens call the
 * verbs directly (CustomerGoLinkScreen.tsx:436, CustomerSubscriptionScreen.tsx:161,
 * and others); converting them is not this piece's job, and a repo-wide
 * assertion here would either fail on day one or quietly get weakened.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const SPEND_SCREENS = [
  "src/screens/CustomerSpendScreen.tsx",
  "src/screens/CustomerSpendAllScreen.tsx",
] as const;

describe("GoGoSpend motion adoption", () => {
  it.each(SPEND_SCREENS)("%s names moments, never verbs", (file) => {
    const source = read(file);

    expect(source).toContain('from "@mobile/lib/hapticMoment"');
    // The verbs themselves are reachable only through the policy.
    expect(source).not.toMatch(/haptics\.(selection|impact|success|error)\(/);
    expect(source).not.toContain('from "@mobile/lib/haptics"');
    expect(source).not.toContain("expo-haptics");
  });

  it.each(SPEND_SCREENS)("%s fires only moments the policy names", (file) => {
    const source = read(file);
    const moments = [...source.matchAll(/playHaptic\("([a-zA-Z]+)"\)/g)].map(
      (match) => match[1],
    );

    expect(moments.length).toBeGreaterThan(0);
    for (const moment of moments) {
      // Imported lazily so this file stays a pure source read.
      expect(Object.keys(MOMENTS)).toContain(moment);
    }
  });

  it.each(SPEND_SCREENS)(
    "%s reflows through the one shared layout pass",
    (file) => {
      const source = read(file);

      /*
       * stageChange.ts's own rule (#1859): a menu press reflows several
       * siblings at once, and animating any one of them desynchronizes the
       * others. The month menu is in normal flow, so opening it moves the
       * whole card — one LayoutAnimation, not a spring on the menu.
       */
      expect(source).toContain("configureStageChange(reducedMotion)");
    },
  );

  it("the pop hook honours reduced motion rather than each call site", () => {
    const source = read("src/theme/useSpringPop.ts");

    expect(source).toContain("useReducedMotion()");
    expect(source).toContain("runSpringTransform");
    expect(source).toContain("reducedMotion");
    // The dip must never be set for a member who asked for less motion without
    // the snap that follows it in the same construction.
    expect(source).toContain("SPRING_POP_FROM");
  });

  it("overshoot stays rationed to the save landing", () => {
    const all = read("src/screens/CustomerSpendAllScreen.tsx");
    const front = read("src/screens/CustomerSpendScreen.tsx");

    expect(front).not.toContain("motion.spring.bouncy");
    const bouncy = [...all.matchAll(/motion\.spring\.bouncy/g)];
    expect(bouncy).toHaveLength(1);
  });
});
```

Add the import at the top, beside the others: `import { motion } from "@mobile/theme/motion";` and `const MOMENTS = motion.haptic;`.

- [ ] **Step 2: run it and watch it pass on the code Tasks 3–4 already landed.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-motion-adoption.test.ts
```

Expected: `Tests 9 passed`. This guard is written *after* its subject on purpose — it is a regression fence, not a driver, and a fence that passes the moment it is built is the correct result. If "names moments, never verbs" fails, a Task 3/4 edit reached for a verb directly; fix the screen, not the test.

- [ ] **Step 3: prove the fence bites.** Temporarily add `void haptics.impact();` to `onSave` in `CustomerSpendScreen.tsx`, re-run the command above, confirm `expected '…' not to match /haptics\.(selection|impact|success|error)\(/`, then revert the line with a targeted edit (never `git checkout`).

- [ ] **Step 4: correct the one misleading doc comment.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/theme/motion.ts`, replace lines 122-123 of the `spring` comment:

```
   * Physics for reanimated's `withSpring`, which cannot read the bezier
   * easings above — a cubic-bezier has no damping to give it.
```

with:

```
   * Physics for a spring driver — reanimated's `withSpring` and RN's own
   * `Animated.spring`, which read the identical three fields. Neither can use
   * the bezier easings above: a cubic-bezier has no damping to give them.
   *
   * GoGoSpend spends these through `Animated.spring` (theme/animatedMotion.ts),
   * because the spend screens have no reanimated and a second animation system
   * in one screen is worse than a slightly less ergonomic API.
```

- [ ] **Step 5: full sweep before handoff.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile
npm run test:render -w @gogocash/mobile
```

Expected: both suites green. `motion-spring.test.ts` and `motion-haptic-policy.test.ts` are untouched by all five tasks and must still pass — they pin the tokens, these tasks pin their use.

- [ ] **Step 6: commit.**

```bash
git add apps/app/src/__tests__/spend-motion-adoption.test.ts apps/app/src/theme/motion.ts
git commit -m "test(spend): pin the policy as the only route to a verb

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```


---

## Stream E — The เพิ่ม tab's own defects, and touch targets

### Task 21: The import poll strands its job id, and the "still running" message is a dead end

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — constants block 44-51, state 89-98, poll effect 138-170, message JSX 340, secondary-button styles 809-825
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.en.json` — after line 910
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.th.json` — after line 910
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.vi.json` — after line 838
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-import-poll-resume.render.test.tsx`

**Interfaces:**
- Consumes: `fetchSpendImportJob(jobId: string): Promise<SpendImportJob>` where `SpendImportJob = { job_id: string; status: string; mapper?: string | null; error_code?: string | null; row_ok?: number; parsed_sum_minor?: number; duplicate?: boolean }` (`apps/app/src/spend/spendResource.ts:75-83, 179-186`); `enqueueSpendImport(file: Blob, filename: string): Promise<SpendImportJob>` (`:147-155`); `pickSpendImportFile(): Promise<SpendPickedFile>` where `SpendPickedFile = { ok: true; blob: Blob; filename: string } | { ok: false; reason: "canceled" | "too_large" | "unavailable" | "denied" }` (`apps/app/src/spend/pickSpendImportFile.ts:14-23`); `SPEND_IMPORT_STILL_RUNNING` (`apps/app/src/spend/spendImportCopy.ts:31-32`)
- Produces: module constants `IMPORT_POLL_INTERVAL_MS = 1500`, `IMPORT_POLL_TICKS = 20`; new catalog key `spendImportCheckAgain`

**A correction before the work starts.** The survey calls this "polling stops silently and never resumes" and implies `setJobId(null)` is the fix. Verified at lines 138-170: the interval is cleared on every exit path and the effect is keyed on `[jobId, tc]`, so polling never resumes on *any* branch — adding a bare `setJobId(null)` changes nothing a member can see. The inconsistency is real (timeout is the only one of four branches that leaves `jobId` set), and it does have one concrete consequence: `tc` is memoised on the active locale (`apps/app/src/i18n/useCopy.ts:13-22`), so a language switch after the timeout re-runs the effect against a stale id and silently re-arms a fresh 30-second poll, overwriting the very message that was just shown. But the defect a member actually meets is the one the survey did not name: after 30 seconds the screen says "Import is still running. Stay here, or come back in a minute." and then never updates again, even though the job usually lands seconds later. The fix therefore ships both halves — clear `jobId` for consistency, and hand the id to a resume control so the message stops being a dead end. That is also what makes the bug observable in a test.

- [ ] **Step 1: Write the failing render test.**

```tsx
// apps/app/src/__tests__/spend-import-poll-resume.render.test.tsx
import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The import poll used to strand its job.
 *
 * `CustomerSpendImportScreen` polls `/spend/imports/{id}` every 1.5s for 20
 * ticks. Three of the four exits from that loop cleared `jobId`; the timeout
 * did not — it cleared the interval, said "still running", and left the id
 * sitting in the state the effect is keyed on. Two faults, both pinned here:
 *
 *   · the member is told the import is still going and given nothing to do
 *     about it, on a screen that will never update again by itself
 *   · `tc` is memoised on the locale, so switching language after the timeout
 *     re-runs the effect against the stale id and re-arms a whole 30-second
 *     poll for work that finished long ago
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend/import",
  };
});

vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

const spendApi = vi.hoisted(() => ({
  autologCashbackPurchases: vi.fn(async () => ({ added: 0, skipped: 0 })),
  enqueueSpendImport: vi.fn(async () => ({
    job_id: "job-1",
    status: "queued",
  })),
  fetchSpendBankLinkStatus: vi.fn(async () => ({ available: false })),
  fetchSpendImportJob: vi.fn(async () => ({
    job_id: "job-1",
    status: "running",
  })),
  startSpendBankLink: vi.fn(async () => ({ connect_url: "https://x.test" })),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendImportStarted: vi.fn(),
  trackSpendTxAdded: vi.fn(),
}));

const picker = vi.hoisted(() => ({
  pickSpendImportFile: vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["a,b\n1,2\n"]),
    filename: "export.csv",
  })),
}));
vi.mock("@mobile/spend/pickSpendImportFile", () => picker);

import { CustomerSpendImportScreen } from "@mobile/screens/CustomerSpendImportScreen";
import { SPEND_IMPORT_STILL_RUNNING } from "@mobile/spend/spendImportCopy";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/** 20 ticks at 1.5s — the whole fast poll, in one advance. */
const WHOLE_POLL_MS = 20 * 1500;

function renderImportPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendImportScreen)),
    ),
  );
}

/** Start an import and run the fast poll out with the job still running. */
async function importUntilTimeout() {
  renderImportPage();
  fireEvent.click(await screen.findByText("Upload your file"));
  // A Pressable that has just become enabled drops a click sent in the same
  // tick under loop contention (#2219) — let the tree settle first.
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WHOLE_POLL_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  spendApi.fetchSpendImportJob.mockResolvedValue({
    job_id: "job-1",
    status: "running",
  });
  spendApi.enqueueSpendImport.mockResolvedValue({
    job_id: "job-1",
    status: "queued",
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("GoGoSpend import > the poll's timeout is not a dead end", () => {
  it("given the fast poll runs out > then it offers a way to ask again", async () => {
    await importUntilTimeout();

    expect(screen.getByText(SPEND_IMPORT_STILL_RUNNING)).toBeTruthy();
    // The message is a statement; this is the thing to do about it.
    expect(screen.getByText("Check again")).toBeTruthy();
  });

  it("given the member asks again > then a finished job is reported", async () => {
    await importUntilTimeout();

    spendApi.fetchSpendImportJob.mockResolvedValue({
      job_id: "job-1",
      status: "succeeded",
    });
    fireEvent.click(screen.getByText("Check again"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(
      screen.getByText("Import finished. Your numbers are up to date."),
    ).toBeTruthy();
  });

  it("given the poll timed out > then it does not keep polling on its own", async () => {
    await importUntilTimeout();

    const afterTimeout = spendApi.fetchSpendImportJob.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WHOLE_POLL_MS);
    });

    // The id is handed to the resume control, not left in the state the effect
    // is keyed on — nothing re-arms the loop behind the member's back.
    expect(spendApi.fetchSpendImportJob.mock.calls.length).toBe(afterTimeout);
  });
});
```

- [ ] **Step 2: Run it and watch it fail for the right reason.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-import-poll-resume.render.test.tsx
```

Expected: the first two tests fail with `TestingLibraryElementError: Unable to find an element with the text: Check again`. The third test passes today (the interval really is cleared) and must keep passing — it is the regression guard on the fix, not the proof of the bug.

- [ ] **Step 3: Add the copy key to all three catalogs.**

In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.en.json`, directly after the `"spendImportStillRunning"` line (910):

```json
  "spendImportCheckAgain": "Check again",
```

In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.th.json`, directly after its `"spendImportStillRunning"` line (910):

```json
  "spendImportCheckAgain": "ตรวจสอบอีกครั้ง",
```

In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/messages/mobile-overlay.vi.json`, directly after its `"spendImportStillRunning"` line (838):

```json
  "spendImportCheckAgain": "Kiểm tra lại",
```

- [ ] **Step 4: Name the poll's two numbers.** In `CustomerSpendImportScreen.tsx`, after the `BANK_ROW_SEAM` constant (line 51), add:

```tsx
/**
 * The import poll, in the two numbers that decide it.
 *
 * 20 ticks at 1.5s is thirty seconds of asking. Named because the resume
 * control, the comment above it and the test all have to agree with the loop.
 */
const IMPORT_POLL_INTERVAL_MS = 1500;
const IMPORT_POLL_TICKS = 20;
```

- [ ] **Step 5: Hold the stranded id in its own state.** After the `jobId` state at line 91, add:

```tsx
  /*
   * The job the fast poll gave up on, kept apart from `jobId`.
   *
   * `jobId` is what the poll effect is keyed on, so anything left in it is a
   * live instruction to poll. A job that timed out is not that — it is a job
   * the member may want to ask about again, which is a different thing and
   * gets a different box.
   */
  const [stalledJobId, setStalledJobId] = useState<string | null>(null);
```

- [ ] **Step 6: Fix the timeout branch.** Replace the poll effect body at lines 142-165 (`const timer = setInterval(...)` through `}, 1500);`) with:

```tsx
    const timer = setInterval(() => {
      ticks += 1;
      void fetchSpendImportJob(jobId)
        .then((job) => {
          if (cancelled) return;
          if (job.status === "succeeded") {
            setJobId(null);
            setMessage(tc("Import finished. Your numbers are up to date."));
          } else if (job.status === "failed") {
            setJobId(null);
            setMessage(tc(spendImportUserMessage(job.error_code)));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setJobId(null);
            setMessage(tc(spendImportUserMessage()));
          }
        });
      if (ticks >= IMPORT_POLL_TICKS) {
        clearInterval(timer);
        if (!cancelled) {
          /*
           * Hand the id over rather than drop it, and clear `jobId` the way
           * the three branches above do.
           *
           * This branch used to leave `jobId` set. The interval was gone, so
           * nothing polled — but the effect is keyed on `[jobId, tc]`, and
           * `tc` changes identity when the member switches language. A switch
           * after the timeout therefore re-armed a full thirty seconds of
           * polling against a job that had usually finished, and overwrote
           * this message while doing it.
           */
          setStalledJobId(jobId);
          setJobId(null);
          setMessage(tc(SPEND_IMPORT_STILL_RUNNING));
        }
      }
    }, IMPORT_POLL_INTERVAL_MS);
```

- [ ] **Step 7: Add the resume handler.** After the `onAutolog` callback (ends line 229), add:

```tsx
  /*
   * The one thing to do about "still running": ask again.
   *
   * Putting the id back into `jobId` re-arms the same effect with a fresh tick
   * count, so the member gets another thirty seconds of asking for one tap —
   * rather than the page they were told to stay on never changing again.
   */
  const onCheckAgain = useCallback(() => {
    if (!stalledJobId) return;
    setMessage(null);
    setJobId(stalledJobId);
    setStalledJobId(null);
  }, [stalledJobId]);
```

- [ ] **Step 8: Render the control.** Replace line 340 with:

```tsx
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {stalledJobId ? (
        <Pressable
          accessibilityRole="button"
          onPress={onCheckAgain}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryLabel}>{tc("Check again")}</Text>
        </Pressable>
      ) : null}
```

(Task 5 converts this `style` to the `({ pressed })` form along with every other Pressable on the screen; leave it static here so this task's diff stays about the poll.)

- [ ] **Step 9: Run the test and see it pass.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-import-poll-resume.render.test.tsx
```

Expected: `Test Files  1 passed (1)` / `Tests  3 passed (3)`.

- [ ] **Step 10: Prove the new copy is translated.** Append to the last `describe` in the new test file:

```tsx
  it.each(["th", "vi"] as const)(
    "given locale %s > then the resume control is translated",
    (locale) => {
      expect(translateCopy("Check again", locale)).not.toBe("Check again");
    },
  );
```

and add the import at the top, beside the other `@mobile` imports:

```tsx
import { translateCopy } from "@mobile/i18n/messages";
```

Then re-run the command from step 9. Expected: `Tests  5 passed (5)`.

- [ ] **Step 11: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/messages/mobile-overlay.en.json apps/app/src/messages/mobile-overlay.th.json apps/app/src/messages/mobile-overlay.vi.json apps/app/src/__tests__/spend-import-poll-resume.render.test.tsx
git commit -m "$(cat <<'EOF'
fix(spend): give the import poll's timeout somewhere to go

The fast poll gave up after thirty seconds, said "still running", and left
its job id in the state the effect is keyed on. Nothing polled after that,
so the page the member was told to stay on never changed again; and because
`tc` changes identity on a language switch, switching language re-armed a
whole fresh poll against a job that had already finished.

The timeout now clears `jobId` like the other three branches do, hands the
id to a resume control, and offers "Check again".

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 22: One treatment for a brand mark, at a size that can be read

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — constants 47-51, option JSX 437-441, `shelfSlot` 535-541, `shelfMore` 555-571, `selectOption` 610-621, `selectOptionSlot` 623-632, `selectOptionCode` 633-637, `bankSlot` 737-748
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendImportApps.ts` — doc comment 8-12
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-add-tab-marks.test.ts`

**Interfaces:**
- Consumes: `brandMarkFill(hue: string): string` (`apps/app/src/spend/brandMark.ts:41-50`) — the fill that keeps a white monogram at 4.5:1; `radii.sm = 8` (`apps/app/src/theme/tokens.ts:12`); `typography.caption = 12` (`:45`)
- Produces: module constants `BRAND_SLOT_RADIUS = 14`, `SELECT_OPTION_SLOT = 36` in `CustomerSpendImportScreen.tsx`

**Corrections to the survey, both verified.**

1. *"three-letter brand monogram"* — wrong for this row. The import apps' codes are **four** letters: `MEOW`, `SPND`, `MNYL` (`apps/app/src/spend/spendImportApps.ts:45,57,69`), and the type's own doc calls them "Four-letter stand-in" (`:8-12`). Only `SPEND_BANKS` is three (`KBK`, `SCB`, `BAY`, `BBL`, `KTB` — `apps/app/src/spend/spendFrontPage.ts:217-221`). This changes the fix: four glyphs at a legible size will not fit a 24pt box at all, so the slot has to grow, not just the type.
2. *"8pt is below every other size in the app (smallest neighbour 11)"* — the conclusion is right, the evidence is not. `fontSize: 8` is genuinely unique across `apps/app/src` (one occurrence), but it is not true that 11 is the next size up app-wide: `fontSize: 9` appears four times, `9.5` twice, `10` fourteen times. 11 *is* the smallest neighbour **inside this file** and, checked across `apps/app/src/spend/` plus all three `CustomerSpend*.tsx` screens, `fontSize: 8` is the only literal under 11 on the entire GoGoSpend surface. That is what the floor test in Task 7 can honestly pin — an app-wide "nothing under 11" assertion would fail on twenty existing lines.
3. The survey's claim 2 checks out exactly. Lines 525-534 are the `shelfSlot` comment, and they do document this treatment as a removed mistake, naming the literal: *"It used to be the bank tile's opposite: a white box with a coloured mark and a hairline… and that literal `"#FFFFFF"` never adapted, so the dark theme drew a stark white square."* The select option at 623-632 is that exact removed treatment, still standing eighty lines below the note explaining why it went.

- [ ] **Step 1: Write the failing pins.**

```ts
// apps/app/src/__tests__/spend-add-tab-marks.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SPEND_IMPORT_APPS } from "@mobile/spend/spendImportApps";

/*
 * The เพิ่ม tab draws a brand monogram in three places: the shelf, the bank
 * row, and the select's option list. The first two were brought onto one
 * treatment on 2026-09-11; the third was missed, and kept the white box with
 * coloured lettering that `shelfSlot`'s own comment records as a mistake — at
 * `fontSize: 8`, the smallest type on the whole GoGoSpend surface.
 *
 * happy-dom has no font metrics, so no mounted test can prove a glyph fits its
 * box. These read the source, like the #2630 amount-field pin above them.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/** One entry of a `StyleSheet.create` object, by name. */
function styleBlock(source: string, name: string) {
  const opensAt = source.indexOf(`    ${name}: {`);
  expect(opensAt, `${name} is missing`).toBeGreaterThan(-1);
  const closesAt = source.indexOf("\n    },", opensAt);
  return source.slice(opensAt, closesAt);
}

const IMPORT = "src/screens/CustomerSpendImportScreen.tsx";
const importScreen = read(IMPORT);

/** The smallest type anywhere on GoGoSpend. Below this nothing is readable. */
const TYPE_FLOOR = 11;

describe("GoGoSpend add tab > one brand mark, drawn one way", () => {
  it("fills the option tile with the brand, like the shelf and the bank row", () => {
    const slot = styleBlock(importScreen, "selectOptionSlot");
    // The exact treatment `shelfSlot`'s comment records as removed.
    expect(slot).not.toContain('backgroundColor: "#FFFFFF"');
    expect(slot).not.toContain("borderColor: colors.border");
    expect(importScreen).toContain(
      "styles.selectOptionSlot,\n                    { backgroundColor: brandMarkFill(app.hue) },",
    );
  });

  it("puts the mark on it in white, not in the brand's own hue", () => {
    expect(styleBlock(importScreen, "selectOptionCode")).toContain(
      'color: "#FFFFFF"',
    );
    expect(importScreen).not.toContain("{ color: app.hue }");
  });

  it("draws no type below the floor the rest of GoGoSpend keeps", () => {
    for (const [, size] of importScreen.matchAll(/fontSize: (\d+(?:\.\d+)?)/g)) {
      expect(Number(size), `fontSize: ${size}`).toBeGreaterThanOrEqual(
        TYPE_FLOOR,
      );
    }
  });

  it("gives the tile room for the four letters it has to hold", () => {
    // MEOW, SPND, MNYL — four glyphs, not the banks' three.
    for (const app of SPEND_IMPORT_APPS) {
      expect(app.code.length, app.name).toBe(4);
    }
    expect(importScreen).toContain("const SELECT_OPTION_SLOT = 36;");
    expect(styleBlock(importScreen, "selectOptionSlot")).toContain(
      "height: SELECT_OPTION_SLOT,",
    );
  });
});
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: all four fail. The first with `expected '…backgroundColor: "#FFFFFF"…' not to contain 'backgroundColor: "#FFFFFF"'`; the third with `AssertionError: fontSize: 8: expected 8 to be greater than or equal to 11`.

- [ ] **Step 3: Name the slot size.** In `CustomerSpendImportScreen.tsx`, after `SHELF_SLOT` (line 48), add:

```tsx
/**
 * The same tile, shrunk to sit in a list row.
 *
 * 36 is set by what it has to hold, not by taste: the app codes are four
 * glyphs (`MEOW`, `SPND`, `MNYL`), which at `typography.caption` with 0.3
 * tracking measure roughly 31pt. 36 leaves that a couple of points either
 * side. happy-dom has no font metrics, so only a device can confirm it — the
 * same limit `amountInput` records for #2630.
 */
const SELECT_OPTION_SLOT = 36;
```

- [ ] **Step 4: Put the brand fill on the option tile.** Replace lines 437-441 with:

```tsx
                <View
                  style={[
                    styles.selectOptionSlot,
                    { backgroundColor: brandMarkFill(app.hue) },
                  ]}
                >
                  <Text style={styles.selectOptionCode}>{app.code}</Text>
                </View>
```

- [ ] **Step 5: Rewrite the two style blocks.** Replace lines 623-637 (`selectOptionSlot` and `selectOptionCode`) with:

```tsx
    /*
     * The shelf tile at list size — the same decision, not a second one.
     *
     * It was the white box with a coloured mark and a hairline that the
     * `shelfSlot` note above records as removed, and it kept that literal
     * `"#FFFFFF"` too: on the dark theme the menu drew three stark white
     * squares. The fill is set per row in the markup because it depends on the
     * brand, and `brandMarkFill` darkens only the two hues that cannot carry
     * white.
     */
    selectOptionSlot: {
      alignItems: "center",
      borderRadius: radii.sm,
      height: SELECT_OPTION_SLOT,
      justifyContent: "center",
      width: SELECT_OPTION_SLOT,
    },
    /*
     * `shelfCode` at list size. It was 8pt — the smallest type in the entire
     * app, and the same four letters this file draws at 13 twice elsewhere.
     */
    selectOptionCode: {
      color: "#FFFFFF",
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
      letterSpacing: 0.3,
    },
```

- [ ] **Step 6: Let the row breathe around the taller tile.** In `selectOption` (lines 610-621), change `paddingVertical: 10,` to:

```tsx
      // 36pt tile + 6 either side = 48, clear of the 44 floor.
      paddingVertical: spacing.xs,
```

- [ ] **Step 7: Correct the stale type doc.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/spend/spendImportApps.ts`, replace the `code` doc at lines 8-12 with:

```ts
  /**
   * Four-letter stand-in on the brand-filled tile, until the real logo art
   * lands. Deliberately not a lookalike — nobody should mistake it for the
   * app's mark. ("on the white tile" until 2026-09-11: the white box went when
   * the shelf and the bank row came onto one treatment.)
   */
```

- [ ] **Step 8: Run the pins and see them pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: `Tests  4 passed (4)`.

- [ ] **Step 9: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/spend/spendImportApps.ts apps/app/src/__tests__/spend-add-tab-marks.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): draw the option tile the way the shelf already does

The select's option list kept the white box with a coloured mark that
`shelfSlot`'s own comment records as removed — literal "#FFFFFF" and all,
so the dark theme drew three stark white squares — and set its four-letter
code at 8pt, the smallest type in the app and the same letters this file
draws at 13 twice elsewhere.

One treatment now: brand fill, white mark, a tile with room for the glyphs.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 23: One radius for one family of tiles

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — constants after 48, `shelfSlot` 537, `shelfMore` 568, `bankSlot` 744
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-add-tab-marks.test.ts`

**Interfaces:** Produces module constant `BRAND_SLOT_RADIUS = 14`. Consumes nothing new.

**One correction.** The survey says shelfMore, shelfSlot and bankSlot are "at the identical 67pt size, in the same row". Two thirds right. `shelfSlot` (535-541) and `shelfMore` (555-571) are both `SHELF_SLOT` = 67 and sit in the same `shelf` row — that is the visible drift, 12 against 14 at the same size, side by side. `bankSlot` (737-748) is **not** 67pt and is **not** in that row: it has `alignSelf: "stretch"` and `aspectRatio: 1`, so it is as wide as one of five flexed columns (its own comment records ~49 on the narrowest phone) and it lives in the bank card above. It shares the radius, not the size. Unifying is still right — three tiles, one family, one number — but the justification is "same treatment", not "same box".

- [ ] **Step 1: Add the failing pin.** Append to the last `describe` in `spend-add-tab-marks.test.ts`:

```ts
  it("rounds every brand tile by the same number", () => {
    /*
     * `shelfMore` shipped at 12 while `shelfSlot` beside it shipped at 14, at
     * the identical 67pt — visible drift in a single row. `bankSlot` is a
     * different size (it stretches to a fifth of the card) but the same
     * treatment, so it takes the same corner.
     */
    expect(importScreen).toContain("const BRAND_SLOT_RADIUS = 14;");
    for (const name of ["shelfSlot", "shelfMore", "bankSlot"]) {
      expect(styleBlock(importScreen, name), name).toContain(
        "borderRadius: BRAND_SLOT_RADIUS,",
      );
    }
  });

  it("leaves no bare corner number behind to drift again", () => {
    for (const [line] of importScreen.matchAll(/borderRadius: \d+.*/g)) {
      expect(line).toBe("borderRadius: 14,");
    }
  });
```

(The second pin passes only once the constant declaration is the single remaining `borderRadius: <number>` literal — every style block references `BRAND_SLOT_RADIUS` or a `radii` token.)

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: `AssertionError: expected '…' to contain 'const BRAND_SLOT_RADIUS = 14;'`, then on the second pin `expected 'borderRadius: 12,' to be 'borderRadius: 14,'`.

- [ ] **Step 3: Name the radius.** In `CustomerSpendImportScreen.tsx`, after `SELECT_OPTION_SLOT` (added in Task 2), add:

```tsx
/**
 * The corner every brand tile takes — shelf, counter, bank.
 *
 * They are three sizes (67, 67, and a fifth of the card) but one treatment,
 * and the counter had quietly shipped at 12 next to the shelf's 14 at exactly
 * the same 67pt. One number, so the next tile cannot drift off on its own.
 */
const BRAND_SLOT_RADIUS = 14;
```

- [ ] **Step 4: Point the three tiles at it.** In `shelfSlot` (line 537) and `bankSlot` (line 744) replace `borderRadius: 14,` with `borderRadius: BRAND_SLOT_RADIUS,`. In `shelfMore` (line 568) replace `borderRadius: 12,` with `borderRadius: BRAND_SLOT_RADIUS,`.

- [ ] **Step 5: Run the pins and see them pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: `Tests  6 passed (6)`.

- [ ] **Step 6: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/__tests__/spend-add-tab-marks.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): one corner for the brand tiles

The "+N" counter shipped at borderRadius 12 beside a shelf tile at 14, at
the identical 67pt in the same row. Three tiles, one treatment, one named
number — and a pin so the fourth cannot drift.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 24: The select bar that is always chosen — make the doc true

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — doc comment 344-354, select bar JSX 409-415, `selectBar` 584-594, `selectBarChosen` 595-597
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-add-tab-marks.test.ts`

**Interfaces:** none changed. `selectBarChosen` is deleted; `selectBar` absorbs `borderColor: colors.primary`.

**The decision, and the evidence behind it.** The survey's finding is exactly right and I verified every leg: `appId` is seeded with `SPEND_IMPORT_APPS[0].id` (line 368) and the only writer is `setAppId(app.id)` from the option list (line 433), so it is never empty; `chosen` falls back to `SPEND_IMPORT_APPS[0]` anyway (369-370); the bar therefore always renders `[styles.selectBar, styles.selectBarChosen]` (line 414); `selectBar`'s own `borderColor: colors.controlLine` (586) is overwritten on every render and is dead; and the doc at 349-351 promises "same 1.5pt frame that turns green once something is chosen" — a transition that cannot occur.

**Make the doc true, not the behaviour.** The original this was copied from, `MoneyActionSelect`, takes `value: string | null`, renders a `selectPlaceholder` when nothing is chosen, and only then does the green frame mean something (`CustomerMoneyActionScreen.tsx:352-373, 405-421, 3578-3586`). Reproducing that here would mean seeding `appId` to `null` — and the card renders `chosen.theirSteps`, `chosen.whereLabel`, `chosen.note` and the final step unconditionally (lines 458-496). An unchosen state would have to blank all of it, so a member arriving at "Move your history" would meet an empty card and a placeholder where the steps used to be. That is a product regression in service of a comment, on a picker whose default (MeowJot) is the one most members want.

Keep the green. The state it signals — *this select has a value* — is true here, permanently. What is wrong is a conditional that can never be false, a dead border colour, and a comment describing a transition. Fix all three: one style, one border, and a comment that says the default is pre-chosen on purpose.

- [ ] **Step 1: Add the failing pins.** Append to `spend-add-tab-marks.test.ts`:

```ts
describe("GoGoSpend add tab > the select bar tells the truth about itself", () => {
  it("carries one frame, because a value is always chosen", () => {
    // `appId` is seeded with the first app and can never be emptied, so the
    // "chosen" variant was applied on every render and the base border colour
    // underneath it was never once drawn.
    expect(importScreen).not.toContain("selectBarChosen");
    expect(importScreen).toContain("style={styles.selectBar}");
    const bar = styleBlock(importScreen, "selectBar");
    expect(bar).toContain("borderColor: colors.primary,");
    expect(bar).not.toContain("colors.controlLine");
  });

  it("does not describe a transition it cannot make", () => {
    expect(importScreen).not.toContain("turns green once something is chosen");
  });

  it("still seeds a default, which is the reason the frame is green", () => {
    expect(importScreen).toContain("useState(SPEND_IMPORT_APPS[0].id)");
  });
});
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: `expected '…' not to contain 'selectBarChosen'` and `expected '…' not to contain 'turns green once something is chosen'`.

- [ ] **Step 3: Rewrite the doc comment.** Replace lines 349-353 (the `MoneyActionSelect` paragraph) with:

```
 * The select mirrors `MoneyActionSelect` on Add withdrawal method: same bar,
 * same 1.5pt frame, same list opening in place rather than over the page. It
 * is copied rather than imported because that one is private to its screen;
 * pulling it out into a shared component would edit the withdraw flow, which
 * is a separate change to ask for.
 *
 * One thing is deliberately NOT copied. `MoneyActionSelect` takes a nullable
 * value and greens its frame when one arrives; here `appId` is seeded with the
 * first app and has no way back to empty, because the card below draws that
 * app's steps and would otherwise open blank. So the frame is green from the
 * first paint — the state it reports, "something is chosen", is simply always
 * true. It was written as a conditional that could never be false, over a base
 * border colour that was never once drawn.
```

- [ ] **Step 4: Collapse the two styles.** Replace lines 584-597 (`selectBar` and `selectBarChosen`) with:

```tsx
    selectBar: {
      alignItems: "center",
      // Green from the first paint — see the ImportPicker note. This was
      // `colors.controlLine` under a "chosen" variant that always applied.
      borderColor: colors.primary,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: CONTROL_HEIGHT,
      overflow: "hidden",
      paddingHorizontal: spacing.md,
    },
```

- [ ] **Step 5: Simplify the JSX.** Replace line 414 with:

```tsx
          style={styles.selectBar}
```

(Task 5 gives this Pressable its `({ pressed })` form; leave it a plain value here.)

- [ ] **Step 6: Run the pins and see them pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts
```

Expected: `Tests  9 passed (9)`.

- [ ] **Step 7: Typecheck, since a style key was deleted.**

```bash
npm run typecheck -w @gogocash/mobile
```

Expected: no output and exit 0. A stray `styles.selectBarChosen` anywhere would surface here as `Property 'selectBarChosen' does not exist`.

- [ ] **Step 8: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/__tests__/spend-add-tab-marks.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): stop describing a select state that cannot happen

`appId` is seeded with the first app and has no way back to empty, so the
bar always rendered [selectBar, selectBarChosen]: the "chosen" conditional
could never be false and selectBar's own controlLine border was never once
drawn. The doc promised a frame that "turns green once something is chosen".

Kept the green — a value really is always chosen — and made the code and the
comment say so. Seeding null instead would have opened the card blank.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 25: Disabled and pressed states, on both tabs

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendImportScreen.tsx` — constants after 51, Pressables at 275-301 / 326-337 / 340-350 (Task 1's resume button) / 408-421 / 496-505, styles near 809
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — constants after 45, Pressables at 547-553 / 706-715 / 716-730, styles near 1155
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-control-states.test.ts`

**Interfaces:** Produces, in both files: `DISABLED_OPACITY = 0.4`, `PRESSED_OPACITY = 0.7`, and style keys `controlDisabled`, `controlPressed`.

**Confirmed, with exact lines.** Import screen: `disabled={busy}` at 282 (bank tile, `style={styles.bankColumn}`), 331 (autolog, `styles.secondaryButton`), 501 (upload, `styles.primaryButton`) — every one a static style value, no `({ pressed })` form anywhere in the file. All screen: 549 (`styles.primaryButton`), 709 (`styles.primaryButton`), 723 (`styles.deleteButton`) — same. During an in-flight import the five bank tiles and both buttons look fully live and eat taps.

**One thing the survey missed, same class:** neither screen gives *any* Pressable a pressed state, disabled or not. On native a bare `Pressable` has no default feedback at all, so the month dropdown, the segment filters, the category chips, the record rows and the select bar are all inert under a finger. The fix is one pair of styles used by every Pressable on both screens, not a special case for the six disabled ones.

**On the verification limit, stated up front:** react-native-web compiles styles into injected CSS classes, so a happy-dom assertion on a disabled button's computed opacity is fragile and would test RNW's class machinery rather than this change. This is pinned by reading the source — the same choice `spend-uiux-round.test.ts` makes for the #2630 amount-field line box, for the same stated reason. A device pass is the only real proof of the look.

- [ ] **Step 1: Write the failing pins.**

```ts
// apps/app/src/__tests__/spend-control-states.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Nothing on the two GoGoSpend sub-tabs answered a finger.
 *
 * Six Pressables took `disabled={busy}` and not one had a style that responded
 * to it: during an in-flight import the upload button, the cashback button and
 * all five bank tiles looked fully live and silently swallowed every tap. No
 * Pressable on either screen had a pressed state either — on native a bare
 * Pressable gives none by default — so the month menu, the filters, the chips
 * and the record rows were equally inert.
 *
 * react-native-web compiles styles into injected CSS classes, so asserting a
 * computed opacity in happy-dom would test RNW rather than this change. Read
 * the source, like the #2630 line-box pin.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const SCREENS = {
  "รายการ (records)": "src/screens/CustomerSpendAllScreen.tsx",
  "เพิ่ม (add)": "src/screens/CustomerSpendImportScreen.tsx",
} as const;

describe.each(Object.entries(SCREENS))(
  "GoGoSpend %s > a control says whether it will answer",
  (_name, file) => {
    const source = read(file);

    it("declares the two states once", () => {
      expect(source).toContain("const DISABLED_OPACITY = 0.4;");
      expect(source).toContain("const PRESSED_OPACITY = 0.7;");
      expect(source).toContain("controlDisabled: { opacity: DISABLED_OPACITY }");
      expect(source).toContain("controlPressed: { opacity: PRESSED_OPACITY }");
    });

    it("gives every Pressable the pressed form, not a static style", () => {
      // `style={styles.x}` on a Pressable can never react to a touch.
      const staticStyles = [
        ...source.matchAll(/style=\{styles\.[A-Za-z]+\}/g),
      ].map(([match]) => match);
      const pressables = source.split("<Pressable").slice(1);
      for (const pressable of pressables) {
        const head = pressable.slice(0, pressable.indexOf(">"));
        expect(head, head.trim()).toContain("style={({ pressed })");
      }
      // And none of the survivors belongs to one.
      expect(staticStyles.every((s) => !s.includes("Button"))).toBe(true);
    });

    it("dims whatever it has just disabled", () => {
      const pressables = source.split("<Pressable").slice(1);
      for (const pressable of pressables) {
        const head = pressable.slice(0, pressable.indexOf(">"));
        if (!head.includes("disabled={busy}")) continue;
        expect(head, head.trim()).toContain("busy && styles.controlDisabled");
      }
    });
  },
);
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-control-states.test.ts
```

Expected: six failures (three per screen), the first being `expected '…' to contain 'const DISABLED_OPACITY = 0.4;'` and the second `expected '…accessibilityRole="button"…' to contain 'style={({ pressed })'`.

- [ ] **Step 3: Declare the two states in the import screen.** In `CustomerSpendImportScreen.tsx`, after `BANK_ROW_SEAM` (line 51) and the Task 1 poll constants, add:

```tsx
/**
 * A control that will not answer has to say so before the tap, not after.
 *
 * Every action on this page takes `disabled={busy}` and, until now, nothing in
 * the styles responded: through a whole in-flight import the upload button and
 * the five bank tiles looked live and ate the taps.
 */
const DISABLED_OPACITY = 0.4;

/** Touch feedback. A bare Pressable gives none on native. */
const PRESSED_OPACITY = 0.7;
```

- [ ] **Step 4: Add the two styles to the import screen.** In `createStyles`, immediately before `primaryButton` (line 796), add:

```tsx
    controlDisabled: { opacity: DISABLED_OPACITY },
    controlPressed: { opacity: PRESSED_OPACITY },
```

- [ ] **Step 5: Convert the import screen's five Pressables.** Replace line 283 with:

```tsx
              style={({ pressed }) => [
                styles.bankColumn,
                busy && styles.controlDisabled,
                pressed && !busy && styles.controlPressed,
              ]}
```

Replace line 332 with:

```tsx
          style={({ pressed }) => [
            styles.secondaryButton,
            busy && styles.controlDisabled,
            pressed && !busy && styles.controlPressed,
          ]}
```

Replace line 502 with:

```tsx
        style={({ pressed }) => [
          styles.primaryButton,
          busy && styles.controlDisabled,
          pressed && !busy && styles.controlPressed,
        ]}
```

Replace the select bar's `style={styles.selectBar}` (from Task 4, line 414) with:

```tsx
          style={({ pressed }) => [
            styles.selectBar,
            pressed && styles.controlPressed,
          ]}
```

Replace the `style={styles.secondaryButton}` on Task 1's "Check again" button with:

```tsx
          style={({ pressed }) => [
            styles.secondaryButton,
            pressed && styles.controlPressed,
          ]}
```

And the option rows (lines 435-438), which already take an array:

```tsx
                style={({ pressed }) => [
                  styles.selectOption,
                  app.id === chosen.id ? styles.selectOptionPicked : null,
                  pressed && styles.controlPressed,
                ]}
```

- [ ] **Step 6: Declare the two states in the records screen.** In `CustomerSpendAllScreen.tsx`, after `CONTROL_HEIGHT` (line 45), add the identical block:

```tsx
/**
 * A control that will not answer has to say so before the tap, not after.
 *
 * Save, Save changes and Delete all take `disabled={busy}` and nothing in the
 * styles responded, so a save in flight left three live-looking buttons that
 * swallowed every tap.
 */
const DISABLED_OPACITY = 0.4;

/** Touch feedback. A bare Pressable gives none on native. */
const PRESSED_OPACITY = 0.7;
```

- [ ] **Step 7: Add the two styles to the records screen.** In its `createStyles`, immediately before `primaryButton` (line 1153), add:

```tsx
    controlDisabled: { opacity: DISABLED_OPACITY },
    controlPressed: { opacity: PRESSED_OPACITY },
```

- [ ] **Step 8: Convert the records screen's Pressables.** Replace line 551 with:

```tsx
              style={({ pressed }) => [
                styles.primaryButton,
                busy && styles.controlDisabled,
                pressed && !busy && styles.controlPressed,
              ]}
```

Replace line 710 with the same block indented to match, and line 724 with:

```tsx
                      style={({ pressed }) => [
                        styles.deleteButton,
                        busy && styles.controlDisabled,
                        pressed && !busy && styles.controlPressed,
                      ]}
```

Then the four Pressables with no `disabled` — the month dropdown (line 339), the month menu item (364-367), the segment button (400-403), the category chip (513-516, already an array) and the record row (586) — each gain `pressed && styles.controlPressed` as the last entry of a `({ pressed }) => [...]` form. For the record row, which currently reads `style={styles.row}`:

```tsx
                  style={({ pressed }) => [
                    styles.row,
                    pressed && styles.controlPressed,
                  ]}
```

- [ ] **Step 9: Run the pins and see them pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-control-states.test.ts
```

Expected: `Tests  6 passed (6)`.

- [ ] **Step 10: Prove nothing else on the two tabs broke.**

```bash
npm run typecheck -w @gogocash/mobile
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-import-poll-resume.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx src/__tests__/spend-section-tabs.render.test.tsx
```

Expected: typecheck exits 0; the three render files all pass. The `({ pressed })` form is what RNW itself expects, so `fireEvent.click` targeting is unchanged.

- [ ] **Step 11: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-control-states.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): make the sub-tab controls answer a finger

Six Pressables across the add and records tabs took disabled={busy} with no
style that responded, so an in-flight import or save left the buttons and
the five bank tiles looking live while they ate every tap. No Pressable on
either screen had a pressed state either — native gives a bare one none.

One disabled variant and one pressed variant, used by every Pressable on
both screens.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 26: The tap-target floor on the records tab

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — imports ~42, constants 44-45, chip Pressable 509-516, rowRef JSX 636-643, `monthMenuItem` 831, `segmentButton` 865, `rowRef` 966-973, `chip` 1116-1126, `row` 1185-1190
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-tap-target-floor.test.ts`

**Interfaces:**
- Consumes: `MINIMUM_TAP_TARGET = 24` and `TAP_TARGET_HIT_SLOP = 10` from `@mobile/theme/tapTarget` (`apps/app/src/theme/tapTarget.ts:22, 28`)
- Produces: `CHIP_HEIGHT = 32`, `CHIP_HIT_SLOP = { bottom: 6, left: 3, right: 3, top: 6 }` in `CustomerSpendAllScreen.tsx`

**The survey's biggest error is here, and it changes the fix.** The brief treats `CONTROL_HEIGHT = 44` as the app's rule and asks me to "pin the floor with a test so the comment stops being aspirational". The app's actual, already-written rule is different, and a 44pt painted floor would contradict it. `apps/app/src/theme/tapTarget.ts` — the module #1749 created for exactly this problem — sets a **two-tier** standard, and its reasoning is worth quoting because it decides three of the four fixes: *"react-native-web implements `hitSlop` only on the legacy `Touchable`, so on web the painted box is the tap target."* Hence `MINIMUM_TAP_TARGET = 24` (WCAG 2.2 SC 2.5.8, painted, honoured everywhere) **plus** `TAP_TARGET_HIT_SLOP = 10` to reach Apple's 44 on native. A test asserting "every control paints 44" would fail against roughly ten screens that deliberately ship a painted 24 with hitSlop, and it would be wrong to write one.

Against the real standard, re-scored:

| Target | Painted | Verdict |
|---|---|---|
| `segmentButton` 40 (`:865`) | 40 | Under 44, no hitSlop. Full-width flex; the 4pt is free. **Raise.** |
| `monthMenuItem` 40 (`:831`) | 40 | Same. Menu rows, nothing else competes. **Raise.** |
| `chip` 32 (`:1123`) | 32 | Clears SC 2.5.8, under 44 on native. The design wants compact wrapping chips. **hitSlop.** |
| `rowRef` (`:966-973`) | **16** | The genuine violation — it fails even the 24pt web floor. |
| `row` (`:1185-1190`) | **42** | **Missed by the survey.** No `minHeight`; `rowBlock` (`:1028-1030`) adds no padding, so the whole record row is as tall as its 42pt `rowChip`. It is the largest and most-used control on the page and it is 2pt short. **Raise.** |

**On `rowRef`, the survey's "use hitSlop" is not available.** Verified in the installed RN 0.86.3: `node_modules/react-native/Libraries/Text/TextProps.js` declares `pressRetentionOffset` and **no `hitSlop`** — `Text` simply does not take the prop. And it cannot become a `Pressable`: the comment at lines 628-635 records that the row above it is already one and that nesting buttons broke web hydration. So the only lever is the painted box, and the reachable target is `MINIMUM_TAP_TARGET` — 24pt, the repo's own web-honoured floor — expressed as a line box rather than padding, so the glyph stays centred and no negative margin steals taps from the row around it. Going to 44 here would mean a touch box taller than the line it sits in, overlapping the note and the shop name beside it. I am not doing that, and the plan says so in the code.

- [ ] **Step 1: Write the failing pins.**

```ts
// apps/app/src/__tests__/spend-tap-target-floor.test.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { MINIMUM_TAP_TARGET, TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";

/*
 * The records tab declared a 44pt floor and broke it five times.
 *
 * The standard is the one `tapTarget.ts` writes down, not a flat 44: a painted
 * MINIMUM_TAP_TARGET (24, WCAG 2.2 SC 2.5.8, which web honours because
 * react-native-web ignores hitSlop) and hitSlop on top to reach Apple's 44 on
 * native. Measured against that:
 *
 *   · segmentButton and monthMenuItem painted 40 with no slop
 *   · chip painted 32 with no slop
 *   · the record row painted 42 — no minHeight at all, just its 42pt emoji
 *     tile, and it is the biggest control on the page
 *   · rowRef painted 16: a bare caption-sized Text with onPress, which fails
 *     even the 24 floor. RN 0.86's Text takes no hitSlop (pressRetentionOffset
 *     only) and it cannot become a Pressable — the row around it already is
 *     one, and nesting buttons broke web hydration. So the painted box is the
 *     whole lever, and 24 is what it can honestly reach.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const all = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerSpendAllScreen.tsx"),
  "utf8",
);

function styleBlock(name: string) {
  const opensAt = all.indexOf(`    ${name}: {`);
  expect(opensAt, `${name} is missing`).toBeGreaterThan(-1);
  return all.slice(opensAt, all.indexOf("\n    },", opensAt));
}

/** Every control whose painted box must clear the button floor outright. */
const PAINTS_THE_FLOOR = [
  "addToggle",
  "deleteButton",
  "input",
  "monthDropdown",
  "monthMenuItem",
  "primaryButton",
  "row",
  "segmentButton",
];

describe("GoGoSpend records > the 44pt floor is not aspirational", () => {
  it.each(PAINTS_THE_FLOOR)("%s paints CONTROL_HEIGHT", (name) => {
    expect(styleBlock(name)).toContain("minHeight: CONTROL_HEIGHT,");
  });

  it("buys the category chip's floor back with hitSlop", () => {
    expect(all).toContain("const CHIP_HEIGHT = 32;");
    expect(styleBlock("chip")).toContain("height: CHIP_HEIGHT,");
    expect(all).toContain("hitSlop={CHIP_HIT_SLOP}");
    /*
     * (44 - 32) / 2 = 6 vertically, which is exactly chipRow's gap — the
     * neighbouring rows' slop meets, never overlaps, so no tap is ambiguous.
     * Horizontally the same gap is split, 3 a side; the chips are far wider
     * than the floor already.
     */
    expect(all).toContain(
      "const CHIP_HIT_SLOP = { bottom: 6, left: 3, right: 3, top: 6 };",
    );
    expect((CONTROL_HEIGHT_FROM_SOURCE() - 32) / 2).toBe(6);
  });

  it("gives the copy-id target the painted minimum, the only lever it has", () => {
    const ref = styleBlock("rowRef");
    expect(ref).toContain("lineHeight: MINIMUM_TAP_TARGET,");
    expect(all).toContain(
      'import { MINIMUM_TAP_TARGET } from "@mobile/theme/tapTarget";',
    );
    // Not a Pressable, and not given a prop RN's Text does not have.
    expect(all).not.toContain("hitSlop={TAP_TARGET_HIT_SLOP}");
    expect(MINIMUM_TAP_TARGET).toBe(24);
    expect(TAP_TARGET_HIT_SLOP).toBe(10);
  });

  it("leaves no short painted control behind", () => {
    for (const [line, value] of all.matchAll(/(?:min)?[Hh]eight: (\d+),/g)) {
      // rowChip (42) is the emoji tile, not a control; chip is pinned above.
      if (line.includes("42") || line.includes("32")) continue;
      expect(Number(value), line).toBeGreaterThanOrEqual(MINIMUM_TAP_TARGET);
    }
  });
});

/** CONTROL_HEIGHT as the screen itself declares it. */
function CONTROL_HEIGHT_FROM_SOURCE() {
  const match = all.match(/const CONTROL_HEIGHT = (\d+);/);
  expect(match, "CONTROL_HEIGHT is missing").toBeTruthy();
  return Number(match![1]);
}
```

- [ ] **Step 2: Run it and watch it fail.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-tap-target-floor.test.ts
```

Expected: five failures. `monthMenuItem paints CONTROL_HEIGHT` and `segmentButton paints CONTROL_HEIGHT` fail with `expected '…minHeight: 40,…' to contain 'minHeight: CONTROL_HEIGHT,'`; `row paints CONTROL_HEIGHT` fails because the block has no `minHeight` at all; the chip and rowRef pins fail on the missing constants and `lineHeight: MINIMUM_TAP_TARGET`.

- [ ] **Step 3: Import the repo's own floor.** In `CustomerSpendAllScreen.tsx`, beside the other `@mobile` imports (after line 42):

```tsx
import { MINIMUM_TAP_TARGET } from "@mobile/theme/tapTarget";
```

- [ ] **Step 4: Name the chip's two numbers.** After `CONTROL_HEIGHT` (line 45) and the Task 5 opacity constants, add:

```tsx
/**
 * The category chip keeps its compact painted box and buys the floor back.
 *
 * The chips wrap, so a 44pt painted height would turn a two-row grid into a
 * wall. 32 still clears WCAG 2.2 SC 2.5.8's painted 24 — which is the figure
 * web actually gets, since react-native-web ignores hitSlop entirely — and the
 * slop below carries native to 44.
 */
const CHIP_HEIGHT = 32;

/*
 * (44 - 32) / 2 = 6 vertically, which is exactly `chipRow`'s gap: the slop of
 * two stacked rows meets and never overlaps, so no tap in the gutter is
 * ambiguous. Horizontally the same gap is split 3 a side; chips are already
 * far wider than the floor, so this is only there to match.
 */
const CHIP_HIT_SLOP = { bottom: 6, left: 3, right: 3, top: 6 };
```

- [ ] **Step 5: Raise the three painted boxes.** In `monthMenuItem` (line 831) and `segmentButton` (line 865), replace `minHeight: 40,` with `minHeight: CONTROL_HEIGHT,`. In `row` (lines 1185-1190), add the floor:

```tsx
    row: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
      /*
       * The whole record is one control and it had no floor of its own —
       * `rowBlock` adds no padding, so the row was exactly as tall as the 42pt
       * emoji tile inside it. The biggest target on the page, two points short.
       */
      minHeight: CONTROL_HEIGHT,
    },
```

- [ ] **Step 6: Give the chip its constant and its slop.** In `chip` (line 1123) replace `height: 32,` with `height: CHIP_HEIGHT,`. In the chip Pressable, after `accessibilityState` (line 512), add:

```tsx
                    hitSlop={CHIP_HIT_SLOP}
```

- [ ] **Step 7: Make the copy-id target a real target.** Replace `rowRef` (lines 966-973) with:

```tsx
    /*
     * The one tappable thing on the line. Brand green and the action weight, so
     * it reads as a control beside text that is not one.
     *
     * The line box IS the tap target here, and 16pt of it failed even the
     * painted 24 that `tapTarget.ts` asks of a control. There is no other
     * lever: RN 0.86's `Text` takes `pressRetentionOffset` and no `hitSlop`,
     * and it cannot become a Pressable — the row around it already is one, and
     * on web that nested a button in a button (see the note at its `onPress`).
     * `lineHeight` rather than padding so the glyph stays centred in the box
     * and no negative margin reaches across the note beside it. 44 is out of
     * reach without stealing taps from the row.
     */
    rowRef: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontVariant: ["tabular-nums"],
      fontWeight: typography.actionWeight,
      lineHeight: MINIMUM_TAP_TARGET,
    },
```

- [ ] **Step 8: Run the pins and see them pass.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-tap-target-floor.test.ts
```

Expected: `Tests  12 passed (12)` (eight from the `it.each` plus four).

- [ ] **Step 9: Prove the records list still renders and reads the same.**

```bash
npm run typecheck -w @gogocash/mobile
npm test -w @gogocash/mobile -- --run src/__tests__/spend-records-list.test.ts src/__tests__/spend-row-second-line.test.ts src/__tests__/spend-all-sticky-filters.test.ts
```

Expected: typecheck exits 0; all three suites pass. `spend-row-second-line` is the one that covers the line `rowRef` sits in, so a regression in the sub-line layout surfaces there.

- [ ] **Step 10: Commit.**

```bash
git add apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-tap-target-floor.test.ts
git commit -m "$(cat <<'EOF'
fix(spend): hold the records tab to the floor it declares

CONTROL_HEIGHT = 44 sat above five controls that missed it: the segment
filters and month menu at 40, the category chips at 32, the copy-id target
at a bare 16pt line, and the record row itself — no minHeight at all, so the
biggest control on the page was as tall as its 42pt emoji tile.

Measured against tapTarget.ts's real two-tier standard rather than a flat
44: raise what can be raised, hitSlop the chips (6 vertical is exactly the
row gap, so no slop overlaps), and give the copy target the painted 24 that
is the only lever a Text with onPress has.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 27: Whole-suite verification and the branch's receipts

**Files:** none modified. This task only runs things.

**Interfaces:** none.

- [ ] **Step 1: Run every spend suite in the node project.**

```bash
npm test -w @gogocash/mobile -- --run src/__tests__/spend-add-tab-marks.test.ts src/__tests__/spend-control-states.test.ts src/__tests__/spend-tap-target-floor.test.ts src/__tests__/spend-uiux-round.test.ts src/__tests__/spend-figures-stay-monochrome.test.ts src/__tests__/spend-import-shelf.test.ts src/__tests__/spend-import-copy.test.ts src/__tests__/spend-brand-mark.test.ts src/__tests__/spend-front-page.test.ts
```

Expected: nine files, all passing. `spend-uiux-round.test.ts` is the one most at risk — its bank-row block (lines 216-231) slices `importScreen` between `bankSlot: {` and `bankName: {` and asserts the slice contains `color: "#FFFFFF"` and not `backgroundColor: "#FFFFFF"`; Tasks 2 and 3 change what is between those markers, so read its failure carefully rather than adjusting the test. `spend-brand-mark.test.ts` covers `brandMarkFill`, which Task 2 adds a third caller to.

- [ ] **Step 2: Run every spend render suite.**

```bash
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-import-poll-resume.render.test.tsx src/__tests__/spend-honest-states.render.test.tsx src/__tests__/spend-section-tabs.render.test.tsx src/__tests__/spend-add-sheet.render.test.tsx src/__tests__/spend-cashback-card.render.test.tsx src/__tests__/spend-uiux-round.render.test.tsx
```

Expected: six files, all passing. If a render file reports a phantom failure, re-run it alone before believing it — the render project has a known concurrency artefact.

- [ ] **Step 3: Typecheck the workspace.**

```bash
npm run typecheck -w @gogocash/mobile
```

Expected: exit 0, no output.

- [ ] **Step 4: Run the whole mobile node suite, for the blast radius the shared modules give this.**

```bash
npm test -w @gogocash/mobile -- --run
```

Expected: all files pass. `spendImportApps.ts` (Task 2's doc edit) and `tapTarget.ts` (Task 6's new consumer) are imported outside GoGoSpend, and the i18n catalogs have their own key-shape guards that a malformed JSON edit in Task 1 would trip.

- [ ] **Step 5: Read the whole diff before calling it done.**

```bash
git diff --check main...HEAD
git diff main...HEAD -- apps/app/src/screens/CustomerSpendImportScreen.tsx apps/app/src/screens/CustomerSpendAllScreen.tsx
```

Expected: `git diff --check` silent. Read the second diff in full — six tasks touched two files in overlapping regions, and the `({ pressed })` conversions in Task 5 sit on lines Tasks 1, 2 and 4 also edited.

- [ ] **Step 6: Confirm nothing was left behind in the tree.**

```bash
git status --short
```

Expected: clean, or only files this plan names. Do not run `git stash`, `checkout`, `reset` or `clean` — an unrelated stash must survive.

---

## Stream F — Category surfaces

`spendCategoryPaint` was the one piece-1 primitive with no consumer in the first draft of this
plan; the self-review caught it. The surface that earns it is the record row's category tile, which
is ALREADY a category-derived surface painted as an alpha composite — so this replaces a tint that
cannot be measured with one that can, rather than adding colour to the screen.

**`onTint` stays unconsumed on purpose.** It is defined as the text guaranteed readable on the
tint, and the tile carries only an emoji. Consuming it would mean inventing a label to satisfy an
API, or tinting a row that carries an amount — which the figures rule forbids. It gets a consumer
the day a category label lands on a category surface.

**The measured constraint that bounds this work.** `spendCategoryLine(hue, false)` against
`spendCategoryPaint(hue, false).tint` measures **2.69:1 to 2.94:1** across all thirteen hues on the
light theme — every one UNDER the 3.05 bar PR #2634 tuned that border to. The arithmetic is forced:
the line is darkened until it clears 3.05 against a white card, and any tint is darker than white, so
the ratio falls. Dark is safe (4.40–4.76:1), but a rule that holds in one theme is not a rule.
**Therefore the tint may never fill a bordered chip** — the chip's 1px border is the only thing
separating it from the card, and #2634's guarantee would evaporate silently on light. The tile
chosen here has no border, and Task 29 pins that it stays that way.

### Task 28: The record row's category tile takes its computed tint

The one category-derived SURFACE in GoGoSpend stops being an alpha composite. `CustomerSpendAllScreen` paints the 42pt tile as `(look.hue ?? themeColors.muted) + CHIP_TINT` — the hue at 10% over whatever is behind it, one weight for both themes, and a colour no test can measure because it is a property of the stacking context. `spendCategoryPaint(...).tint` is the same idea done properly: an opaque colour mixed toward the exact card the row sits on (`#FFFFFF` / `#1A1F1D`, the module's own LIGHT_CARD/DARK_CARD), at a weight chosen per theme. No label and no amount ride on the tile, so `onTint` has no job here and the figures rule is untouched.

**Files:**
- Modify `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx` — add an import after line 40; replace the tile comment and JSX at lines 589-603; delete the now-dead `CHIP_TINT` constant and its doc at lines 744-752.
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-row-tile-tint.render.test.tsx`

**Interfaces:**
- Consumes `spendCategoryPaint(hue: string, isDark: boolean): SpendCategoryPaint` from `@mobile/spend/spendCategoryPaint` — only the `.tint` field.
- Consumes `useThemeColors(): ThemeColors` (already in scope at `CustomerSpendAllScreen.tsx:78` as `themeColors`) for `.muted` and `.isDark`.
- Produces a new DOM hook: the tile View gains `testID={`spend-row-tile-${row.id}`}`, which react-native-web renders as `data-testid`.
- Removes the module-private `const CHIP_TINT = "1A"` (no other reference exists; `grep -rn "CHIP_TINT" apps/app/src` returns only its definition and its single use).

- [ ] **Step 1: Write the failing render test.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-row-tile-tint.render.test.tsx`. The mock block is copied from `spend-uiux-round.render.test.tsx:18-68`, which is the proven recipe for mounting this screen.

```tsx
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The record row's category tile is the one SURFACE in GoGoSpend that carries a
 * category's identity, and the spec allows colour exactly there: colour attaches
 * to surfaces and categories, never to the figures.
 *
 * It used to be painted `hue + "1A"` — the hue at a tenth of its alpha over
 * whatever happened to be behind it. That is a colour no test can measure,
 * because its actual value is a property of the stacking context rather than of
 * the category. `spendCategoryPaint().tint` is opaque and derived from the exact
 * card this row sits on, so this test can name the pixel it expects.
 *
 * The amount on the same row is deliberately not asserted here: it never takes a
 * category colour at all, and `spend-figures-stay-monochrome` is what holds that.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend/all",
  };
});
vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

const spendApi = vi.hoisted(() => ({
  addSpendTx: vi.fn(async () => ({ id: "tx-new" })),
  deleteSpendTx: vi.fn(async () => undefined),
  fetchSpendCategories: vi.fn(async () => [] as unknown[]),
  fetchSpendMonths: vi.fn(async () => [] as unknown[]),
  fetchSpendSummary: vi.fn(async () => null),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendTxAdded: vi.fn(),
}));

import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/**
 * Food's hue, and the tint it mixes to on the light card.
 *
 * Pinned as a literal rather than only computed from the module: a test that
 * only compares the screen against `spendCategoryPaint` would still pass if the
 * module and the screen drifted together. The literal is what a member's eye
 * actually receives. react-native-web normalises every colour to this rgba()
 * form — see `customer-auth-social.render.test.tsx` for the same pin.
 */
const FOOD_HUE = "#F0A868";
const FOOD_TINT_LIGHT = "rgba(252, 241, 232, 1.00)";

/**
 * The harness renders light: `ThemeProvider` defaults to "system", and happy-dom
 * reports no dark colour-scheme preference.
 */
function renderRecordsPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockReset();
  spendApi.addSpendTx.mockResolvedValue({ id: "tx-new" });
  spendApi.fetchSpendCategories.mockResolvedValue([]);
  spendApi.fetchSpendMonths.mockResolvedValue([]);
  spendApi.fetchSpendSummary.mockResolvedValue(null);
  spendApi.fetchSpendTxs.mockResolvedValue([
    {
      id: "r1",
      occurred_on: "2026-09-06",
      type: "expense",
      amount_minor: 26_000,
      category: "Food",
      source: "manual",
    },
  ]);
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("the record row's category tile", () => {
  it("given a row in a hued category > then the tile is that category's computed tint", async () => {
    renderRecordsPage();

    const tile = await screen.findByTestId("spend-row-tile-r1");
    expect(getComputedStyle(tile).backgroundColor).toBe(FOOD_TINT_LIGHT);
  });

  it("given the shipped tint > then the screen and the module agree on it", async () => {
    /*
     * The wiring half. The pin above says what colour arrives; this says the
     * colour came from `spendCategoryPaint` rather than from a second copy of
     * the arithmetic living in the screen.
     */
    expect(spendCategoryPaint(FOOD_HUE, false).tint).toBe("#FCF1E8");

    renderRecordsPage();
    const tile = await screen.findByTestId("spend-row-tile-r1");
    expect(getComputedStyle(tile).backgroundColor).toBe(FOOD_TINT_LIGHT);
  });

  it("given a tint > then it is opaque, never the old alpha composite", async () => {
    /*
     * The regression that matters. `#F0A868` + `"1A"` rendered as
     * `rgba(240, 168, 104, 0.10)` — the hue itself, at a tenth, over whatever
     * was behind it. An opaque tint is a surface; an alpha wash is a filter over
     * one, and its real colour cannot be measured from the element alone.
     */
    renderRecordsPage();

    const tile = await screen.findByTestId("spend-row-tile-r1");
    const painted = getComputedStyle(tile).backgroundColor;
    expect(painted).not.toContain("0.10");
    expect(painted).toContain("1.00");
  });
});
```

- [ ] **Step 2: Run it and watch it fail on the missing hook.** Run:

```
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-row-tile-tint.render.test.tsx
```

Expect all three tests to fail, each with testing-library's lookup error:

```
TestingLibraryElementError: Unable to find an element by: [data-testid="spend-row-tile-r1"]
```

The tile has no `testID` yet, so there is nothing in the DOM to ask about the colour.

- [ ] **Step 3: Add ONLY the testID, and watch the failure move to the colour.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, change line 595 from `<View` to `<View testID={\`spend-row-tile-${row.id}\`}` and leave the `backgroundColor` expression at line 600 exactly as it is. Re-run the same command. The tests now find the element and fail on what it is painted:

```
AssertionError: expected 'rgba(240, 168, 104, 0.10)' to be 'rgba(252, 241, 232, 1.00)' // Object.is equality
```

That received value is the old `hue + "1A"` composite. This is the real RED — the test is now proven to bite on the colour, not just on the selector. (If react-native-web prints the alpha as `0.1` rather than `0.10` on this version, take the exact string from this run for the third test's `not.toContain` — do not guess it.)

- [ ] **Step 4: Wire the tint.** Three edits in `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`.

First, add the import immediately after line 40 (`import { spendCategoryLine } from "@mobile/spend/spendCategoryLine";`):

```ts
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";
```

Second, replace lines 589-603 — the comment block and the opening of the tile View — with:

```tsx
                  {/*
                   * Where the product photo sits in the apps the owner sent
                   * (design B). This tile is the one SURFACE in the diary that
                   * carries a category's identity, which is exactly where the
                   * spec allows colour: it attaches to surfaces and categories,
                   * never to the figures. The amount at the end of this row
                   * stays in ink on the card, untouched.
                   *
                   * The TINT, not the hue at a tenth of its alpha. `hue + "1A"`
                   * composited against whatever happened to be behind it, so its
                   * real colour was a property of the stacking context and no
                   * test could name it; and one alpha served both themes, where
                   * a wash toward white can carry far more hue than the same
                   * wash toward #1A1F1D before the tile starts to glow.
                   * `spendCategoryPaint` mixes toward the exact card this row
                   * sits on, per theme, and hands back an opaque colour — 1.04:1
                   * to 1.17:1 against that card across every shipped hue, which
                   * is a surface that is plainly there and still quieter than
                   * the amount beside it.
                   *
                   * No border here, deliberately. `spendCategoryLine`'s 3:1 was
                   * measured against the CARD; a tint behind it drops it to
                   * 2.69-2.94:1 on the light theme. See the guard test.
                   */}
                  <View
                    testID={`spend-row-tile-${row.id}`}
                    style={[
                      styles.rowChip,
                      {
                        backgroundColor: spendCategoryPaint(
                          look.hue ?? themeColors.muted,
                          themeColors.isDark,
                        ).tint,
                      },
                    ]}
                  >
```

Third, delete lines 744-752 entirely — the `CHIP_TINT` doc comment, the constant, and the blank line after it:

```ts
/**
 * How strongly a category's colour tints its tile — "1A" is 10% alpha.
 *
 * The hues are pastels chosen against the dark card; used at full strength as a
 * 42pt block they shout louder than the amount beside them, which is the thing
 * the row is actually about.
 */
const CHIP_TINT = "1A";
```

Nothing else references it (`grep -rn "CHIP_TINT" /Users/kunanonjarat/Developer/gogocash/apps/app/src` returns only these two sites), and leaving it would fail lint as an unused binding.

- [ ] **Step 5: Run the render test green.** Run:

```
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-row-tile-tint.render.test.tsx
```

Expect:

```
Test Files  1 passed (1)
     Tests  3 passed (3)
```

- [ ] **Step 6: Run the existing spend suites and the typecheck.** The tile change touches a screen two other suites mount and one source-scan suite reads. Run:

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-figures-stay-monochrome.test.ts
```

Expect `Tests  20 passed (20)` — ten figure styles times two assertions. The guard reads `spendStyles.ts`, which this task does not touch, so it must stay green; a failure here means a category colour reached a figure.

```
npm run test:render -w @gogocash/mobile -- --run src/__tests__/spend-uiux-round.render.test.tsx
```

Expect `Test Files  1 passed (1)` — this is the suite that already mounts `CustomerSpendAllScreen`, so it proves the screen still renders.

```
npm run typecheck -w @gogocash/mobile
```

Expect no output and exit 0. This is the step that catches a `CHIP_TINT` reference left behind.

- [ ] **Step 7: Commit.** Stage only the two paths this task touched:

```
git add apps/app/src/screens/CustomerSpendAllScreen.tsx apps/app/src/__tests__/spend-row-tile-tint.render.test.tsx
git commit -m "$(cat <<'EOF'
feat(spend): give the record row's tile a measurable tint

The tile that stands where a product photo does was painted `hue + "1A"` —
the category's hue at a tenth of its alpha over whatever happened to be
behind it. That is a surface whose real colour is a property of the
stacking context rather than of the category, so no test could name it,
and one alpha served both themes where the two cards need very different
weights.

It now takes `spendCategoryPaint(...).tint`: opaque, mixed toward the
exact card the row sits on, per theme. Measured 1.04:1 to 1.17:1 against
that card across all thirteen shipped hues — plainly a surface, and still
quieter than the amount beside it.

Only the emoji rides on the tile. The row's amount stays in ink on the
card, where the rule keeps it.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 29: Pin where a tint may go, and where it may not

The tint is now loose in the codebase, and the obvious next place someone reaches for it is the one place it must never go: behind a chip that draws a `spendCategoryLine` border. PR #2634 tuned that border to clear 3:1 against the CARD; a tint is darker than the light card, so the ratio falls through the bar. I measured it at 2.69–2.94:1 for every one of the thirteen shipped hues. This task records that measurement as the reason, and adds a structural guard so the rule survives the next person who has not read it.

**Files:**
- Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-category-tint-rules.test.ts`

**Interfaces:**
- Consumes `spendCategoryPaint(hue, isDark)` from `@mobile/spend/spendCategoryPaint`.
- Consumes `spendCategoryLine(hue, isDark)` and `CATEGORY_HUES_IN_USE` from `@mobile/spend/spendCategoryLine`.
- Consumes `contrastAgainst(rgb, surfaceLuminance)`, `luminanceOf(rgb)`, `parseHex(hex)` from `@mobile/spend/colourDarkening`.
- Consumes `SPEND_CATEGORY_HUES` from `@gogocash/contracts`.
- Produces no runtime export — a guard only.

- [ ] **Step 1: Write the guard.** Create `/Users/kunanonjarat/Developer/gogocash/apps/app/src/__tests__/spend-category-tint-rules.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SPEND_CATEGORY_HUES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  contrastAgainst,
  luminanceOf,
  parseHex,
} from "@mobile/spend/colourDarkening";
import {
  CATEGORY_HUES_IN_USE,
  spendCategoryLine,
} from "@mobile/spend/spendCategoryLine";
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";

/*
 * Two rules about a category tint, both of them measured rather than felt.
 *
 * WHAT A TINT IS. A surface, not a filter and not a rounding error on the card.
 * The module's own doc refuses to thin the dark tint down to "the card with a
 * rounding error"; these bounds are that refusal, stated as numbers, plus its
 * mirror — the tint must stay quiet enough that a page of them does not shout
 * over the amounts they sit beside.
 *
 * WHERE A TINT MAY NOT GO. Behind anything drawing a `spendCategoryLine`
 * border. That border was tuned in PR #2634 to clear 3:1 against the CARD; put a
 * tint under it and the surface gets darker while the border does not, so the
 * ratio falls straight through the bar. Measured below.
 */
const EVERY_HUE = [
  ...new Set([...CATEGORY_HUES_IN_USE, ...SPEND_CATEGORY_HUES]),
];

/** The two cards a spend row sits on. `theme/colorPalettes.ts` `.card`. */
const LIGHT_CARD = "#FFFFFF";
const DARK_CARD = "#1A1F1D";

/** WCAG 1.4.11 — the bar `panelLine`, `controlLine` and the chip border hold. */
const UI_MINIMUM = 3.05;

/**
 * A tint under this is the card with a rounding error; over it, a colour block.
 * The measured spread across all thirteen hues is 1.0428 (#D6EE8A on white) to
 * 1.1734 (#4E93D9 on white, #D6EE8A on the dark card), so both ends have room.
 */
const TINT_VISIBLE = 1.04;
const TINT_QUIET = 1.2;

function ratio(colour: string, surface: string): number {
  const left = parseHex(colour);
  const right = parseHex(surface);
  if (!left || !right) throw new Error(`unparseable: ${colour} / ${surface}`);
  return contrastAgainst(left, luminanceOf(right));
}

describe("a tint is a surface", () => {
  it.each(EVERY_HUE)("%s tints to a visible, quiet surface in both themes", (hue) => {
    for (const [isDark, card] of [
      [false, LIGHT_CARD],
      [true, DARK_CARD],
    ] as const) {
      const { tint } = spendCategoryPaint(hue, isDark);
      expect(tint).not.toBe(card);
      const against = ratio(tint, card);
      expect(against).toBeGreaterThanOrEqual(TINT_VISIBLE);
      expect(against).toBeLessThanOrEqual(TINT_QUIET);
    }
  });
});

describe("a tint never goes behind the line", () => {
  it.each(EVERY_HUE)("%s: its border loses 3:1 on a tint, on the light card", (hue) => {
    /*
     * The arithmetic, not a taste call. `spendCategoryLine` darkens the hue
     * until it clears 3.05 against a surface of luminance 1.0. A 0.15-weight
     * tint is strictly darker than white, so the numerator drops while the
     * border stays put and the ratio falls below the bar it was tuned to.
     * Measured: 2.6912 (#F2857E) to 2.9411 (#D6EE8A).
     */
    const border = spendCategoryLine(hue, false);
    const { tint } = spendCategoryPaint(hue, false);
    expect(ratio(border, tint)).toBeLessThan(UI_MINIMUM);
    // And the same border against the bare card is fine — so the tint is the
    // thing that broke it, not the border.
    expect(ratio(border, LIGHT_CARD)).toBeGreaterThanOrEqual(UI_MINIMUM);
  });

  it.each(EVERY_HUE)("%s: the dark theme survives it, which is not a licence", (hue) => {
    /*
     * Recorded so nobody re-derives it and concludes the rule is paranoia. On
     * #1A1F1D a 0.06-weight tint is a few RGB units off the card, so the border
     * still clears — 4.3961 to 4.7557. A rule that holds in one theme is not a
     * rule, and the light measurement above is the one that decides.
     */
    const border = spendCategoryLine(hue, true);
    const { tint } = spendCategoryPaint(hue, true);
    expect(ratio(border, tint)).toBeGreaterThanOrEqual(UI_MINIMUM);
  });
});

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screensDir = path.resolve(testDir, "..", "screens");
const SPEND_SCREENS = [
  "CustomerSpendScreen.tsx",
  "CustomerSpendAllScreen.tsx",
] as const;

/**
 * Every `style={[ ... ]}` array in a file.
 *
 * Non-greedy to the first `]}`, which is correct here because these arrays hold
 * object literals (`{ borderColor: ... }`) and never a nested array — so `]}`
 * occurs exactly once per array, at its end.
 */
function styleArrays(source: string): string[] {
  return [...source.matchAll(/style=\{\[([\s\S]*?)\]\}/g)].map((m) => m[1]);
}

describe("no element takes both a line and a tint", () => {
  it.each(SPEND_SCREENS)("%s never pairs them in one style array", (file) => {
    const source = fs.readFileSync(path.join(screensDir, file), "utf8");
    const arrays = styleArrays(source);

    // The guard would pass vacuously if the regex stopped matching, so prove it
    // still finds the element this rule is about.
    expect(arrays.filter((a) => a.includes("spendCategoryLine("))).toHaveLength(
      1,
    );

    for (const array of arrays) {
      const bordered = array.includes("spendCategoryLine(");
      const tinted = array.includes("spendCategoryPaint(");
      expect(bordered && tinted).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Prove the measurement guard bites, by breaking it on purpose.** A guard test passes the day it is written — that is what it is for, and `spend-figures-stay-monochrome.test.ts:16-18` says so in as many words. So the RED has to be manufactured, and manufacturing it is the only way to know the assertion is real. Temporarily change `TINT_QUIET` in the new file from `1.2` to `1.1`, then run:

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-category-tint-rules.test.ts
```

Expect several cases in "a tint is a surface" to fail, for example:

```
AssertionError: expected 1.1734069... to be less than or equal to 1.1
```

Change `TINT_QUIET` back to `1.2` before the next step.

- [ ] **Step 3: Prove the structural guard bites, by breaking it on purpose.** In `/Users/kunanonjarat/Developer/gogocash/apps/app/src/screens/CustomerSpendAllScreen.tsx`, temporarily insert one line into the chip's style array — directly after line 524's `? { borderColor: spendCategoryLine(look.hue, themeColors.isDark) }` block and before the `picked && look.hue` entry, add:

```tsx
                      look.hue
                        ? { backgroundColor: spendCategoryPaint(look.hue, themeColors.isDark).tint }
                        : null,
```

This is exactly the mistake the rule exists to stop: a tint behind a bordered chip. Run:

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-category-tint-rules.test.ts
```

Expect the structural case for that screen to fail:

```
AssertionError: expected true to be false // Object.is equality
 ❯ no element takes both a line and a tint > CustomerSpendAllScreen.tsx never pairs them in one style array
```

Then revert that insertion — delete the three lines just added — and confirm with `git diff apps/app/src/screens/CustomerSpendAllScreen.tsx`, which must print nothing.

- [ ] **Step 4: Run it green.** Run:

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-category-tint-rules.test.ts
```

Expect:

```
Test Files  1 passed (1)
     Tests  41 passed (41)
```

Thirteen hues times three `it.each` cases, plus two screens in the structural guard.

- [ ] **Step 5: Run the sibling colour suites and the typecheck.** These three read the same hues and the same module, so a drift in any of them shows up here:

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-category-paint.test.ts
```

Expect `Tests  28 passed (28)` — thirteen hues times two `it.each` cases, plus the two standalone cases.

```
npm test -w @gogocash/mobile -- --run src/__tests__/spend-category-line-contrast.test.ts
```

Expect `Test Files  1 passed (1)` — PR #2634's own guard, unchanged and still green.

```
npm run typecheck -w @gogocash/mobile
```

Expect no output and exit 0.

- [ ] **Step 6: Commit.** Stage only the new test file:

```
git add apps/app/src/__tests__/spend-category-tint-rules.test.ts
git commit -m "$(cat <<'EOF'
test(spend): record what a tint is and where it may not go

Two rules, both measured.

A tint is a surface: 1.04:1 to 1.17:1 against its own card across all
thirteen shipped hues. Under that it is the card with a rounding error;
over it, a colour block on a page full of money.

A tint never goes behind a `spendCategoryLine` border. That border was
tuned to clear 3:1 against the CARD, and a tint is darker than the light
card — so the border falls to 2.69-2.94:1 under it, for every hue. The
dark theme survives at 4.40-4.76:1, which is recorded here so nobody
re-derives it and mistakes the rule for paranoia.

Both guards were proven to bite before landing: the bounds by tightening
them until they failed, the structural one by putting a tint behind the
chip border and watching it catch.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
EOF
)"
```

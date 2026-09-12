import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Nothing on the two GoGoSpend sub-tabs answered a finger.
 *
 * Seven Pressables across the two screens took `disabled={busy}` and not one
 * had a style that responded to it: the add tab's bank tiles, cashback
 * button, "Check again" resume button and upload button, and the records
 * tab's Save, Save changes and Delete buttons, all looked fully live and
 * silently swallowed every tap during a busy state. No Pressable on either
 * screen had a pressed state either — on native a bare Pressable gives none
 * by default — so the month menu, the filters, the chips and the record rows
 * were equally inert.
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

/**
 * The index of the `>` that actually closes a JSX opening tag.
 *
 * A naive `indexOf(">")` breaks the moment a prop comes before `style` and
 * itself holds an arrow function — `onPress={() => ...}` puts a `>` (from
 * `=>`) at brace-depth 1, and that is earlier in the string than the tag's
 * real close. Tracking `{`/`}` balance and only accepting a `>` at depth 0
 * skips every such prop correctly, including a template literal's `${...}`,
 * because its braces balance too.
 */
function jsxOpenTagEnd(afterTagName: string): number {
  let depth = 0;
  for (let i = 0; i < afterTagName.length; i += 1) {
    const char = afterTagName[i];
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === ">" && depth === 0) return i;
  }
  return afterTagName.length;
}

describe.each(Object.entries(SCREENS))(
  "GoGoSpend %s > a control says whether it will answer",
  (_name, file) => {
    const source = read(file);

    /*
     * The two states now live once, in spendSharedControlStyles.ts — see
     * spend-shared-controls.test.ts for the guard that keeps either screen
     * from re-declaring them. This test only holds its own corner of that:
     * the screen spreads the shared factory rather than keeping a private
     * copy of the two rules.
     */
    it("takes the two states from the shared module, not a private copy", () => {
      expect(source).not.toContain("const DISABLED_OPACITY");
      expect(source).not.toContain("const PRESSED_OPACITY");
      expect(source).not.toContain("controlDisabled: { opacity:");
      expect(source).not.toContain("controlPressed: { opacity:");
      expect(source).toContain("...createSpendSharedControlStyles(colors),");
    });

    it("gives every plain Pressable the pressed form, not a static style", () => {
      /*
       * `style={styles.x}` on a Pressable can never react to a touch. This
       * only walks literal `<Pressable` tags — `<AnimatedPressable>` (the
       * records screen's segment button and category chip, per Task 19) is
       * deliberately excluded: `Animated.createAnimatedComponent` cannot read
       * a function style and mis-renders if given one (see
       * `AnimatedPressableProps` in `theme/animatedMotion.ts`, which makes the
       * function arm a compile error). Those two still gain a pressed state —
       * `onPressIn`/`onPressOut` driving local state folded into the array
       * style they already use — checked separately below, since they take a
       * different form than every other Pressable on these screens.
       */
      const staticStyles = [
        ...source.matchAll(/style=\{styles\.[A-Za-z]+\}/g),
      ].map(([match]) => match);
      const pressables = source.split("<Pressable").slice(1);
      // A guard over zero Pressables would pass vacuously. Both screens keep
      // several plain (non-animated) ones, so this floor can never be zero.
      expect(pressables.length).toBeGreaterThan(0);
      for (const pressable of pressables) {
        const head = pressable.slice(0, jsxOpenTagEnd(pressable));
        expect(head, head.trim()).toContain("style={({ pressed })");
      }
      // And none of the survivors belongs to one.
      expect(staticStyles.every((s) => !s.includes("Button"))).toBe(true);
    });

    it("dims whatever it has just disabled", () => {
      const pressables = source.split("<Pressable").slice(1);
      const disabledOnes = pressables.filter((pressable) =>
        pressable.slice(0, jsxOpenTagEnd(pressable)).includes("disabled={busy}"),
      );
      // Every screen has at least one busy-gated control; if this ever hit
      // zero the loop below would pass over nothing and prove nothing.
      expect(disabledOnes.length).toBeGreaterThan(0);
      for (const pressable of disabledOnes) {
        const head = pressable.slice(0, jsxOpenTagEnd(pressable));
        expect(head, head.trim()).toContain("busy && styles.controlDisabled");
      }
    });
  },
);

/*
 * The two `AnimatedPressable` controls — the records screen's segment button
 * and category chip — cannot take the `({ pressed }) => [...]` form the rest
 * of this file requires: `Animated.createAnimatedComponent` cannot read a
 * function style and mis-renders if given one. Their pressed state has to
 * come from `onPressIn`/`onPressOut` driving local state that gets folded
 * into the array style they already use, so this checks that shape
 * specifically rather than reusing the plain-Pressable assertions above.
 */
it("records screen: the two AnimatedPressables get a pressed state without a function style", () => {
  const source = read("src/screens/CustomerSpendAllScreen.tsx");
  const animatedPressables = source.split("<AnimatedPressable").slice(1);
  // Exactly the segment button and the category chip today; if this ever
  // hit zero the loop below would pass over nothing and prove nothing.
  expect(animatedPressables.length).toBeGreaterThan(0);
  for (const block of animatedPressables) {
    const head = block.slice(0, jsxOpenTagEnd(block));
    // The banned form must never reappear here.
    expect(head, head.trim()).not.toContain("style={({ pressed })");
    expect(head, head.trim()).toContain("onPressIn=");
    expect(head, head.trim()).toContain("onPressOut=");
  }
  expect(source).toContain("pressedSegment === value && styles.controlPressed");
  expect(source).toContain("pressedChip === name && styles.controlPressed");
});

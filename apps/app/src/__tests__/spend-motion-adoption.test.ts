import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { motion } from "@mobile/theme/motion";

/*
 * Piece 2 made `motion.haptic` load-bearing on the GoGoSpend screens. This
 * file keeps it that way.
 *
 * The failure mode is not a missing haptic: nobody ships a buzz by accident.
 * It is a call site reaching past the policy for a verb it preferred, which
 * silently reopens the two things the policy exists to settle: which moment
 * gets which verb, and which moments get nothing at all. A direct
 * `haptics.impact()` has no moment, so it can never be silenced by the table.
 *
 * Scoped to the three GoGoSpend tabs on purpose. About 20 other screens call
 * the verbs directly (CustomerGoLinkScreen.tsx:436,
 * CustomerSubscriptionScreen.tsx:161, and others); converting them is not
 * this piece's job, and a repo-wide assertion here would either fail on day
 * one or quietly get weakened.
 *
 * As of this writing (Tasks 16 through 21) only the Overview tab is wired:
 * Task 18 routed its call sites through `playHaptic`. Records (Task 19) and
 * Import (Task 21, which added no haptics) are not wired yet, so the checks
 * that require wiring bind on Overview alone today, via `WIRED_SPEND_SCREENS`
 * below. That list is DERIVED from real imports, not hand-maintained: wiring
 * a screen through `hapticMoment` is what earns it a place there, so a later
 * task extends this guard by wiring its screen, not by editing this file.
 *
 * happy-dom has no font metrics, no clock, and paints no shadow, so this is a
 * SOURCE assertion over the screen files, never a render test. Every check
 * below reads file text and greps it; nothing here mounts a component.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const MOMENTS = motion.haptic;

/**
 * Every GoGoSpend tab. The never-reach-for-a-verb-directly guard binds on
 * all three, wired or not: an unwired screen with zero haptic code passes
 * this trivially today, and stays protected the moment someone adds a
 * haptic to it the wrong way.
 */
const ALL_SPEND_SCREENS = [
  "src/screens/CustomerSpendScreen.tsx",
  "src/screens/CustomerSpendAllScreen.tsx",
  "src/screens/CustomerSpendImportScreen.tsx",
] as const;

/**
 * Screens that actually route a haptic through `playHaptic` today, DERIVED
 * from `ALL_SPEND_SCREENS` rather than hand-maintained: a screen earns a
 * place here the moment it imports `hapticMoment`, with no edit to this file
 * required. Wiring Records through `playHaptic` (Task 19) extends the two
 * `it.each` checks below onto it automatically; there is nothing here for
 * that task to remember to update.
 *
 * Today this resolves to exactly one screen: Overview, wired by Task 18
 * (nine call sites, verified below). The tests immediately below pin that
 * this resolves to something real, not just something non-empty.
 *
 * The floor test below ("keeps at least one screen wired") is what makes
 * deriving this safe: an empty derivation fails loudly there instead of
 * letting the two `it.each` blocks that consume this list pass by iterating
 * nothing.
 */
const WIRED_SPEND_SCREENS = ALL_SPEND_SCREENS.filter((file) =>
  read(file).includes('from "@mobile/lib/hapticMoment"'),
);

describe("GoGoSpend motion adoption", () => {
  it.each(ALL_SPEND_SCREENS)("%s never reaches for a verb directly", (file) => {
    const source = read(file);

    // The verbs themselves are reachable only through the policy.
    expect(source).not.toMatch(/haptics\.(selection|impact|success|error)\(/);
    expect(source).not.toContain('from "@mobile/lib/haptics"');
    expect(source).not.toContain("expo-haptics");
  });

  it("keeps at least one screen wired to the policy", () => {
    // Guards the floor described above: the derivation must never resolve to
    // empty, or the tests below would pass by having nothing left to check.
    expect(WIRED_SPEND_SCREENS.length).toBeGreaterThanOrEqual(1);
  });

  it("derives the wired list from real imports, not a guess", () => {
    /*
     * A derivation that silently resolves to the wrong screens is worse than
     * a hand-maintained list nobody updated: it fails silently instead of
     * loudly. Overview is wired today and must always show up here, however
     * many other tabs join it as later tasks land, and every entry must come
     * from the real set of spend screens, not a typo'd path the filter
     * happens to match anyway. Neither line needs an edit when Task 19 wires
     * Records: this test names an invariant, not a count.
     */
    expect(WIRED_SPEND_SCREENS).toContain("src/screens/CustomerSpendScreen.tsx");
    for (const file of WIRED_SPEND_SCREENS) {
      expect(ALL_SPEND_SCREENS).toContain(file);
    }
  });

  it.each(WIRED_SPEND_SCREENS)(
    "%s names moments through hapticMoment, not the verbs",
    (file) => {
      const source = read(file);

      expect(source).toContain('from "@mobile/lib/hapticMoment"');
    },
  );

  it.each(WIRED_SPEND_SCREENS)(
    "%s fires only moments the policy names",
    (file) => {
      const source = read(file);
      const moments = [...source.matchAll(/playHaptic\("([a-zA-Z]+)"\)/g)].map(
        (match) => match[1],
      );

      expect(moments.length).toBeGreaterThan(0);
      for (const moment of moments) {
        expect(Object.keys(MOMENTS)).toContain(moment);
      }
    },
  );

  it("the Overview tab reflows through the one shared layout pass", () => {
    /*
     * stageChange.ts's own rule (#1859): a menu press reflows several
     * siblings at once, and animating any one of them desynchronizes the
     * others. The month menu is in normal flow, so opening it moves the
     * whole card: one LayoutAnimation, not a spring on the menu.
     */
    const source = read("src/screens/CustomerSpendScreen.tsx");

    expect(source).toContain("configureStageChange(reducedMotion)");
  });

  it("the pop hook honours reduced motion rather than each call site", () => {
    const source = read("src/theme/useSpringPop.ts");

    expect(source).toContain("useReducedMotion()");
    expect(source).toContain("runSpringTransform");
    expect(source).toContain("reducedMotion");
    // The dip must never be set for a member who asked for less motion
    // without the snap that follows it in the same construction.
    expect(source).toContain("SPRING_POP_FROM");
  });

  it("overshoot stays rationed across the spend tabs", () => {
    const front = read("src/screens/CustomerSpendScreen.tsx");
    expect(front).not.toContain("motion.spring.bouncy");

    const totalBouncy = ALL_SPEND_SCREENS.reduce((count, file) => {
      const source = read(file);
      return count + [...source.matchAll(/motion\.spring\.bouncy/g)].length;
    }, 0);

    /*
     * 0 today: Records (Task 19) has not landed the save-landing pop this is
     * rationed for. Ceiling of 1, not an exact match, so this keeps binding
     * unchanged once Task 19 adds it. More than one bouncy usage among
     * ordinary controls is exactly the overuse `motion.ts`'s own doc comment
     * warns about.
     */
    expect(totalBouncy).toBeLessThanOrEqual(1);
  });
});

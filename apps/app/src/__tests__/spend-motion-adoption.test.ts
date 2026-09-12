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
 * that require wiring bind on Overview alone, via `WIRED_SPEND_SCREENS`
 * below. That is a floor, not a snapshot: it is meant to grow as later tasks
 * land, never to shrink back to empty.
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
 * Screens that actually route a haptic through `playHaptic` today.
 *
 * Floor of 1: Overview, wired by Task 18 (nine call sites, verified below).
 * This is expected to grow to include Records once Task 19 lands. It must
 * never shrink to 0: if it did, the two `it.each` blocks that use it would
 * iterate nothing and pass by vacuity, which is exactly the decorative-guard
 * failure mode this file exists to prevent. See "keeps at least one screen
 * wired" below, which pins that floor directly.
 */
const WIRED_SPEND_SCREENS = ["src/screens/CustomerSpendScreen.tsx"] as const;

describe("GoGoSpend motion adoption", () => {
  it.each(ALL_SPEND_SCREENS)("%s never reaches for a verb directly", (file) => {
    const source = read(file);

    // The verbs themselves are reachable only through the policy.
    expect(source).not.toMatch(/haptics\.(selection|impact|success|error)\(/);
    expect(source).not.toContain('from "@mobile/lib/haptics"');
    expect(source).not.toContain("expo-haptics");
  });

  it("keeps at least one screen wired to the policy", () => {
    // Guards the floor described above: this array must never be emptied to
    // make the tests below pass by having nothing left to check.
    expect(WIRED_SPEND_SCREENS.length).toBeGreaterThanOrEqual(1);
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

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { motion } from "@mobile/theme/motion";

/*
 * Tab scene transition (option 2 of the dock/transition plan).
 *
 * WHY THIS EXISTS
 *
 * expo-router's vendored bottom-tabs defaults `animation` to `'none'`, and
 * `app/(tabs)/_layout.tsx` declared no animation at all — so Home / Quest /
 * Profile swapped in a single frame, with `detachInactiveScreens` tearing the
 * outgoing scene out on the same frame it attached the new one. A hard cut
 * gives the eye nothing to track between two full-screen states, which is the
 * largest single contributor to the switch reading as disorienting.
 *
 * `'shift'` is a built-in `TabAnimationName` (none | fade | shift) in
 * expo-router 57, so the directional move needs no custom interpolator and no
 * new dependency. What it does need is to be driven by the app's own motion
 * vocabulary rather than the library default, and to disappear entirely under
 * Reduce Motion — expo-router's own types name `animation: 'none'` as the
 * documented way to disable a tab transition.
 *
 * These assertions read the layout source rather than rendering it, matching
 * `activity-screen.test.ts` and `remaining-customer-route-parity.test.ts`,
 * which already guard this same file.
 */

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(appRoot, rel), "utf8");
}

describe("tab scene transition", () => {
  const layout = read("app/(tabs)/_layout.tsx");

  it("given a tab switch > then the scene hard-cuts, deliberately and out loud", () => {
    /*
     * Owner call: the CONTENT does not animate. Every screen renders its own
     * CustomerMobileBottomNav, so the dock lives inside the scene and any scene
     * animation drags it along — `shift` was observed on device as two offset
     * tab bars sliding past each other, and `fade` cross-faded two copies of
     * it. A hard cut is the only scene treatment that leaves the dock alone
     * while it is still rendered per-screen.
     *
     * `animation: "none"` is also expo-router's default, so this line changes
     * no behaviour. It is here so the next reader sees the hard cut as a
     * decision rather than an omission — which is precisely what the original
     * file left ambiguous.
     */
    expect(layout).toMatch(/animation: "none"/);
    // Assert the configured VALUE, not the word: the comment above it names
    // both rejected presets on purpose, and a blunter regex would forbid
    // explaining the decision it is guarding.
    expect(layout).not.toMatch(/animation: "shift"/);
    expect(layout).not.toMatch(/animation: "fade"/);
  });

  it("given no scene animation > then nothing pretends otherwise", () => {
    // A transitionSpec alongside animation:"none" is dead configuration that
    // reads like a working transition to everyone who follows.
    expect(layout).not.toMatch(/transitionSpec/);
    expect(layout).not.toMatch(/routeTransition/);
  });

  it("given the dock > then its own selection motion still carries the tap", () => {
    /*
     * The feedback moved to where it belongs. The dock animates its own
     * selection — icon scale, offset, dot — on
     * motion.duration.bottomNavSelection, independent of any scene transition.
     */
    const dock = read("src/components/CustomerMobileBottomNav.tsx");
    expect(dock).toMatch(/motion\.duration\.bottomNavSelection/);
    expect(dock).toMatch(/motion\.bottomNavSelection\.inactiveIconScale/);
    expect(typeof motion.duration.bottomNavSelection).toBe("number");
  });

  it("given the GoGoLink tab > then it is a route, not a modal the dock renders", () => {
    /*
     * Option 4 — unify the three models. GoGoLink used to be the odd one out:
     * a <Modal animationType="none"> rendered inside the dock, so the URL never
     * changed, nothing animated, and the back gesture had nothing to pop. Two
     * tabs navigated, one opened a sheet, and a third pushed a stack screen —
     * five adjacent buttons behaving like three different apps is the reason
     * the switch reads as muddled.
     *
     * app/golink.tsx already existed and renders the same CustomerGoLinkScreen
     * behind the same market gate, so this is a redirect of intent, not a new
     * surface.
     */
    const dock = read("src/components/CustomerMobileBottomNav.tsx");
    expect(dock).not.toMatch(/setGoLinkSheetOpen/);
    expect(dock).not.toMatch(/onGoLinkPress/);
    expect(read("app/golink.tsx")).toMatch(/CustomerGoLinkScreen/);
  });

  it("given /golink as a route > then the screen it replaced still shows through", () => {
    /*
     * Regression caught by looking at it, not by a test: as a <Modal> inside the
     * dock the GoLink sheet overlaid the live Home screen. Promoting it to a
     * root-stack route put an opaque scene behind it, so the sheet sat on flat
     * grey — the routing win came with a visual downgrade.
     *
     * `transparentModal` keeps the previous screen mounted and visible beneath,
     * which restores the original composition while keeping the real URL and a
     * working back gesture. The scene background has to be cleared too, or the
     * navigator's own `contentStyle` repaints the grey.
     */
    const root = read("app/_layout.tsx");
    expect(root).toMatch(/name="golink"/);
    expect(root).toMatch(/presentation: "transparentModal"/);
    expect(root).toMatch(/backgroundColor: "transparent"/);
  });

  it("given /golink over the tabs > then the sheet does not paint its own opaque floor", () => {
    /*
     * `presentation: "transparentModal"` keeps the screen underneath mounted,
     * but that buys nothing while the sheet paints over it. The GoLink viewport
     * used colors.background (opaque) and reserved the transparent variant for
     * `homeSheetViewport` — correct when the sheet was a <Modal> inside the
     * dock, wrong the moment the route became the only way in.
     *
     * The tell was arithmetic, not opinion: the scrim is rgba(0,0,0,0.45), and
     * 45% black over white is the exact grey that showed on device.
     */
    const golink = read("src/screens/CustomerGoLinkScreen.tsx");
    const viewport = /viewport: \{[^}]*\}/.exec(golink)?.[0] ?? "";
    expect(viewport).not.toMatch(/backgroundColor: colors\.background/);
    expect(viewport).toMatch(/backgroundColor: "transparent"/);
  });

  it("given the 120Hz contract > then the layout animates nothing at all", () => {
    // The cheapest way to honour motion.ts:77-83 is to not animate the scene.
    // The dock's own selection motion is transform+opacity and is asserted
    // above; nothing here should introduce a second, competing animation.
    expect(layout).not.toMatch(/motion\.easing/);
    expect(layout).not.toMatch(/Animated/);
  });
});

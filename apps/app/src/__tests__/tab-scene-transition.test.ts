import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { shouldRenderHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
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

  it("v2 switches pages immediately while legacy retains its shift without reduced motion", () => {
    /*
     * Option 5 landed, and it is what made this affordable. `shift` and `fade`
     * were both tried while every screen rendered its OWN dock: the dock sat
     * inside the scene and inherited the interpolator, so `shift` showed two
     * offset docks sliding past each other and `fade` cross-faded two copies.
     * The file settled on `animation: "none"` and left a note to revisit once
     * the dock was hoisted.
     *
     * It is hoisted now — one dock, rendered by the layout outside <Tabs> — so
     * the scene can carry a directional cue without dragging the chrome.
     */
    expect(layout).toMatch(
      /animation:\s*shellVariant === "v2" \|\| reducedMotion \? "none" : "shift"/,
    );
    // Match the configured line, not the word: the comment above it names the
    // presets that were tried and rejected, and a blunter regex would forbid
    // explaining the decision it is guarding.
    expect(layout).not.toMatch(/^\s*animation: "none",$/m);
    expect(layout).not.toMatch(/^\s*animation: "fade",$/m);
  });

  it("given v2 secondary tabs reached from Home content > then they crossfade, while bar destinations stay instant", () => {
    // Home's "Start shopping" lands on /shops; a hard cut there read as a glitch.
    expect(layout).toMatch(
      /const secondaryTabMotion =\s*shellVariant === "v2" && !reducedMotion\s*\? \(\{ animation: "fade" \} as const\)\s*: null;/,
    );
    for (const name of ["discover", "shops", "quest"]) {
      expect(layout, name).toMatch(
        new RegExp(`name="${name}"\\s*options=\\{\\{ title: "[A-Za-z]+", \\.\\.\\.secondaryTabMotion \\}\\}`),
      );
    }
    // The bar's own tab destinations never take the crossfade.
    expect(layout).toMatch(/<Tabs\.Screen name="index" options=\{\{ title: "Home" \}\} \/>/);
    expect(layout).toMatch(/<Tabs\.Screen name="profile" options=\{\{ title: "Profile" \}\} \/>/);
  });

  describe("root stack transitions", () => {
    /*
     * v2 menu switches stay instant — the bottom bar's sliding marker carries
     * the motion, and a page animation on top would spend the 500ms switch
     * budget — but depth still reads as depth: every NON-menu stack route
     * (shop detail, category, withdraw, legal, services…) gets the platform
     * push back. Reduce Motion removes both. Legacy resolves both values to
     * the same preset, so it is unchanged.
     */
    const root = read("app/_layout.tsx");
    const code = root
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const MENU_ROOT_OPTIONS =
      /const menuRootScreenOptions = \{\s*animation: shellVariant === "v2" \|\| reducedMotion \? "none" : "default",\s*\} as const;/;

    function menuRootScreens(): string[] {
      return [
        ...code.matchAll(
          /<Stack\.Screen\s+name="([^"]+)"\s+options=\{menuRootScreenOptions\}\s*\/>/g,
        ),
      ]
        .map((match) => match[1])
        .sort();
    }

    it("given the stack default > then every screen pushes unless Reduce Motion is on", () => {
      expect(code).toMatch(
        /const stackAnimation = reducedMotion \? "none" : "default";/,
      );
      const screenOptions =
        /<Stack\s+screenOptions=\{\{([\s\S]*?)\}\}\s*>/.exec(code)?.[1] ?? "";
      expect(screenOptions).toMatch(/animation: stackAnimation,/);
      // The shell variant must not reach the default: that is what used to
      // strip the push from every non-menu route under v2.
      expect(screenOptions).not.toMatch(/shellVariant/);
    });

    it("given a v2 menu root > then it swaps instantly via its own screen options", () => {
      expect(code).toMatch(MENU_ROOT_OPTIONS);
      // Exactly the stack entries behind the v2 menu: (tabs) hosts Home and
      // Profile (opened from Home's avatar), and the Message module (/wallet,
      // and /coupons on its Promos tab) and guest sign-in are root-stack
      // screens.
      expect(menuRootScreens()).toEqual(["(tabs)", "coupons", "login", "wallet"]);
    });

    it("given the v2 bar's destinations > then each lands on an instant menu root", () => {
      const tabs = read("app/(tabs)/_layout.tsx");
      const menu = new Set(menuRootScreens());
      // Profile left the bar for Home's avatar but is still a menu root: the
      // avatar tap must swap as instantly as a bar tap.
      // GoGoLink is the paste-a-link SHEET (a transparentModal over the current
      // page), not a page swap — asserted separately below.
      // /coupons left the bar (owner 2026-09-28) but is still the Message
      // module on Promos, reached from Home: it must swap as instantly.
      for (const href of [
        ...resolveCustomerV2PrimaryItems()
          .map((item) => item.href)
          .filter((href) => href !== "/golink"),
        "/profile",
        "/coupons",
        "/login",
      ]) {
        const tabName = href === "/" ? "index" : href.slice(1);
        // The layout may wrap a screen's props over several lines.
        if (new RegExp(`<Tabs\\.Screen\\s+name="${tabName}"`).test(tabs)) {
          // A tab: instant through (tabs) AND through the tab navigator.
          expect(menu.has("(tabs)"), href).toBe(true);
        } else {
          expect(menu.has(href.slice(1)), href).toBe(true);
        }
      }
    });


    it("given the v2 bar's GoGoLink tab > then it opens the paste-a-link sheet over the current page", () => {
      expect(code).toMatch(
        /<Stack\.Screen\s+name="golink"\s+options=\{\{[\s\S]*?presentation: "transparentModal",[\s\S]*?\}\}\s*\/>/,
      );
      expect(resolveCustomerV2PrimaryItems().some((item) => item.href === "/golink")).toBe(true);
    });
    it("given a non-menu stack route > then it inherits the push, never an override", () => {
      for (const route of [
        "app/shop",
        "app/category",
        "app/withdraw",
        "app/legal",
        "app/services.tsx",
      ]) {
        expect(existsSync(resolve(appRoot, route)), route).toBe(true);
      }
      // The only animation settings on the root stack: the default, the menu
      // roots and GoGoLink's sheet fade. Anything else would be a per-route
      // override that silently drops (or adds) a transition.
      expect(
        [...code.matchAll(/animation:\s*([^,\n]+)/g)].map((match) =>
          match[1].trim(),
        ),
      ).toEqual([
        'shellVariant === "v2" || reducedMotion ? "none" : "default"',
        "stackAnimation",
        '"fade"',
      ]);
      for (const name of ["register", "favorite", "onboarding"]) {
        expect(code, name).toMatch(new RegExp(`<Stack\\.Screen name="${name}" />`));
      }
    });

    it("given the 120Hz contract > then the stack motion is a native preset, not JS", () => {
      expect(root).not.toMatch(/motion\.easing/);
      expect(root).not.toMatch(/Animated\./);
    });
  });

  it("given the hoist > then the layout renders exactly one dock, outside <Tabs>", () => {
    /*
     * The ordering is the whole point: a sibling AFTER </Tabs>, not a child of
     * it. The dock's root is position:"absolute"; bottom:0, so it takes no
     * layout space and lands where the per-screen copies did — which is why no
     * screen had to change its bottom padding.
     */
    expect(layout).toMatch(/<HostedBottomNav \/>/);
    expect(layout.match(/<HostedBottomNav \/>/g)).toHaveLength(1);
    const afterTabs = layout.slice(layout.indexOf("</Tabs>"));
    expect(afterTabs).toMatch(/<HostedBottomNav \/>/);
    expect(layout).toMatch(/<BottomNavHostProvider>/);
  });

  it("given a desktop viewport > then the hosted dock does not render", () => {
    /*
     * The hoist painted one dock for every tab width. Screens already skip
     * their own copy when hosted, so desktop gogocash.co kept the mobile pill
     * under the desktop header. Desktop chrome is header + footer only.
     */
    expect(
      shouldRenderHostedBottomNav({
        suppressed: false,
        viewportWidth: mobileShellLayout.desktopBreakpoint,
      }),
    ).toBe(false);
    expect(
      shouldRenderHostedBottomNav({
        suppressed: false,
        viewportWidth: 1440,
      }),
    ).toBe(false);
    expect(read("src/navigation/HostedBottomNav.tsx")).toMatch(/shouldRenderHostedBottomNav\(/);
    expect(read("src/navigation/HostedBottomNav.tsx")).toMatch(/useWindowDimensions\(\)/);
  });

  it("given a phone or tablet viewport > then the hosted dock still renders", () => {
    expect(
      shouldRenderHostedBottomNav({
        suppressed: false,
        viewportWidth: 390,
      }),
    ).toBe(true);
    expect(
      shouldRenderHostedBottomNav({
        suppressed: false,
        viewportWidth: mobileShellLayout.desktopBreakpoint - 1,
      }),
    ).toBe(true);
  });

  it("given an overlay owns the bottom > then the dock stays down on every width", () => {
    expect(
      shouldRenderHostedBottomNav({
        suppressed: true,
        viewportWidth: 390,
      }),
    ).toBe(false);
  });

  it("given a screen shared by tabs AND stack routes > then only the tab copy is dropped", () => {
    /*
     * AccountPageShell backs the Quest and Profile TABS and also /wallet,
     * /membership, the money actions and more. Deleting its dock outright
     * would strip the bar from every one of those stack routes, so it asks
     * where it is instead. Outside the provider the hook is false and nothing
     * changes — which is what keeps /spend, /shop/[id] and /login intact.
     */
    const shell = read("src/components/AccountPageShell.tsx");
    expect(shell).toMatch(/useBottomNavHosted\(\)/);
    expect(shell).toMatch(
      /renderOwnBottomNav = showBottomNav && !bottomNavHosted/,
    );

    const home = read("src/screens/CustomerHomeScreen.tsx");
    expect(home).toMatch(/homeLayout\.showBottomNav && !bottomNavHosted/);

    // Stack-only screens keep rendering their own, untouched.
    for (const stackOnly of [
      "src/screens/CustomerShopDetailScreen.tsx",
      "src/screens/CustomerCategoryDetailScreen.tsx",
      "src/screens/CustomerAuthScreen.tsx",
      "src/screens/CustomerPrivacyNoticeScreen.tsx",
      "src/screens/CustomerTermsOfServiceScreen.tsx",
    ]) {
      expect(read(stackOnly)).toMatch(/<CustomerMobileBottomNav/);
    }
  });

  it("given a screen overlay that owns the bottom > then the hoisted dock stands down", () => {
    /*
     * Caught on device, not by a test. The cookie-consent banner is
     * `position:"absolute"; bottom:0; zIndex:50` inside the scene; while the
     * dock was its sibling in the same screen that zIndex won. Hoisted, the
     * dock is a later sibling of <Tabs> in a different stacking context, so it
     * painted straight over the Essential only / Allow analytics buttons.
     */
    expect(read("src/navigation/HostedBottomNav.tsx")).toMatch(/useHostedBottomNavSuppressed\(\)/);
    expect(read("src/navigation/HostedBottomNav.tsx")).toMatch(
      /if \(!shouldRenderHostedBottomNav\(\{ suppressed, viewportWidth: width \}\)\)/,
    );
    expect(read("src/components/CustomerCookieConsentBanner.tsx")).toMatch(
      /useSuppressHostedBottomNav\(hydrated && visible\)/,
    );
  });

  it("given the dock moved out of the screen > then re-tapping the active tab still scrolls it", () => {
    /*
     * `onActiveTabPress` used to be a prop the screen passed to its own dock.
     * The hosted dock has no way to reach into the focused screen, so the
     * screen registers the handler on the host instead — and clears it on
     * unmount, so a torn-down screen can never be scrolled.
     */
    const host = read("src/navigation/bottomNavHost.tsx");
    expect(host).toMatch(/return registerActiveTabPress\(routeId, handler\)/);
    expect(host).toMatch(/handlersRef\.current\.get\(routeId\) === handler/);
    expect(host).toMatch(/handlersRef\.current\.delete\(routeId\)/);
    expect(read("src/navigation/HostedBottomNav.tsx")).toMatch(/useHostedActiveTabPressDispatch\(\)/);
    expect(read("src/screens/CustomerHomeScreen.tsx")).toMatch(
      /useHostedActiveTabPress\(handleActiveTabPress, "home"\)/,
    );
    expect(read("src/components/AccountPageShell.tsx")).toMatch(
      /useHostedActiveTabPress\(handleActiveTabPress, activeRouteId\)/,
    );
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

  it("given the 120Hz contract > then the scene motion stays the library preset", () => {
    // `shift` is transform-only and runs on the native thread. Reaching for
    // motion.easing or an Animated value here would mean driving the scene
    // from JS, which is exactly what motion.ts:77-83 rules out.
    expect(layout).not.toMatch(/motion\.easing/);
    expect(layout).not.toMatch(/Animated\./);
  });
});

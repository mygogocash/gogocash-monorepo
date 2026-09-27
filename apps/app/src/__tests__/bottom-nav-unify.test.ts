import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(root, rel), "utf8");
}

describe("CustomerMobileBottomNav unify (#1148 Phase 2)", () => {
  const shared = read("src/components/CustomerMobileBottomNav.tsx");
  const homeNav = read("src/screens/home/CustomerMobileBottomNav.tsx");
  const homeScreen = read("src/screens/CustomerHomeScreen.tsx");
  const shell = read("src/components/AccountPageShell.tsx");

  it("shared bottom nav > given tabs > then each pressable has accessibilityLabel from tc(item.label)", () => {
    // The spoken label is tc(item.label); only the Activity tab with unread
    // messages (chat plan §10, S9) adds its count to that same label.
    expect(shared).toMatch(
      /const label = tc\(item\.label\);[\s\S]*const spokenLabel = unread \? activityTabAccessibilityLabel\(tc, unread\) : label;[\s\S]*accessibilityLabel=\{spokenLabel\}/,
    );
    expect(shared).not.toMatch(/accessibilityLabel=\{(?!spokenLabel\})[^}]*item\.label/);
    expect(shared).toContain("MotionPressable");
    // Legacy keeps its press motion; the edge-attached v2 marker stays still.
    expect(shared).toMatch(
      /pressScale=\{\s*shellVariant === "v2" \? 1 : motion\.scale\.subtlePress\s*\}/,
    );
  });

  it("shared bottom nav > given Thai labels > then allows two lines and does not hard-cap at 96px", () => {
    expect(shared).toMatch(/numberOfLines=\{2\}/);
    expect(shared).not.toMatch(/bottomNavLabel:[\s\S]*?maxWidth:\s*96/);
  });

  it("home bottom nav > given unify > then re-exports the shared component (no second implementation)", () => {
    expect(homeNav).toContain(
      'from "@mobile/components/CustomerMobileBottomNav"',
    );
    expect(homeNav).not.toContain("filterHiddenBottomNavItems");
    expect(homeNav).not.toContain(
      "queueProtectedBottomNavWhileSessionHydrates",
    );
  });

  it("CustomerHomeScreen > given bottom nav > then imports the shared component path", () => {
    expect(homeScreen).toContain(
      'from "@mobile/components/CustomerMobileBottomNav"',
    );
    expect(homeScreen).not.toContain('from "./home/CustomerMobileBottomNav"');
  });

  it("AccountPageShell desktop rail > given menu rows > then every control has an accessibilityLabel", () => {
    expect(shell).toContain("accessibilityLabel={label}");
    expect(shell).toContain("accessibilityLabel={tc(sub.label)}");
    expect(shell).toContain('accessibilityLabel={tc("Log Out")}');
  });
});

// #frosted — the nav pill is real frosted glass, not an opaque slab.
// Two halves have to hold together or the effect silently degrades:
//   1. a BlurView actually rendering behind the tabs, and
//   2. a nav fill translucent enough for that blur to show through.
// A 0.95-alpha fill over a working blur looks identical to no blur at all,
// which is exactly how this regresses without anyone noticing.
describe("bottom nav frosted glass", () => {
  it("nav pill > given the frosted direction > then a BlurView sits behind the tabs", () => {
    const nav = read("src/components/CustomerMobileBottomNav.tsx");

    expect(nav).toContain('from "expo-blur"');
    expect(nav).toContain("BlurView");
    expect(nav).toContain("StyleSheet.absoluteFill");
  });

  it("nav fill > given a blur behind it > then it is translucent enough to read through", () => {
    const surfaces = read("src/theme/themeSurfaces.ts");

    expect(surfaces).not.toMatch(/bottomNavBackground:[^\n]*0\.95/);
    // 0.52 is the approved design's tint and must be the ONLY one: the nav
    // zeroes expo-blur's own scrim (bottomNavBlurLayer) so the two cannot
    // compound. Anything at or above 0.6 means the blur is tinted invisible.
    const alpha = Number(
      surfaces.match(
        /bottomNavBackground:[^\n]*?rgba\([^)]*?,\s*(0\.\d+)\)/,
      )?.[1] ?? "1",
    );
    expect(alpha).toBeLessThan(0.6);
    // Web drives backdrop-filter directly rather than BlurView, because
    // expo-blur's web scrim scales with intensity and would compound with the
    // tint above. Native still uses BlurView's platform material.
    const nav = read("src/components/CustomerMobileBottomNav.tsx");
    expect(nav).toMatch(
      /bottomNavBlurWeb: \{[\s\S]*?backdropFilter: "blur\(18px\)/,
    );
    expect(nav).toContain('Platform.OS === "web"');
    expect(nav).toContain("styles.bottomNavBlurWeb");
  });

  it("nav height > given the approved 62pt bar > then toasts still derive from the constant", () => {
    // 62 is the approved design's bar height. The height itself is free to
    // change; what must never change is that getToastBottomClearance DERIVES
    // from this constant rather than hard-coding a number — that derivation is
    // what stops toasts sliding under the nav on notched devices (#1421).
    expect(read("src/design/webDesignParity.ts")).toContain(
      "bottomNavMinHeight: 76",
    );
    expect(read("src/design/webDesignParity.ts")).toContain(
      "mobileShellLayout.bottomNavMinHeight +",
    );
  });
});

// Clipping the blur to the pill's radius is required; clipping it on the NAV itself
// would cut off a child that deliberately paints outside the pill. This test guards
// against someone "simplifying" the clip back onto bottomNav.
//
// The overhanging Wallet FAB used to be that child. It stopped overhanging when it
// became an inline frame (design D1 wide), but the rule still holds — the GoGoLink
// "Soon" badge sits at right:-12/top:-8 and would be clipped instead. Same guard,
// different reason, so the assertion moved to the badge rather than being deleted.
describe("bottom nav frosted glass does not clip children that paint outside", () => {
  it("blur clip > given a child outside the pill > then only the blur wrapper hides overflow", () => {
    const nav = read("src/components/CustomerMobileBottomNav.tsx");
    const navPill = nav.match(/bottomNav: \{[\s\S]*?\n {4}\}/)?.[0] ?? "";

    expect(navPill).not.toContain("overflow");
    expect(nav).toMatch(/bottomNavBlurClip: \{[\s\S]*?overflow: "hidden"/);
    expect(nav).toContain("styles.bottomNavBlurClip");
    // Something still paints outside the pill, so the clip must never move onto it.
    // It lives in the GoGoLink tab's own file, not this one.
    const badge = read("src/components/goLinkNavTab.tsx");

    expect(badge).toMatch(/right: -12/);
    expect(badge).toMatch(/top: -8/);
    expect(nav).toContain("GoLinkSoonBadge");
  });
});

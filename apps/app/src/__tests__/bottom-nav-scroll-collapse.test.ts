import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  decideNavCollapse,
  NAV_COLLAPSE_DEADZONE,
  NAV_COLLAPSE_NEAR_TOP,
  resolveBottomNavReselectAction,
} from "@mobile/components/bottomNavScrollCollapse";
import { mobileShellLayout } from "@mobile/design/webDesignParity";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nav = readFileSync(
  resolve(root, "components/CustomerMobileBottomNav.tsx"),
  "utf8",
);
const store = readFileSync(
  resolve(root, "components/bottomNavScrollCollapse.ts"),
  "utf8",
);

/**
 * Owner-approved 2026-08-06: the bottom nav shrinks to icons-only while scrolling
 * down and reopens on the way back up.
 *
 * This is deliberately NOT Instagram's own collapse, which hides every tab except
 * the active one. With five destinations and a centre Wallet disc, keeping all five
 * icons is the owner's call — the labels are what disappear.
 *
 * Direction lives in a pure function because the interesting cases are the ones
 * that are painful to reproduce by hand: finger jitter around the deadzone, rubber
 * banding past the top edge, and a state that is already correct and must not be
 * re-animated.
 */
describe("nav collapse direction", () => {
  const at = (offsetY: number, lastOffsetY: number, collapsed = false) =>
    decideNavCollapse({ collapsed, lastOffsetY, offsetY });

  it("top > given the page is near the top > then the nav is always open", () => {
    // Even while scrolling DOWN. Otherwise a page that opens mid-fold, or a short
    // page that cannot scroll far, can leave the nav shrunk with nowhere to scroll
    // back up to — no way to reach the labels again.
    expect(at(0, 200, true)).toBe("expand");
    expect(at(NAV_COLLAPSE_NEAR_TOP - 1, 0, true)).toBe("expand");
  });

  it("top > given it is already open near the top > then nothing happens", () => {
    expect(at(0, 0, false)).toBe("hold");
  });

  it("down > given a real downward scroll > then it shrinks", () => {
    expect(at(400, 300, false)).toBe("collapse");
  });

  it("up > given a real upward scroll > then it reopens", () => {
    expect(at(300, 400, true)).toBe("expand");
  });

  /**
   * The deadzone is the whole reason this is a function. A finger resting on a
   * moving list emits a stream of sub-pixel deltas; without a threshold the nav
   * would flip state several times a second.
   */
  it("jitter > given movement smaller than the deadzone > then nothing happens", () => {
    expect(at(400 + NAV_COLLAPSE_DEADZONE - 1, 400, false)).toBe("hold");
    expect(at(400 - (NAV_COLLAPSE_DEADZONE - 1), 400, true)).toBe("hold");
    expect(at(400, 400, false)).toBe("hold");
  });

  it("jitter > given movement exactly at the deadzone > then it acts", () => {
    expect(at(400 + NAV_COLLAPSE_DEADZONE, 400, false)).toBe("collapse");
  });

  it("idempotent > given the nav is already in that state > then nothing happens", () => {
    // Re-running the same animation on every scroll frame is the difference
    // between a 200ms transition and a permanently busy JS thread.
    expect(at(400, 300, true)).toBe("hold");
    expect(at(300, 400, false)).toBe("hold");
  });

  /**
   * iOS rubber banding reports negative offsets past the top, and Android can emit
   * a NaN mid-fling. Both must resolve to a visible nav rather than a thrown error
   * inside a scroll handler.
   */
  it("overscroll > given a negative offset > then the nav is open", () => {
    expect(at(-120, 0, true)).toBe("expand");
  });

  it("garbage > given a non-finite offset > then nothing happens", () => {
    expect(at(Number.NaN, 100, false)).toBe("hold");
    expect(at(100, Number.NaN, false)).toBe("hold");
    expect(at(Number.POSITIVE_INFINITY, 0, false)).toBe("hold");
  });

  it("thresholds > given the tuning constants > then they are sane", () => {
    expect(NAV_COLLAPSE_DEADZONE).toBeGreaterThan(0);
    // Bigger than a fling's per-frame delta would make the nav feel unresponsive.
    expect(NAV_COLLAPSE_DEADZONE).toBeLessThan(24);
    expect(NAV_COLLAPSE_NEAR_TOP).toBeGreaterThanOrEqual(NAV_COLLAPSE_DEADZONE);
  });
});

describe("active bottom-nav tab reselect", () => {
  it("scrolls to the top before refreshing a page that is away from the top", () => {
    expect(
      resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: NAV_COLLAPSE_NEAR_TOP + 1,
        refreshing: false,
      }),
    ).toBe("scroll-to-top");
  });

  it("refreshes when the page is already at the top", () => {
    expect(
      resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: 0,
        refreshing: false,
      }),
    ).toBe("refresh");
  });

  it("holds repeated reselects while a refresh is already running", () => {
    expect(
      resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: 0,
        refreshing: true,
      }),
    ).toBe("hold");
  });

  it("holds at the top when the current page has no refresh contract", () => {
    expect(
      resolveBottomNavReselectAction({
        canRefresh: false,
        offsetY: 0,
        refreshing: false,
      }),
    ).toBe("hold");
  });

  it("treats iOS rubber-band offsets as top and ignores invalid offsets", () => {
    expect(
      resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: -12,
        refreshing: false,
      }),
    ).toBe("refresh");
    expect(
      resolveBottomNavReselectAction({
        canRefresh: true,
        offsetY: Number.NaN,
        refreshing: false,
      }),
    ).toBe("hold");
  });
});

describe("shrunk-state geometry", () => {
  it("bar > given the shrunk state > then it is shorter than the open bar", () => {
    const collapsed = Number(
      nav.match(/BOTTOM_NAV_COLLAPSED_MIN_HEIGHT = (\d+)/)?.[1],
    );

    expect(collapsed).toBeGreaterThan(0);
    expect(collapsed).toBeLessThan(mobileShellLayout.bottomNavMinHeight);
    // Still a 44pt-tall target row after the shrink — the nav is the primary
    // navigation and does not get to become unreachable while scrolling.
    expect(collapsed).toBeGreaterThanOrEqual(44);
  });

  /**
   * Wallet stopped being a separately-animated disc. As an inline frame it shrinks
   * for free: the label box inside it collapses, so `overflow: hidden` tightens the
   * frame around the icon with no size animation of its own.
   */
  it("wallet > given the shrunk state > then the frame tightens without its own animation", () => {
    expect(nav).not.toMatch(/walletDiscSize/);
    expect(nav).toMatch(/bottomNavItemEmphasized:[\s\S]*?overflow: "hidden"/);
    expect(nav).toMatch(
      /bottomNavItemEmphasized:[\s\S]*?flex: WALLET_TAB_FLEX/,
    );
  });

  it("labels > given the shrunk state > then the box surrenders its height", () => {
    // Opacity alone would leave the space behind and the bar could not shrink.
    expect(nav).toMatch(/labelHeight/);
    expect(nav).toMatch(/bottomNavLabelBox:[\s\S]*?overflow: "hidden"/);
  });

  /**
   * Thai labels wrap to two lines by design (#1148), so the open box is 12pt or
   * 24pt depending on locale. A constant would clip Thai, which is why this is
   * measured once and why `height: auto` has to survive until it is known.
   */
  it("labels > given a locale that wraps > then the open height is measured, not assumed", () => {
    expect(nav).toMatch(
      /onLayout=\{labelBox === null \? onLabelLayout : undefined\}/,
    );
    expect(nav).toMatch(
      /labelHeight === undefined \? null : \{ height: labelHeight \}/,
    );
  });

  /**
   * A guarantee rather than a calculation, and the reason matters: measured on the
   * page, the wider Wallet frame took 1.84x a neighbour rather than the 1.5 its
   * flexGrow asks for, because its content and padding lift its flex basis off zero.
   * The width maths alone therefore put a 320pt phone at 41.5pt per neighbour. With
   * this floor no arithmetic error can produce an untappable tab.
   */
  it("tap target > given any flex maths > then no tab can render below the minimum", () => {
    expect(nav).toMatch(
      /bottomNavItem: \{[\s\S]*?minWidth: NAV_COLLAPSED_MIN_TAP_TARGET/,
    );
  });

  it("dead zone > given the shrunk bar > then the vacated strip absorbs taps", () => {
    expect(nav).toMatch(/deadZoneHeight/);
    // Sized from the difference between the two heights, so it cannot drift.
    expect(nav).toMatch(
      /mobileShellLayout\.bottomNavMinHeight - BOTTOM_NAV_COLLAPSED_MIN_HEIGHT/,
    );
  });

  /**
   * With the labels gone, colour would be the only thing marking the active tab —
   * over a blurred photo. Same defect class as the quest tabs.
   */
  it("active tab > given the labels are hidden > then a non-colour marker fades in", () => {
    expect(nav).toMatch(/bottomNavActiveDot/);
    expect(nav).toMatch(/styles\.bottomNavActiveDot,/);
    // Nesting keeps the JS-driven collapse value out of the native selection graph.
    expect(nav).toMatch(/styles\.bottomNavActiveDot, \{ opacity: collapse \}/);
    expect(nav).toMatch(
      /opacity: selection, transform: \[\{ scale: dotScale \}\]/,
    );
    expect(nav).toMatch(/bottomNavActiveDot:[\s\S]*?position: "absolute"/);
  });

  it("motion > given reduce motion > then the state still changes, without animating", () => {
    // Reduce motion must not mean a nav that stops responding.
    expect(store).toMatch(
      /if \(reduceMotion\)[\s\S]{0,200}setValue\(toValue\)/,
    );
    expect(store).toMatch(/useNativeDriver: false/);
  });

  /**
   * Toasts clear the OPEN bar height on purpose. Sizing them to the shrunk bar
   * would let a toast sit under the nav the moment it re-expands.
   */
  it("toasts > given the shrink > then their clearance still derives from the open height", () => {
    const parity = readFileSync(
      resolve(root, "design/webDesignParity.ts"),
      "utf8",
    );

    expect(parity).toMatch(/bottomNavMinHeight: 62/);
    expect(parity).not.toMatch(/BOTTOM_NAV_COLLAPSED/);
  });
});

describe("liquid glass is additive, never the only path", () => {
  it("glass > given iOS 26 > then the real material renders", () => {
    expect(nav).toMatch(/isLiquidGlassAvailable\(\)/);
    expect(nav).toMatch(/<GlassView[\s\S]*?glassEffectStyle="regular"/);
  });

  it("glass > given anything else > then the frosted path is untouched", () => {
    // Android and web fall back to a plain View inside expo-glass-effect, so the
    // existing blur is what those users actually see — it cannot be removed.
    expect(nav).toMatch(/experimentalBlurMethod="dimezisBlurView"/);
    expect(nav).toMatch(/bottomNavBlurWeb/);
    expect(nav).toMatch(/backdropFilter: "blur\(18px\) saturate\(150%\)"/);
  });

  it("glass > given the real material > then our tint is dropped, not stacked on it", () => {
    // Two translucent layers is the "glass sandwich": the tint wins and the glass
    // is paid for but hidden.
    expect(nav).toMatch(
      /usesLiquidGlass[\s\S]{0,120}"transparent"[\s\S]{0,200}bottomNavBackground/,
    );
  });

  it("glass > given availability cannot change mid-session > then it is resolved once", () => {
    // Not per render: this would be a native bridge hop on every collapse frame.
    expect(nav).toMatch(
      /^const usesLiquidGlass = isLiquidGlassAvailable\(\);$/m,
    );
  });
});

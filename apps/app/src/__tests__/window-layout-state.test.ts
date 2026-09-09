import { describe, expect, it } from "vitest";

import {
  getWindowLayoutState,
  mapFoldPosture,
  resolveHingeGutterWidth,
  shouldShowProfileRail,
  windowLayoutTokens,
  type FoldFeatureSnapshot,
} from "@mobile/design/webDesignParity";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";

describe("getWindowLayoutState", () => {
  it("cover / phone 360×800 → compact, no dual-pane", () => {
    const state = getWindowLayoutState(360, 800);
    expect(state.sizeClass).toBe("compact");
    expect(state.canDualPane).toBe(false);
    expect(state.canEarlyProfileRail).toBe(false);
    expect(state.posture).toBe("unknown");
  });

  it("Fold open flat ~900×800 → medium, dual-pane", () => {
    const state = getWindowLayoutState(900, 800);
    expect(state.sizeClass).toBe("medium");
    expect(state.canDualPane).toBe(true);
    expect(state.canEarlyProfileRail).toBe(true);
  });

  it("Fold open scaled logical 1812×800 → expanded, dual-pane", () => {
    const state = getWindowLayoutState(1812, 800);
    expect(state.sizeClass).toBe("expanded");
    expect(state.canDualPane).toBe(true);
    expect(state.canEarlyProfileRail).toBe(false);
  });

  it("Fold book separating under 840 width still dual-pane when ≥768", () => {
    const fold: FoldFeatureSnapshot = {
      state: "HALF_OPENED",
      orientation: "VERTICAL",
      isSeparating: true,
      bounds: { x: 400, y: 0, width: 24, height: 800 },
    };
    const state = getWindowLayoutState(800, 800, fold);
    expect(state.sizeClass).toBe("medium");
    expect(state.posture).toBe("book");
    expect(state.isSeparating).toBe(true);
    expect(state.canDualPane).toBe(true);
    expect(state.hingeBounds?.width).toBe(24);
  });

  it("Flip tabletop short height 800×400 → compact, no dual-pane", () => {
    const fold: FoldFeatureSnapshot = {
      state: "HALF_OPENED",
      orientation: "HORIZONTAL",
      isSeparating: true,
      bounds: { x: 0, y: 200, width: 800, height: 16 },
    };
    const state = getWindowLayoutState(800, 400, fold);
    expect(state.sizeClass).toBe("compact");
    expect(state.posture).toBe("tabletop");
    expect(state.canDualPane).toBe(false);
  });

  it("desktop 1280×800 → expanded, dual-pane", () => {
    const state = getWindowLayoutState(1280, 800);
    expect(state.sizeClass).toBe("expanded");
    expect(state.canDualPane).toBe(true);
    expect(state.canEarlyProfileRail).toBe(false);
  });

  it("desktop width with short height stays out of expanded via height guard", () => {
    // shortest side < 600 forces compact before expanded rules apply
    const state = getWindowLayoutState(1100, 400);
    expect(state.sizeClass).toBe("compact");
    expect(state.canDualPane).toBe(false);
  });
});

describe("mapFoldPosture", () => {
  it("maps FLAT / book / tabletop / missing", () => {
    expect(mapFoldPosture(null)).toBe("unknown");
    expect(
      mapFoldPosture({
        state: "FLAT",
        orientation: "VERTICAL",
        isSeparating: false,
        bounds: null,
      }),
    ).toBe("flat");
    expect(
      mapFoldPosture({
        state: "HALF_OPENED",
        orientation: "VERTICAL",
        isSeparating: true,
        bounds: null,
      }),
    ).toBe("book");
    expect(
      mapFoldPosture({
        state: "HALF_OPENED",
        orientation: "HORIZONTAL",
        isSeparating: true,
        bounds: null,
      }),
    ).toBe("tabletop");
  });
});

describe("resolveHingeGutterWidth", () => {
  it("uses max(bounds.width, 16) when separating", () => {
    expect(resolveHingeGutterWidth(true, { width: 8 })).toBe(16);
    expect(resolveHingeGutterWidth(true, { width: 24 })).toBe(24);
    expect(resolveHingeGutterWidth(false, { width: 24 })).toBe(0);
    expect(resolveHingeGutterWidth(true, { width: 8 }, 40)).toBe(40);
  });
});

describe("shouldShowProfileRail", () => {
  const path = isProfileSectionPath;

  it("desktop profile path → rail", () => {
    expect(
      shouldShowProfileRail({
        width: 1280,
        height: 800,
        pathname: "/wallet",
        showProfileRail: false,
        isProfilePath: path,
      }),
    ).toBe(true);
  });

  it("medium early rail on profile path with height guard", () => {
    expect(
      shouldShowProfileRail({
        width: 900,
        height: 700,
        pathname: "/gototrack",
        showProfileRail: false,
        isProfilePath: path,
      }),
    ).toBe(true);
  });

  it("medium short height does not early-rail", () => {
    expect(
      shouldShowProfileRail({
        width: 900,
        height: 500,
        pathname: "/profile",
        showProfileRail: true,
        isProfilePath: path,
      }),
    ).toBe(false);
  });

  it("medium non-profile path without opt-in → no rail", () => {
    expect(
      shouldShowProfileRail({
        width: 900,
        height: 700,
        pathname: "/shops",
        showProfileRail: false,
        isProfilePath: path,
      }),
    ).toBe(false);
  });

  it("compact never early-rails", () => {
    expect(
      shouldShowProfileRail({
        width: 390,
        height: 800,
        pathname: "/profile",
        showProfileRail: true,
        isProfilePath: path,
      }),
    ).toBe(false);
  });
});

describe("windowLayoutTokens", () => {
  it("pins dual-pane thresholds", () => {
    expect(windowLayoutTokens.dualPaneMinWidth).toBe(840);
    expect(windowLayoutTokens.dualPaneMinHeight).toBe(500);
    expect(windowLayoutTokens.expandedMinWidth).toBe(1200);
    expect(windowLayoutTokens.earlyRailMinHeight).toBe(600);
    expect(windowLayoutTokens.defaultListPaneWidth).toBe(380);
  });
});

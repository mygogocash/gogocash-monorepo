import { describe, expect, it } from "vitest";

import {
  foldSnapshotInDp,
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

  it("given a Fold half-open in tabletop at 1100×700 > then one pane (D7), although the width alone allows two", () => {
    const fold: FoldFeatureSnapshot = {
      state: "HALF_OPENED",
      orientation: "HORIZONTAL",
      isSeparating: true,
      bounds: { x: 0, y: 350, width: 1100, height: 0 },
    };
    expect(getWindowLayoutState(1100, 700).canDualPane).toBe(true);
    const state = getWindowLayoutState(1100, 700, fold);
    expect(state.posture).toBe("tabletop");
    expect(state.canDualPane).toBe(false);
  });

  it("given tabletop at 800 wide > then the fold no longer relaxes the 840 width floor; book still does", () => {
    const tabletop: FoldFeatureSnapshot = {
      state: "HALF_OPENED",
      orientation: "HORIZONTAL",
      isSeparating: true,
      bounds: { x: 0, y: 400, width: 800, height: 0 },
    };
    const book: FoldFeatureSnapshot = {
      state: "HALF_OPENED",
      orientation: "VERTICAL",
      isSeparating: true,
      bounds: { x: 400, y: 0, width: 0, height: 800 },
    };
    expect(getWindowLayoutState(800, 800, tabletop).canDualPane).toBe(false);
    expect(getWindowLayoutState(800, 800, book).canDualPane).toBe(true);
  });

  it("given a flat dual-screen device with a separating horizontal hinge > then two panes as before and no gutter (D7 covers only half-open tabletop)", () => {
    const fold: FoldFeatureSnapshot = {
      state: "FLAT",
      orientation: "HORIZONTAL",
      isSeparating: true,
      bounds: { x: 0, y: 700, width: 1100, height: 34 },
    };
    const state = getWindowLayoutState(1100, 1400, fold);
    expect(state.posture).toBe("flat");
    expect(state.canDualPane).toBe(true);
    const gutter = resolveHingeGutterWidth(
      state.isSeparating,
      state.hingeBounds,
    );
    expect(gutter).toBe(0);
  });

  it("given a flat fold that does not separate > then two panes, whatever its orientation", () => {
    const fold: FoldFeatureSnapshot = {
      state: "FLAT",
      orientation: "HORIZONTAL",
      isSeparating: false,
      bounds: { x: 0, y: 350, width: 1100, height: 0 },
    };
    expect(getWindowLayoutState(1100, 700, fold).canDualPane).toBe(true);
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

describe("foldSnapshotInDp", () => {
  const book: FoldFeatureSnapshot = {
    state: "HALF_OPENED",
    orientation: "VERTICAL",
    isSeparating: true,
    bounds: { x: 1050, y: 0, width: 84, height: 2100 },
  };

  it("given bounds in window pixels > then they are divided by the pixel ratio", () => {
    expect(foldSnapshotInDp(book, 2.625)).toEqual({
      ...book,
      bounds: { x: 400, y: 0, width: 32, height: 800 },
    });
  });

  it("given no snapshot or no bounds > then they pass through", () => {
    expect(foldSnapshotInDp(null, 2.625)).toBeNull();
    expect(foldSnapshotInDp(undefined, 2.625)).toBeNull();
    const noBounds = { ...book, bounds: null };
    expect(foldSnapshotInDp(noBounds, 2.625)).toEqual(noBounds);
  });

  it("given bounds that are not finite numbers > then the bounds are dropped and the posture kept", () => {
    const broken = {
      ...book,
      bounds: { x: Number.NaN, y: 0, width: 84, height: 2100 },
    };
    expect(foldSnapshotInDp(broken, 2.625)).toEqual({ ...book, bounds: null });
  });

  it("given a pixel ratio that is not a positive number > then the bounds are left as they are", () => {
    expect(foldSnapshotInDp(book, 0)).toEqual(book);
    expect(foldSnapshotInDp(book, Number.NaN)).toEqual(book);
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
    expect(resolveHingeGutterWidth(true, { width: 8, height: 800 })).toBe(16);
    expect(resolveHingeGutterWidth(true, { width: 24, height: 800 })).toBe(24);
    expect(resolveHingeGutterWidth(false, { width: 24, height: 800 })).toBe(0);
    expect(resolveHingeGutterWidth(true, { width: 8, height: 800 }, 40)).toBe(
      40,
    );
  });

  it("given a horizontal hinge > then no gutter, because it runs across both panes", () => {
    expect(resolveHingeGutterWidth(true, { width: 1100, height: 34 })).toBe(0);
    expect(resolveHingeGutterWidth(true, { width: 841, height: 0 })).toBe(0);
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

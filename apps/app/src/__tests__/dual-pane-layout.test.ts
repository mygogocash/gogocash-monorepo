import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  resolveHingeGutterWidth,
  windowLayoutTokens,
} from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("DualPaneLayout", () => {
  it("exports DualPaneLayout with required testIDs", () => {
    const source = readMobileFile("src/components/layout/DualPaneLayout.tsx");
    expect(source).toContain("export function DualPaneLayout");
    expect(source).toContain('testID="dual-pane-layout"');
    expect(source).toContain('testID="dual-pane-list"');
    expect(source).toContain('testID="dual-pane-detail"');
    expect(source).toContain('testID="dual-pane-empty"');
    expect(source).toContain('testID="dual-pane-hinge-gutter"');
    expect(source).toContain("collapseToStack");
    expect(source).toContain("resolveHingeGutterWidth");
  });

  it("collapses to a single pane when collapseToStack is true (logic contract)", () => {
    // collapseToStack callers pass !canDualPane; hinge gutter only when separating.
    expect(resolveHingeGutterWidth(false, null)).toBe(0);
    expect(windowLayoutTokens.defaultListPaneWidth).toBe(380);
  });
});

describe("shop dual-pane wiring", () => {
  it("CustomerShopDetailScreen wires DualPaneLayout + canDualPane", () => {
    const source = readMobileFile("src/screens/CustomerShopDetailScreen.tsx");
    expect(source).toContain("DualPaneLayout");
    expect(source).toContain("ShopDualPaneList");
    expect(source).toContain("useWindowLayout");
    expect(source).toContain("canDualPane");
    expect(source).toContain("embeddedInDualPane");
  });

  it("ShopDualPaneList uses router.replace for list persistence", () => {
    const source = readMobileFile(
      "src/components/layout/ShopDualPaneList.tsx",
    );
    expect(source).toContain("router.replace");
    expect(source).toContain("/shop/");
  });
});

describe("GoGoTrack dual-pane wiring", () => {
  it("CustomerGoGoTrackScreen dual-panes merchant mode", () => {
    const source = readMobileFile("src/screens/CustomerGoGoTrackScreen.tsx");
    expect(source).toContain("DualPaneLayout");
    expect(source).toContain("GoGoTrackDualPaneList");
    // The screen renders only the merchant flow since the GoGoTrack page
    // redesign (2026-10-23), so it no longer branches on the mode.
    expect(source).toContain('export type GoGoTrackFlowMode = "merchant"');
    expect(source).toContain("canDualPane");
  });

  it("GoGoTrackDualPaneList uses router.replace to merchant routes", () => {
    const source = readMobileFile(
      "src/components/layout/GoGoTrackDualPaneList.tsx",
    );
    expect(source).toContain("router.replace");
    expect(source).toContain("/gototrack/merchant/");
  });
});

describe("early profile rail + desktop chrome gates", () => {
  it("AccountPageShell uses shouldShowProfileRail", () => {
    const source = readMobileFile("src/components/AccountPageShell.tsx");
    expect(source).toContain("shouldShowProfileRail");
    expect(source).toContain("showBottomNav = !isDesktop && !showDesktopRail");
  });

  it("CustomerDesktopRouteChrome stays on desktopBreakpoint only", () => {
    const source = readMobileFile(
      "src/components/CustomerDesktopRouteChrome.tsx",
    );
    expect(source).toContain("mobileShellLayout.desktopBreakpoint");
    expect(source).not.toContain("canEarlyProfileRail");
    expect(source).not.toContain("shouldShowProfileRail");
    expect(source).not.toContain("useWindowLayout");
  });
});

describe("folding-feature module", () => {
  it("is Android-only and mirrors facebook-deferred pattern", () => {
    const index = readMobileFile("modules/folding-feature/index.ts");
    const config = readMobileFile(
      "modules/folding-feature/expo-module.config.json",
    );
    const gradle = readMobileFile(
      "modules/folding-feature/android/build.gradle",
    );
    expect(index).toContain("subscribeFoldingFeature");
    expect(index).toContain('from "expo"');
    expect(index).not.toContain('from "expo-modules-core"');
    expect(config).toContain('"android"');
    expect(config).not.toContain('"ios"');
    expect(gradle).toContain("androidx.window:window:1.2.0");
  });

  it("uses the window-java callback adapter for its listener API", () => {
    // WindowInfoTracker itself only exposes a Flow; the Consumer-based
    // add/removeWindowLayoutInfoListener live on the window-java adapter. The
    // adapter tracks listeners per instance, so one instance must serve both
    // calls or the layout collector is never cancelled.
    const gradle = readMobileFile(
      "modules/folding-feature/android/build.gradle",
    );
    const kotlin = readMobileFile(
      "modules/folding-feature/android/src/main/java/co/gogocash/folding/FoldingFeatureModule.kt",
    );
    expect(gradle).toContain("androidx.window:window-java:1.2.0");
    expect(kotlin).toContain(
      "import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter",
    );
    expect(kotlin).toContain("private var layoutTracker: WindowInfoTrackerCallbackAdapter?");
    expect(kotlin.match(/WindowInfoTrackerCallbackAdapter\(/g)).toHaveLength(1);
  });

  it("useWindowLayout subscribes to folding feature on Android only", () => {
    const source = readMobileFile("src/hooks/useWindowLayout.ts");
    expect(source).toContain("Platform.OS !== \"android\"");
    expect(source).toContain('require("../../modules/folding-feature")');
    expect(source).toContain("getWindowLayoutState");
    // Jetpack reports fold bounds in window pixels; layout math runs in dp.
    expect(source).toContain("foldSnapshotInDp(fold, PixelRatio.get())");
    expect(source).toContain("getWindowLayoutState(width, height, foldInDp)");
    expect(source).not.toContain(
      'from "../../modules/folding-feature"',
    );
  });
});

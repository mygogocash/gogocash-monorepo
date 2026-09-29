import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { motion } from "@mobile/theme/motion";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("motion 120Hz compositor contract", () => {
  it("css transitions > given shared web motion tokens > then only transform and opacity animate", () => {
    expect(motion.cssTransition.property).toBe("transform, opacity");
  });

  it("toast dwell > given auto-dismiss timing > then it comes from motion tokens, not a local literal (#1868)", () => {
    const source = readMobileFile("src/components/Toast.tsx");

    // Dwell time is motion, so it belongs beside every other duration rather
    // than as a private constant only the toast can see. `toastLong` is the
    // failure dwell — 6000 is not a new number, it is what the app's failure
    // toasts already pass by hand at six call sites.
    expect(motion.duration.toast).toBe(2500);
    expect(motion.duration.toastLong).toBe(6000);
    expect(source).toContain("motion.duration.toast");
    expect(source).not.toMatch(/=\s*2500\b/);
  });

  it("MotionPressable > given web hover and press > then feedback is transform-only", () => {
    const source = readMobileFile("src/components/MotionPressable.tsx");

    expect(source).not.toContain("hoverLiftStyle");
    expect(source).not.toContain("restingHoverStyle");
    expect(source).not.toContain("box-shadow");
    expect(source).toContain("transitionProperty: motion.cssTransition.property");
    expect(source).toContain('willChange: "transform"');
  });

  it("animatedMotion helpers > given shared timing wrappers > then default to motion.useNativeDriver", () => {
    const source = readMobileFile("src/theme/animatedMotion.ts");

    expect(source).toContain("runOpacityTiming");
    expect(source).toContain("runTransformTiming");
    expect(source).toContain("runLayoutTiming");
    expect(source).toContain("runAccordionMotion");
    expect(source).toContain("runFadeSlideTiming");
    expect(source).toContain("useNativeDriver: config.useNativeDriver ?? motion.useNativeDriver");
  });

  it("GoLink banner collapse > given cover > then height-true accordion unmounts at 0 (#1122)", () => {
    const source = readMobileFile("src/screens/home/MobileTabletGoLinkBannerCollapse.tsx");

    expect(source).toContain("bannerMounted");
    expect(source).toContain("measuredHeight");
    expect(source).toContain("runAccordionMotion");
    expect(source).toContain("setBannerMounted(false)");
    expect(source).toMatch(/if \(!finished \|\| !isCoveredRef\.current\)/);
    expect(source).not.toMatch(/scaleY\s*:/);
    expect(source).not.toContain("useLayoutNativeDriver");
  });

  it("GoLink sheet toggle > given a cover/uncover press > then the whole reflow rides one native LayoutAnimation", () => {
    const source = readMobileFile("src/screens/CustomerHomeScreen.tsx");

    // The cover state reflows three siblings at once (the banner unmount, the
    // sticky-search padding, and the content sheet). Animating any one of them
    // in isolation desynchronizes the other two — verified live on the
    // simulator — so the toggle configures a LayoutAnimation for the NEXT
    // layout pass and lets the native UI thread move the entire tree together.
    // Reduced motion skips the configure call and keeps the instant snap.
    expect(source).toContain("configureStageChange(reducedMotion)");
    expect(source).toContain("toggleMobileTabletGoLinkCovered");
  });

  it("stage changes > given menu selection reflows layout > then they ride the shared configureStageChange helper", () => {
    const helper = readMobileFile("src/theme/stageChange.ts");
    const sectionTabs = readMobileFile("src/components/CustomerSectionTabs.tsx");
    const filterBar = readMobileFile("src/components/ListFilterBar.tsx");
    const home = readMobileFile("src/screens/CustomerHomeScreen.tsx");

    // One helper owns the LayoutAnimation configure + reduced-motion guard so
    // no call site can forget either. Section-tab selection redistributes tab
    // widths and filter flips swap option rows/result lists — both are layout
    // reflows, so both must animate at the state change, never per component.
    expect(helper).toContain("LayoutAnimation.configureNext");
    expect(helper).toContain("reducedMotion");
    expect(helper).toContain("motion.duration.accordionExpand");
    expect(sectionTabs).toContain("configureStageChange");
    expect(filterBar).toContain("configureStageChange");
    expect(home).toContain("configureStageChange");
    // Call sites must not hand-roll the configure call.
    expect(sectionTabs).not.toContain("LayoutAnimation.configureNext");
    expect(filterBar).not.toContain("LayoutAnimation.configureNext");
    expect(home).not.toContain("LayoutAnimation.configureNext(");
  });

  it("bottom nav > given a tab press on native > then a selection haptic fires (checklist.design tab bar)", () => {
    const source = readMobileFile("src/components/CustomerMobileBottomNav.tsx");

    // checklist.design's mobile tab-bar list calls for haptic feedback on tab
    // switch. expo-haptics ships in the app already; selectionAsync is the
    // subtle tick appropriate for navigation (not impact). Web is excluded —
    // the module is native-only, and the promise is fire-and-forget so a
    // haptics failure can never delay navigation.
    expect(source).toContain("Haptics.selectionAsync()");
    expect(source).toMatch(/Platform\.OS !== "web"[\s\S]{0,120}selectionAsync/);
  });

  it("auth web polish > given OTP and consent cells > then CSS transitions avoid paint-heavy properties", () => {
    const source = readCustomerAuthSources(mobileRoot);

    expect(source).toContain('transitionProperty: "transform, opacity"');
    expect(source).not.toContain('transitionProperty: "background-color, border-color, box-shadow"');
    expect(source).not.toContain(
      'transitionProperty: "transform, border-color, box-shadow, background-color"'
    );
  });
});

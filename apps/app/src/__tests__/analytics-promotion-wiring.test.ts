import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readHomeSources } from "../test-support/homeSource";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (relativePath: string) =>
  readFileSync(path.join(mobileRoot, relativePath), "utf8");

// Slice 3 — wire select_promotion onto the home banner tap. HeroBannerLink wraps
// BOTH main and side banners in one <Link>, so wiring there covers every banner.
// The event must fire on tap then let navigation proceed (expo-router Link.js
// composes onPress: it calls the provided onPress first, then navigates unless
// defaultPrevented). Props mirror web trackPromotionSelect, using only REAL
// HomeHeroBanner fields (id/placement/href — there is no separate name field).
describe("home banner select_promotion wiring", () => {
  const home = readHomeSources(mobileRoot);

  it("imports the promotion event helper (bus path, no useAnalytics)", () => {
    expect(home).toContain("trackPromotionSelect");
    expect(home).toContain('from "@mobile/analytics/events"');
    expect(home).not.toContain("useAnalytics");
  });

  /*
   * #1412 split banner presses into two branches — an in-app route via Link, and
   * an external URL via Linking.openURL — so the tracker moved out of an inline
   * arrow into a named `track` helper both branches call.
   *
   * Asserted as "every press path tracks" rather than as one literal onPress
   * shape: the risk this test exists to catch is a banner tap that reports
   * nothing, and the external branch is the one that could silently skip it.
   */
  it("HeroBannerLink fires trackPromotionSelect on every banner press path", () => {
    const heroLink = readMobileFile("src/screens/home/HeroBannerLink.tsx");

    expect(heroLink).toMatch(/const track = \(\) =>\s*\n?\s*trackPromotionSelect\(/);
    // The in-app branch composes it onto Link, which runs it before navigating.
    expect(heroLink).toContain("onPress={track}");
    // The external branch must track BEFORE handing off to the browser.
    expect(heroLink).toMatch(/track\(\);\s*\n\s*void Linking\.openURL\(/);
  });

  it("maps the real banner fields to the web promotion property names", () => {
    expect(home).toContain("promotionId: banner.id");
    expect(home).toContain("promotionName: banner.id");
    expect(home).toContain("creativeSlot: banner.placement");
    expect(home).toContain("destination: banner.href");
  });

  it("passes null client into the tracker (D2 stage 3 bus path)", () => {
    expect(home).toMatch(/trackPromotionSelect\(\s*null/);
  });
});

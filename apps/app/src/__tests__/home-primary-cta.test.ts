import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readHomeRouter, readHomeSources } from "../test-support/homeSource";
import {
  HOME_GOLINK_COVERED_BY_DEFAULT,
  HOME_PASTE_AND_GO_LABEL,
} from "@mobile/features/homePrimaryCta";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");

describe("GGC-283 homepage primary CTA (Week A)", () => {
  it("keeps Paste and Go as the only labelled GoLink action", () => {
    expect(HOME_PASTE_AND_GO_LABEL).toBe("Paste and Go");
  });

  it("covers the homepage GoLink paste box on first paint", () => {
    expect(HOME_GOLINK_COVERED_BY_DEFAULT).toBe(true);
  });

  it("keeps the retired shop-pick pill off every home surface", () => {
    const home = readHomeSources(mobileRoot);
    const router = readHomeRouter(mobileRoot);
    const header = readFileSync(
      resolve(mobileRoot, "src/screens/home/MobileTabletHomeHeader.tsx"),
      "utf8",
    );

    // Retired: the pill sat above the GoLink banner on desktop and read
    // "Pick a shop, then tap Shop Now". Nothing should mount it again.
    expect(home).not.toContain("HomePrimaryShopCta");
    expect(home).not.toContain("Pick a shop, then tap Shop Now");
    expect(header).not.toContain("HomePrimaryShopCta");

    expect(router).toContain("HOME_GOLINK_COVERED_BY_DEFAULT");
    expect(router).toMatch(
      /useState\(\s*HOME_GOLINK_COVERED_BY_DEFAULT,?\s*\)/,
    );
    expect(router).toMatch(
      /new Animated\.Value\(HOME_GOLINK_COVERED_BY_DEFAULT \? 1 : 0\)/,
    );

    const sandwich = router.slice(
      router.indexOf("const chromeSandwich"),
      router.indexOf("const homeSections"),
    );
    expect(sandwich).toContain("desktopGoLinkBanner");

    // Phone header: the MyCashBack recovery nudge crowded GoGoLink.
    expect(header).not.toContain("MyCashbackSetupNudgeBanner");
    expect(header).toContain("MobileTabletGoLinkBannerCollapse");
  });

  it("desktop Paste and Go is outline secondary, not a second filled primary", () => {
    const styles = readFileSync(
      resolve(mobileRoot, "src/screens/home/customerHomeStyles.ts"),
      "utf8",
    );
    const banner = readFileSync(
      resolve(mobileRoot, "src/screens/home/DesktopGoLinkBanner.tsx"),
      "utf8",
    );
    const pasteAction = styles.slice(
      styles.indexOf("desktopGoLinkAction:"),
      styles.indexOf("mobileTabletGoLinkAction:"),
    );
    const pasteText = styles.slice(
      styles.indexOf("desktopGoLinkActionText:"),
      styles.indexOf("mobileTabletGoLinkActionText:"),
    );
    const controls = styles.slice(
      styles.indexOf("desktopGoLinkControls:"),
      styles.indexOf("mobileTabletGoLinkControls:"),
    );

    expect(styles).not.toContain("homePrimaryShopCta");
    expect(pasteAction).not.toContain("backgroundColor: colors.primary");
    expect(pasteAction).toContain("borderWidth: 1");
    expect(pasteAction).not.toMatch(/boxShadow:\s*"0 8px 28px/);
    expect(pasteText).not.toContain("color: colors.onPrimary");
    expect(pasteText).toContain("color: colors.primary");
    expect(controls).toContain('flexDirection: "row"');

    const inputAt = banner.indexOf("styles.desktopGoLinkInputField");
    const actionAt = banner.indexOf("styles.desktopGoLinkAction,");
    expect(inputAt).toBeGreaterThan(-1);
    expect(actionAt).toBeGreaterThan(inputAt);
  });
});

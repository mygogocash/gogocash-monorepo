import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";
import overlayEn from "@mobile/messages/mobile-overlay.en.json";
import overlayTh from "@mobile/messages/mobile-overlay.th.json";
import overlayVi from "@mobile/messages/mobile-overlay.vi.json";
import { readHomeRouter, readHomeSources } from "../test-support/homeSource";
import {
  HOME_GOLINK_COVERED_BY_DEFAULT,
  HOME_PASTE_AND_GO_LABEL,
  HOME_PRIMARY_CTA_HREF,
  HOME_PRIMARY_CTA_LABEL,
  HOME_PRIMARY_CTA_TEST_ID,
} from "@mobile/features/homePrimaryCta";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");

describe("GGC-283 homepage primary CTA (Week A)", () => {
  it("locks the CEO Thai string onto English that is not Paste and Go", () => {
    expect(HOME_PRIMARY_CTA_LABEL).toBe("Pick a shop, then tap Shop Now");
    expect(HOME_PASTE_AND_GO_LABEL).toBe("Paste and Go");
    expect(HOME_PRIMARY_CTA_LABEL).not.toBe(HOME_PASTE_AND_GO_LABEL);
    expect(translateCopy(HOME_PRIMARY_CTA_LABEL, "th")).toBe(
      "เลือกร้าน แล้วกดช้อปเลย",
    );
    expect(translateCopy(HOME_PRIMARY_CTA_LABEL, "vi")).toBe(
      "Chọn cửa hàng, rồi nhấn Mua ngay",
    );
    expect(translateCopy(HOME_PRIMARY_CTA_LABEL, "en")).toBe(
      HOME_PRIMARY_CTA_LABEL,
    );

    // Overlay is the mobile home for this string (`sync:i18n` overwrites
    // packages/i18n). Pin the key so a reverse-index collision cannot silently
    // drop the Pim lock copy while translateCopy still looks green.
    expect(overlayEn.homePrimaryShopCta).toBe(HOME_PRIMARY_CTA_LABEL);
    expect(overlayTh.homePrimaryShopCta).toBe("เลือกร้าน แล้วกดช้อปเลย");
    expect(overlayVi.homePrimaryShopCta).toBe(
      "Chọn cửa hàng, rồi nhấn Mua ngay",
    );
    expect(EN_VALUE_TO_KEY.get(HOME_PRIMARY_CTA_LABEL)).toBe(
      "homePrimaryShopCta",
    );
    expect(MESSAGES.th.homePrimaryShopCta).toBe("เลือกร้าน แล้วกดช้อปเลย");
  });

  it("sends pick-a-shop to All Shops, not a paste URL", () => {
    expect(HOME_PRIMARY_CTA_HREF).toBe("/shops");
    expect(HOME_PRIMARY_CTA_TEST_ID).toBe("home-primary-shop-cta");
  });

  it("covers the homepage GoLink paste box on first paint", () => {
    expect(HOME_GOLINK_COVERED_BY_DEFAULT).toBe(true);
  });

  it("renders the CTA through tc() so logged-out Thai locale cannot skip the catalog", () => {
    const cta = readFileSync(
      resolve(mobileRoot, "src/screens/home/HomePrimaryShopCta.tsx"),
      "utf8",
    );
    expect(cta).toContain("tc(HOME_PRIMARY_CTA_LABEL)");
    expect(cta).not.toContain(HOME_PRIMARY_CTA_LABEL);
  });

  it("wires shop-pick ahead of Paste and Go on home", () => {
    const home = readHomeSources(mobileRoot);
    const router = readHomeRouter(mobileRoot);
    const header = readFileSync(
      resolve(mobileRoot, "src/screens/home/MobileTabletHomeHeader.tsx"),
      "utf8",
    );

    expect(home).toContain("HomePrimaryShopCta");
    expect(router).toContain("HOME_GOLINK_COVERED_BY_DEFAULT");
    // Outside the local design mix (always, in release builds) the default is HOME_GOLINK_COVERED_BY_DEFAULT.
    expect(router).toContain(
      "const sheetCoveredByDefault = mixBannerCover ? false : HOME_GOLINK_COVERED_BY_DEFAULT;",
    );
    expect(router).toMatch(
      /useState\(\s*sheetCoveredByDefault,?\s*\)/,
    );
    expect(router).toMatch(
      /new Animated\.Value\(sheetCoveredByDefault \? 1 : 0\)/,
    );

    const sandwich = router.slice(
      router.indexOf("const chromeSandwich"),
      router.indexOf("const homeSections"),
    );
    expect(sandwich).toContain("<HomePrimaryShopCta");
    expect(sandwich.indexOf("<HomePrimaryShopCta")).toBeLessThan(
      sandwich.indexOf("desktopGoLinkBanner"),
    );

    const headerBody = header.slice(
      header.indexOf("export function MobileTabletHomeHeader"),
    );
    // Founder 2026-09-07: hide the phone/tablet pill — GoLink stays the
    // covered primary chrome on small screens. Desktop shop-pick remains.
    expect(headerBody).not.toContain("<HomePrimaryShopCta");

    // Phone header: the MyCashBack recovery nudge crowded GoGoLink. Keep it off.
    expect(headerBody).not.toContain("MyCashbackSetupNudgeBanner");
    expect(router).not.toContain("MyCashbackSetupNudgeBanner");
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
    const shopCta = styles.slice(
      styles.indexOf("homePrimaryShopCta:"),
      styles.indexOf("homePrimaryShopCtaOnHero:"),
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

    expect(shopCta).toContain("backgroundColor: colors.primary");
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

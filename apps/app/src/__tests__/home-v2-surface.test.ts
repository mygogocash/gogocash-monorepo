import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(resolve(mobileRoot, file), "utf8");

describe("Home v2 product truth (source)", () => {
  const cashback = read("src/screens/home/HomeCashbackSummary.tsx");
  const band = read("src/screens/home/HomeV2HeroBand.tsx");
  const carousel = read("src/screens/home/HomeV2HeroCarousel.tsx");
  const banners = read("src/screens/home/HomeHeroBanners.tsx");
  const router = read("src/screens/CustomerHomeScreen.tsx");
  const header = read("src/screens/home/HomeV2Header.tsx");
  const profile = read("src/screens/home/HomeV2ProfileButton.tsx");

  it("never hard-codes a currency next to money", () => {
    expect(cashback).not.toMatch(/["'`} ]THB\b/);
    expect(cashback).toContain("metric.currency");
    expect(cashback).toContain("resolveWalletBaseCurrency");
  });

  it("keeps money off fixtures and the order-ID claim off Home", () => {
    expect(cashback.match(/fixtureData: null/g)).toHaveLength(2);
    for (const source of [cashback, band, router, carousel, header, profile]) {
      expect(source).not.toContain("/missing-orders");
    }
  });

  it("puts no numbers, rates or promises in the hero band copy", () => {
    const literals = [...band.matchAll(/tc\("([^"]+)"/g)].map((match) => match[1]);
    // The pinned header greets by name now (LINE-style top); the band keeps
    // one number-free line.
    expect(literals).toEqual(expect.arrayContaining(["Earn cashback every time you shop"]));
    expect(literals).not.toContain("Hi, {name}");
    expect(literals).not.toContain("Start shopping");
    for (const literal of literals) expect(literal).not.toMatch(/\d|%/);
  });

  it("parallaxes on the UI thread and holds still under Reduce Motion", () => {
    expect(band).toContain("useScrollOffset(scrollRef)");
    expect(band).toContain("reducedMotion\n            ? 0");
    expect(band).toContain('Platform.OS === "web" ? [reducedMotion] : undefined');
  });

  it("autoplays the v2 carousel on the v2 delay, only while focused and never under Reduce Motion", () => {
    expect(carousel).toContain("motion.duration.heroAutoplayDelayV2");
    expect(carousel).toContain("useFocusEffect");
    expect(carousel).toMatch(/if \(reducedMotion \|\| count <= 1/);
    expect(carousel).toContain("if (count === 0) return null;");
    // The legacy timer stays off while v2 runs its own.
    expect(banners).toMatch(/primaryOnly \|\|\s*\n\s*reducedMotion/);
  });

  it("mounts no shop-pick CTA on v2 Home (founder removal 2026-09-27); desktop keeps it", () => {
    // knowledge/cashback/homepage-cta.md: v2 phone/tablet Home has no shop-pick CTA.
    expect(band).not.toContain("HomePrimaryShopCta");
    const services = router.slice(
      router.indexOf("function HomeServices"),
      router.indexOf("function HomeServices") + 1500,
    );
    expect(services).not.toContain("<HomePrimaryShopCta");
    expect(router).toContain("{homeLayout.isDesktop ? <HomePrimaryShopCta /> : null}");
    for (const source of [band, router, carousel, header]) {
      expect(source).not.toContain('tc("Start shopping")');
      expect(source).not.toContain("home-v2-start-shopping");
    }
  });

  it("shows CMS ads directly under the search header, once, with the band as the empty fallback", () => {
    expect(router).toMatch(
      /shellVariant === "v2" \? homeV2ShowsAds \? <><HomeV2GreetingBand \/><View [^>]*><HomeV2AdsBanner [^\n]*? \/><\/View><\/> : <HomeV2HeroBand /,
    );
    // The old lower slot is gone: v2 never renders the legacy banner block.
    const v2Branch = router.slice(router.indexOf("<HomeServices showsAds"), router.indexOf("</> : homeSections}"));
    expect(v2Branch).not.toContain("heroBanners");
    expect(router).toContain("homeV2BannersLive && (homeV2Promo.banners.length > 0 || homeV2Promo.loading)");
    // Every slide keeps its CMS link through the shared link component.
    expect(carousel).toMatch(/<HeroBannerLink\s+banner=\{banner\}/);
    expect(carousel).toContain("resolveHomeHeroBanners(");
    expect(carousel).toContain('banner.placement === "main"');
  });

  it("keeps the cashback card off ad artwork: it overlaps only the band", () => {
    expect(router).toContain("marginTop: homeV2CashbackCardOffset(!showsAds)");
    expect(router).not.toContain("marginTop: -HOME_V2_CARD_OVERLAP");
  });

  it("keeps the language & region sheet reachable on Home through the region notice", () => {
    expect(header).not.toContain("CustomerLocaleRegionSheet");
    expect(header).not.toContain('tc("Language and region")');
    expect(router).toMatch(
      /shellVariant === "v2" && homeV2RegionSheetOpen \? \(\s*<CustomerLocaleRegionSheet onClose=\{\(\) => setHomeV2RegionSheetOpen\(false\)\} \/>/,
    );
    expect(band).toContain("<DetectedRegionBanner onChangePress={onRegionChange}");
    expect(carousel).toContain("<DetectedRegionBanner onChangePress={onRegionChange}");
  });

  it("reuses the Me card's GoGoPass rule for the header avatar ring instead of a copy", () => {
    expect(profile).toContain("isGoGoPassEnabled() && isGoGoPassSubscriber(readMembershipTier(");
    expect(profile).toContain('from "@mobile/lib/membershipTier"');
    expect(profile).toContain("buildProtectedLoginRedirect(HOME_V2_PROFILE_HREF)");
    expect(profile).toContain('accessibilityLabel={tc("Profile")}');
  });
});

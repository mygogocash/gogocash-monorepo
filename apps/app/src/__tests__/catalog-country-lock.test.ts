import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function read(rel: string): string {
  return fs.readFileSync(path.join(mobileRoot, rel), "utf8");
}

/**
 * Membership-first catalog: signed-in `?country=` is `user.market`, not the
 * browse picker. Logged-out still uses the picker.
 */
describe("membership catalog country lock", () => {
  it("account resources > given a session market > then query that market, not the picker", () => {
    const source = read("src/account/customerAccountResource.ts");
    expect(source).toContain("useCatalogCountry");
    expect(source).toContain("regionCode: catalogCountry");
  });

  it("directory / search / claim / GoLink fetchers > then share the same catalog country", () => {
    const files = [
      "src/account/useDirectoryOfferBrowse.ts",
      "src/account/useDirectoryOfferSearch.ts",
      "src/account/useCategoryOfferBrowse.ts",
      "src/account/useOfferSearch.ts",
      "src/account/useClaimBrandOptions.ts",
      "src/features/useGoLinkResolution.ts",
    ];
    for (const file of files) {
      expect(read(file), file).toContain("useCatalogCountry");
    }
  });

  it("bottom nav market > then reuses the catalog country resolver so chrome cannot drift", () => {
    const nav = read("src/navigation/bottomNavMarketItems.ts");
    expect(nav).toContain("resolveCatalogCountry");
  });

  it("locale chrome > given a membership market > then hides the region picker", () => {
    const control = read("src/components/CustomerLocaleRegionControl.tsx");
    const sheet = read("src/components/CustomerLocaleRegionSheet.tsx");
    const settings = read("src/components/LanguageRegionSection.tsx");
    const banner = read("src/screens/home/DetectedRegionBanner.tsx");
    expect(control).toContain("sessionMembershipMarket");
    expect(sheet).toContain("sessionMembershipMarket");
    expect(settings).toContain("sessionMembershipMarket");
    expect(banner).toContain("sessionMembershipMarket");
  });

  it("locked shopping-country helper > then keeps reviewed Thai and Vietnamese", () => {
    const english =
      "Your shopping country is set by your account. You can still change language.";
    expect(translateCopy(english, "th")).toBe(
      "ประเทศที่คุณช้อปถูกกำหนดตามบัญชีของคุณ เปลี่ยนได้เฉพาะภาษา",
    );
    expect(translateCopy(english, "vi")).toBe(
      "Quốc gia mua sắm được gắn với tài khoản. Bạn vẫn có thể đổi ngôn ngữ.",
    );
  });

  it("home warmup > then prefetches the membership catalog country, not hardcoded TH", () => {
    const prefetch = read("src/account/accountResourcePrefetch.ts");
    const warmup = read("src/providers/AccountResourceWarmup.tsx");
    expect(prefetch).toContain("catalogCountry");
    expect(prefetch).not.toMatch(/regionCode:\s*DEFAULT_REGION/);
    expect(warmup).toContain("useCatalogCountry");
    expect(warmup).toContain("useMobileSessionHydrated");
    expect(warmup).toContain("catalogCountry");
  });

  it("native bootstrap > then withholds catalog until the session snapshot is hydrated", () => {
    const providers = read("src/providers/AppProviders.tsx");
    const resource = read("src/account/customerAccountResource.ts");
    expect(providers).toContain("useMobileSessionHydrated");
    expect(providers).toContain("sessionHydrated");
    expect(resource).toContain("useMobileSessionHydrated");
    expect(resource).toContain("sessionHydrated");
  });

  it("directory / search / claim / GoLink fetchers > then wait for session hydration", () => {
    const files = [
      "src/account/useDirectoryOfferBrowse.ts",
      "src/account/useDirectoryOfferSearch.ts",
      "src/account/useCategoryOfferBrowse.ts",
      "src/account/useOfferSearch.ts",
      "src/account/useClaimBrandOptions.ts",
      "src/features/useGoLinkResolution.ts",
    ];
    for (const file of files) {
      expect(read(file), file).toContain("useMobileSessionHydrated");
    }
  });
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  shopCashbackTipIds,
  type ShopCashbackTip,
} from "@mobile/components/shop/shopCashbackTipsTypes";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import {
  SHOP_V2_REFERRAL_NUMBER_FREE_COPY,
  SHOP_V2_RELATED_GRID_MAX,
  SHOP_V2_RELATED_RAIL_MAX,
  SHOP_V2_TIP_TONES,
  buildShopV2RelatedSections,
  hasShopV2LiveReferralPercent,
  resolveShopV2ReferralCopy,
  resolveShopV2Tips,
  toShopV2RelatedStore,
} from "@mobile/screens/v2/shop/shopV2ExtrasModel";
import { buildReferralCardCopy } from "@mobile/api/referralBonusCopy";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

/*
 * Lower v2 shop-detail sections (tips, referral, quest, related): pure
 * decisions plus source guards that keep them presentation-only and wired to
 * the controller's existing data and handlers.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relative: string) => fs.readFileSync(path.join(mobileRoot, relative), "utf8");
const code = (source: string) =>
  source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const TIPS = "src/screens/v2/shop/ShopV2CashbackTips.tsx";
const REFERRAL = "src/screens/v2/shop/ShopV2ReferralCard.tsx";
const QUEST = "src/screens/v2/shop/ShopV2QuestCard.tsx";
const RELATED = "src/screens/v2/shop/ShopV2RelatedBrands.tsx";

function store(overrides: Partial<BrandDirectoryStore> & { id: string }): BrandDirectoryStore {
  return {
    addedAt: "",
    brand: `Brand ${overrides.id}`,
    cashback: "5%",
    category: "fashion",
    href: `/brand-href/${overrides.id}`,
    label: "",
    logoUri: "",
    popularity: 1,
    position: 1,
    showGrabCoupon: false,
    shopType: "normal",
    tint: "#EAF4FF",
    ...overrides,
  };
}

const TIPS_FIXTURE: readonly ShopCashbackTip[] = [
  {
    id: "excluded-products",
    kind: "highlight",
    badgeKey: "excludedProductsLabel",
    leadKey: "excludedProductsTipLead",
    emphasisKey: "excludedProductsTipEmphasis",
    showLiveVideoLabels: true,
  },
  { id: "check-terms", kind: "text", titleKey: "t", bodyKey: "b" },
  { id: "empty-cart", kind: "text", titleKey: "t", bodyKey: "b", merchantCategories: ["travel"] },
];

describe("shop detail v2 extras — tips", () => {
  it("gives every tip a status tone by meaning — never another service's hue", () => {
    const statusTones = new Set(["success", "pending", "danger", "info", "neutral"]);
    for (const id of shopCashbackTipIds) {
      expect(statusTones.has(SHOP_V2_TIP_TONES[id]), id).toBe(true);
    }
    expect(SHOP_V2_TIP_TONES["excluded-products"]).toBe("danger");
    expect(SHOP_V2_TIP_TONES["check-terms"]).toBe("pending");
    expect(SHOP_V2_TIP_TONES["payment-fail"]).toBe("pending");
    for (const id of ["restart-platform", "no-adblock", "empty-cart", "accept-cookies"] as const) {
      expect(SHOP_V2_TIP_TONES[id], id).toBe("info");
    }
    const tips = code(read(TIPS));
    expect(tips).toContain("v2StatusTone(colors, SHOP_V2_TIP_TONES[tip.id])");
    expect(tips).not.toContain("getServiceTone");
  });

  it("keeps the legacy category filter: travel-only tips show only on travel shops", () => {
    expect(resolveShopV2Tips(TIPS_FIXTURE, "fashion").map((tip) => tip.id)).toEqual([
      "excluded-products",
      "check-terms",
    ]);
    expect(resolveShopV2Tips(TIPS_FIXTURE, "travel").map((tip) => tip.id)).toEqual([
      "excluded-products",
      "check-terms",
      "empty-cart",
    ]);
    expect(resolveShopV2Tips([], "travel")).toEqual([]);
  });
});

describe("shop detail v2 extras — related stores", () => {
  it("a single brand links to /shop/{id}, as the legacy rail did", () => {
    const card = toShopV2RelatedStore(store({ id: "offer-a", href: "/brand/whatever" }), "brands");
    expect(card).toMatchObject({ id: "offer-a", href: "/shop/offer-a", cashback: "5%" });
  });

  it("platform shops keep their mapper href (the Xtra route) and Xtra flag", () => {
    const href = "/shop/offer-p?xtra=1&xtraShopId=77";
    const card = toShopV2RelatedStore(
      store({ id: "xtra-77", href, cashback: "1.5%", isXtra: true }),
      "shops",
    );
    expect(card).toMatchObject({ href, cashback: "1.5%", isXtra: true });
  });

  it("a deal's voucher code never becomes a rate line", () => {
    const deal = store({ id: "deal-1", cashback: "SAVE50", href: "/shop/offer-d", isXtra: true });
    // Without the rule, the kit would print "Up to SAVE50".
    expect(resolveListRate(deal.cashback)).toBe("SAVE50");
    const card = toShopV2RelatedStore(deal, "deals");
    expect(card.cashback).toBe("");
    expect(resolveListRate(card.cashback)).toBeNull();
    expect(card.href).toBe("/shop/offer-d");
  });

  it("a single brand gets one two-up grid capped at four", () => {
    const sections = buildShopV2RelatedSections({
      isPlatform: false,
      platformDeals: [store({ id: "d" })],
      platformShops: [store({ id: "s" })],
      relatedBrands: Array.from({ length: 6 }, (_, i) => store({ id: `b${i}` })),
    });
    expect(sections.map((section) => [section.id, section.layout])).toEqual([["brands", "grid"]]);
    expect(sections[0].stores).toHaveLength(SHOP_V2_RELATED_GRID_MAX);
    expect(sections[0].stores.map((s) => s.id)).toEqual(["b0", "b1", "b2", "b3"]);
  });

  it("a platform gets its shops then its deals as rails, and never the brand grid", () => {
    const sections = buildShopV2RelatedSections({
      isPlatform: true,
      platformDeals: Array.from({ length: 8 }, (_, i) => store({ id: `d${i}`, cashback: "CODE1" })),
      platformShops: [store({ id: "s0" })],
      relatedBrands: [store({ id: "b0" })],
    });
    expect(sections.map((section) => [section.id, section.layout])).toEqual([
      ["shops", "rail"],
      ["deals", "rail"],
    ]);
    expect(sections[1].stores).toHaveLength(SHOP_V2_RELATED_RAIL_MAX);
    expect(sections[1].stores.every((s) => s.cashback === "")).toBe(true);
  });

  it("drops empty sections so an empty or failed feed hides the section", () => {
    expect(
      buildShopV2RelatedSections({
        isPlatform: true,
        platformDeals: [],
        platformShops: [store({ id: "s0" })],
        relatedBrands: [],
      }).map((section) => section.id),
    ).toEqual(["shops"]);
    expect(
      buildShopV2RelatedSections({
        isPlatform: false,
        platformDeals: [],
        platformShops: [],
        relatedBrands: [],
      }),
    ).toEqual([]);
  });
});

describe("shop detail v2 extras — source guards", () => {
  const screen = readCustomerShopDetailSources(mobileRoot);
  const v2Block = screen.slice(
    screen.indexOf("const v2PhoneDetailBody"),
    screen.indexOf("const detailBody"),
  );

  it("the v2 slots render the v2 sections with the controller's own data and handlers", () => {
    expect(v2Block).toContain("tipsSlot={<ShopV2CashbackTips shop={shop} />}");
    expect(v2Block).toMatch(
      /<ShopV2ReferralCard\s+bonusPercent=\{referralBonusPercent\}\s+onShare=\{handleShareReferral\}\s+referralCopy=\{referralCopy\}/,
    );
    expect(v2Block).toMatch(
      /<ShopV2QuestCard\s+banner=\{shop\.questBanner\}\s+source=\{questBannerAssets\[shop\.questBanner\.imageAsset\]\}/,
    );
    expect(v2Block).toMatch(/<ShopExploreRelated[\s\S]*?variant="v2"/);
    // The v2 body no longer mounts the legacy lower components.
    expect(v2Block).not.toMatch(/<ShopCashbackTipsPanel|<ShopReferralCard|<ShopQuestBanner/);
  });

  it("legacy phone and desktop keep their legacy lower components", () => {
    const legacy = screen.replace(v2Block, "");
    expect(legacy).toContain("<ShopCashbackTipsPanel shop={shop} />");
    expect(legacy).toContain("<ShopQuestBanner shop={shop} />");
    expect(legacy).toMatch(/<ShopReferralCard\s+onShare=\{handleShareReferral\}/);
    expect(legacy).toMatch(/renderRail\(tc\("Explore more brands"\), relatedBrands, false\)/);
  });

  it("the referral percent is never typed in the v2 card (it comes from useReferralBonusPercent)", () => {
    const source = code(read(REFERRAL));
    // Decorative svg geometry (cx="12%") is not copy; any other percent is.
    expect(source.replace(/\b(?:cx|cy|r|height|width)="[^"]*"/g, "")).not.toMatch(/\d+(\.\d+)?\s*%/);
    expect(source).toContain("tc(referralCopy.title)");
    // The title carries the percent: strong ink, never the hue.
    expect(source).toMatch(/styles\.title,\s*\{\s*color:\s*surfaces\.inkStrong\s*\}/);
    expect(screen).toMatch(
      /const referralBonusPercent = useReferralBonusPercent\(\);\s*const referralCopy = buildReferralCardCopy\(/,
    );
  });

  it("the related sections render only through the BrandCardV2 kit with source_section explore", () => {
    const source = code(read(RELATED));
    expect(source).toMatch(/from "@mobile\/components\/v2\/shops\/BrandCardV2"/);
    expect(source).toContain("<ShopFeatureGrid");
    expect(source).toContain("<ShopShelfRail");
    expect(source.match(/sourceSection="explore"/g)).toHaveLength(2);
    expect(source).not.toMatch(/<BrandCard\b|BrandLogoTile|<BrandDetailLink|<Link\b/);
  });

  it("the quest banner stays an image behind a flat-styled Link asChild", () => {
    const source = code(read(QUEST));
    expect(source).toContain("<Link asChild href={banner.href as never}>");
    expect(source).toContain("StyleSheet.flatten");
    expect(source).toContain("<Image");
    expect(source).toContain("borderRadius: v2Shape.card");
  });

  it("the tips keep the danger status chip and the Live / Video chips", () => {
    const source = code(read(TIPS));
    expect(source).toMatch(/<StatusChip[\s\S]*?tone="danger"/);
    expect(source).toContain('catalogEnglish("merchantTipShopFromLive")');
    expect(source).toContain('catalogEnglish("merchantTipShopFromVideo")');
    expect(source).toContain('tc("Cashback Tips")');
  });

  it("none of the new sections names Shop Now or touches activation", () => {
    for (const file of [TIPS, REFERRAL, QUEST, RELATED, "src/screens/v2/shop/shopV2ExtrasModel.ts"]) {
      const source = code(read(file));
      expect(source, file).not.toMatch(/Shop now|handleShopNow|onShopNow/);
      expect(source, file).not.toMatch(/mintUserTrackingLink|registerXtraClick|openTrackedDestination/);
      expect(source, file).not.toMatch(/track[A-Z]\w*\(/);
    }
  });
});

describe("shop detail v2 extras — referral headline without a live percent", () => {
  const fixture = webShopDetailGroceryGalaxy.referral;

  it("a percent counts as live only where buildReferralCardCopy would print it", () => {
    for (const percent of [undefined, Number.NaN, 0, -5, 101]) {
      expect(hasShopV2LiveReferralPercent(percent), String(percent)).toBe(false);
    }
    for (const percent of [1, 7, 12.5, 100]) {
      expect(hasShopV2LiveReferralPercent(percent), String(percent)).toBe(true);
    }
  });

  it("no live percent > a number-free headline with the same action, never the fixture's 10%", () => {
    for (const percent of [undefined, 0, 101]) {
      const copy = resolveShopV2ReferralCopy(buildReferralCardCopy(percent, fixture), percent);
      expect(copy).toEqual({ ...SHOP_V2_REFERRAL_NUMBER_FREE_COPY, actionLabel: fixture.actionLabel });
      expect(JSON.stringify(copy)).not.toMatch(/\d/);
    }
  });

  it("a live percent > the controller's live copy, unchanged", () => {
    const live = buildReferralCardCopy(7, fixture);
    expect(resolveShopV2ReferralCopy(live, 7)).toBe(live);
    expect(live.title).toBe("7% Cashback Bonus");
  });

  it("the number-free headline is existing catalog copy, translated in Thai and Vietnamese", () => {
    for (const english of Object.values(SHOP_V2_REFERRAL_NUMBER_FREE_COPY)) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });
});

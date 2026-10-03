import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { extractTcLiterals } from "../test-support/i18nSource";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";
import { ALLOWED_FONT_SIZES } from "@mobile/theme/typeScale";
import type { TrackingPeriodStep } from "@mobile/api/merchantMapper";
import { buildTrackingPeriodSteps } from "@mobile/api/merchantMapper";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import {
  SHOP_V2_CARD_OVERLAP,
  SHOP_V2_COUPON_SUMMARY_TITLE_LIMIT,
  SHOP_V2_PRODUCT_RATE_LIMIT,
  SHOP_V2_SHEET_PADDING_TOP,
  formatShopV2MaxCap,
  isShopV2DefaultTrackingPeriod,
  isShopV2LogoShapedBanner,
  resolveShopV2HeadlineRate,
  resolveShopV2Chips,
  resolveShopV2CouponSummary,
  resolveShopV2HeaderThresholds,
  resolveShopV2HeroMode,
  resolveShopV2ProductRates,
  resolveShopV2TermsDisclosure,
  shopV2TransparentOf,
  translateShopV2TrackingDetail,
} from "@mobile/screens/v2/shop/shopDetailV2Model";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const shopV2Dir = path.join(mobileRoot, "src/screens/v2/shop");
const shopV2Files = fs
  .readdirSync(shopV2Dir)
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name, source: fs.readFileSync(path.join(shopV2Dir, name), "utf8") }));
const code = (source: string) =>
  source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("shop detail v2 model", () => {
  it("#427 > photo only while a banner exists and has not failed; otherwise the band", () => {
    expect(resolveShopV2HeroMode("https://media.example/b.png", false)).toBe("photo");
    expect(resolveShopV2HeroMode("https://media.example/b.png", true)).toBe("band");
    expect(resolveShopV2HeroMode(undefined, false)).toBe("band");
  });

  it("a banner that loads logo-shaped (the logo_circle fallback) is not a banner: band + logo tile", () => {
    expect(resolveShopV2HeroMode("https://media.example/b.png", false, true)).toBe("band");
    expect(resolveShopV2HeroMode("https://media.example/b.png", false, false)).toBe("photo");
    // Square and near-square images are logos; wide banners and 4:3 photos are not.
    expect(isShopV2LogoShapedBanner(320, 320)).toBe(true);
    expect(isShopV2LogoShapedBanner(500, 480)).toBe(true);
    expect(isShopV2LogoShapedBanner(1200, 410)).toBe(false);
    expect(isShopV2LogoShapedBanner(1920, 1080)).toBe(false);
    expect(isShopV2LogoShapedBanner(800, 600)).toBe(false);
    // No intrinsic size is not a verdict (e.g. an SVG without width/height).
    expect(isShopV2LogoShapedBanner(0, 0)).toBe(false);
    expect(isShopV2LogoShapedBanner(undefined, 320)).toBe(false);
    expect(isShopV2LogoShapedBanner(Number.NaN, 320)).toBe(false);
  });

  it("Max cap keeps the mapper currency, drops a missing one, and is absent without a cap", () => {
    expect(formatShopV2MaxCap(25, "USD")).toBe("25 USD");
    expect(formatShopV2MaxCap(500, "THB")).toBe("500 THB");
    expect(formatShopV2MaxCap(80, "")).toBe("80");
    expect(formatShopV2MaxCap(80, undefined)).toBe("80");
    expect(formatShopV2MaxCap(null, "USD")).toBeNull();
    expect(formatShopV2MaxCap(undefined, "USD")).toBeNull();
  });

  it("Max cap groups a large figure's digits for the member's locale", () => {
    expect(formatShopV2MaxCap(150000, "VND")).toBe("150,000 VND");
    expect(formatShopV2MaxCap(150000, "VND", "en")).toBe("150,000 VND");
    expect(formatShopV2MaxCap(150000, "VND", "vi")).toBe("150.000 VND");
    expect(formatShopV2MaxCap(150000, "THB", "th")).toBe("150,000 THB");
    // An unknown locale tag never hides the cap.
    expect(formatShopV2MaxCap(150000, "VND", "not a locale")).toBe("150000 VND");
  });

  it("the dark hero seam fades from the page token's own hue at alpha 0 — no hand-copied rgba", () => {
    expect(shopV2TransparentOf("#0F1110")).toBe("rgba(15, 17, 16, 0)");
    expect(shopV2TransparentOf("#FFFFFF")).toBe("rgba(255, 255, 255, 0)");
    expect(shopV2TransparentOf("#fff")).toBe("rgba(255, 255, 255, 0)");
    expect(shopV2TransparentOf("rgba(15, 17, 16, 0.45)")).toBe("rgba(15, 17, 16, 0)");
    const hero = shopV2Files.find(({ name }) => name === "ShopV2Hero.tsx")?.source ?? "";
    expect(code(hero)).toContain("shopV2TransparentOf(surfaces.page)");
    expect(code(hero)).not.toMatch(/rgba\(15,\s*17,\s*16/);
  });

  it("FE-042 > short terms show in full; long ones preview three bullets", () => {
    const short = resolveShopV2TermsDisclosure({ bullets: ["a", "b", "c", "d"] });
    expect(short).toMatchObject({ collapsible: false, hiddenBulletCount: 0 });
    expect(short.previewBullets).toEqual(["a", "b", "c", "d"]);

    const long = resolveShopV2TermsDisclosure({ bullets: ["1", "2", "3", "4", "5"] });
    expect(long).toMatchObject({ collapsible: true, hiddenBulletCount: 2 });
    expect(long.previewBullets).toEqual(["1", "2", "3"]);

    const wordy = resolveShopV2TermsDisclosure({ bullets: ["x".repeat(300), "y".repeat(300)] });
    expect(wordy.collapsible).toBe(false);
    expect(wordy.previewBullets).toHaveLength(2);

    const wordyMany = resolveShopV2TermsDisclosure({
      bullets: ["x".repeat(200), "y".repeat(200), "z".repeat(200), "w".repeat(10)],
    });
    expect(wordyMany).toMatchObject({ collapsible: true, hiddenBulletCount: 1 });
  });

  it("FE-042 > a freeform custom_terms body caps its preview lines only when long", () => {
    expect(resolveShopV2TermsDisclosure({ bullets: [], body: "short" })).toMatchObject({
      collapsible: false,
      previewBodyLines: undefined,
    });
    expect(resolveShopV2TermsDisclosure({ bullets: [], body: "b".repeat(481) })).toMatchObject({
      collapsible: true,
      previewBodyLines: 6,
    });
  });

  it("#564 > product rates collapse after five", () => {
    const rates = Array.from({ length: 7 }, (_, index) => index);
    expect(resolveShopV2ProductRates(rates, false)).toEqual({
      collapsible: true,
      hiddenCount: 2,
      visible: rates.slice(0, SHOP_V2_PRODUCT_RATE_LIMIT),
    });
    expect(resolveShopV2ProductRates(rates, true).visible).toHaveLength(7);
    expect(resolveShopV2ProductRates([1, 2, 3], false)).toEqual({
      collapsible: false,
      hiddenCount: 0,
      visible: [1, 2, 3],
    });
  });

  it("chips only for data that exists (#472 extra cashback needs an explicit true)", () => {
    expect(
      resolveShopV2Chips({ bestRate: false, expireInDays: null, showExtraCashbackTag: undefined, upsizeCount: 0 }),
    ).toEqual([]);
    expect(
      resolveShopV2Chips({ bestRate: true, expireInDays: 3, showExtraCashbackTag: true, upsizeCount: 1 }),
    ).toEqual(["upsize", "bestRate", "extraCashback", "expire"]);
    expect(
      resolveShopV2Chips({ bestRate: false, expireInDays: 0, showExtraCashbackTag: false, upsizeCount: 0 }),
    ).toEqual([]);
  });

  it("tracking details translate around the day count", () => {
    const tc = (english: string) => `[${english}]`;
    expect(translateShopV2TrackingDetail("within 30 day", tc)).toBe("[within] 30 [day]");
    expect(translateShopV2TrackingDetail("with GoGoCash", tc)).toBe("[with GoGoCash]");
  });

  describe("CouponsSummaryCard visibility (GoFood promos card, real coupons only)", () => {
    const coupons = [
      { id: "c1", name: "10% off sneakers" },
      { id: "c2", name: "Free shipping" },
      { id: "c3", name: "Buy 1 get 1" },
    ];

    it("is hidden at 0 coupons, even once the list has loaded", () => {
      expect(resolveShopV2CouponSummary([], "ready")).toBeNull();
      expect(resolveShopV2CouponSummary([], "empty")).toBeNull();
    });

    it("is hidden while loading, even when stale coupons are still in hand", () => {
      expect(resolveShopV2CouponSummary(coupons, "loading")).toBeNull();
    });

    it("is hidden on error, offline and disabled", () => {
      expect(resolveShopV2CouponSummary(coupons, "error")).toBeNull();
      expect(resolveShopV2CouponSummary(coupons, "offline")).toBeNull();
      expect(resolveShopV2CouponSummary(coupons, "disabled")).toBeNull();
    });

    it("is shown when ready: the real count plus up to two real titles", () => {
      expect(SHOP_V2_COUPON_SUMMARY_TITLE_LIMIT).toBe(2);
      expect(resolveShopV2CouponSummary(coupons, "ready")).toEqual({
        count: 3,
        titles: [
          { id: "c1", title: "10% off sneakers" },
          { id: "c2", title: "Free shipping" },
        ],
      });
      expect(resolveShopV2CouponSummary(coupons.slice(0, 1), "ready")).toEqual({
        count: 1,
        titles: [{ id: "c1", title: "10% off sneakers" }],
      });
    });

    it("never prints a blank title, but the count stays the real coupon count", () => {
      const summary = resolveShopV2CouponSummary(
        [
          { id: "blank", name: "   " },
          { id: "c2", name: "  Free shipping  " },
          { id: "c3", name: "Buy 1 get 1" },
        ],
        "ready",
      );
      expect(summary).toEqual({
        count: 3,
        titles: [
          { id: "c2", title: "Free shipping" },
          { id: "c3", title: "Buy 1 get 1" },
        ],
      });
    });
  });

  it("the title bar turns solid before the sheet reaches it, then the logo + title rise", () => {
    const thresholds = resolveShopV2HeaderThresholds({ heroHeight: 164, barHeight: 56 });
    expect(thresholds.surface).toEqual([60, 108]);
    expect(thresholds.title[0]).toBeGreaterThanOrEqual(thresholds.surface[0]);
    // The title starts as the sheet's name (hero − overlap + top padding)
    // slides under the bar. The sheet has one geometry in photo and band mode.
    expect(thresholds.title[0]).toBe(164 - SHOP_V2_CARD_OVERLAP + SHOP_V2_SHEET_PADDING_TOP - 56 - 8);
    expect(thresholds.title[1] - thresholds.title[0]).toBe(28);
  });

  describe("tracking defaults and the bar recap", () => {
    it("the fixture's default 30/30 steps are recognised by reference, not by value", () => {
      expect(isShopV2DefaultTrackingPeriod(webShopDetailGroceryGalaxy.trackingPeriod)).toBe(true);
      // A real offer that happens to send 30/30 is still real data.
      const real30 = buildTrackingPeriodSteps({ tracking_days: 30, confirm_days: 30 }) as TrackingPeriodStep[];
      expect(isShopV2DefaultTrackingPeriod(real30)).toBe(false);
      expect(isShopV2DefaultTrackingPeriod([...webShopDetailGroceryGalaxy.trackingPeriod])).toBe(false);
    });

    it("owner, 2026-09-27: the stat strip model is gone with the strip", async () => {
      const model = await import("@mobile/screens/v2/shop/shopDetailV2Model");
      expect("resolveShopV2StatCells" in model).toBe(false);
      expect("SHOP_V2_STAT_CELL_LIMIT" in model).toBe(false);
    });

    it("the floating pill recaps only a real rate", () => {
      expect(resolveShopV2HeadlineRate("7%")).toBe("7%");
      expect(resolveShopV2HeadlineRate("0%")).toBeNull();
      expect(resolveShopV2HeadlineRate("—")).toBeNull();
    });
  });
});

describe("shop detail v2 copy (en / th / vi)", () => {
  it("pins the new strings in Thai and Vietnamese", () => {
    expect(translateCopy("Cashback rates", "th")).toBe("อัตราเงินคืน");
    expect(translateCopy("Cashback rates", "vi")).toBe("Tỷ lệ hoàn tiền");
    expect(translateCopy("Take note", "th")).toBe("ข้อควรทราบ");
    expect(translateCopy("Take note", "vi")).toBe("Lưu ý");
    expect(translateCopy("Shop now at {brand}", "th", { brand: "Shopee" })).toBe("ช็อปเลยที่ Shopee");
    expect(translateCopy("Shop now at {brand}", "vi", { brand: "Shopee" })).toBe("Mua ngay tại Shopee");
    expect(translateCopy("Max cashback", "th")).toBe("เงินคืนสูงสุด");
    expect(translateCopy("Max cashback", "vi")).toBe("Hoàn tiền tối đa");
  });

  it("the upsize chip reads in Vietnamese too", () => {
    expect(translateCopy("Upsized", "vi")).toBe("Tăng hoàn tiền");
    expect(translateCopy("Now to {date}", "vi", { date: "30/9" })).toBe("Từ nay đến 30/9");
    expect(translateCopy("Upsized", "th")).toBe("อัปไซซ์");
    expect(translateCopy("Now to {date}", "th", { date: "30/9" })).toBe("วันนี้ถึง 30/9");
  });

  it("every tc() literal in the v2 shop files resolves to Vietnamese", () => {
    const untranslated = shopV2Files.flatMap(({ name, source }) =>
      extractTcLiterals(source)
        .filter((literal) => translateCopy(literal, "vi") === literal)
        .map((literal) => `${name}: ${literal}`),
    );
    expect(untranslated).toEqual([]);
  });

  it("keeps the Shop Now accessible name byte-identical to legacy in English", () => {
    // ~40 render tests and the home-first-shop e2e find it by this exact name.
    expect(translateCopy("Shop now at {brand}", "en", { brand: "Journey Shop" })).toBe(
      "Shop now at Journey Shop",
    );
  });

  it("every tc() literal in the v2 shop files resolves to Thai", () => {
    const untranslated = shopV2Files.flatMap(({ name, source }) =>
      extractTcLiterals(source)
        .filter((literal) => translateCopy(literal, "th") === literal)
        .map((literal) => `${name}: ${literal}`),
    );
    expect(untranslated).toEqual([]);
  });
});

describe("shop detail v2 source guards", () => {
  it("scans the v2 shop files", () => {
    expect(shopV2Files.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "ShopDetailV2Body.tsx",
        "ShopV2ActivationBar.tsx",
        "ShopV2IdentityCard.tsx",
        "shopDetailV2Model.ts",
      ]),
    );
  });

  it.each(shopV2Files.map(({ name, source }) => [name, source]))(
    "%s > composes no URL, mints nothing, and hardcodes no currency",
    (_name, source) => {
      const body = code(source);
      expect(body).not.toMatch(/https?:\/\//);
      expect(body).not.toContain('"THB"');
      expect(body).not.toMatch(/mintUserTrackingLink|registerXtraClick|activateManualTrackingLink/);
      expect(body).not.toMatch(/openTrackedDestination|Linking\.openURL|window\.open/);
      expect(body).not.toMatch(/track[A-Z]\w*\(/);
      expect(body).not.toContain("requestLegalAcceptancePrompt");
      expect(body.toLowerCase()).not.toMatch(/confetti|celebrat/);
      expect(body).not.toMatch(/pointerEvents=/);
      expect(body).not.toMatch(/backgroundImage|shadowOffset|shadowOpacity|shadowRadius/);
      expect(body).not.toMatch(/fontWeight:\s*"900"|letterSpacing:\s*-/);
    },
  );

  it("uses only the allowed font sizes", () => {
    const offenders = shopV2Files.flatMap(({ name, source }) =>
      [...code(source).matchAll(/fontSize:\s*(\d+(?:\.\d+)?)/g)]
        .map((match) => Number(match[1]))
        .filter((size) => !ALLOWED_FONT_SIZES.has(size) || ![13, 15, 17, 20, 22, 28, 34].includes(size))
        .map((size) => `${name}: ${size}`),
    );
    expect(offenders).toEqual([]);
  });

  // Owner, 2026-10-03 (supersedes #1090's "no back control"): one back button,
  // top-left in the collapsing header, wired to the controller's handler.
  it("only the collapsing header draws the back control, and the body passes the controller's handler", () => {
    const holders = shopV2Files
      .filter(({ source }) => /ChevronLeft|tc\("Back"\)/.test(code(source)))
      .map(({ name }) => name);
    expect(holders).toEqual(["ShopV2CollapsingHeader.tsx"]);

    const header = code(shopV2Files.find(({ name }) => name === "ShopV2CollapsingHeader.tsx")!.source);
    expect(header).toContain('testID="shop-detail-v2-back"');
    expect(header).toContain('accessibilityLabel={tc("Back")}');
    expect(header).toContain('accessibilityRole="button"');
    expect(header).toContain("hitSlop={TAP_TARGET_HIT_SLOP}");
    // The back button comes before the title in the row (top-left).
    expect(header.indexOf("<BackButton")).toBeGreaterThan(0);
    expect(header.indexOf("<BackButton")).toBeLessThan(header.indexOf('testID="shop-detail-v2-header-title"'));

    const body = code(shopV2Files.find(({ name }) => name === "ShopDetailV2Body.tsx")!.source);
    expect(body).toContain("onBack={onBack}");
    expect(readCustomerShopDetailSources(mobileRoot)).toMatch(/<ShopDetailV2Body[\s\S]*?onBack=\{handleBack\}/);
  });

  it("only the sticky bar names 'Shop now at {brand}'", () => {
    const holders = shopV2Files
      .filter(({ source }) => code(source).includes("Shop now at"))
      .map(({ name }) => name);
    expect(holders).toEqual(["ShopV2ActivationBar.tsx"]);
  });

  it("the controller branches once and keeps its single legacy Shop Now label", () => {
    const screen = readCustomerShopDetailSources(mobileRoot);
    expect(screen.match(/<ShopDetailV2Body\b/g)).toHaveLength(1);
    expect(screen).toMatch(
      /const showV2Body =\s*shellVariant === "v2" && !isDesktop && !embeddedInDualPane;/,
    );
    expect(screen.match(/accessibilityLabel=\{`Shop now at \$\{shop\.brand\}`\}/g)).toHaveLength(1);
    expect(screen).toMatch(/onShopNow=\{handleShopNow\}\s*\n\s*onUseCoupon=\{handleUseCoupon\}/);
  });
});

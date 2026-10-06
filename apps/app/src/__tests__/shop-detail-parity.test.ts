import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { filterShopCashbackTipsForCategory } from "@mobile/components/shop/shopCashbackTipsTypes";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Shop detail parity", () => {
  it("shop detail parity > given selected staging Grocery Galaxy route > then shared merchant contract matches", () => {
    expect(webShopDetailGroceryGalaxy).toMatchObject({
      id: "brand-grocery-galaxy-1001",
      brand: "Grocery Galaxy",
      bannerAsset: "home-side-watch",
      logoText: "GO",
      category: "others",
      cashback: "26.5%",
      extraCashback: "14%",
      shopNowLabel: "Shop Now",
      maxPerTransaction: "Cashback maximum up to 50 THB per transaction.",
      rateSummary: {
        from: "0%",
        upTo: "0%",
      },
    });
    expect(webShopDetailGroceryGalaxy.productRates).toEqual([
      { name: "Groceries", rate: "0%" },
      { name: "Lifestyle", rate: "0%" },
    ]);
    expect(webShopDetailGroceryGalaxy.note).toContain("Promo stack");
    expect(webShopDetailGroceryGalaxy.disclaimer).toContain(
      "maximum possible amounts",
    );
  });

  it("shop detail parity > given selected staging GoGoQuest banner > then shared banner contract matches", () => {
    expect(webShopDetailGroceryGalaxy.questBanner).toEqual({
      href: "/quest",
      imageAsset: "quest-banner-en",
      imageWidth: 720,
      imageHeight: 405,
      radius: 24,
      gapAfter: 56,
      accessibilityLabel: "GoGoQuest bonus banner",
    });
  });

  it("shop detail parity > given selected staging Cashback Tips > then shared structured tips contract matches", () => {
    expect(webShopDetailGroceryGalaxy.cashbackTips.title).toBe("Cashback Tips");
    expect(webShopDetailGroceryGalaxy.cashbackTips.tips).toHaveLength(7);

    expect(webShopDetailGroceryGalaxy.cashbackTips.tips[0]).toEqual({
      id: "excluded-products",
      kind: "highlight",
      badgeKey: "excludedProductsLabel",
      leadKey: "excludedProductsTipLead",
      emphasisKey: "excludedProductsTipEmphasis",
      showLiveVideoLabels: true,
    });

    expect(webShopDetailGroceryGalaxy.cashbackTips.tips.slice(1, 4)).toEqual([
      {
        id: "check-terms",
        kind: "text",
        titleKey: "merchantCashbackTipCheckTermsTitle",
        bodyKey: "merchantCashbackTipCheckTermsBody",
      },
      {
        id: "restart-platform",
        kind: "text",
        titleKey: "merchantCashbackTipRestartPlatformTitle",
        bodyKey: "merchantCashbackTipRestartPlatformBody",
      },
      {
        id: "no-adblock",
        kind: "text",
        titleKey: "merchantCashbackTipNoAdblockTitle",
        bodyKey: "merchantCashbackTipNoAdblockBody",
      },
    ]);

    const travelTips = webShopDetailGroceryGalaxy.cashbackTips.tips.slice(4);
    expect(travelTips).toEqual([
      {
        id: "empty-cart",
        kind: "text",
        titleKey: "merchantCashbackTipEmptyCartTitle",
        bodyKey: "merchantCashbackTipEmptyCartBody",
        merchantCategories: ["travel"],
      },
      {
        id: "payment-fail",
        kind: "text",
        titleKey: "merchantCashbackTipPaymentFailTitle",
        bodyKey: "merchantCashbackTipPaymentFailBody",
        merchantCategories: ["travel"],
      },
      {
        id: "accept-cookies",
        kind: "text",
        titleKey: "merchantCashbackTipAcceptCookiesTitle",
        bodyKey: "merchantCashbackTipAcceptCookiesBody",
        merchantCategories: ["travel"],
      },
    ]);
  });

  it("shop detail parity > given Grocery Galaxy category others > then travel-only tips are filtered out", () => {
    const visibleTips = filterShopCashbackTipsForCategory(
      webShopDetailGroceryGalaxy.cashbackTips.tips,
      webShopDetailGroceryGalaxy.category,
    );

    expect(visibleTips).toHaveLength(4);
    expect(visibleTips.map((tip) => tip.id)).toEqual([
      "excluded-products",
      "check-terms",
      "restart-platform",
      "no-adblock",
    ]);
  });

  it("shop detail parity > given selected staging shop detail > then Expo renders hero summary, cashback rail, tracking, deals, terms, and bottom nav", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("webShopDetailGroceryGalaxy");
    expect(shopFile).toContain("ShopHeroSummaryCard");
    expect(shopFile).toContain("ShopCashbackRail");
    expect(shopFile).toContain("ShopTrackingPeriod");
    expect(shopFile).toContain("ShopReferralCard");
    expect(shopFile).toContain("ShopCouponDeals");
    expect(shopFile).toContain("ShopCashbackTipsPanel");
    expect(shopFile).toContain("ShopTermsPanel");
    expect(shopFile).toContain("CustomerMobileBottomNav");
    expect(shopFile).toContain("activeRouteId={undefined}");
    expect(shopFile).toContain("home-side-watch");
    expect(shopFile).not.toContain("logoBadge");
    expect(shopFile).toContain("Cashback up to");
    expect(shopFile).toContain("Extra Cashback");
    expect(shopFile).toContain("Cashback starting from");
    expect(shopFile).toContain("Cashback Tracking Period");
    expect(shopFile).toContain("shop.deals.title");
    expect(shopFile).toContain("shop.deals.emptyTitle");
    expect(shopFile).not.toContain("Shop detail");
    expect(shopFile).not.toContain("Activate cashback");
    expect(shopFile).not.toContain("Back to shops");
  });

  it("shop detail parity > given selected staging GoGoQuest banner > then Expo locks the clickable image frame to 16:9 before deals", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("shop.questBanner.href");
    expect(shopFile).toContain("shop.questBanner.accessibilityLabel");
    expect(shopFile).toContain("StyleSheet.flatten");
    expect(shopFile).toContain("styles.questBannerFrame");
    expect(shopFile).toContain("styles.questBannerImage");
    expect(shopFile).toContain(
      "aspectRatio: shop.questBanner.imageWidth / shop.questBanner.imageHeight",
    );
    expect(shopFile).toContain('height: "100%"');
    expect(shopFile).toContain('resizeMode="cover"');
    expect(shopFile).toContain("<ShopQuestBanner shop={shop} />");
    expect(shopFile).toContain("<ShopCouponDeals");
  });

  it("shop detail parity > given selected staging Cashback Tips > then Expo renders structured panel after deals", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);
    const panelFile = readMobileFile(
      "src/components/shop/ShopCashbackTipsPanel.tsx",
    );

    expect(shopFile).not.toContain("merchantCashbackTipsImage");
    expect(shopFile).not.toContain("merchant-cashback-tips-terms");
    expect(shopFile).toContain("<ShopCouponDeals");
    expect(shopFile).toContain("<ShopCashbackTipsPanel shop={shop} />");
    expect(panelFile).toContain("filterShopCashbackTipsForCategory");
    expect(panelFile).toContain("CashbackTipHighlightCard");
    expect(panelFile).toContain("CashbackTipTextCard");
    expect(panelFile).toContain('tc("Cashback Tips")');
  });

  it("shop detail parity > given cashback tips > then each tip renders a friendly illustration", () => {
    const illustrationFile = readMobileFile(
      "src/components/shop/CashbackTipIllustration.tsx",
    );
    const highlightFile = readMobileFile(
      "src/components/shop/CashbackTipHighlightCard.tsx",
    );
    const textFile = readMobileFile(
      "src/components/shop/CashbackTipTextCard.tsx",
    );

    expect(illustrationFile).toContain('"excluded-products"');
    expect(illustrationFile).toContain('"check-terms"');
    expect(illustrationFile).toContain('"accept-cookies"');
    expect(highlightFile).toContain(
      "<CashbackTipIllustration tipId={tip.id} />",
    );
    expect(textFile).toContain("<CashbackTipIllustration tipId={tip.id} />");
    expect(textFile).not.toContain("numberBadge");
  });

  it("shop detail parity > given dark mode > then Shop Now CTA keeps contrast via pickThemed", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toMatch(
      /shopNowButton:\s*\{[\s\S]*?backgroundColor: pickThemed\(colors, colors\.ink, colors\.primary\)/,
    );
    expect(shopFile).toMatch(/shopNowText:\s*\{[\s\S]*?color: colors\.white/);
  });

  it("shop detail parity > given desktop web > then content uses full-bleed shell cap like category pages", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("desktopShellFrame");
    expect(shopFile).toContain("desktopContentCap");
    expect(shopFile).toContain("getDesktopShellOffset");
    expect(shopFile).toContain(
      "horizontalPadding={desktopFooterHorizontalOffset}",
    );
    expect(shopFile).toContain("summaryCardDesktop");
  });

  it("shop detail parity > given an unsigned user taps Shop Now > then login is required before redirect overlay", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("useAuthGuardSession");
    expect(shopFile).toContain("buildLoginRedirectWithCallback");
    expect(shopFile).toContain("setPendingShopNowIntent");
    expect(shopFile).toContain("consumePendingShopNowIntent");
    expect(shopFile).toContain("handleShopNow");
    expect(shopFile).toContain("ShopRedirectOverlay");
    expect(shopFile).toContain("decideShopNowPath");
    expect(shopFile).toContain("canResumeMintOnSession");
    expect(shopFile).toContain("login_then_mint");
    expect(shopFile).toContain("mint_on_session");
    expect(shopFile).not.toContain("continued_without_cashback");
  });

  it("shop detail parity > given WebMCP confirm > then existing Shop Now mint runs", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("confirmWebMcpActivate");
    expect(shopFile).toContain("getWebMcpSession().confirmActivate(shop.id)");
    expect(shopFile).toContain("handleShopNow()");
    expect(shopFile).toContain("getWebMcpSession().markMinted(shop.id)");
    expect(shopFile).not.toMatch(
      /confirmWebMcpActivate[\s\S]{0,240}mintUserTrackingLink/,
    );
  });

  // #432 — Favorite is hidden (not login-gated) when the user is logged out.
  it("shop detail parity > given an unsigned user > then favorite is hidden until auth", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("handleToggleFavorite");
    expect(shopFile).toContain("const showFavorite = authReady && isAuthed");
    expect(shopFile).toContain("{showFavorite ? favoriteButton : null}");
    expect(shopFile).toContain("onPress={handleToggleFavorite}");
    // Must not redirect unsigned users into login from the favorite control.
    expect(shopFile).not.toMatch(
      /handleToggleFavorite[\s\S]*?buildLoginRedirectWithCallback/,
    );
  });

  it("shop detail parity > given shop media URI changes > then banner failure state resets", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toMatch(
      /setBannerFailed\(false\)[\s\S]*?\[shop\.bannerUri\]/,
    );
    // #427 — summary CTA no longer renders a logo chip, so no logo failure state.
    expect(shopFile).not.toContain("setLogoFailed");
  });

  it("shop detail parity > given hero summary card > then name-only identity with actions on one row", () => {
    // #427 — remove the 1:1 logo chip before the brand name on shop detail.
    // Banner already represents the brand; cards keep using the square logo.
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain('testID="shop-detail-brand-name"');
    expect(shopFile).not.toContain('testID="shop-detail-brand-logo"');
    expect(shopFile).not.toContain("{brandLogo}");
    expect(shopFile).toContain("styles.summaryTitleMobile");
    expect(shopFile).toContain("styles.summaryMobileRow");
    expect(shopFile).not.toContain("styles.summaryActionsRow");
    expect(shopFile).toMatch(/summaryMobileRow:[\s\S]*?flexDirection: "row"/);
    expect(shopFile).toMatch(/summaryCardDesktop:[\s\S]*?flexDirection: "row"/);
    expect(shopFile).toMatch(/summaryTitleWrap:[\s\S]*?flex: 1/);
    expect(shopFile).toMatch(/summaryTitleWrap:[\s\S]*?minWidth: 0/);
    expect(shopFile).toMatch(/favoriteButton:[\s\S]*?flexShrink: 0/);
    expect(shopFile).toMatch(/shopNowButton:[\s\S]*?flexShrink: 0/);
  });

  // Owner, 2026-09-05: the category chip shipped a hardcoded T-shirt for every
  // brand, so Travel wore a Fashion icon. It now uses the same glyph the rest
  // of the app derives from the category — admin `icon_key` first, label second.
  it("shop detail parity > given the category chip > then it wears the admin category icon, never a fixed glyph", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("<CategoryGlyph");
    expect(shopFile).toMatch(/category=\{shop\.category\}/);
    expect(shopFile).toMatch(
      /iconKey=\{categoryIconKeys\[shop\.category\]\}/,
    );
    expect(shopFile).toContain("resolveCategoryIconKeys(");
    expect(shopFile).not.toContain("ShirtIcon");
  });

  // Owner, 2026-09-05: the hero card was switching to its desktop sizing only at
  // the 1024 desktop breakpoint, so a tablet got the phone card. The card (and
  // only the card) now switches at the 768 tablet breakpoint; the page layout
  // still switches at 1024.
  it("shop detail parity > given a tablet > then the hero card uses desktop sizing", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toMatch(
      /const wideSummaryCard =\s*width >= mobileShellLayout\.tabletBreakpoint/,
    );
    expect(shopFile).toContain("wideSummaryCard={wideSummaryCard}");
    // The card's own styling reads the tablet flag, never isDesktop.
    const card =
      shopFile.match(
        /function ShopHeroSummaryCard\(\{[\s\S]*?\n\}\n\nfunction /,
      )?.[0] ?? "";
    expect(card, "ShopHeroSummaryCard body not found").not.toBe("");
    expect(card).not.toMatch(/\bisDesktop\b/);
    expect(card).toMatch(/wideSummaryCard \? styles\.summaryCardDesktop/);
  });

  // #426 — left rail is legal/policy; right panel keeps Cashback Tips.
  it("shop detail parity > given policy terms card > then it is not labeled Cashback Tips and bullets are muted", () => {
    expect(webShopDetailGroceryGalaxy.terms.title).toBe("Terms & Conditions");
    expect(webShopDetailGroceryGalaxy.terms.subtitle).toBe(
      "Rules and exclusions",
    );
    expect(webShopDetailGroceryGalaxy.terms.title).not.toBe(
      webShopDetailGroceryGalaxy.cashbackTips.title,
    );

    const shopFile = readCustomerShopDetailSources(mobileRoot);
    expect(shopFile).toContain('testID="shop-detail-terms-panel"');
    expect(shopFile).toMatch(/termBulletDot:[\s\S]*?color: colors\.muted/);
    expect(shopFile).not.toMatch(
      /termBulletDot:[\s\S]*?color: colors\.primaryDark/,
    );
  });

  it("shop detail parity > given rate breakdown rows > then they read as quiet secondary info", () => {
    // Design feedback 2026-07-10: "Cashback starting from X / up to Y" and the
    // per-product rate rows rendered in bright 16-20px ink — louder than the
    // disclaimers around them and competing with the mint hero rate above.
    // They are secondary detail: muted 14px labels, 16px values.
    const shopFile = readCustomerShopDetailSources(mobileRoot);
    expect(shopFile).toMatch(/rateSummaryText: \{[^}]*color: colors\.muted/);
    expect(shopFile).toMatch(/rateSummaryText: \{[^}]*fontSize: 15/);
    expect(shopFile).toMatch(/productRateName: \{[^}]*color: colors\.muted/);
    expect(shopFile).toMatch(/productRateName: \{[^}]*fontSize: 15/);
    expect(shopFile).toMatch(/productRateValue: \{[^}]*fontSize: 17/);
  });

  it("shop detail parity > given cashback headline row > then label and value align on baseline", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toMatch(/cashbackHeader:[\s\S]*?alignItems: "baseline"/);
  });

  it("shop detail parity > given Explore other shops rail > then it renders shared BrandCards over the live catalog", () => {
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    expect(shopFile).toContain("resolveLiveDirectoryStores");
    expect(shopFile).toContain("getFixtureShopDirectoryResults");
    // #503 — the rail is brand-type aware: single -> "Explore more brands",
    // platform -> "Explore more Shops" (its own shops via /explore/shops).
    expect(shopFile).toContain("<ShopExploreRelated");
    expect(shopFile).toContain("isPlatform={shop.isPlatform === true}");
    expect(shopFile).toContain("platformOfferId={shop.id}");
    expect(shopFile).toContain('mapExploreShopsToDirectoryStores');
    // #503 PR-C2b — platform brands also get an "Explore more Deals" rail
    // (their own voucher campaigns via /explore/deals?platformOfferId).
    expect(shopFile).toContain('mapExploreDealsToDirectoryStores');
    expect(shopFile).toContain('tc("Explore more Deals")');
    // Final-form alignment 2026-07-11: rail cards ARE the compact BrandCard
    // (fixed 144pt like the home carousels); the bespoke card is gone.
    expect(shopFile).toContain("<BrandCard");
    expect(shopFile).toMatch(
      /getScaledCompactBrandCardMetrics\(\s*FIXED_RELATED_CARD_WIDTH\s*,?\s*\)/,
    );
    expect(shopFile).not.toContain("relatedVisual");
  });

  it("mobile hero > given the owner's 2026-10-03 call > then a back control sits on the cover", () => {
    // Owner, 2026-10-03: "please add back button in the top left to let user tap
    // to go back to previous page". Supersedes #1090 (founder review 2026-07-28),
    // which had removed the floating circle and left the OS gesture and the
    // bottom nav as the only exits.
    const shopFile = readCustomerShopDetailSources(mobileRoot);

    // One handler in the controller: back when there is history, Home when there
    // is none (a deep link or cold start), never a silent no-op.
    expect(shopFile).toMatch(
      /const handleBack = useCallback\(\(\) => \{\s*if \(router\.canGoBack\(\)\) \{\s*router\.back\(\);\s*\} else \{\s*router\.replace\("\/"\);\s*\}/,
    );
    expect(shopFile).toContain("onBack={handleBack}");
    // The phone/tablet cover draws it; desktop keeps browser back and its header.
    expect(shopFile).toContain('accessibilityLabel={tc("Back")}');
    expect(shopFile).toContain("hitSlop={TAP_TARGET_HIT_SLOP}");
    expect(shopFile).toContain("styles.heroBackButton");
    expect(shopFile).toMatch(/!isDesktop \? \(\s*<MotionPressable/);

    // The hero itself is unchanged around it.
    expect(shopFile).toContain("styles.heroBanner");
    expect(shopFile).toContain("ShopHeroSummaryCard");
  });
});

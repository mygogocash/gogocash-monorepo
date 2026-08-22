import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BRAND_CARD_MIN_WIDTH } from "@mobile/components/brandCardMetrics";
import * as webDesignParity from "@mobile/design/webDesignParity";
import { getCategoryGridMetrics } from "@mobile/screens/categoryDetailGrid";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

type CategoryExploreSort =
  | "all"
  | "highest_cashback"
  | "lowest_cashback"
  | "popular"
  | "newest";
type CategoryExploreResult = {
  brand: string;
  cashback: string;
};

describe("Category detail parity", () => {
  it("category detail parity > given Health & Beauty web explore shop contract > then Expo exposes category filters, sort controls, and first result cards", () => {
    const parity = webDesignParity as {
      webCategoryExploreHealthBeauty?: {
        category: string;
        title: string;
        subtitle: string;
        searchPlaceholder: string;
        sortLabel: string;
        storeCountLabel: string;
        categories: readonly string[];
        sortPills: readonly { label: string; value: CategoryExploreSort }[];
        stores: readonly CategoryExploreResult[];
      };
    };

    expect(parity.webCategoryExploreHealthBeauty).toEqual({
      category: "Health & Beauty",
      title: "Explore your Favorite Health & Beauty",
      subtitle:
        "Find cashback deals from brands in Health & Beauty. Search and sort to narrow results.",
      searchPlaceholder: "Search within Health & Beauty",
      sortLabel: "Sort by:",
      storeCountLabel: "13 brands",
      categories: [
        "All",
        "Digital Services",
        "Education",
        "Electronics",
        "Fashion",
        "Finance",
        "Food & Grocery",
        "Gifting & Crafts",
        "Health & Beauty",
        "Home & Living",
        "Marketplace",
        "Travel",
        "Top-up / Recharge",
        "Others",
      ],
      sortPills: [
        { label: "All", value: "all" },
        { label: "Popular", value: "popular" },
        { label: "Latest", value: "newest" },
        { label: "Highest Cashback", value: "highest_cashback" },
        { label: "Lowest Cashback", value: "lowest_cashback" },
      ],
      stores: [
        expect.objectContaining({ brand: "Pure Ritual", cashback: "18.0%" }),
        expect.objectContaining({ brand: "Pearl Polish", cashback: "17.8%" }),
        expect.objectContaining({ brand: "Luxe Lane Beauty", cashback: "17.2%" }),
        expect.objectContaining({ brand: "Noble Nurture", cashback: "17.0%" }),
        expect.objectContaining({ brand: "Dew Drop Labs", cashback: "16.9%" }),
        expect.objectContaining({ brand: "Mint Mirror", cashback: "16.5%" }),
        expect.objectContaining({ brand: "Aurum Glow", cashback: "15.5%" }),
        expect.objectContaining({ brand: "Lush Legacy", cashback: "15.1%" }),
        expect.objectContaining({ brand: "Bloom & Beam", cashback: "15.0%" }),
        expect.objectContaining({ brand: "Brush & Bloom", cashback: "14.7%" }),
        expect.objectContaining({ brand: "Amber Apothecary", cashback: "14.4%" }),
        expect.objectContaining({ brand: "Vitaline Spa", cashback: "13.8%" }),
        expect.objectContaining({ brand: "Harbor Herbs", cashback: "11.9%" }),
      ],
    });
  });

  it("category detail behavior > given search and cashback sort > then results filter and reorder like web", () => {
    const parity = webDesignParity as {
      getCategoryExploreResults?: (options: {
        category?: string;
        query?: string;
        sortBy?: CategoryExploreSort;
      }) => CategoryExploreResult[];
    };

    expect(parity.getCategoryExploreResults).toBeTypeOf("function");
    expect(parity.getCategoryExploreResults?.({ query: "pearl" }).map((store) => store.brand)).toEqual([
      "Pearl Polish",
    ]);
    // #437 — All preserves fixture insertion order (no forced cashback ranking).
    const allOrder = parity.getCategoryExploreResults?.({ sortBy: "all" }).map((store) => store.brand);
    const fixtureOrder = (
      webDesignParity as {
        webCategoryExploreHealthBeauty: { stores: readonly { brand: string }[] };
      }
    ).webCategoryExploreHealthBeauty.stores.map((store) => store.brand);
    expect(allOrder).toEqual(fixtureOrder);
    expect(
      parity.getCategoryExploreResults?.({ sortBy: "lowest_cashback" }).map((store) => store.brand)
    ).toEqual([
      "Harbor Herbs",
      "Vitaline Spa",
      "Amber Apothecary",
      "Brush & Bloom",
      "Bloom & Beam",
      "Lush Legacy",
      "Aurum Glow",
      "Mint Mirror",
      "Dew Drop Labs",
      "Noble Nurture",
      "Luxe Lane Beauty",
      "Pearl Polish",
      "Pure Ritual",
    ]);
    expect(
      parity
        .getCategoryExploreResults?.({ category: "Travel", sortBy: "highest_cashback" })
        .map((store) => store.brand)
    ).toEqual([
      "Skyline Suites",
      "StayMint Hotels",
      "CloudNine Travel",
      "Trailhead Outfitters",
      "Nova Travel Club",
      "Horizon Escapes",
      "Orbit Airways",
    ]);
    expect(
      parity
        .getCategoryExploreResults?.({ category: "Travel", query: "pure" })
        .map((store) => store.brand)
    ).toEqual([]);
  });

  it("category detail screen > given selected category route > then it renders the web Explore Shops surface instead of the placeholder offer rows", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );

    expect(screenFile).toContain("webCategoryExploreHealthBeauty");
    expect(screenFile).toContain("resolveCategoryExploreStores");
    expect(screenFile).toContain("useCategoryOfferBrowse");
    expect(screenFile).toContain('useState<WebCategoryExploreSort>("all")');
    expect(screenFile).toContain("CustomerMobileBottomNav");
    expect(screenFile).toContain("category-result-card");
    expect(screenFile).not.toContain("Compare shops and cashback options");
    expect(screenFile).not.toContain("Discover more");
    expect(screenFile).not.toContain('resourceId: "brandCatalog"');
  });

  it("category detail card > given category result grid > then it renders the responsive shared BrandCard variants", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );

    expect(screenFile).toContain('import { BrandCard } from "@mobile/components/BrandCard"');
    // Founder call: phone category results use the compact card in a two-up grid,
    // while tablet/desktop retain the same big card used by All Brands.
    expect(screenFile).toContain('size="L"');
    expect(screenFile).toContain('size="S"');
    expect(screenFile).toContain("gridMetrics.cardSize");
    // #1091 — the logo stage is derived inside BrandCard from the card width, so
    // no surface passes a logo height any more.
    expect(screenFile).not.toContain("logoVisualHeight");
    expect(screenFile).toContain("category-result-card");
    expect(screenFile).not.toContain("Grab Coupon");
    expect(screenFile).not.toContain("favoriteButton");
  });

  it("category detail card > forwards the store href so it routes to /shop/<id>, not a name slug", () => {
    // Regression guard for the brand-click 404: the category grid MUST pass the
    // store's real href to BrandCard. Without it, BrandCard falls back to
    // getTopBrandHref(brand) which slugifies the NAME (e.g. "/shop/traveloka"),
    // and the ObjectId-keyed GET /offer/:id can't resolve it -> "No merchant
    // details yet". store.href is already "/shop/<ObjectId>".
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );
    expect(screenFile).toMatch(/<BrandCard[\s\S]*?href=\{store\.href\}[\s\S]*?\/>/);
  });

  it("category detail grid > given a wide desktop grid > then it uses 5 columns matching brand/shop directories", () => {
    // Metrics moved to categoryDetailGrid.ts so this can assert behaviour rather
    // than source text. 5 is the preferred desktop density…
    expect(
      getCategoryGridMetrics({ contentWidth: 1440, isDesktop: true, viewportWidth: 1440 }).columns
    ).toBe(5);
  });

  it("category detail grid > given a phone viewport > then it uses exactly two compact cards", () => {
    const phone = getCategoryGridMetrics({
      contentWidth: 358,
      isDesktop: false,
      viewportWidth: 390,
    });

    expect(phone.cardSize).toBe("S");
    expect(phone.columns).toBe(2);
    expect(phone.cardHeight).toBeLessThan(
      getCategoryGridMetrics({
        contentWidth: 358,
        isDesktop: false,
        viewportWidth: 768,
      }).cardHeight
    );
  });

  it("category detail grid > given the last mobile viewport > then it stays two-up until tablet", () => {
    expect(
      getCategoryGridMetrics({
        contentWidth: 390,
        isDesktop: false,
        viewportWidth: 767,
      })
    ).toMatchObject({ cardSize: "S", columns: 2 });
  });

  it("category detail grid > given a tablet viewport > then it preserves the large-card grid", () => {
    expect(
      getCategoryGridMetrics({
        contentWidth: 720,
        isDesktop: false,
        viewportWidth: 768,
      })
    ).toMatchObject({ cardSize: "L", columns: 4 });
  });

  it("category detail grid > given the 280px aside narrowing it > then it drops columns rather than shrink cards", () => {
    // …but the grid sits beside a 280px aside, so at 1100px the 5-up would scale
    // the small card down to ~105px and clip its cashback caption to "Cash…".
    const narrowed = getCategoryGridMetrics({
      contentWidth: 900,
      isDesktop: true,
      viewportWidth: 1100,
    });

    expect(narrowed.columns).toBeLessThan(5);
    expect(narrowed.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
  });

  it("category detail copy > given the rendered subtitle and count > then they say 'brands' (not 'stores') and the subtitle matches the fixture", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );
    // The screen renders an INLINE tc() template for the subtitle and an inline template for the
    // filtered count — NOT the fixture. Pin both so the user-facing copy says "brands" and cannot
    // silently drift from the fixture (asserting the fixture alone missed exactly this).
    expect(screenFile).toContain("Find cashback deals from brands in ${category}");
    expect(screenFile).not.toContain("Find cashback deals from stores in");
    expect(screenFile).toContain('count === 1 ? "brand" : "brands"');
    expect(screenFile).not.toContain('"store" : "stores"');
    // Count label aligns with Explore Brand's `{n} brands` (CustomerBrandDirectoryScreen
    // renders `${count} ${tc(webBrandDirectory.resultsUnit)}`) — no trailing clause.
    expect(screenFile).not.toContain("in this category");

    // tc() only resolves the localized Health & Beauty subtitle when the inline template's output
    // (category interpolated) equals this fixture — so they must stay in lockstep.
    const fixture = (
      webDesignParity as { webCategoryExploreHealthBeauty: { subtitle: string } }
    ).webCategoryExploreHealthBeauty;
    expect(fixture.subtitle).toBe(
      "Find cashback deals from brands in Health & Beauty. Search and sort to narrow results."
    );
  });

  it("category detail header gap > matches the brand/shop/product directories (Math.max(8, insets.top + 8)), not spacing.lg", () => {
    // The three Explore directories (brand/shop/product) all pad the scroll
    // content's top by Math.max(8, insets.top + 8). The category page used
    // spacing.lg (24px), leaving a visibly larger navbar->header gap on
    // /category/<name> (e.g. "Explore your Favorite Travel"). Pin it to the
    // directory value so all four Explore surfaces share the same gap.
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );
    const brandDir = fs.readFileSync(
      path.join(mobileRoot, "src/screens/discovery/CustomerBrandDirectoryScreen.tsx"),
      "utf8"
    );
    const directoryGap = "Math.max(8, insets.top + 8)";
    // Reference invariant: the directory the user pointed to as "correct".
    expect(brandDir).toContain(directoryGap);
    // Both category shells (desktop + mobile) must use the directory gap...
    expect(screenFile.split(directoryGap).length - 1).toBeGreaterThanOrEqual(2);
    // ...and no longer the larger spacing.lg top padding.
    expect(screenFile).not.toContain("Math.max(spacing.lg, insets.top + spacing.lg)");
  });

  /*
   * #1416 — the tapped category is selected but can open off-screen.
   *
   * The chip row is a horizontal ScrollView that always started at scroll 0, so
   * tapping a category far along the list (Health & Beauty, Travel) landed on
   * its page with the row still showing "All" and the first few chips. That
   * reads as "All is selected" even though `active` is derived correctly from
   * the route param — the selection was never wrong, only invisible.
   *
   * NOTE for whoever picks up the rest of #1416: the "All chip is highlighted"
   * half of that report does NOT reproduce from source. `active` compares the
   * route param against each chip and the home tiles link to matching names, so
   * the highlight is correct. The reporter most likely saw the SORT pill row,
   * which also renders an "All" chip and does legitimately default to "all".
   * Confirm against the screenshot before changing selection logic.
   */
  it("scrolls the active category chip into view on mobile (#1416)", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8"
    );
    // A ref on the row is what the fix needs; without it scrollTo is impossible.
    expect(screenFile).toContain("ref={scrollRef}");
    expect(screenFile).toContain("scrollRef.current?.scrollTo(");
    // Offsets come from real layout, not an estimated chip width.
    expect(screenFile).toContain("chipOffsets.current[category] = x");

    /*
     * The load-bearing assertion — and the one this test previously got wrong.
     *
     * It used to require the effect deps to be `[activeCategory, isDesktop]`,
     * pinning a mechanism that could never fire on first paint. On mount
     * `chipOffsets.current[activeCategory]` is undefined because onLayout has
     * not run, so the effect returned early; onLayout then wrote to a REF, which
     * triggers no re-render, so the effect never ran again. The row never moved,
     * and this test passed the entire time.
     *
     * The scroll must therefore be driven FROM onLayout, at the moment the
     * active chip's position first becomes known.
     */
    expect(screenFile).toContain(
      "if (category === activeCategory) scrollChipIntoView(x)",
    );
  });

  /*
   * The other half of #1416 — the half that reproduces from a shipped link.
   *
   * The row rendered a fixed taxonomy and marked a chip active with
   * `category === activeCategory`, so a route param outside that taxonomy
   * matched NOTHING and the member saw a row with no selection at all. The Home
   * "Popular" cards ship `/category/Beauty` while the taxonomy contains
   * "Health & Beauty" and no "Beauty".
   *
   * The behaviour lives in resolveCategoryChips and is covered properly by
   * category-chip-taxonomy.test.ts, including a fence over every shipped
   * /category/ link. This only pins that the screen actually uses it.
   */
  it("renders chips from the resolver so no route lands with nothing selected (#1416)", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8",
    );
    expect(screenFile).toContain("resolveCategoryChips");
    expect(screenFile).toContain("{chips.map((category) =>");
    // The fixed taxonomy must no longer be mapped directly.
    expect(screenFile).not.toContain(
      "webCategoryExploreHealthBeauty.categories.map(",
    );
  });

  it("category chips > given live GET /offer/get-category/list > then the aside uses that list, not the fixture taxonomy", () => {
    const screenFile = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCategoryDetailScreen.tsx"),
      "utf8",
    );
    expect(screenFile).toContain("resolveCategoryList");
    expect(screenFile).toContain("resolveCategoryChips(");
    // Production has Shopping Platform and no Top-up / Recharge. Feeding the
    // Health & Beauty fixture list directly made those chips lie.
    expect(screenFile).not.toMatch(
      /resolveCategoryChips\(\s*webCategoryExploreHealthBeauty\.categories/,
    );
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildGoLinkCatalogQuery,
  buildGoLinkTrackingUrl,
  buildGoLinkXtraShopQuery,
  goLinkBrandToken,
  goLinkBrandTokenFromUrl,
  isShopeeFoodGoLinkUrl,
  mapXtraShopToGoLinkOffer,
  matchGoLinkOffer,
  parseShopeeShopIdFromUrl,
  goLinkProductRequiresXtraCoverage,
  allowsGoLinkParentProductMintDogfood,
  shouldLookupGoLinkXtraShop,
} from "@mobile/features/golinkResolve";
import { translateCopy } from "@mobile/i18n/messages";

const OFFERS = [
  {
    _id: "shopee-id",
    offer_id: 5031,
    merchant_id: 103877,
    offer_name: "Shopee Affiliate Program (TH)",
    offer_name_display: "Shopee",
    lookup_value: "shopee_th",
    tracking_link: "https://invl.me/aff_m?offer_id=103877&aff_id=23854&source=ia_api_offer",
    commission_store: 0.29,
  },
  {
    _id: "shopee-my-id",
    offer_id: 5099,
    merchant_id: 103999,
    offer_name: "Shopee Affiliate Program (MY) Extra Longer Name",
    offer_name_display: "Shopee Malaysia Campaign",
    lookup_value: "shopee_my",
    tracking_link: "https://invl.me/aff_m?offer_id=103999&aff_id=23854",
  },
  {
    _id: "lazada-id",
    offer_id: 4648,
    merchant_id: 104001,
    offer_name: "Lazada TH",
    offer_name_display: "Lazada",
    lookup_value: "lazada_th",
    tracking_link: "https://invl.me/aff_m?offer_id=104001&aff_id=23854",
  },
  {
    _id: "tiktok-id",
    offer_id: 7000,
    merchant_id: 105000,
    offer_name: "TikTok Shop TH",
    offer_name_display: "TikTok Shop",
    lookup_value: "tiktok_shop_th",
    tracking_link: "https://invl.me/aff_m?offer_id=105000&aff_id=23854",
  },
  {
    _id: "konvy-id",
    offer_id: 8000,
    merchant_id: 106000,
    offer_name: "Konvy",
    offer_name_display: "Konvy",
    lookup_value: "konvy_th",
    tracking_link: "https://invl.me/aff_m?offer_id=106000&aff_id=23854",
  },
  {
    _id: "hidden-id",
    offer_id: 9000,
    merchant_id: 107000,
    offer_name: "Shopee Hidden",
    offer_name_display: "Shopee Hidden",
    lookup_value: "shopee_hidden",
    tracking_link: "https://invl.me/aff_m?offer_id=107000",
    disabled: true,
  },
] as const;

describe("matchGoLinkOffer", () => {
  it("given a Shopee short link (th.shp.ee) > then matches the Shopee offer via the alias map", () => {
    expect(matchGoLinkOffer("https://th.shp.ee/z8iq8y9i?smtt=0.0.9", OFFERS)?._id).toBe(
      "shopee-id",
    );
  });

  it("given a Lazada short link (s.lazada.co.th) > then matches Lazada", () => {
    expect(matchGoLinkOffer("https://s.lazada.co.th/s.abc123", OFFERS)?._id).toBe("lazada-id");
  });

  it("given a TikTok share link (vt.tiktok.com) > then matches TikTok Shop", () => {
    expect(matchGoLinkOffer("https://vt.tiktok.com/ZS123abc/", OFFERS)?._id).toBe("tiktok-id");
  });

  it("given a merchant with no alias (konvy.com) > then falls back to the registrable label token", () => {
    expect(matchGoLinkOffer("https://www.konvy.com/la-glace/pads-160ml.html", OFFERS)?._id).toBe(
      "konvy-id",
    );
  });

  it("given multiple candidates > then prefers the shortest display name (most canonical)", () => {
    // shopee.co.th matches both TH ("Shopee") and MY ("Shopee Malaysia Campaign").
    expect(matchGoLinkOffer("https://shopee.co.th/product/1/2", OFFERS)?._id).toBe("shopee-id");
  });

  it("given disabled offers > then they never match", () => {
    const onlyHidden = OFFERS.filter((offer) => offer._id === "hidden-id");
    expect(matchGoLinkOffer("https://shopee.co.th/p/1", onlyHidden)).toBeNull();
  });

  it("given an unknown host > then returns null", () => {
    expect(matchGoLinkOffer("https://unknown-store.example.com/item/9", OFFERS)).toBeNull();
  });

  it("given a host that merely contains a brand substring (shopee-scam.example.com) > then does not match Shopee", () => {
    expect(goLinkBrandToken("shopee-scam.example.com")).not.toBe("shopee");
    expect(matchGoLinkOffer("https://shopee-scam.example.com/product/1", OFFERS)).toBeNull();
  });

  it("given evilshopee.com / shopee.co.th.evil.com / notshp.ee > then rejects over-match", () => {
    expect(goLinkBrandToken("evilshopee.com")).not.toBe("shopee");
    expect(goLinkBrandToken("shopee.co.th.evil.com")).not.toBe("shopee");
    expect(goLinkBrandToken("notshp.ee")).not.toBe("shopee");
    expect(matchGoLinkOffer("https://evilshopee.com/p/1", OFFERS)).toBeNull();
    expect(matchGoLinkOffer("https://shopee.co.th.evil.com/p/1", OFFERS)).toBeNull();
    expect(matchGoLinkOffer("https://notshp.ee/z", OFFERS)).toBeNull();
  });

  it("given a bare IP host > then returns null (no brand token)", () => {
    expect(goLinkBrandToken("127.0.0.1")).toBeNull();
    expect(goLinkBrandToken("203.0.113.10")).toBeNull();
    expect(matchGoLinkOffer("https://127.0.0.1/product/1", OFFERS)).toBeNull();
    expect(matchGoLinkOffer("https://203.0.113.10/product/1", OFFERS)).toBeNull();
  });

  it("given a real Shopee TH product URL with unicode hyphen + extraParams > then token is shopee and match wins", () => {
    const href =
      "https://shopee.co.th/13-inch-MacBook-Neo-Apple-A18-Pro-chip-with-6%E2%80%91core-CPU-and-5%E2%80%91core-GPU-8GB-256GB-SSD-i.989284521.50957026716?extraParams=%7B%22display_model_id%22%3A330627121615%2C%22model_selection_logic%22%3A3%7D";
    expect(goLinkBrandTokenFromUrl(href)).toBe("shopee");
    expect(matchGoLinkOffer(href, OFFERS)?._id).toBe("shopee-id");
  });

  it("given a TH catalog page that omits Shopee (staging page-1 miss) > then match is null until search-scoped offers are used", () => {
    // Staging TH page 1 (limit 100) has zero Shopee rows; page 2 holds them.
    // Resolution must not rely on an unscoped first page.
    const thPage1WithoutShopee = OFFERS.filter((o) => o._id === "lazada-id");
    const href = "https://shopee.co.th/product/1/2";
    expect(matchGoLinkOffer(href, thPage1WithoutShopee)).toBeNull();
    expect(matchGoLinkOffer(href, OFFERS)?._id).toBe("shopee-id");
  });
});

describe("isShopeeFoodGoLinkUrl (#4951)", () => {
  // The same table as the API's `isShopeeFoodUrl` cases in
  // apps/api/src/golink/golink-resolve.util.spec.ts, so both resolvers refuse
  // the same links. ShopeeFood is a separate programme a Shopee marketplace
  // link cannot track. The mmp link is the hop #2615 recorded after
  // `spf.shopee.co.th/2gB3DolGuT` (its generated values replaced).
  const MMP_FOOD =
    "https://mmp.shopee.co.th/mmp/v1/uls_click?brandId=0&merchantId=12590197" +
    "&storeId=10333767&mmp_pid=an_15310100007&mmp_r_os=android" +
    "&mmp_conversion_app=0&shareChannel=copy_link&restaurantId=null" +
    "&utm_medium=affiliate_food&utm_source=an_15310100007" +
    "&utm_campaign=food_abc123&utm_term=def456&uls_trackid=ghi789";
  const MMP_MARKETPLACE =
    "https://mmp.shopee.co.th/mmp/v1/uls_click?mmp_pid=an_15310100007" +
    "&utm_medium=affiliates&utm_source=an_15310100007&utm_campaign=-";

  it.each([
    "https://spf.shopee.co.th/2gB3DolGuT",
    "https://SPF.Shopee.co.th/share?id=1",
    "https://spf.shopee.co.th./2gB3DolGuT",
    "https://shopee.co.th/now-food/shop/1234567",
    "https://www.shopee.co.th/now-food",
    "https://shopee.co.th/now-food/",
    "https://shopee.co.th/Now-Food/affiliate/landing-page?tab=buy",
    MMP_FOOD,
    "https://mmp.shopee.co.th/mmp/v1/uls_click?utm_medium=Affiliate_Food",
    // The paste box accepts a link without its scheme.
    "spf.shopee.co.th/2gB3DolGuT",
    "  shopee.co.th/now-food/shop/1234567  ",
  ])("recognises %j as a ShopeeFood link", (url) => {
    expect(isShopeeFoodGoLinkUrl(url)).toBe(true);
  });

  it.each([
    "https://shopee.co.th/",
    "https://shopee.co.th/shop/123456",
    "https://shopee.co.th/product/123/456",
    "https://shopee.co.th/Some-Item-i.123.456",
    "https://shopee.co.th/opaanlp/12700335/43081183143",
    "https://shopee.co.th/search?keyword=now-food",
    "https://shopee.co.th/now-foodie-shop",
    "https://shopee.co.th/shop/now-food",
    "https://s.shopee.co.th/8KpFUUfV1s",
    "https://shp.ee/abc",
    "https://now-food.example.com/now-food",
    "https://spf.shopee.co.th.evil.com/x",
    "https://shopee.co.th.evil.com/now-food",
    "https://lazada.co.th/now-food",
    MMP_MARKETPLACE,
    "https://mmp.shopee.co.th/mmp/v1/uls_click?utm_source=affiliate_food",
    "https://lazada.co.th/?utm_medium=affiliate_food",
    "not a url",
    "",
  ])("leaves %j to the marketplace rules", (url) => {
    expect(isShopeeFoodGoLinkUrl(url)).toBe(false);
  });
});

describe("buildGoLinkCatalogQuery", () => {
  it("given a brand token + region > then searches the catalog (not an unscoped page-1 scrape)", () => {
    expect(buildGoLinkCatalogQuery({ brandToken: "shopee", region: "TH" }).toString()).toBe(
      "limit=50&page=1&search=shopee&country=TH",
    );
  });

  it("given a brand token without region > then still searches by token", () => {
    expect(buildGoLinkCatalogQuery({ brandToken: "lazada" }).toString()).toBe(
      "limit=50&page=1&search=lazada",
    );
  });
});

describe("parseShopeeShopIdFromUrl", () => {
  it("given a Shopee product slug with i.{shopId}.{itemId} > then returns the shop id", () => {
    const href =
      "https://shopee.co.th/13-inch-MacBook-Neo-Apple-A18-Pro-chip-with-6%E2%80%91core-CPU-and-5%E2%80%91core-GPU-8GB-256GB-SSD-i.989284521.50957026716?extraParams=%7B%22display_model_id%22%3A330627121615%7D";
    expect(parseShopeeShopIdFromUrl(href)).toBe("989284521");
  });

  it("given /product/{shopId}/{itemId} > then returns the shop id", () => {
    expect(parseShopeeShopIdFromUrl("https://shopee.co.th/product/2422275/12345")).toBe(
      "2422275",
    );
  });

  it("given a short link or non-Shopee host > then returns null", () => {
    expect(parseShopeeShopIdFromUrl("https://th.shp.ee/z8iq8y9i")).toBeNull();
    expect(parseShopeeShopIdFromUrl("https://lazada.co.th/products/i.1.2")).toBeNull();
    expect(parseShopeeShopIdFromUrl("not-a-url")).toBeNull();
  });

  /*
   * #1410 — the shape short links actually expand to. The preview walk resolves
   * `s.shopee.co.th/3LPkLZg1iP` to `/{username}/{shopId}/{itemId}`, which
   * neither older pattern matched, so the expanded product skipped BOTH the
   * Xtra lookup and the coverage gate and minted through the parent campaign —
   * the exact homepage outcome the ticket reports.
   */
  it("given /{username}/{shopId}/{itemId} (what short links expand to) > then returns the shop id", () => {
    expect(
      parseShopeeShopIdFromUrl("https://shopee.co.th/opaanlp/33910323/46611519741"),
    ).toBe("33910323");
    expect(
      parseShopeeShopIdFromUrl("https://shopee.co.th/opaanlp/33910323/46611519741/"),
    ).toBe("33910323");
    expect(
      parseShopeeShopIdFromUrl(
        "https://shopee.co.th/some.shop_name/1234/567890?sp_atk=abc",
      ),
    ).toBe("1234");
  });

  it("given the GGC-331 production expand (query string, shop 12700335) > then returns that shop id", () => {
    expect(
      parseShopeeShopIdFromUrl(
        "https://shopee.co.th/opaanlp/12700335/43081183143?__mobile__=1",
      ),
    ).toBe("12700335");
    expect(
      goLinkProductRequiresXtraCoverage({
        brandToken: "shopee",
        url: "https://shopee.co.th/opaanlp/12700335/43081183143?__mobile__=1",
        region: "TH",
      }),
    ).toBe(true);
  });

  it("given username-shaped paths that are not products > then returns null", () => {
    // Two segments (a shop page) — not a product.
    expect(parseShopeeShopIdFromUrl("https://shopee.co.th/shop/123456")).toBeNull();
    // Non-numeric tail segments — an unknown page shape, do not guess.
    expect(
      parseShopeeShopIdFromUrl("https://shopee.co.th/opaanlp/collections/featured"),
    ).toBeNull();
    // Four segments — also unknown.
    expect(parseShopeeShopIdFromUrl("https://shopee.co.th/a/123/456/789")).toBeNull();
    // The same shape on another brand's host stays out.
    expect(
      parseShopeeShopIdFromUrl("https://www.lazada.co.th/opaanlp/33910323/46611519741"),
    ).toBeNull();
  });
});

describe("shouldLookupGoLinkXtraShop / buildGoLinkXtraShopQuery", () => {
  it("given Shopee + TH > then Xtra lookup is allowed", () => {
    expect(shouldLookupGoLinkXtraShop({ brandToken: "shopee", region: "TH" })).toBe(true);
    expect(shouldLookupGoLinkXtraShop({ brandToken: "shopee", region: null })).toBe(true);
  });

  it("given Lazada or non-TH region > then Xtra lookup is skipped", () => {
    expect(shouldLookupGoLinkXtraShop({ brandToken: "lazada", region: "TH" })).toBe(false);
    expect(shouldLookupGoLinkXtraShop({ brandToken: "shopee", region: "MY" })).toBe(false);
  });

  it("given a shop id > then builds an exact shopId explore query for Thailand", () => {
    expect(buildGoLinkXtraShopQuery({ shopId: "2422275" }).toString()).toBe(
      "shopId=2422275&limit=1&page=1&country=Thailand",
    );
  });
});

describe("mapXtraShopToGoLinkOffer", () => {
  it("given an Xtra row + parent catalog offer > then maps boosted rate, shop identity, and parent ids", () => {
    const row = {
      shopId: 2422275,
      shopName: "B&W.th",
      cashbackRate: 0.7147,
      // An older API still sends the raw shop link; it must not ride along.
      trackingLink: "https://invl.me/aff_m?offer_id=xtra-shop",
      offerId: "6a49f3e6ce2e0da81d6dc374",
    };
    const mapped = mapXtraShopToGoLinkOffer(row, OFFERS[0]);
    expect(mapped).toMatchObject({
      _id: "6a49f3e6ce2e0da81d6dc374",
      offer_id: 5031,
      merchant_id: 103877,
      offer_name_display: "B&W.th",
      commission_store: 71.47,
      isXtra: true,
      xtraShopId: 2422275,
    });
    expect(mapped).not.toHaveProperty("tracking_link");
    expect(JSON.stringify(mapped)).not.toContain("invl.me");
  });

  // #3130 — GET /explore/shops no longer returns `trackingLink`. Coverage is the
  // shop row itself; the server loads the link when it registers the click.
  it("given a row from the public projection (no trackingLink) > then it still maps the Xtra shop", () => {
    expect(
      mapXtraShopToGoLinkOffer(
        { shopId: 2422275, shopName: "B&W.th", cashbackRate: 0.7147 },
        OFFERS[0],
      ),
    ).toMatchObject({ isXtra: true, xtraShopId: 2422275, commission_store: 71.47 });
  });

  it("given a row without a shop id, a name, or cashback > then returns null", () => {
    expect(
      mapXtraShopToGoLinkOffer({ shopName: "X", cashbackRate: 0.1 }, OFFERS[0]),
    ).toBeNull();
    expect(
      mapXtraShopToGoLinkOffer({ shopId: 1, cashbackRate: 0.1 }, OFFERS[0]),
    ).toBeNull();
    expect(
      mapXtraShopToGoLinkOffer({ shopId: 1, shopName: "X", cashbackRate: 0 }, OFFERS[0]),
    ).toBeNull();
  });
});

describe("buildGoLinkTrackingUrl", () => {
  it("appends the pasted product URL with & when the link already has a query", () => {
    expect(
      buildGoLinkTrackingUrl(
        "https://invl.me/aff_m?offer_id=103877&aff_id=23854",
        "https://th.shp.ee/z8iq8y9i?smtt=0.0.9",
      ),
    ).toBe(
      "https://invl.me/aff_m?offer_id=103877&aff_id=23854&url=https%3A%2F%2Fth.shp.ee%2Fz8iq8y9i%3Fsmtt%3D0.0.9",
    );
  });

  it("appends with ? when the link has no query", () => {
    expect(buildGoLinkTrackingUrl("https://invl.me/aff_m", "https://a.b/c")).toBe(
      "https://invl.me/aff_m?url=https%3A%2F%2Fa.b%2Fc",
    );
  });

  it("returns an empty tracking link unchanged (caller decides the fallback)", () => {
    expect(buildGoLinkTrackingUrl("", "https://a.b/c")).toBe("");
  });

  /*
   * #1410 — these pin the function's SHAPE, not a user-visible fix.
   *
   * They were added believing a duplicate `url=` was why members landed on the
   * shop homepage. That was wrong: measurement against production links showed
   * the provider ignores `url` entirely — with it, without it, short link or
   * full product, every variant resolves to the same fixed destination across
   * three offers on three networks. See buildGoLinkTrackingUrl's comment.
   *
   * Kept because emitting one param instead of two is still correct, and
   * because a future network that DOES read `url` must not inherit a duplicate.
   * But nothing here proves a member reaches a product.
   */
  it("#1410 > given a tracking link that already carries url= > then the param is set once, not duplicated", () => {
    const built = buildGoLinkTrackingUrl(
      "https://invl.me/aff_m?offer_id=577&aff_id=13972&source=ia_api_shopeextra&url=https%3A%2F%2Fshopee.co.th",
      "https://shopee.co.th/product-i.989284521.50957026716",
    );

    const params = new URL(built).searchParams;
    // Exactly one `url` — shape only; the provider reads neither.
    expect(params.getAll("url")).toHaveLength(1);
    expect(params.get("url")).toBe(
      "https://shopee.co.th/product-i.989284521.50957026716",
    );
    // The affiliate identity must survive — replacing the destination must not
    // drop the params that make the click payable.
    expect(params.get("offer_id")).toBe("577");
    expect(params.get("aff_id")).toBe("13972");
    expect(params.get("source")).toBe("ia_api_shopeextra");
  });

  it("#1410 > given a shortened pasted link > then it survives into the single param", () => {
    const built = buildGoLinkTrackingUrl(
      "https://invol.co/aff_m?offer_id=1024&url=https%3A%2F%2Fshopee.co.th",
      "https://s.shopee.co.th/3LPkLZg1iP",
    );

    const params = new URL(built).searchParams;
    expect(params.getAll("url")).toHaveLength(1);
    expect(params.get("url")).toBe("https://s.shopee.co.th/3LPkLZg1iP");
  });

  /*
   * A tracking link that is not a parseable absolute URL must still get the
   * destination appended rather than throwing — the click-out is a money path
   * and a malformed provider link should degrade, not crash.
   */
  it("#1410 > given an unparseable tracking link > then it degrades to appending", () => {
    expect(buildGoLinkTrackingUrl("not a url", "https://a.b/c")).toBe(
      "not a url?url=https%3A%2F%2Fa.b%2Fc",
    );
  });
});

describe("GoGoLink live wiring (source signals)", () => {
  const screenSource = readFileSync(
    resolve(__dirname, "../screens/CustomerGoLinkScreen.tsx"),
    "utf8",
  );

  it("the screen resolves the pasted link via the shared hook and tracked-open helper", () => {
    expect(screenSource).toContain("useGoLinkResolution(");
    expect(screenSource).toContain("openGoLinkTracked(");
  });

  it("the HOME hero card wires the same resolution (regression: it fell back to the demo product)", () => {
    const homeSource = readFileSync(
      resolve(__dirname, "../screens/CustomerHomeScreen.tsx"),
      "utf8",
    );
    expect(homeSource).toContain("useGoLinkResolution(");
    expect(homeSource).toContain("live={liveGoLink}");
    expect(homeSource).toContain("match={goLinkMatch}");
    expect(homeSource).toContain("productPreview={goLinkProductPreview}");
    expect(homeSource).toContain("openGoLinkTracked(");
    // The fixture route survives only behind the !liveGoLink branch.
    expect(homeSource).toMatch(/if \(!liveGoLink\) \{\s*router\.push\(homeGoLinkShopNowRoute/);
  });

  it("the dialog's live/match/productPreview props are REQUIRED so future callers cannot silently fall back", () => {
    const propsBlock = screenSource.slice(
      screenSource.indexOf("export function GoLinkResultDialog"),
      screenSource.indexOf("export function GoLinkResultDialog") + 900,
    );
    expect(propsBlock).not.toContain("live?:");
    expect(propsBlock).not.toContain("match?:");
    expect(propsBlock).not.toContain("productPreview?:");
    expect(propsBlock).toContain("live: boolean;");
    expect(propsBlock).toContain("match: GoLinkResolutionState;");
    expect(propsBlock).toContain("productPreview: GoLinkProductPreview;");
  });

  it("GGC-331 > the coverage modal footer prefers the expanded host, not the pasted short host", () => {
    // The 2026-09-04 screenshot cited "Link from s.shopee.co.th" after a
    // successful expand, which is how the short-host hunch started. The dialog
    // must prefer productPreview.resolvedUrl so the footer names the
    // destination that was actually judged.
    expect(screenSource).toContain(
      "getGoLinkSourceHost(productPreview.resolvedUrl || href)",
    );
  });

  it("the shared hook + helper own the catalog match, preview fetch, and create-affiliate mint", () => {
    const hookSource = readFileSync(
      resolve(__dirname, "../features/useGoLinkResolution.ts"),
      "utf8",
    );
    expect(hookSource).toContain("matchGoLinkOffer(");
    expect(hookSource).toContain("goLinkBrandTokenFromUrl(");
    expect(hookSource).toContain("buildGoLinkCatalogQuery(");
    expect(hookSource).toContain("fetchGoLinkPreview(");
    expect(hookSource).toContain("buildGoLinkTrackingUrl(");
    expect(hookSource).toContain("mintUserTrackingLink(");
    // Option A — Shopee shopId → Involve Xtra before parent catalog mint.
    expect(hookSource).toContain("parseShopeeShopIdFromUrl(");
    expect(hookSource).toContain("shouldLookupGoLinkXtraShop(");
    expect(hookSource).toContain("buildGoLinkXtraShopQuery(");
    expect(hookSource).toContain("mapXtraShopToGoLinkOffer(");
    expect(hookSource).toContain("allowsGoLinkParentProductMintDogfood(");
    expect(hookSource).toContain("/explore/shops?");
    // Regression: unscoped page-1 scrape missed Shopee TH on staging.
    expect(hookSource).not.toContain('limit: "100"');
  });

  it("Shop Now auth-gates via the login redirect and only hard-routes fixtures mode to the demo shop", () => {
    expect(screenSource).toContain('buildLoginRedirectWithCallback("/golink")');
    // The fixture route survives only behind the !liveGoLink branch.
    expect(screenSource).toMatch(/if \(!liveGoLink\) \{\s*router\.push\(goLinkShopNowRoute\)/);
  });

  it("the new dialog copy translates to Thai", () => {
    const untranslated = [
      "Checking store…",
      "This store isn't supported by GoGoLink yet.",
      "Cashback rate shown is the store's current maximum. Final approval depends on the store and offer terms.",
      // #1410 — a Thai member seeing English here would be told, in a language
      // they may not read, that they are about to not earn cashback. The Thai
      // strings need a native-speaker pass before this ships.
      "Cashback isn't available for this shop's products yet.",
      "You can still buy it — you just won't earn cashback on this link.",
      // #1410 — the fail-closed copy for a share link whose destination the
      // redirect walk could not resolve. Same native-speaker caveat.
      "We couldn't check where this link leads.",
      "Copy the link again and retry. Cashback can't be tracked without the destination.",
      // #1410 follow-up — the retryable copy for a coverage lookup that
      // failed (coverage UNKNOWN, not refused). Same native-speaker caveat.
      "We couldn't check cashback for this link.",
      "Please close this and try again in a moment.",
    ].filter((s) => translateCopy(s, "th") === s);
    expect(untranslated).toEqual([]);
  });
});

/*
 * #1410 — the fail-closed gate.
 *
 * A Shopee PRODUCT url whose shop has no Xtra coverage used to fall back to the
 * parent brand campaign. That campaign deeplink does not preserve the product, so
 * the member saw a cashback rate, landed on the Shopee home feed, and shopped
 * believing they were tracked. Confirmed on build 0.7.0 (73), which already
 * contains #1803's click-boundary re-resolution, with a direct Android VIEW
 * intent on the same canonical URL opening the product correctly — so the product
 * identity is destroyed inside the affiliate hop and no client change recovers it.
 *
 * Refusing costs real earnings, which is why the gate is scoped to product urls.
 */
describe("goLinkProductRequiresXtraCoverage (#1410)", () => {
  const shopee = (path: string) => `https://shopee.co.th${path}`;

  it.each([
    ["dotted i.shopId.itemId path", "/product-name-i.123456.7890123"],
    ["explicit /product/ path", "/product/123456/7890123"],
    // #1410 — the shape the preview walk expands short links to. This is the
    // reported repro's product; it used to bypass the gate entirely.
    ["expanded short-link /{username}/{shopId}/{itemId} path", "/opaanlp/33910323/46611519741"],
  ])("requires coverage for a Shopee product url (%s)", (_label, path) => {
    expect(
      goLinkProductRequiresXtraCoverage({
        brandToken: "shopee",
        url: shopee(path),
        region: "TH",
      }),
    ).toBe(true);
  });

  /*
   * The earnings guard. A shop or home link has no product to preserve, so the
   * parent campaign is the correct answer and must keep minting — scoping the gate
   * to product urls is what keeps this fix from being a blanket Shopee outage.
   */
  it.each([
    ["shop page", "/shop/123456"],
    ["home", "/"],
    ["search", "/search?keyword=shoes"],
  ])(
    "does not require coverage for a non-product Shopee url (%s)",
    (_label, path) => {
      expect(
        goLinkProductRequiresXtraCoverage({
          brandToken: "shopee",
          url: shopee(path),
          region: "TH",
        }),
      ).toBe(false);
    },
  );

  // Xtra inventory is Shopee Thailand only, so the gate must not fire elsewhere —
  // it would withdraw cashback from brands this defect does not touch.
  it("does not require coverage for another brand", () => {
    expect(
      goLinkProductRequiresXtraCoverage({
        brandToken: "lazada",
        url: "https://www.lazada.co.th/products/i123456-s7890.html",
        region: "TH",
      }),
    ).toBe(false);
  });

  it("does not require coverage outside Thailand", () => {
    expect(
      goLinkProductRequiresXtraCoverage({
        brandToken: "shopee",
        url: "https://shopee.com.my/product-i.123456.7890123",
        region: "MY",
      }),
    ).toBe(false);
  });

  // A short link has no shopId until it is expanded, so the predicate alone
  // cannot judge it. The HOOK is responsible for expanding it first (via the
  // preview walk) and evaluating the expanded url — pinned in
  // golink-product-coverage.render.test.tsx.
  it("does not require coverage for an unexpanded short link", () => {
    expect(
      goLinkProductRequiresXtraCoverage({
        brandToken: "shopee",
        url: "https://s.shopee.co.th/AbCdEfGh",
        region: "TH",
      }),
    ).toBe(false);
  });
});

describe("allowsGoLinkParentProductMintDogfood (#2254 / GGC-332)", () => {
  const parent = {
    source: "involve" as const,
    offer_id: 5031,
    merchant_id: 103877,
  };

  it("keeps the #2254 dogfood shop allowlist empty after Android FAIL", () => {
    expect(
      allowsGoLinkParentProductMintDogfood({
        shopId: "12700335",
        offer: parent,
      }),
    ).toBe(false);
    expect(
      allowsGoLinkParentProductMintDogfood({
        shopId: "33910323",
        offer: parent,
      }),
    ).toBe(false);
    expect(
      allowsGoLinkParentProductMintDogfood({
        shopId: "123456",
        offer: parent,
      }),
    ).toBe(false);
    expect(
      allowsGoLinkParentProductMintDogfood({
        shopId: null,
        offer: parent,
      }),
    ).toBe(false);
    expect(
      allowsGoLinkParentProductMintDogfood({
        shopId: "12700335",
        offer: { source: "involve", offer_id: 5030, merchant_id: 103876 },
      }),
    ).toBe(false);
  });
});

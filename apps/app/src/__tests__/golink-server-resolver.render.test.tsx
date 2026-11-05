import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  settleGoLinkServerDecision,
  useGoLinkResolution,
} from "@mobile/features/useGoLinkResolution";
import type { GoLinkServerResolution } from "@mobile/api/golinkPreview";

/*
 * #2587 slice 1 — one resolver, server-side.
 *
 * Behind EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER (fail-closed, "1" only) the
 * hook renders the API's decision instead of matching the catalog itself. Flag
 * off, or the server failing, keeps the client resolver. Either way the paste
 * emits exactly one `golink_paste_resolved` with the same semantics.
 */

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
  useRegion: () => ({ region: "TH" }),
}));

const { fetchGoLinkPreview, fetchGoLinkServerResolution, trackGoLinkPasteResolved } =
  vi.hoisted(() => ({
    fetchGoLinkPreview: vi.fn(async () => ({
      title: null as string | null,
      imageUrl: null as string | null,
      description: null as string | null,
      price: null as string | null,
      resolvedUrl: null as string | null,
    })),
    fetchGoLinkServerResolution: vi.fn(
      async (): Promise<GoLinkServerResolution | null> => null,
    ),
    trackGoLinkPasteResolved: vi.fn(),
  }));

vi.mock("@mobile/api/golinkPreview", () => ({
  fetchGoLinkPreview,
  fetchGoLinkServerResolution,
}));

vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackGoLinkPasteResolved,
}));

const CLIENT_OFFER = {
  _id: "client-shopee",
  offer_name: "Shopee",
  offer_name_display: "Shopee",
  commission_store: 0.29,
};

const SERVER_OFFER = {
  _id: "server-shopee",
  offer_id: 5031,
  merchant_id: 103877,
  source: "involve" as const,
  offer_name: "Shopee",
  offer_name_display: "Shopee",
  commission_store: 0.29,
  isXtra: false,
};

const PREVIEW = {
  title: "LA GLACE Pads",
  imageUrl: "https://cdn.example/p.jpg",
  description: null,
  price: "290 THB",
  resolvedUrl: "https://shopee.co.th/opaanlp/12700335/43081183143",
};

function serverResolution(
  decision: Partial<GoLinkServerResolution["decision"]> = {},
): GoLinkServerResolution {
  return {
    preview: PREVIEW,
    decision: {
      status: "matched",
      reason: "catalog_match",
      brandToken: "shopee",
      wasShortLink: false,
      offer: SERVER_OFFER,
      ...decision,
    },
  };
}

const catalogFetch = vi.fn(async (url: RequestInfo | URL) => {
  if (String(url).includes("/explore/shops")) {
    return { json: async () => ({ data: [] }), ok: true, status: 200 } as unknown as Response;
  }
  return {
    json: async () => ({ data: [CLIENT_OFFER] }),
    ok: true,
    status: 200,
  } as unknown as Response;
});

async function settle(href: string) {
  const hook = renderHook(() => useGoLinkResolution(true, href));
  await waitFor(() => expect(hook.result.current.match.status).not.toBe("loading"));
  await waitFor(() => expect(trackGoLinkPasteResolved).toHaveBeenCalled());
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", catalogFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("useGoLinkResolution — server resolver flag (#2587 slice 1)", () => {
  it("given the flag is unset > then never asks the server and matches on the client", async () => {
    const hook = await settle("https://shopee.co.th/shop/123456");

    expect(fetchGoLinkServerResolution).not.toHaveBeenCalled();
    expect(hook.result.current.match).toEqual({ offer: CLIENT_OFFER, status: "matched" });
  });

  it("given the flag is on > then renders the server's decision without the client catalog", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    fetchGoLinkServerResolution.mockResolvedValueOnce(serverResolution());

    const hook = await settle("https://shopee.co.th/shop/123456");

    expect(fetchGoLinkServerResolution).toHaveBeenCalledWith({
      apiUrl: "https://api-staging.gogocash.co",
      country: "TH",
      url: "https://shopee.co.th/shop/123456",
    });
    expect(hook.result.current.match).toEqual({
      offer: SERVER_OFFER,
      status: "matched",
      reason: "catalog_match",
    });
    expect(hook.result.current.productPreview).toEqual(PREVIEW);
    expect(catalogFetch).not.toHaveBeenCalled();
    expect(fetchGoLinkPreview).not.toHaveBeenCalled();
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "matched",
      brandToken: "shopee",
      isXtra: false,
      wasShortLink: false,
    });
  });

  it("given the server fails > then falls back to the client resolver", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    fetchGoLinkServerResolution.mockResolvedValueOnce(null);

    const hook = await settle("https://shopee.co.th/shop/123456");

    expect(fetchGoLinkServerResolution).toHaveBeenCalledTimes(1);
    expect(hook.result.current.match).toEqual({ offer: CLIENT_OFFER, status: "matched" });
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
  });

  it("given the flag is any value but '1' > then stays on the client", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "true");

    await settle("https://shopee.co.th/shop/123456");

    expect(fetchGoLinkServerResolution).not.toHaveBeenCalled();
  });

  it("given a server unmatched verdict > then reports the same unmatched reason", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    fetchGoLinkServerResolution.mockResolvedValueOnce(
      serverResolution({
        status: "unmatched",
        reason: "no_catalog_match",
        brandToken: "konvy",
        offer: null,
      }),
    );

    const hook = await settle("https://www.konvy.com/product/123");

    expect(hook.result.current.match).toEqual({
      offer: null,
      status: "unmatched",
      reason: "no_catalog_match",
    });
    // An unmatched paste shows no product card, exactly like the client path.
    expect(hook.result.current.productPreview.title).toBeNull();
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "konvy",
      unmatchedReason: "no_catalog_match",
      wasShortLink: false,
    });
  });

  it("given a server link_unresolved on a short link > then keeps the walk for the footer", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    const walk = { ...PREVIEW, title: null, imageUrl: null, price: null, resolvedUrl: null };
    fetchGoLinkServerResolution.mockResolvedValueOnce({
      preview: walk,
      decision: {
        status: "link_unresolved",
        reason: "short_link_unresolved",
        brandToken: "shopee",
        wasShortLink: true,
        offer: null,
      },
    });

    const hook = await settle("https://s.shopee.co.th/3LPkLZg1iP");

    expect(hook.result.current.match).toEqual({
      offer: null,
      status: "link_unresolved",
      reason: "short_link_unresolved",
    });
    expect(hook.result.current.productPreview).toEqual(walk);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "link_unresolved",
      brandToken: "shopee",
      wasShortLink: true,
    });
  });
});

describe("settleGoLinkServerDecision", () => {
  const xtraOffer = { ...SERVER_OFFER, isXtra: true, xtraShopId: 12700335 };

  it("keeps an Xtra match while the Xtra rollout flag is on", () => {
    expect(
      settleGoLinkServerDecision(
        {
          status: "matched",
          reason: "xtra_shop_match",
          brandToken: "shopee",
          wasShortLink: false,
          offer: xtraOffer,
        },
        { xtraShopsEnabled: true },
      ),
    ).toEqual({
      status: "matched",
      offer: xtraOffer,
      reason: "xtra_shop_match",
      analytics: { isXtra: true },
    });
  });

  it("downgrades Xtra outcomes to product_not_covered while the Xtra flag is off", () => {
    for (const decision of [
      {
        status: "matched" as const,
        reason: "xtra_shop_match" as const,
        offer: xtraOffer,
      },
      {
        status: "coverage_check_failed" as const,
        reason: "xtra_lookup_failed" as const,
        offer: null,
      },
    ]) {
      expect(
        settleGoLinkServerDecision(
          { brandToken: "shopee", wasShortLink: false, ...decision },
          { xtraShopsEnabled: false },
        ),
      ).toEqual({ status: "product_not_covered", offer: null, reason: null, analytics: {} });
    }
  });

  // #4951 L4: the app re-checks a server match, so an API rollback cannot
  // make a new app mint a ShopeeFood link again.
  it("turns a server match on a ShopeeFood link into the ShopeeFood refusal", () => {
    expect(
      settleGoLinkServerDecision(
        {
          status: "matched",
          reason: "catalog_match",
          brandToken: "shopee",
          wasShortLink: false,
          offer: SERVER_OFFER,
        },
        { xtraShopsEnabled: true, shopeeFoodLink: true },
      ),
    ).toEqual({
      status: "unmatched",
      offer: null,
      reason: "shopee_food_not_supported",
      analytics: {},
    });
  });

  it("renders a server invalid_url as unmatched, reports no_brand_token, and keeps the reason", () => {
    expect(
      settleGoLinkServerDecision(
        {
          status: "invalid_url",
          reason: "invalid_url",
          brandToken: null,
          wasShortLink: false,
          offer: null,
        },
        { xtraShopsEnabled: true },
      ),
    ).toEqual({
      status: "unmatched",
      offer: null,
      reason: "invalid_url",
      analytics: { unmatchedReason: "no_brand_token" },
    });
  });
});

describe("useGoLinkResolution: ShopeeFood is not supported (#4951)", () => {
  const SHOPEE_FOOD_REFUSAL = {
    offer: null,
    status: "unmatched",
    reason: "shopee_food_not_supported",
  } as const;
  // The hop #2615 recorded after spf.shopee.co.th/2gB3DolGuT.
  const MMP_FOOD =
    "https://mmp.shopee.co.th/mmp/v1/uls_click?storeId=10333767" +
    "&utm_medium=affiliate_food&utm_source=an_15310100007&utm_campaign=food_abc123";
  const MMP_MARKETPLACE =
    "https://mmp.shopee.co.th/mmp/v1/uls_click?utm_medium=affiliates&utm_source=an_15310100007";

  it.each([
    "https://spf.shopee.co.th/2gB3DolGuT",
    "https://shopee.co.th/now-food/shop/1234567",
    "spf.shopee.co.th/2gB3DolGuT",
    MMP_FOOD,
  ])("given the client path > then refuses %j and reads no catalog", async (href) => {
    const hook = await settle(href);

    expect(hook.result.current.match).toEqual(SHOPEE_FOOD_REFUSAL);
    expect(catalogFetch).not.toHaveBeenCalled();
    expect(fetchGoLinkPreview).not.toHaveBeenCalled();
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    // No `unmatched_reason`: none of the schema's three is true for it.
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "shopee",
      wasShortLink: false,
    });
  });

  it.each([
    "https://shopee.co.th/now-food/shop/1234567",
    "https://spf.shopee.co.th/2gB3DolGuT",
    // What an API from before the walk stopped at a food hop hands back.
    MMP_FOOD,
  ])("given the client path > then refuses a short link that expands to %s", async (destination) => {
    const walk = { ...PREVIEW, resolvedUrl: destination };
    fetchGoLinkPreview.mockResolvedValueOnce(walk);

    const hook = await settle("https://s.shopee.co.th/8KpFUUfV1s");

    expect(hook.result.current.match).toEqual(SHOPEE_FOOD_REFUSAL);
    // GGC-331: the walk stays, so the footer names the real destination.
    expect(hook.result.current.productPreview).toEqual(walk);
    expect(fetchGoLinkPreview).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "shopee",
      wasShortLink: true,
    });
  });

  it.each(["https://s.shopee.co.th/8KpFUUfV1s", "https://shp.ee/abc"])(
    "given the client path > then still matches the Shopee short link %s",
    async (href) => {
      fetchGoLinkPreview.mockResolvedValueOnce({
        ...PREVIEW,
        resolvedUrl: "https://shopee.co.th/opaanlp",
      });

      const hook = await settle(href);

      expect(hook.result.current.match).toEqual({ offer: CLIENT_OFFER, status: "matched" });
    },
  );

  it.each(["https://shopee.co.th/", "https://shopee.co.th/now-foodie-shop", MMP_MARKETPLACE])(
    "given the client path > then still matches the Shopee link %s",
    async (href) => {
      const hook = await settle(href);

      expect(hook.result.current.match).toEqual({ offer: CLIENT_OFFER, status: "matched" });
    },
  );

  it("given the client path > then still judges a Shopee product link as a product", async () => {
    const hook = await settle("https://shopee.co.th/product/123/456");

    expect(hook.result.current.match).toEqual({ offer: null, status: "product_not_covered" });
  });

  it("given the client path > then still matches a short link through an ordinary Shopee mmp hop", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce({ ...PREVIEW, resolvedUrl: MMP_MARKETPLACE });

    const hook = await settle("https://s.shopee.co.th/8KpFUUfV1s");

    expect(hook.result.current.match).toEqual({ offer: CLIENT_OFFER, status: "matched" });
  });

  // L4: an API from before #4951 (a rollback) answers `matched` for these.
  it.each([
    ["a pasted spf link", "https://spf.shopee.co.th/2gB3DolGuT", null, false],
    ["a pasted food mmp link", MMP_FOOD, null, false],
    ["a short link whose walk ended on the food mmp hop", "https://s.shopee.co.th/8KpFUUfV1s", MMP_FOOD, true],
  ])(
    "given the flag is on and an older server matches %s > then still refuses it",
    async (_label, href, resolvedUrl, wasShortLink) => {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
      fetchGoLinkServerResolution.mockResolvedValueOnce({
        ...serverResolution({ wasShortLink }),
        preview: { ...PREVIEW, resolvedUrl },
      });

      const hook = await settle(href);

      expect(hook.result.current.match).toEqual(SHOPEE_FOOD_REFUSAL);
      expect(catalogFetch).not.toHaveBeenCalled();
      expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
      expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
        status: "unmatched",
        brandToken: "shopee",
        wasShortLink,
      });
    },
  );

  it("given the flag is on > then still renders the server's match for a short link through an ordinary mmp hop", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    fetchGoLinkServerResolution.mockResolvedValueOnce({
      ...serverResolution({ wasShortLink: true }),
      preview: { ...PREVIEW, resolvedUrl: MMP_MARKETPLACE },
    });

    const hook = await settle("https://s.shopee.co.th/8KpFUUfV1s");

    expect(hook.result.current.match).toEqual({
      offer: SERVER_OFFER,
      status: "matched",
      reason: "catalog_match",
    });
  });

  it("given the flag is on > then renders the server's ShopeeFood refusal", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER", "1");
    fetchGoLinkServerResolution.mockResolvedValueOnce(
      serverResolution({ status: "unmatched", reason: "shopee_food_not_supported", offer: null }),
    );

    const hook = await settle("https://spf.shopee.co.th/2gB3DolGuT");

    expect(hook.result.current.match).toEqual(SHOPEE_FOOD_REFUSAL);
    // An unmatched paste shows no product card.
    expect(hook.result.current.productPreview.title).toBeNull();
    expect(catalogFetch).not.toHaveBeenCalled();
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "shopee",
      wasShortLink: false,
    });
  });
});

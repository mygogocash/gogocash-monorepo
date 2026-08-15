import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useGoLinkResolution } from "@mobile/features/useGoLinkResolution";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useRegion: () => ({ region: "TH" }),
}));

// The preview call is decoration here; the assertions are all about which offer
// (if any) resolves.
vi.mock("@mobile/api/golinkPreview", () => ({
  fetchGoLinkPreview: async () => ({
    title: null,
    image: null,
    price: null,
  }),
}));

const SHOPEE_PRODUCT = "https://shopee.co.th/great-thing-i.123456.7890123";
const SHOPEE_SHOP = "https://shopee.co.th/shop/123456";

/** The parent Shopee catalog offer — the one that lands on the home feed. */
const PARENT_OFFER = {
  _id: "parent-shopee",
  offer_name: "Shopee",
  offer_name_display: "Shopee",
  merchant_domains: ["shopee.co.th"],
  commission_rate: "0.29",
};

/**
 * Field names and types match GoLinkXtraShopRow exactly: `cashbackRate` is a
 * FRACTION the mapper multiplies by 100, and a wrong shape makes
 * mapXtraShopToGoLinkOffer return null — which the gate then reads as "no
 * coverage". Getting this wrong silently turns the covered-shop guard below into
 * a second copy of the uncovered case.
 */
const XTRA_ROW = {
  shopId: 123456,
  shopName: "Covered Shop",
  cashbackRate: 0.035,
  trackingLink: "https://invol.co/covered",
};

function stubFetch(options: { xtraRows: unknown[] }) {
  const calls: string[] = [];
  const impl = vi.fn(async (url: RequestInfo | URL) => {
    const href = String(url);
    calls.push(href);
    const body = href.includes("/explore/shops")
      ? { data: options.xtraRows }
      : { data: [PARENT_OFFER] };
    return {
      json: async () => body,
      ok: true,
      status: 200,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", impl);
  return { calls, impl };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

/*
 * #1410 — the behaviour the fail-closed gate exists for.
 *
 * Testing the predicate alone would prove nothing about the defect: the bug was
 * the HOOK falling back to the parent Shopee campaign, which mints a link that
 * drops the member on the Shopee home feed while the screen advertises a rate.
 * These assertions are on what the hook actually resolves.
 */
describe("useGoLinkResolution — uncovered Shopee product (#1410)", () => {
  it("given no Xtra coverage > then resolves no offer and reports product_not_covered", async () => {
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));

    // The whole point: NOT the parent offer. Before the gate this was
    // status "matched" carrying PARENT_OFFER and its 0.29% rate.
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("product_not_covered");
  });

  /*
   * `product_not_covered` must stay distinct from `unmatched`. The screen renders
   * "This store isn't supported by GoGoLink yet" for `unmatched`, which is false
   * for Shopee — a supported brand the app promotes elsewhere. Collapsing the two
   * would answer a real problem with a false explanation.
   */
  it("does not report the generic unmatched state, which would be a false explanation", async () => {
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).not.toBe("unmatched");
  });

  it("given Xtra coverage > then still resolves the covered shop offer", async () => {
    // The gate must not break the path that works: a covered shop has a
    // pre-minted tracking link that DOES preserve the product.
    stubFetch({ xtraRows: [XTRA_ROW] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).toBe("matched"));
    expect(result.current.match.offer).not.toBeNull();
  });

  /*
   * The earnings guard, and the reason the gate is scoped to product urls. A shop
   * or home link has no product to preserve, so the parent campaign is correct
   * there and must keep minting — otherwise this fix would be a blanket Shopee
   * outage rather than a targeted refusal.
   */
  it("given a Shopee SHOP url with no coverage > then still matches the parent offer", async () => {
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() => useGoLinkResolution(true, SHOPEE_SHOP));

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).not.toBeNull();
  });
});

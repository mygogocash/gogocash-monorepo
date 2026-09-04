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
  useLocale: () => ({ region: "TH" }),
  useRegion: () => ({ region: "TH" }),
}));

/*
 * For full product urls the preview is decoration. For SHORT links it is
 * load-bearing (#1410): the hook must run the redirect walk BEFORE matching and
 * judge the expanded destination, so each test below controls `resolvedUrl`.
 */
const { fetchGoLinkPreview } = vi.hoisted(() => ({
  fetchGoLinkPreview: vi.fn(async () => ({
    title: null as string | null,
    imageUrl: null as string | null,
    description: null as string | null,
    price: null as string | null,
    resolvedUrl: null as string | null,
  })),
}));

vi.mock("@mobile/api/golinkPreview", () => ({ fetchGoLinkPreview }));

const SHOPEE_PRODUCT = "https://shopee.co.th/great-thing-i.123456.7890123";
const SHOPEE_SHOP = "https://shopee.co.th/shop/123456";
// The issue's exact repro: an opaque share token that the preview walk expands
// to a `/{username}/{shopId}/{itemId}` product path.
const REPORTED_SHORT_LINK = "https://s.shopee.co.th/3LPkLZg1iP";
const EXPANDED_PRODUCT = "https://shopee.co.th/opaanlp/33910323/46611519741";
const EXPANDED_SHOP = "https://shopee.co.th/shop/33910323";

function previewResolvingTo(resolvedUrl: string | null, title: string | null = null) {
  return {
    title,
    imageUrl: null,
    description: null,
    price: null,
    resolvedUrl,
  };
}

/** The parent Shopee catalog offer — Involve 5031 / 103877. */
const PARENT_OFFER = {
  _id: "parent-shopee",
  offer_id: 5031,
  merchant_id: 103877,
  source: "involve" as const,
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

function stubFetch(options: {
  xtraRows: unknown[];
  /**
   * How the /explore/shops request behaves: a clean 200 (default), an HTTP
   * error status, or a thrown network error. A FAILED lookup is not the same
   * fact as an empty rows result — the hook must keep them apart (#1410).
   */
  xtraResponse?: "ok" | "http_error" | "network_error";
}) {
  const calls: string[] = [];
  const impl = vi.fn(async (url: RequestInfo | URL) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/explore/shops")) {
      if (options.xtraResponse === "network_error") {
        throw new Error("network down");
      }
      if (options.xtraResponse === "http_error") {
        return {
          json: async () => ({ message: "upstream unavailable" }),
          ok: false,
          status: 503,
        } as unknown as Response;
      }
      return {
        json: async () => ({ data: options.xtraRows }),
        ok: true,
        status: 200,
      } as unknown as Response;
    }
    return {
      json: async () => ({ data: [PARENT_OFFER] }),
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

    // Shop 123456 is intentionally NOT in the #2254 dogfood allowlist, so the
    // empty-Xtra product still refuses the parent campaign.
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

/*
 * #1410 — the ticket's own repro shape.
 *
 * A pasted SHORT link has no shopId in its path, so matching on the pasted form
 * skipped the Xtra lookup AND was exempt from the coverage gate: it matched the
 * parent Shopee campaign, advertised a rate, and minted into the homepage
 * outcome — while the SAME product pasted in full was either upgraded to Xtra
 * or honestly refused. The hook must therefore expand a redirect-only link via
 * the preview walk BEFORE matching and judge the expanded destination.
 */
describe("useGoLinkResolution — pasted short link (#1410)", () => {
  /** Xtra row for the shop the reported short link expands to. */
  const EXPANDED_XTRA_ROW = {
    shopId: 33910323,
    shopName: "Covered Expanded Shop",
    cashbackRate: 0.035,
    trackingLink: "https://invol.co/covered-expanded",
  };

  it("given the walk expands it to a covered product > then resolves the Xtra shop offer", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(EXPANDED_PRODUCT));
    const { calls } = stubFetch({ xtraRows: [EXPANDED_XTRA_ROW] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer?.isXtra).toBe(true);
    // The lookup keyed on the EXPANDED url's shopId — the pasted path has none.
    expect(
      calls.some(
        (c) => c.includes("/explore/shops") && c.includes("shopId=33910323"),
      ),
    ).toBe(true);
  });

  it("given the walk expands it to an uncovered product on a dogfood shop > then matches the parent offer", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(EXPANDED_PRODUCT));
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    // Temporary #2254 / GGC-332: shop 33910323 is allowlisted for parent mint.
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).toMatchObject({
      offer_id: 5031,
      merchant_id: 103877,
      source: "involve",
    });
    expect(result.current.match.offer?.isXtra).not.toBe(true);
    expect(result.current.productPreview.resolvedUrl).toBe(EXPANDED_PRODUCT);
  });

  it("given the walk expands it to an uncovered NON-allowlisted shop > then fails closed as product_not_covered", async () => {
    const uncoveredExpanded = "https://shopee.co.th/opaanlp/55555555/11111111";
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(uncoveredExpanded));
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("product_not_covered");
    expect(result.current.productPreview.resolvedUrl).toBe(uncoveredExpanded);
  });

  /*
   * GGC-331 — 2026-09-04 handset paste of `https://s.shopee.co.th/8KpFUUfV1s`.
   *
   * The modal footer said "Link from s.shopee.co.th", which reads as "we judged
   * the short host". Production `POST /golink/preview` actually expands this
   * token to `/opaanlp/12700335/43081183143` (shop 12700335). Temporary #2254 /
   * GGC-332 dogfood lets that empty-Xtra shop mint the parent Involve campaign;
   * the footer must still name the expanded host, not the pasted short host.
   */
  it("given the 2026-09-04 short link expands to an empty-Xtra dogfood shop > then matches the parent offer and keeps the expanded destination", async () => {
    const ggc331Short = "https://s.shopee.co.th/8KpFUUfV1s";
    const ggc331Expanded =
      "https://shopee.co.th/opaanlp/12700335/43081183143?__mobile__=1";
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(ggc331Expanded));
    const { calls } = stubFetch({ xtraRows: [] });

    const { result } = renderHook(() => useGoLinkResolution(true, ggc331Short));

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).toMatchObject({
      offer_id: 5031,
      merchant_id: 103877,
      source: "involve",
    });
    expect(result.current.match.offer?.isXtra).not.toBe(true);
    expect(
      calls.some(
        (c) => c.includes("/explore/shops") && c.includes("shopId=12700335"),
      ),
    ).toBe(true);
    expect(result.current.productPreview.resolvedUrl).toBe(ggc331Expanded);
  });

  it("given the walk expands it to a shop page > then still matches the parent offer", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(EXPANDED_SHOP));
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).not.toBeNull();
  });

  /*
   * The server walk follows only HTTP 30x and returns the CURRENT url on any
   * 2xx, so a bot-challenge/interstitial page answers with the short link
   * itself. That is not a resolution: the destination is still unknown, and
   * treating it as resolved would advertise a rate the click boundary is
   * guaranteed to refuse (it defines this exact value as unresolvable).
   */
  it("given the walk answers with the short link itself > then reports link_unresolved", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(
      previewResolvingTo(REPORTED_SHORT_LINK),
    );
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("link_unresolved");
  });

  /*
   * The paste validator accepts scheme-less URLs, and every #1410 gate keys on
   * safeHttpUrl, which does not. Without normalization a scheme-less short
   * link would skip the pre-match walk entirely and mint the parent campaign
   * against an opaque token — the original defect through a side door.
   */
  it("given a SCHEME-LESS short link > then it is still expanded and judged before matching", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(EXPANDED_PRODUCT));
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, "s.shopee.co.th/3LPkLZg1iP"),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).toMatchObject({
      offer_id: 5031,
      merchant_id: 103877,
    });
    // The walk must have been asked with a schemed URL the API accepts.
    expect(fetchGoLinkPreview).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://s.shopee.co.th/3LPkLZg1iP" }),
    );
  });

  /*
   * A walk that cannot resolve the link fails CLOSED: advertising a rate for an
   * unknown destination is the mis-sell this ticket is about, and `unmatched`
   * ("store isn't supported") would be a false explanation for a Shopee link.
   */
  it("given the walk cannot resolve it > then reports link_unresolved with no offer", async () => {
    // Default preview mock resolves nothing (resolvedUrl: null).
    stubFetch({ xtraRows: [] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("link_unresolved");
  });

  it("given a short link > then the pre-match walk's preview is reused, not fetched twice", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(
      previewResolvingTo(EXPANDED_PRODUCT, "Expanded Product"),
    );
    stubFetch({ xtraRows: [EXPANDED_XTRA_ROW] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).toBe("matched"));
    await waitFor(() =>
      expect(result.current.productPreview.resolvedUrl).toBe(EXPANDED_PRODUCT),
    );
    expect(fetchGoLinkPreview).toHaveBeenCalledTimes(1);
  });

  it("given a full product url > then no pre-match walk runs (preview stays post-match)", async () => {
    stubFetch({ xtraRows: [XTRA_ROW] });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).toBe("matched"));
    // The preview request happens after the match, keyed on the pasted url —
    // unchanged behaviour for non-redirect hosts.
    expect(fetchGoLinkPreview).toHaveBeenCalledWith(
      expect.objectContaining({ url: SHOPEE_PRODUCT }),
    );
  });
});

/*
 * #1410 follow-up — a FAILED Xtra lookup is not "no coverage".
 *
 * The lookup used to map both an HTTP error and a thrown network error to the
 * same null as an empty rows result, so a transient /explore/shops failure was
 * indistinguishable from "shop genuinely has no coverage" and rendered the
 * non-retryable "Cashback isn't available for this shop's products yet." —
 * false for a covered shop that hit a blip. Coverage UNKNOWN must surface a
 * retryable state, not a verdict.
 */
describe("useGoLinkResolution — Xtra lookup failure (#1410)", () => {
  it("given the coverage lookup returns an HTTP error > then reports coverage_check_failed, not a verdict", async () => {
    stubFetch({ xtraRows: [], xtraResponse: "http_error" });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("coverage_check_failed");
  });

  it("given the coverage lookup throws > then reports coverage_check_failed, not a verdict", async () => {
    stubFetch({ xtraRows: [], xtraResponse: "network_error" });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("coverage_check_failed");
  });

  // The dominant exposure: a short link expands to a product, then the lookup
  // blips. Refusing with the coverage verdict here would mis-explain a
  // transient failure for the most common share format.
  it("given a short link expands to a product and the lookup fails > then reports coverage_check_failed", async () => {
    fetchGoLinkPreview.mockResolvedValueOnce(previewResolvingTo(EXPANDED_PRODUCT));
    stubFetch({ xtraRows: [], xtraResponse: "http_error" });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, REPORTED_SHORT_LINK),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.offer).toBeNull();
    expect(result.current.match.status).toBe("coverage_check_failed");
  });

  // An empty rows result stays the real verdict — the retryable state must not
  // swallow the honest refusal the gate exists for.
  it("given the lookup succeeds with zero rows > then the verdict stays product_not_covered", async () => {
    stubFetch({ xtraRows: [], xtraResponse: "ok" });

    const { result } = renderHook(() =>
      useGoLinkResolution(true, SHOPEE_PRODUCT),
    );

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("product_not_covered");
  });

  // A shop url never needed the lookup, so its failure must not block the
  // parent campaign that is the correct answer there.
  it("given a shop url > then a lookup blip cannot block the parent match", async () => {
    stubFetch({ xtraRows: [], xtraResponse: "network_error" });

    const { result } = renderHook(() => useGoLinkResolution(true, SHOPEE_SHOP));

    await waitFor(() => expect(result.current.match.status).not.toBe("loading"));
    expect(result.current.match.status).toBe("matched");
    expect(result.current.match.offer).not.toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GoLinkProductPreview } from "@mobile/api/golinkPreview";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

const { openURL } = vi.hoisted(() => ({
  openURL: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  Linking: { openURL },
  Platform: {
    OS: "web",
    select: (spec: { web?: unknown; default?: unknown }) =>
      spec.web ?? spec.default,
  },
}));

const {
  activateManualTrackingLink,
  mintUserTrackingLink,
  registerXtraClick,
} = vi.hoisted(() => ({
    activateManualTrackingLink: vi.fn(),
    mintUserTrackingLink: vi.fn(),
    registerXtraClick: vi.fn(
      async (): Promise<string | null> =>
        "https://invl.me/aff_m?offer_id=xtra&aff_sub=user_id%3A660f0000abc",
    ),
  }));

vi.mock("@mobile/api/affiliateDeeplink", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/api/affiliateDeeplink")>();
  return {
    ...actual,
    activateManualTrackingLink,
    mintUserTrackingLink,
    registerXtraClick,
  };
});

const { fetchGoLinkPreview } = vi.hoisted(() => ({
  fetchGoLinkPreview: vi.fn(async (): Promise<GoLinkProductPreview> => ({
    title: null,
    imageUrl: null,
    description: null,
    price: null,
    resolvedUrl: null,
  })),
}));

vi.mock("@mobile/api/golinkPreview", () => ({ fetchGoLinkPreview }));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => ({
      _id: "660f0000abc",
      access_token: "backend-token-a",
    }),
  }),
}));

import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

// #6 — mintUserTrackingLink returns null on every mint timeout (2500ms client
// abort vs 10s+ server provider calls per its own doc comment), so the raw
// offer.tracking_link fallback branch below is routinely hit, not an edge
// case. It must never reach Linking.openURL unvalidated.
const PASTED_URL = "https://shopee.co.th/product/1";
const REPORTED_SHORT_LINK = "https://s.shopee.co.th/3LPkLZg1iP";
const RESOLVED_PRODUCT = "https://shopee.co.th/opaanlp/33910323/46611519741";
const LAZADA_SHORT_LINK = "https://s.lazada.co.th/s.abcde";
const LAZADA_PRODUCT = "https://www.lazada.co.th/products/pdp-i4970961305.html";
const CALL_ARGS = {
  apiUrl: "https://api.example",
  requestIdentity: {
    accountId: "660f0000abc",
    accessToken: "backend-token-a",
  },
  userId: "660f0000abc",
};

const navigate = vi.fn();

/*
 * #1464 — on web the click-out navigates the CURRENT TAB via
 * openTrackedDestination, so the observable is window.location.assign, not
 * Linking.openURL. openURL assertions are kept where they mean "no navigation
 * happened at all" — those still hold, and now also prove we did not regress to
 * the popup path.
 */
beforeEach(() => {
  navigate.mockClear();
  openURL.mockClear();
  activateManualTrackingLink.mockClear();
  fetchGoLinkPreview.mockClear();
  mintUserTrackingLink.mockClear();
  registerXtraClick.mockClear();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { assign: navigate } },
    writable: true,
  });
});

describe("openGoLinkTracked", () => {
  /*
   * #1464 — all three GoGoLink click-out paths still call Linking.openURL.
   *
   * On web that is `window.open(url, target, 'noopener')`, whose return value
   * is DISCARDED. window.open returns null for a blocked popup; it does not
   * throw. So openURL RESOLVES, the catch never runs, and a member who never
   * reached the merchant is recorded as a successful affiliate_link_opened —
   * with no toast, no wall and no retry.
   *
   * WebKit only grants window.open inside the synchronous gesture handler, and
   * every click-out here opens AFTER an awaited server mint, so on iOS Safari
   * the popup is blocked essentially always.
   *
   * #1405 fixed exactly this for Shop Detail via openTrackedDestination, which
   * navigates the CURRENT TAB on web. GoGoLink was never migrated.
   */
  it("given a web click-out > then navigates the current tab and never calls Linking.openURL", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 1,
      offer_id: 7,
    };
    mintUserTrackingLink.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=7&aff_sub=user_id%3A660f0000abc",
    );

    const result = await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(navigate).toHaveBeenCalledTimes(1);
    // The regression this replaces: openURL RESOLVED for a blocked popup, so
    // the member was recorded as attributed without ever reaching the merchant.
    expect(openURL).not.toHaveBeenCalled();
    expect(result.attributed).toBe(true);
  });

  /**
   * #1572's pin, kept on a brand the coverage gate does not govern: the mint
   * must target the walk's resolved product URL, never the pasted short form.
   * (The Shopee TH variant of this now fails closed instead — see the
   * product-coverage guard tests below — because the parent Shopee campaign is
   * proven to destroy the product inside the affiliate hop.)
   *
   * This pins the deeplink we SEND. It cannot prove where the provider finally
   * lands the member — that needs the production capture the ticket specifies.
   */
  it("given a resolved short link > then mints against the product URL, not the short one", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=9",
      merchant_id: 104001,
      offer_id: 6001,
    };
    mintUserTrackingLink.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=6001&aff_sub=user_id%3A660f0000abc",
    );

    await openGoLinkTracked(offer, LAZADA_SHORT_LINK, {
      ...CALL_ARGS,
      resolvedUrl: LAZADA_PRODUCT,
    });

    expect(mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        deeplink: LAZADA_PRODUCT,
      }),
    );
    const opened = String(navigate.mock.calls[0]?.[0]);
    expect(new URL(opened).searchParams.get("url")).toBe(LAZADA_PRODUCT);
    expect(opened).not.toContain(encodeURIComponent(LAZADA_SHORT_LINK));
    expect(fetchGoLinkPreview).not.toHaveBeenCalled();
  });

  /*
   * #1803's click-boundary re-resolution, now pinned on the XTRA path — the one
   * path that preserves a product. A fast tap can arrive before the preview
   * state settles; the boundary must expand the short link itself and carry the
   * product into the member link's destination param.
   */
  it("given Shop Now is tapped before preview state settles > then resolves at the click boundary before opening", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=xtra",
      merchant_id: 103876,
      offer_id: 5030,
      isXtra: true,
      xtraShopId: 33910323,
    };
    fetchGoLinkPreview.mockResolvedValueOnce({
      title: null,
      imageUrl: null,
      description: null,
      price: null,
      resolvedUrl: RESOLVED_PRODUCT,
    });

    const result = await openGoLinkTracked(
      offer,
      REPORTED_SHORT_LINK,
      CALL_ARGS,
    );

    expect(fetchGoLinkPreview).toHaveBeenCalledWith({
      apiUrl: "https://api.example",
      url: REPORTED_SHORT_LINK,
    });
    expect(registerXtraClick).toHaveBeenCalled();
    expect(result.attributed).toBe(true);
    expect(
      new URL(String(navigate.mock.calls[0]?.[0])).searchParams.get("url"),
    ).toBe(RESOLVED_PRODUCT);
  });

  /*
   * #1410 — the coverage gate must hold at the click boundary too.
   *
   * Resolution can only judge what it saw. A pasted link can expand HERE, after
   * a parent-campaign offer already matched (fast tap, or a non-short marketing
   * redirect). The parent Shopee campaign is proven on build 0.7.0 (73) to
   * destroy the product inside the affiliate hop, so minting it against a
   * product target advertises tracking that will not happen. Only an Xtra offer
   * may carry a Shopee TH product click-out.
   */
  it("#1410 > given a click target expanding to a Shopee product on a NON-Xtra offer > then fails closed before mint", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };
    fetchGoLinkPreview.mockResolvedValueOnce({
      title: null,
      imageUrl: null,
      description: null,
      price: null,
      resolvedUrl: RESOLVED_PRODUCT,
    });

    const result = await openGoLinkTracked(
      offer,
      REPORTED_SHORT_LINK,
      CALL_ARGS,
    );

    expect(result).toEqual({
      attributed: false,
      reason: "product_not_covered",
    });
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it.each([
    [
      "12700335",
      "https://shopee.co.th/opaanlp/12700335/43081183143",
    ],
    [
      "33910323",
      "https://shopee.co.th/opaanlp/33910323/46611519741",
    ],
  ])(
    "#2254 FAIL revert > given parent involve 5031/103877 and former dogfood shop %s > then fails closed",
    async (_shopId, productUrl) => {
      const offer: GoLinkOfferLike = {
        tracking_link: "https://invl.me/aff_m?offer_id=5031",
        source: "involve",
        merchant_id: 103877,
        offer_id: 5031,
      };

      const result = await openGoLinkTracked(offer, productUrl, CALL_ARGS);

      expect(result).toEqual({
        attributed: false,
        reason: "product_not_covered",
      });
      expect(mintUserTrackingLink).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it("#2254 dogfood > given parent 5031/103877 and a non-allowlisted empty-Xtra shop > then still fails closed", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=5031",
      source: "involve",
      merchant_id: 103877,
      offer_id: 5031,
    };

    const result = await openGoLinkTracked(
      offer,
      "https://shopee.co.th/great-thing-i.123456.7890123",
      CALL_ARGS,
    );

    expect(result).toEqual({
      attributed: false,
      reason: "product_not_covered",
    });
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("#1410 > given the product target already resolved in state > then still fails closed without minting", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };

    const result = await openGoLinkTracked(offer, REPORTED_SHORT_LINK, {
      ...CALL_ARGS,
      resolvedUrl: RESOLVED_PRODUCT,
    });

    expect(result).toEqual({
      attributed: false,
      reason: "product_not_covered",
    });
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  /*
   * The paste validator accepts scheme-less URLs, and the redirect-only gate
   * keys on safeHttpUrl, which does not. Without normalization at this boundary
   * a scheme-less short link skips the gate and mints against the opaque token.
   */
  it("#1410 > given a scheme-less Shopee short link > then the redirect-only gate still applies", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };

    const result = await openGoLinkTracked(
      offer,
      "s.shopee.co.th/3LPkLZg1iP",
      CALL_ARGS,
    );

    // Default preview mock resolves nothing, so this must fail closed exactly
    // like the schemed variant above — never mint the raw token.
    expect(result).toEqual({
      attributed: false,
      reason: "destination_resolution_failed",
    });
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  // The gate is Shopee Thailand only — Xtra inventory does not exist elsewhere,
  // so firing it for another region would withdraw cashback this defect never
  // touched.
  it("#1410 > given a Shopee product click-out in another region > then the guard does not fire", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=11",
      merchant_id: 103900,
      offer_id: 5100,
    };
    mintUserTrackingLink.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=5100&aff_sub=user_id%3A660f0000abc",
    );

    const result = await openGoLinkTracked(
      offer,
      "https://shopee.com.my/someseller/123456/7890123",
      { ...CALL_ARGS, region: "MY" },
    );

    expect(mintUserTrackingLink).toHaveBeenCalled();
    expect(result.attributed).toBe(true);
  });

  it("given a Shopee short link still cannot be resolved > then fails closed before mint or navigation", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };

    const result = await openGoLinkTracked(
      offer,
      REPORTED_SHORT_LINK,
      CALL_ARGS,
    );

    expect(result).toEqual({
      attributed: false,
      reason: "destination_resolution_failed",
    });
    expect(fetchGoLinkPreview).toHaveBeenCalledTimes(1);
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("given no resolved URL > then mints against the pasted URL unchanged", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };
    mintUserTrackingLink.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=5030&aff_sub=user_id%3A660f0000abc",
    );

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: PASTED_URL }),
    );
  });

  /**
   * The resolved URL crosses the network as JSON, so it is treated as untrusted
   * even though the API allow-lists marketplace hosts on every redirect hop.
   * A non-http(s) value must never reach the provider as a destination.
   */
  it("given an unsafe resolved URL > then falls back to the pasted URL", async () => {
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=7",
      merchant_id: 103876,
      offer_id: 5030,
    };
    mintUserTrackingLink.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=5030&aff_sub=user_id%3A660f0000abc",
    );

    await openGoLinkTracked(offer, PASTED_URL, {
      ...CALL_ARGS,
      resolvedUrl: "javascript:alert(1)",
    });

    expect(mintUserTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({ deeplink: PASTED_URL }),
    );
  });

  it("given a mint timeout and an intent:// fallback tracking_link > then Linking.openURL is never called", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "intent://evil#Intent;scheme=http;end",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given a mint timeout and a javascript: fallback tracking_link > then Linking.openURL is never called", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "javascript:alert(1)",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given a mint timeout and a valid shared tracking_link > then blocks the unattributed redirect", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given an Xtra offer > then opens the exact server-owned member link with the product URL", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockClear();
    registerXtraClick.mockClear();
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=xtra",
      merchant_id: 103877,
      offer_id: 5031,
      isXtra: true,
      xtraShopId: 2422275,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(registerXtraClick).toHaveBeenCalledWith({
      apiUrl: "https://api.example",
      offerId: 5031,
      onFallback: expect.any(Function),
      requestIdentity: CALL_ARGS.requestIdentity,
      xtraShopId: 2422275,
    });
    expect(navigate).toHaveBeenCalledWith(
      `https://invl.me/aff_m?offer_id=xtra&aff_sub=user_id%3A660f0000abc&url=${encodeURIComponent(PASTED_URL)}`,
    );
  });

  it("given a legacy session without a local account id > then still opens the member link returned by the authenticated API", async () => {
    openURL.mockClear();
    registerXtraClick.mockResolvedValueOnce(
      "https://invl.me/aff_m?offer_id=xtra&aff_sub=user_id%3A68bf99fed9667685c1637607",
    );

    await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=xtra",
        merchant_id: 103877,
        offer_id: 5031,
        isXtra: true,
        xtraShopId: 2422275,
      },
      PASTED_URL,
      {
        apiUrl: CALL_ARGS.apiUrl,
        requestIdentity: { accountId: null, accessToken: "backend-token-a" },
      },
    );

    expect(navigate).toHaveBeenCalledWith(
      `https://invl.me/aff_m?offer_id=xtra&aff_sub=user_id%3A68bf99fed9667685c1637607&url=${encodeURIComponent(PASTED_URL)}`,
    );
  });

  it("given an Xtra receipt write failure > then blocks the merchant redirect", async () => {
    openURL.mockClear();
    registerXtraClick.mockResolvedValueOnce(null);

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=xtra",
        merchant_id: 103877,
        offer_id: 5031,
        isXtra: true,
        xtraShopId: 2422275,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(openURL).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      attributed: false,
      reason: "xtra_click_registration_failed",
    });
  });

  /*
   * #3041 — `POST /involve/xtra-click` answers 504 MAINTENANCE during a
   * maintenance window, and `registerXtraClick` classifies it as `maintenance`
   * through `onFallback`. This branch passed no `onFallback` and always
   * answered `xtra_click_registration_failed`, so an Xtra paste got the
   * generic "Please try again" toast and never the maintenance sentence the
   * mint and manual paths reach.
   */
  it("#3041 > given the Xtra click is refused for maintenance > then reports maintenance and opens nothing", async () => {
    openURL.mockClear();
    registerXtraClick.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (
          reason: string,
          detail?: { status?: number; code?: string; retryAfterSeconds?: number },
        ) => void;
      } = {}) => {
        onFallback?.("maintenance", {
          status: 504,
          code: "MAINTENANCE",
          retryAfterSeconds: 60,
        });
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=xtra",
        merchant_id: 103877,
        offer_id: 5031,
        isXtra: true,
        xtraShopId: 2422275,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(outcome).toEqual({ attributed: false, reason: "maintenance" });
    expect(navigate).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(mintUserTrackingLink).not.toHaveBeenCalled();
  });

  // Only maintenance is promoted. Every other classified Xtra failure keeps
  // the reason this branch has always reported.
  it("#3041 > given the Xtra click fails for any other classified reason > then still reports xtra_click_registration_failed", async () => {
    registerXtraClick.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      } = {}) => {
        onFallback?.("server_error", { status: 503 });
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=xtra",
        merchant_id: 103877,
        offer_id: 5031,
        isXtra: true,
        xtraShopId: 2422275,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(outcome).toEqual({
      attributed: false,
      reason: "xtra_click_registration_failed",
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  /*
   * #1874 leftover — Explore is dark (`EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS=0`)
   * but GoLink still treated catalog `isXtra` as live and called
   * registerXtraClick. When the flag is off, an isXtra Shopee TH product must
   * fail closed as product_not_covered (do not mint the parent campaign).
   */
  it("given the Xtra flag is off and an isXtra Shopee TH product > then refuses without registerXtraClick", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS", "0");
    try {
      const result = await openGoLinkTracked(
        {
          tracking_link: "https://invl.me/aff_m?offer_id=xtra",
          merchant_id: 103876,
          offer_id: 5030,
          isXtra: true,
          xtraShopId: 33910323,
        },
        RESOLVED_PRODUCT,
        CALL_ARGS,
      );

      expect(registerXtraClick).not.toHaveBeenCalled();
      expect(mintUserTrackingLink).not.toHaveBeenCalled();
      expect(result).toEqual({
        attributed: false,
        reason: "product_not_covered",
      });
      expect(navigate).not.toHaveBeenCalled();
      expect(openURL).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("given a manual offer > then opens only the server-activated member link", async () => {
    openURL.mockClear();
    activateManualTrackingLink.mockResolvedValueOnce(
      "https://invl.me/manual?aff_sub=user_id%3A660f0000abc",
    );

    await openGoLinkTracked(
      { source: "manual", merchant_id: 77, offer_id: 4242 },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(navigate).toHaveBeenCalledWith(
      `https://invl.me/manual?aff_sub=user_id%3A660f0000abc&url=${encodeURIComponent(PASTED_URL)}`,
    );
  });

  it("given a manual offer blocked by Terms > then preserves terms_required and never opens", async () => {
    openURL.mockClear();
    activateManualTrackingLink.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("terms_required");
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      { source: "manual", merchant_id: 77, offer_id: 4242 },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(outcome).toEqual({ attributed: false, reason: "terms_required" });
    expect(openURL).not.toHaveBeenCalled();
  });
});

// #1359 — a 428 TERMS_REACCEPTANCE_REQUIRED is not a transient mint failure.
// Falling through to `offer.tracking_link` opens the SHARED partner link, which
// carries no member identity, so the purchase attributes to GoGoCash as
// publisher and credits the
// member nothing. That is worse than the Shop Detail wall this ticket was filed
// for: it is silent, and the cashback is already lost by the time anyone knows.
//
// The shared client fires the gate re-check on the 428, but the re-render is
// async React state while this navigation is immediate — so the flow has to
// stop here rather than race it.
describe("openGoLinkTracked > terms re-acceptance", () => {
  it("given a mint rejected for terms re-acceptance > then never opens the unattributed fallback", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("terms_required", { status: 428 });
        return null;
      },
    );
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given a mint that failed for any other reason > never opens the shared fallback", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("server_error", { status: 503 });
        return null;
      },
    );
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });
});

// #1359 follow-up — GoGoLink had no failure surface at all: `openGoLinkTracked`
// returned void, so neither the screen nor any caller could tell an attributed
// click-out from an unattributed one. That is what made the untracked fallback
// SILENT — the member is sent to the merchant earning nothing and is never told,
// while Shop Detail discloses the same outcome ("Continue without cashback").
//
// Returning the outcome is the seam that makes disclosure possible at all. It
// deliberately does not change what gets opened: the "losing attribution is bad,
// but losing the sale is worse" trade-off in the docstring stays intact.
describe("openGoLinkTracked > outcome", () => {
  it("given a successful mint > reports the click-out as attributed", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce("https://invl.me/minted");

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=1",
        merchant_id: 1,
        offer_id: 2,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(outcome).toEqual({ attributed: true });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("given a mint failure > reports it unattributed without opening, with the reason", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("server_error");
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=1",
        merchant_id: 1,
        offer_id: 2,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(openURL).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attributed: false, reason: "server_error" });
  });

  it("given a 428 > reports unattributed without opening anything", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("terms_required");
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      {
        tracking_link: "https://invl.me/aff_m?offer_id=1",
        merchant_id: 1,
        offer_id: 2,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(openURL).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attributed: false, reason: "terms_required" });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  registerXtraClick: vi.fn(),
}));

const captureHandledException = vi.hoisted(() => vi.fn());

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

vi.mock("@mobile/observability/client", () => ({
  captureHandledException,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => ({
      _id: "account-a",
      access_token: "backend-token-a",
    }),
  }),
}));

import {
  ANALYTICS_EVENTS,
  trackAffiliateDeeplinkGenerated,
  trackAffiliateLinkFailed,
  trackAffiliateLinkOpened,
  trackCashbackActivationAbandoned,
  trackCashbackActivationStarted,
} from "@mobile/analytics/events";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

function makeAdapter() {
  const capture = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
  });
  return { capture };
}

describe("D9 affiliate click-out helpers", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
  });

  it("declares affiliate click-out schema event names", () => {
    expect(ANALYTICS_EVENTS.cashbackActivationStarted).toBe(
      "cashback_activation_started",
    );
    expect(ANALYTICS_EVENTS.cashbackActivationAbandoned).toBe(
      "cashback_activation_abandoned",
    );
    expect(ANALYTICS_EVENTS.affiliateDeeplinkGenerated).toBe(
      "affiliate_deeplink_generated",
    );
    expect(ANALYTICS_EVENTS.affiliateLinkOpened).toBe("affiliate_link_opened");
    expect(ANALYTICS_EVENTS.affiliateLinkFailed).toBe("affiliate_link_failed");
  });

  it("trackCashbackActivationStarted > emits brand/offer/rate props", () => {
    const { capture } = makeAdapter();
    trackCashbackActivationStarted(null, {
      brandId: "shop-1",
      offerId: 42,
      cashbackRate: "5%",
      source: "shop_detail",
    });
    expect(capture.mock.calls[0][0]).toBe("cashback_activation_started");
    expect(capture.mock.calls[0][1]).toMatchObject({
      brand_id: "shop-1",
      offer_id: "42",
      cashback_rate: "5%",
      source_section: "shop_detail",
    });
  });

  it("trackCashbackActivationAbandoned > emits last_stage", () => {
    const { capture } = makeAdapter();
    trackCashbackActivationAbandoned(null, {
      brandId: "shop-1",
      lastStage: "login_required",
      elapsedMs: 12,
    });
    expect(capture.mock.calls[0][0]).toBe("cashback_activation_abandoned");
    expect(capture.mock.calls[0][1]).toMatchObject({
      brand_id: "shop-1",
      last_stage: "login_required",
      elapsed_ms: 12,
    });
  });

  it("trackAffiliateDeeplinkGenerated > no-ops on the client (affiliate_deeplink_generated is source:server — PH-1.2 runtime guard)", () => {
    // `affiliate_deeplink_generated` is emitted authoritatively by
    // apps/api/src/involve/involve.controller.ts; server owns it (see
    // "given mint success > emits link_opened (server owns
    // deeplink_generated)" below). This helper is retained for call-site
    // compatibility, but projectEventPayload now refuses a client-side emit
    // of a source:"server" event rather than double-counting it.
    const { capture } = makeAdapter();
    trackAffiliateDeeplinkGenerated(null, {
      brandId: "shop-1",
      offerId: 9,
      merchantId: 3,
      generationMs: 240,
      sourceFlow: "shop_detail",
      linkType: "minted",
    });
    expect(capture).not.toHaveBeenCalled();
  });

  it("trackAffiliateLinkOpened / Failed > emit open_method and failure fields", () => {
    const { capture } = makeAdapter();
    trackAffiliateLinkOpened(null, {
      brandId: "shop-1",
      openMethod: "external",
      timeToOpenMs: 300,
    });
    trackAffiliateLinkFailed(null, {
      brandId: "shop-1",
      brandName: "Shopee",
      failureStage: "mint",
      failureReason: "timeout",
    });
    expect(capture.mock.calls[0][0]).toBe("affiliate_link_opened");
    expect(capture.mock.calls[0][1]).toMatchObject({
      brand_id: "shop-1",
      open_method: "external",
      time_to_open_ms: 300,
    });
    expect(capture.mock.calls[1][0]).toBe("affiliate_link_failed");
    expect(capture.mock.calls[1][1]).toMatchObject({
      brand_id: "shop-1",
      brand_name: "Shopee",
      failure_stage: "mint",
      failure_reason: "timeout",
    });
  });

  it("PH-2.1 journey_id > cashback_activation_started mints a journey_id carried through deeplink_generated/link_opened", () => {
    const { capture } = makeAdapter();
    trackCashbackActivationStarted(null, {
      brandId: "shop-1",
      source: "shop_detail",
    });
    trackAffiliateLinkOpened(null, {
      brandId: "shop-1",
      openMethod: "external",
    });

    const started = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_started",
    );
    const opened = capture.mock.calls.find(
      (call) => call[0] === "affiliate_link_opened",
    );
    expect(started?.[1].journey_id).toEqual(expect.any(String));
    expect(started?.[1].journey_id).toBeTruthy();
    expect(opened?.[1].journey_id).toBe(started?.[1].journey_id);
  });

  it("PH-2.1 journey_id > each new cashback_activation_started mints a fresh journey_id", () => {
    const { capture } = makeAdapter();
    trackCashbackActivationStarted(null, {
      brandId: "shop-1",
      source: "shop_detail",
    });
    trackCashbackActivationStarted(null, {
      brandId: "shop-2",
      source: "shop_detail",
    });

    const [first, second] = capture.mock.calls.filter(
      (call) => call[0] === "cashback_activation_started",
    );
    expect(first[1].journey_id).not.toBe(second[1].journey_id);
  });

  it("PH-2.1 journey_id > cashback_activation_abandoned carries the same journey_id", () => {
    const { capture } = makeAdapter();
    trackCashbackActivationStarted(null, {
      brandId: "shop-1",
      source: "shop_detail",
    });
    trackCashbackActivationAbandoned(null, {
      brandId: "shop-1",
      lastStage: "login_required",
    });

    const started = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_started",
    );
    const abandoned = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_abandoned",
    );
    expect(abandoned?.[1].journey_id).toBe(started?.[1].journey_id);
  });

});

describe("openGoLinkTracked > D9 affiliate telemetry", () => {
  const PASTED_URL = "https://shopee.co.th/product/1";
  const CALL_ARGS = {
    apiUrl: "https://api.example",
    requestIdentity: {
      accountId: "account-a",
      accessToken: "backend-token-a",
    },
  };
  const offer: GoLinkOfferLike = {
    _id: "offer-mongo-1",
    merchant_id: 11,
    offer_id: 22,
    offer_name: "Shopee Thailand",
    offer_name_display: "Shopee",
  };

  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    openURL.mockReset();
    openURL.mockResolvedValue(undefined);
    activateManualTrackingLink.mockReset();
    mintUserTrackingLink.mockReset();
    registerXtraClick.mockReset();
    registerXtraClick.mockResolvedValue(
      "https://invl.me/aff_m?offer_id=1&aff_sub=user_id%3Aaccount-a",
    );
    captureHandledException.mockReset();
    // #1464 — under Platform.OS 'web' the click-out navigates the current tab,
    // so the helper needs a navigable window. Without one it correctly reports
    // open_url_failed, which is a real outcome and not what this case is about.
    vi.stubGlobal("window", { location: { assign: vi.fn() } });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
  });

  it("given mint success > emits link_opened (server owns deeplink_generated)", async () => {
    const { capture } = makeAdapter();
    mintUserTrackingLink.mockImplementation(
      async () => "https://invl.me/minted",
    );

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    const events = capture.mock.calls.map((call) => call[0]);
    expect(events).not.toContain("affiliate_deeplink_generated");
    expect(events).toContain("cashback_activation_started");
    expect(events).toContain("affiliate_link_opened");
    const started = capture.mock.calls.find(
      (call) => call[0] === "cashback_activation_started",
    );
    expect(started?.[1]).toMatchObject({
      brand_id: "offer-mongo-1",
      brand_name: "Shopee",
      inventory_kind: "golink",
      destination_host: "shopee.co.th",
      destination_kind: "product",
      source_section: "golink",
    });
    expect(JSON.stringify(started?.[1])).not.toContain("/product/1");
    const opened = capture.mock.calls.find(
      (call) => call[0] === "affiliate_link_opened",
    );
    expect(opened?.[1]).toMatchObject({
      brand_id: "offer-mongo-1",
      brand_name: "Shopee",
      inventory_kind: "golink",
      destination_host: "shopee.co.th",
      // #1464 — this harness runs under Platform.OS 'web', where the click-out
      // now navigates the current tab. It previously asserted "external", which
      // was the HARDCODED literal the three call sites passed regardless of how
      // the navigation actually happened — so the funnel could not distinguish
      // a real popup open from a blocked one. open_method is the outcome's own
      // value now, which is what makes the fix measurable.
      open_method: "web_same_tab",
    });
  });

  it("given a rate-limited mint > emits typed affiliate_link_failed without creating a handled exception", async () => {
    const { capture } = makeAdapter();
    mintUserTrackingLink.mockImplementation(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("rate_limited");
        return null;
      },
    );

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    const failed = capture.mock.calls.find(
      (call) => call[0] === "affiliate_link_failed",
    );
    expect(failed?.[1]).toMatchObject({
      brand_id: "offer-mongo-1",
      failure_stage: "mint",
      failure_reason: "rate_limited",
    });
    await vi.waitFor(() => {
      expect(captureHandledException).not.toHaveBeenCalled();
    });
    // The shared publisher link is never opened without a user receipt.
    expect(
      capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
    ).toBe(false);
  });

  it("given Xtra click registration fails > emits typed affiliate_link_failed without a handled exception", async () => {
    const { capture } = makeAdapter();
    registerXtraClick.mockResolvedValue(null);

    await openGoLinkTracked(
      {
        ...offer,
        isXtra: true,
        // #3130 — the Xtra branch keys on the row identity, not a client link.
        xtraShopId: 2422275,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    await vi.waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "register" &&
            call[1].failure_reason === "xtra_click_registration_failed",
        ),
      ).toBe(true);
    });
    expect(captureHandledException).not.toHaveBeenCalled();
  });

  // #3041 — a maintenance refusal is counted as maintenance, the same reason
  // the mint and manual branches report, so the window is visible in the
  // funnel instead of hiding inside xtra_click_registration_failed.
  it("given Xtra click registration is refused for maintenance > emits affiliate_link_failed with the maintenance reason", async () => {
    const { capture } = makeAdapter();
    registerXtraClick.mockImplementation(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("maintenance", { status: 504 });
        return null;
      },
    );

    await openGoLinkTracked(
      {
        ...offer,
        isXtra: true,
        // #3130 — the Xtra branch keys on the row identity, not a client link.
        xtraShopId: 2422275,
      },
      PASTED_URL,
      CALL_ARGS,
    );

    await vi.waitFor(() => {
      expect(
        capture.mock.calls.some(
          (call) =>
            call[0] === "affiliate_link_failed" &&
            call[1].failure_stage === "register" &&
            call[1].failure_reason === "maintenance",
        ),
      ).toBe(true);
    });
    expect(
      capture.mock.calls.some(
        (call) =>
          call[0] === "affiliate_link_failed" &&
          call[1].failure_reason === "xtra_click_registration_failed",
      ),
    ).toBe(false);
    expect(captureHandledException).not.toHaveBeenCalled();
  });

  it("given mint failure and an invalid shared fallback > never opens any target", async () => {
    const { capture } = makeAdapter();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    // #3130 — an older API may still send `tracking_link`; it is never opened.
    const badOffer: GoLinkOfferLike & { tracking_link?: string } = {
      tracking_link: "javascript:alert(1)",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(badOffer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
    expect(
      capture.mock.calls.some((call) => call[0] === "affiliate_link_opened"),
    ).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  trackBrandDetailOpened,
  trackCashbackActivationStarted,
} from "@mobile/analytics/events";
import {
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  resetClientUser,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  resolveBrandDetailOfferId,
  trackBrandDetailNavigation,
} from "@mobile/analytics/brandDetailNavigation";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import { scannableAnalyticsPayload } from "../test-support/analyticsPayloadScan";

function registerCapture(name: "PH" | "GA") {
  const capture = vi.fn();
  registerAnalyticsAdapter({
    name,
    track: (event, props) => capture(event, props),
  });
  return capture;
}

describe("brand_detail_opened navigation telemetry (#1500)", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    resetAnalyticsSessionId();
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    vi.unstubAllGlobals();
  });

  it("accepts only one bounded internal /shop/:offerId segment", () => {
    expect(
      resolveBrandDetailOfferId(
        "/shop/offer-abc?xtra=1&xtraShopId=9988#ignored",
      ),
    ).toBe("offer-abc");
    expect(
      resolveBrandDetailOfferId("https://app.gogocash.co/shop/offer-abc"),
    ).toBeNull();
    expect(resolveBrandDetailOfferId("/shop/offer-abc/child")).toBeNull();
    expect(resolveBrandDetailOfferId("/shop/offer%2Fabc")).toBeNull();
    expect(resolveBrandDetailOfferId(`/shop/${"a".repeat(129)}`)).toBeNull();
  });

  it("emits once to PostHog only with no URL, search, name, or Xtra shop id", async () => {
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: true,
    });
    const posthog = registerCapture("PH");
    const ga = registerCapture("GA");

    expect(
      trackBrandDetailNavigation({
        href: "/shop/offer-abc?xtra=1&xtraShopId=9988",
        sourceSection: "xtra",
      }),
    ).toBe(true);

    expect(posthog).toHaveBeenCalledTimes(1);
    expect(posthog.mock.calls[0][0]).toBe("brand_detail_opened");
    expect(posthog.mock.calls[0][1]).toMatchObject({
      brand_id: "offer-abc",
      source_section: "xtra",
      journey_id: expect.stringMatching(/^j_/),
    });
    // #2205 / #1847 — scan everything except bus-minted ids so a digit run
    // inside journey_id cannot fail this privacy guard.
    const serialized = scannableAnalyticsPayload(posthog.mock.calls[0][1]);
    expect(serialized).not.toContain("9988");
    expect(serialized).not.toContain("/shop/");
    expect(serialized).not.toContain("http");
    expect(ga).not.toHaveBeenCalled();
  });

  it("rejects an unbounded offer id or a source outside the fixed enum", async () => {
    await writeGranularConsent({ product_analytics: true });
    const posthog = registerCapture("PH");

    expect(
      trackBrandDetailOpened(null, {
        brandId: "a".repeat(129),
        sourceSection: "home",
      }),
    ).toBe(false);
    expect(
      trackBrandDetailOpened(null, {
        brandId: "offer-abc",
        sourceSection: "unknown" as never,
      }),
    ).toBe(false);
    expect(posthog).not.toHaveBeenCalled();
  });

  it("stays behind product_analytics consent", async () => {
    await writeGranularConsent({ product_analytics: false });
    const posthog = registerCapture("PH");

    trackBrandDetailNavigation({
      href: "/shop/offer-abc",
      sourceSection: "home",
    });

    expect(posthog).not.toHaveBeenCalled();
  });

  it("hands the same-brand journey to the first activation, then remints", async () => {
    await writeGranularConsent({ product_analytics: true });
    const posthog = registerCapture("PH");

    trackBrandDetailNavigation({
      href: "/shop/offer-abc",
      sourceSection: "favorites",
    });
    trackCashbackActivationStarted(null, {
      brandId: "offer-abc",
      source: "shop_detail",
    });
    trackCashbackActivationStarted(null, {
      brandId: "offer-abc",
      source: "shop_detail",
    });

    const opened = posthog.mock.calls.find(
      ([event]) => event === "brand_detail_opened",
    );
    const [firstActivation, secondActivation] = posthog.mock.calls.filter(
      ([event]) => event === "cashback_activation_started",
    );
    expect(firstActivation[1].journey_id).toBe(opened?.[1].journey_id);
    expect(secondActivation[1].journey_id).not.toBe(opened?.[1].journey_id);
  });

  it("mints fresh for another brand, deep activation, session reset, and logout", async () => {
    await writeGranularConsent({ product_analytics: true });
    const posthog = registerCapture("PH");

    trackBrandDetailNavigation({
      href: "/shop/offer-a",
      sourceSection: "search",
    });
    trackCashbackActivationStarted(null, {
      brandId: "offer-b",
      source: "shop_detail",
    });
    const openedA = posthog.mock.calls.find(
      ([event]) => event === "brand_detail_opened",
    );
    const activationB = posthog.mock.calls.find(
      ([event]) => event === "cashback_activation_started",
    );
    expect(activationB?.[1].journey_id).not.toBe(openedA?.[1].journey_id);

    posthog.mockClear();
    resetAnalyticsSessionId();
    trackCashbackActivationStarted(null, {
      brandId: "offer-deep",
      source: "shop_detail",
    });
    const deepJourney = posthog.mock.calls[0][1].journey_id;
    expect(deepJourney).toEqual(expect.stringMatching(/^j_/));

    posthog.mockClear();
    trackBrandDetailNavigation({
      href: "/shop/offer-reset",
      sourceSection: "explore",
    });
    const beforeReset = posthog.mock.calls[0][1].journey_id;
    resetAnalyticsSessionId();
    trackCashbackActivationStarted(null, {
      brandId: "offer-reset",
      source: "shop_detail",
    });
    expect(posthog.mock.calls[1][1].journey_id).not.toBe(beforeReset);

    posthog.mockClear();
    trackBrandDetailNavigation({
      href: "/shop/offer-logout",
      sourceSection: "home",
    });
    const beforeLogout = posthog.mock.calls[0][1].journey_id;
    resetClientUser();
    trackCashbackActivationStarted(null, {
      brandId: "offer-logout",
      source: "shop_detail",
    });
    expect(posthog.mock.calls[1][1].journey_id).not.toBe(beforeLogout);
  });
});

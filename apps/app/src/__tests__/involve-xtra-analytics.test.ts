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

import {
  ANALYTICS_EVENTS,
  trackXtraShopClick,
  trackXtraShopView,
} from "@mobile/analytics/events";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

// #586 REQ-OBS-1 — Involve Xtra shop analytics. Coarse, PDPA-safe props only
// (numeric-ish shop id / rate string, no PII). Helpers never throw; D2 stage 1
// routes through the bus adapter path.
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

describe("Involve Xtra analytics events", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
  });

  it("declares shop_view / shop_click event names", () => {
    expect(ANALYTICS_EVENTS.xtraShopView).toBe("shop_view");
    expect(ANALYTICS_EVENTS.xtraShopClick).toBe("shop_click");
  });

  it("trackXtraShopView emits shop_view with a count + source (undefined dropped)", () => {
    const { capture } = makeAdapter();
    trackXtraShopView(null, { count: 12, source: "shop_directory" });
    expect(capture.mock.calls[0][0]).toBe("shop_view");
    expect(capture.mock.calls[0][1]).toMatchObject({
      shop_count: 12,
      source_section: "shop_directory",
    });
  });

  it("trackXtraShopClick emits shop_click with coarse props", () => {
    const { capture } = makeAdapter();
    trackXtraShopClick(null, {
      shopId: "xtra-1001",
      cashback: "1.5%",
      position: 3,
      source: "shop_directory",
      isXtra: true,
    });
    expect(capture.mock.calls[0][0]).toBe("shop_click");
    expect(capture.mock.calls[0][1]).toMatchObject({
      shop_id: "xtra-1001",
      cashback: "1.5%",
      shop_position: 3,
      source_section: "shop_directory",
      is_xtra: true,
    });
  });

  it("never throws on a null client", () => {
    expect(() =>
      trackXtraShopView(null, { count: 1, source: "shop_directory" }),
    ).not.toThrow();
    expect(() =>
      trackXtraShopClick(undefined, { shopId: "xtra-1", source: "x" }),
    ).not.toThrow();
  });
});

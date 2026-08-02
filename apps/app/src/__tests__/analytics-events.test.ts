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
  identifyUser,
  resetIdentity,
  trackAppBackgrounded,
  trackAppForegrounded,
  trackAppInstalled,
  trackAppOpened,
  trackCashbackWithdrawSuccess,
  trackCategorySelect,
  trackCompleteRegistration,
  trackPageView,
  trackPromotionSelect,
  trackQuestStarted,
  trackSearchOpen,
  trackSearchResultClicked,
  trackSearchSubmit,
  trackWalletViewed,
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

// Behavioral adapter-fake tests: helpers ignore their client arg and delegate to
// the bus, so captures are observed via a registered PH adapter (D2 stage 1).
function makeAdapter() {
  const capture = vi.fn();
  const identify = vi.fn();
  const reset = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
    identify: (id, traits) => {
      identify(id, traits);
    },
    reset: () => {
      reset();
    },
  });
  return { capture, identify, reset };
}

describe("analytics event names mirror the web taxonomy", () => {
  it("uses the exact GA4/PostHog event names the web app fires", () => {
    expect(ANALYTICS_EVENTS).toMatchObject({
      pageView: "page_view",
      categorySelect: "merchant_category_select",
      selectPromotion: "select_promotion",
      questStarted: "quest_started",
      cashbackWithdrawSuccess: "cashback_withdraw_success",
      completeRegistration: "complete_registration",
      searchOpen: "search_open",
      searchSubmit: "search_submit",
    });
  });
});

describe("analytics event helpers (bus delegation)", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
    );
    await writeGranularConsent({
      product_analytics: true,
      marketing_analytics: true,
    });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    unregisterAnalyticsAdapter("GA");
    vi.unstubAllGlobals();
  });

  it("trackPageView > captures page_view with page_path/page_type; no site_name", () => {
    const { capture } = makeAdapter();
    trackPageView(null, {
      pageType: "wallet",
      pagePath: "/wallet",
      loginState: "authenticated",
    });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][0]).toBe("page_view");
    expect(capture.mock.calls[0][1]).toMatchObject({
      page_type: "wallet",
      page_path: "/wallet",
      login_state: "authenticated",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("site_name");
  });

  it("trackPageView > includes referrer_page_type when supplied", () => {
    const { capture } = makeAdapter();
    trackPageView(null, {
      pageType: "wallet",
      pagePath: "/wallet",
      referrerPageType: "home",
    });
    expect(capture.mock.calls[0][1]).toMatchObject({
      referrer_page_type: "home",
    });
  });

  it("trackCategorySelect > captures merchant_category_select with merchant_category + source_section", () => {
    const { capture } = makeAdapter();
    trackCategorySelect(null, { categoryName: "Food", source: "home_grid" });
    expect(capture.mock.calls[0][0]).toBe("merchant_category_select");
    expect(capture.mock.calls[0][1]).toMatchObject({
      merchant_category: "Food",
      source_section: "home_grid",
    });
  });

  it("trackPromotionSelect > captures select_promotion with promotion_id/name/creative_slot", () => {
    const { capture } = makeAdapter();
    trackPromotionSelect(null, {
      promotionId: "banner-1",
      promotionName: "Songkran",
      creativeSlot: "home_hero",
      destination: "/shop/grocery-galaxy",
    });
    expect(capture.mock.calls[0][0]).toBe("select_promotion");
    expect(capture.mock.calls[0][1]).toMatchObject({
      promotion_id: "banner-1",
      promotion_name: "Songkran",
      creative_slot: "home_hero",
      destination: "/shop/grocery-galaxy",
    });
  });

  it("trackQuestStarted > captures quest_started with quest_id + source_section", () => {
    const { capture } = makeAdapter();
    trackQuestStarted(null, { questId: "quest-1", source: "mission_list" });
    expect(capture.mock.calls[0][0]).toBe("quest_started");
    expect(capture.mock.calls[0][1]).toMatchObject({
      quest_id: "quest-1",
      source_section: "mission_list",
    });
  });

  it("trackCashbackWithdrawSuccess > sends amount_band + withdraw_method (schema path)", () => {
    const { capture } = makeAdapter();
    trackCashbackWithdrawSuccess(null, {
      amount: 500,
      currency: "THB",
      method: "promptpay",
      source: "wallet",
    });
    expect(capture.mock.calls[0][0]).toBe("cashback_withdraw_success");
    expect(capture.mock.calls[0][1]).toMatchObject({
      amount_band: "500-1000",
      withdraw_method: "promptpay",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("value");
    expect(capture.mock.calls[0][1]).not.toHaveProperty("currency");
  });

  it("trackCompleteRegistration > captures complete_registration with auth_provider + source_section", () => {
    const { capture } = makeAdapter();
    trackCompleteRegistration(null, { authProvider: "phone", source: "otp" });
    expect(capture.mock.calls[0][0]).toBe("complete_registration");
    expect(capture.mock.calls[0][1]).toMatchObject({
      auth_provider: "phone",
      source_section: "otp",
    });
  });

  it("trackSearchOpen > captures search_open with source_section", () => {
    const { capture } = makeAdapter();
    trackSearchOpen(null, { source: "desktop_header" });
    expect(capture.mock.calls[0][0]).toBe("search_open");
    expect(capture.mock.calls[0][1]).toMatchObject({
      source_section: "desktop_header",
    });
  });

  it("trackSearchSubmit > captures bounded search outcome (no raw search_term)", () => {
    const { capture } = makeAdapter();
    trackSearchSubmit(null, {
      source: "desktop_header",
      resultCount: 3,
      hasResults: true,
      queryLength: 6,
    });
    expect(capture.mock.calls[0][0]).toBe("search_submit");
    expect(capture.mock.calls[0][1]).toMatchObject({
      source_section: "desktop_header",
      result_count: 3,
      has_results: true,
      query_length_band: "6-10",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("search_term");
  });

  it("omits undefined optional properties (compact payload)", () => {
    const { capture } = makeAdapter();
    trackQuestStarted(null, { questId: "q1" });
    expect(capture.mock.calls[0][1]).toMatchObject({ quest_id: "q1" });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("source_section");
  });

  it("trackWalletViewed > captures wallet_viewed with balance/pending bands (no raw amounts)", () => {
    const { capture } = makeAdapter();
    trackWalletViewed(null, { balanceTHB: 3180.24, pendingTHB: 88 });
    expect(capture.mock.calls[0][0]).toBe("wallet_viewed");
    expect(capture.mock.calls[0][1]).toMatchObject({
      balance_band: "1000-5000",
      pending_band: "0-100",
      has_pending_conversions: true,
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("balanceTHB");
    expect(capture.mock.calls[0][1]).not.toHaveProperty("pendingTHB");
  });

  it("trackWalletViewed > has_pending_conversions is false when nothing is pending", () => {
    const { capture } = makeAdapter();
    trackWalletViewed(null, { balanceTHB: 0, pendingTHB: 0 });
    expect(capture.mock.calls[0][1]).toMatchObject({
      has_pending_conversions: false,
    });
  });

  it("trackSearchResultClicked > captures result_id/position/query_length_band (no raw query)", () => {
    const { capture } = makeAdapter();
    trackSearchResultClicked(null, {
      resultId: "brand-42",
      position: 2,
      queryLength: 7,
      resultType: "brand",
    });
    expect(capture.mock.calls[0][0]).toBe("search_result_clicked");
    expect(capture.mock.calls[0][1]).toMatchObject({
      result_id: "brand-42",
      result_position: 2,
      query_length_band: "6-10",
      result_type: "brand",
    });
  });

  it("trackAppInstalled > captures app_installed", () => {
    const { capture } = makeAdapter();
    trackAppInstalled({});
    expect(capture.mock.calls[0][0]).toBe("app_installed");
  });

  it("trackAppOpened > captures app_opened with open_source + time_since_last_open_h", () => {
    const { capture } = makeAdapter();
    trackAppOpened({ openSource: "cold", timeSinceLastOpenH: 4.5 });
    expect(capture.mock.calls[0][0]).toBe("app_opened");
    expect(capture.mock.calls[0][1]).toMatchObject({
      open_source: "cold",
      time_since_last_open_h: 4.5,
    });
  });

  it("trackAppOpened > omits time_since_last_open_h on first-ever open", () => {
    const { capture } = makeAdapter();
    trackAppOpened({ openSource: "cold" });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("time_since_last_open_h");
  });

  it("trackAppBackgrounded > captures app_backgrounded with session_duration_s", () => {
    const { capture } = makeAdapter();
    trackAppBackgrounded({ sessionDurationS: 120 });
    expect(capture.mock.calls[0][0]).toBe("app_backgrounded");
    expect(capture.mock.calls[0][1]).toMatchObject({ session_duration_s: 120 });
  });

  it("trackAppForegrounded > captures app_foregrounded with session_duration_s", () => {
    const { capture } = makeAdapter();
    trackAppForegrounded({ sessionDurationS: 30 });
    expect(capture.mock.calls[0][0]).toBe("app_foregrounded");
    expect(capture.mock.calls[0][1]).toMatchObject({ session_duration_s: 30 });
  });

  it("ignores a throwing client — traffic still hits the bus adapter", () => {
    const { capture } = makeAdapter();
    const throwing = {
      capture: () => {
        throw new Error("legacy client crash");
      },
    };
    expect(() =>
      trackQuestStarted(throwing, { questId: "q1", source: "x" }),
    ).not.toThrow();
    expect(capture).toHaveBeenCalledTimes(1);
  });
});

describe("identity sync via bus adapters", () => {
  beforeEach(() => {
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
  });

  it("identifyUser > calls adapter.identify with the web person-property shape but platform=mobile", () => {
    const { identify } = makeAdapter();
    identifyUser(null, "user-123", {
      region: "TH",
      locale: "th",
      authFlow: "login",
    });
    expect(identify).toHaveBeenCalledWith("user-123", {
      region: "TH",
      locale: "th",
      login_state: "authenticated",
      platform: "mobile",
      auth_flow: "login",
    });
  });

  it("resetIdentity > calls adapter.reset on logout", () => {
    const { reset } = makeAdapter();
    resetIdentity(null);
    expect(reset).toHaveBeenCalledOnce();
  });
});

describe("analytics never breaks a user flow", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
  });

  it("is a no-op when no adapter is registered", () => {
    expect(() =>
      trackPageView(null, { pageType: "home", pagePath: "/" }),
    ).not.toThrow();
    expect(() =>
      identifyUser(undefined, "u", { region: "TH", locale: "en" }),
    ).not.toThrow();
  });
});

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
  trackCouponCopied,
  trackCouponViewed,
  trackFavoriteAdded,
  trackFavoriteRemoved,
  trackReferralInviteLanded,
  trackReferralInviterNamed,
  trackReferralLinkShared,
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

describe("D9 favorites / referral / coupon analytics helpers", () => {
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
    vi.clearAllMocks();
  });

  it("declares favorites / referral / coupon schema event names", () => {
    expect(ANALYTICS_EVENTS.favoriteAdded).toBe("favorite_added");
    expect(ANALYTICS_EVENTS.favoriteRemoved).toBe("favorite_removed");
    expect(ANALYTICS_EVENTS.referralLinkShared).toBe("referral_link_shared");
    expect(ANALYTICS_EVENTS.referralInviteLanded).toBe("referral_invite_landed");
    expect(ANALYTICS_EVENTS.couponViewed).toBe("coupon_viewed");
    expect(ANALYTICS_EVENTS.couponCopied).toBe("coupon_copied");
  });

  it("trackFavoriteAdded / Removed > emit brand_id and source_section", () => {
    const { capture } = makeAdapter();
    trackFavoriteAdded(null, {
      brandId: "shop-1",
      sourceSection: "shop_detail",
    });
    trackFavoriteRemoved(null, {
      brandId: "shop-1",
      sourceSection: "home",
    });
    expect(capture).toHaveBeenCalledWith(
      "favorite_added",
      expect.objectContaining({
        brand_id: "shop-1",
        source_section: "shop_detail",
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "favorite_removed",
      expect.objectContaining({
        brand_id: "shop-1",
        source_section: "home",
      }),
    );
  });

  it("trackReferralLinkShared > emits share_channel and source_section", () => {
    const { capture } = makeAdapter();
    trackReferralLinkShared(null, {
      shareChannel: "facebook",
      sourceSection: "referral",
    });
    expect(capture).toHaveBeenCalledWith(
      "referral_link_shared",
      expect.objectContaining({
        share_channel: "facebook",
        source_section: "referral",
      }),
    );
  });

  it("trackReferralInviteLanded > emits link_shape only (#2248)", () => {
    const { capture } = makeAdapter();
    trackReferralInviteLanded(null, { linkShape: "ref" });
    expect(capture).toHaveBeenCalledWith(
      "referral_invite_landed",
      expect.objectContaining({ link_shape: "ref" }),
    );
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/referral_id|K7M2QX/);
  });

  it("trackReferralInviterNamed > emits source and outcome only (no code, no inviter)", () => {
    const { capture } = makeAdapter();
    expect(ANALYTICS_EVENTS.referralInviterNamed).toBe("referral_inviter_named");
    trackReferralInviterNamed({ source: "post_signup", outcome: "self_referral" });
    expect(capture).toHaveBeenCalledWith(
      "referral_inviter_named",
      expect.objectContaining({ source: "post_signup", outcome: "self_referral" }),
    );
    const props = capture.mock.calls[0][1] as Record<string, unknown>;
    for (const key of ["code", "referral_code", "inviter", "inviter_name", "username"]) {
      expect(props).not.toHaveProperty(key);
    }
  });

  it("trackCouponViewed / Copied > emit coupon/brand/discount props", () => {
    const { capture } = makeAdapter();
    trackCouponViewed(null, {
      couponId: "coupon-1",
      brandId: "shop-1",
      discountType: "percent",
      sourceSection: "shop_detail",
    });
    trackCouponCopied(null, {
      couponId: "coupon-1",
      brandId: "shop-1",
      discountType: "cash",
      sourceSection: "shop_detail",
    });
    expect(capture).toHaveBeenCalledWith(
      "coupon_viewed",
      expect.objectContaining({
        coupon_id: "coupon-1",
        brand_id: "shop-1",
        discount_type: "percent",
        source_section: "shop_detail",
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "coupon_copied",
      expect.objectContaining({
        coupon_id: "coupon-1",
        brand_id: "shop-1",
        discount_type: "cash",
        source_section: "shop_detail",
      }),
    );
  });

  it("helpers > omit empty optional props via compact", () => {
    const { capture } = makeAdapter();
    trackFavoriteAdded(null, { brandId: "shop-2" });
    trackCouponViewed(null, {
      couponId: "coupon-2",
      brandId: "shop-2",
    });
    expect(capture.mock.calls[0][1]).toEqual(
      expect.objectContaining({ brand_id: "shop-2" }),
    );
    expect(capture.mock.calls[0][1]).not.toHaveProperty("source_section");
    expect(capture.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        coupon_id: "coupon-2",
        brand_id: "shop-2",
      }),
    );
    expect(capture.mock.calls[1][1]).not.toHaveProperty("discount_type");
  });
});

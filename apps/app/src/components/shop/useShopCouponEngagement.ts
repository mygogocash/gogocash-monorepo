import { useCallback, useEffect, useMemo, useRef } from "react";

import { trackCouponCopied, trackCouponViewed } from "@mobile/analytics/events";
import {
  createCouponEventId,
  recordCouponEngagement,
} from "@mobile/api/couponAnalytics";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { getMobileEnv } from "@mobile/config/env";

/** The brand page's coupons are counted as brand-page activity. */
export const SHOP_COUPON_SOURCE_SECTION = "shop_detail";

export type ShopCouponEngagement = {
  /** A code actually reached the clipboard. */
  readonly copied: () => void;
  /** A link-only coupon was used (the legacy "use" signal, sent before the handoff). */
  readonly used: () => void;
};

/*
 * The coupon engagement sinks of the legacy brand-page card
 * (ShopCouponDeals), lifted into a hook so the v2 ticket
 * (screens/v2/shop/ShopV2CouponTicket) writes exactly the same events without
 * calling an analytics helper itself — the v2 shop files stay free of track*
 * calls (shop-detail-v2-model source guard).
 *
 * Parity with the legacy card, field for field:
 * - view: on mount, one stable view event id per card for the public coupon
 *   events route (admin's view counts), plus `coupon_viewed`; re-sent only if
 *   the coupon, brand or discount type changes.
 * - copy: a fresh copy event id plus `coupon_copied`, only after the clipboard
 *   write succeeded.
 * - use: `coupon_copied` alone, just before the screen's coupon handoff.
 *
 * Payloads carry ids and the discount type only — never a destination URL.
 * The coupon's own destination rides to `affiliate_link_opened` through the
 * screen's handoff, which this hook never touches.
 */
export function useShopCouponEngagement(
  coupon: ShopCoupon,
  brandId: string,
): ShopCouponEngagement {
  const apiUrl = getMobileEnv().apiUrl;
  const viewEventId = useRef<string | null>(null);
  if (viewEventId.current === null) {
    viewEventId.current = createCouponEventId("view");
  }
  const couponId = coupon.id;
  const discountType = coupon.discountType ?? undefined;

  useEffect(() => {
    void recordCouponEngagement({
      apiUrl,
      couponId,
      eventId: viewEventId.current ?? createCouponEventId("view"),
      eventType: "view",
    });
    trackCouponViewed(null, {
      couponId,
      brandId,
      discountType,
      sourceSection: SHOP_COUPON_SOURCE_SECTION,
    });
  }, [apiUrl, brandId, couponId, discountType]);

  const copied = useCallback(() => {
    void recordCouponEngagement({
      apiUrl,
      couponId,
      eventId: createCouponEventId("copy"),
      eventType: "copy",
    });
    trackCouponCopied(null, {
      couponId,
      brandId,
      discountType,
      sourceSection: SHOP_COUPON_SOURCE_SECTION,
    });
  }, [apiUrl, brandId, couponId, discountType]);

  const used = useCallback(() => {
    trackCouponCopied(null, {
      couponId,
      brandId,
      discountType,
      sourceSection: SHOP_COUPON_SOURCE_SECTION,
    });
  }, [brandId, couponId, discountType]);

  return useMemo(() => ({ copied, used }), [copied, used]);
}

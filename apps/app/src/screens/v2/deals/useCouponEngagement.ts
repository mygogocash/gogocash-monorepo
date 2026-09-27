import { useCallback, useMemo, useRef } from "react";

import { trackCouponCopied, trackCouponViewed } from "@mobile/analytics/events";
import {
  createCouponEventId,
  recordCouponEngagement,
} from "@mobile/api/couponAnalytics";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import { getMobileEnv } from "@mobile/config/env";

/**
 * Attributed to the directory, not the brand page. The legacy card hard-codes
 * "shop_detail" for both surfaces, so directory views and copies were counted
 * as brand-page activity.
 */
export const DEALS_SOURCE_SECTION = "coupons_directory";

export type CouponEngagement = {
  /** Once per coupon per screen visit, however many cards show it. */
  readonly viewed: (coupon: ShopCoupon) => void;
  /** A code actually reached the clipboard. */
  readonly copied: (coupon: ShopCoupon) => void;
  /** A link-only coupon was used (the legacy "use" signal). */
  readonly used: (coupon: ShopCoupon) => void;
};

function payload(coupon: ShopCoupon) {
  return {
    brandId: coupon.brandId ?? "",
    couponId: coupon.id,
    discountType: coupon.discountType ?? undefined,
    sourceSection: DEALS_SOURCE_SECTION,
  };
}

/*
 * The same two sinks the legacy coupon card writes to — the public coupon
 * events route (admin's view/copy counts) and product analytics — with one
 * view per coupon per visit. A coupon shown in the featured rail and again in
 * the list is one view, and a filter change that remounts a card is not a new
 * one. Both sinks are best-effort and never block a tap.
 */
export function useCouponEngagement(): CouponEngagement {
  const apiUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const seen = useRef(new Set<string>());

  const viewed = useCallback(
    (coupon: ShopCoupon) => {
      if (seen.current.has(coupon.id)) return;
      seen.current.add(coupon.id);
      void recordCouponEngagement({
        apiUrl,
        couponId: coupon.id,
        eventId: createCouponEventId("view"),
        eventType: "view",
      });
      trackCouponViewed(null, payload(coupon));
    },
    [apiUrl],
  );

  const copied = useCallback(
    (coupon: ShopCoupon) => {
      void recordCouponEngagement({
        apiUrl,
        couponId: coupon.id,
        eventId: createCouponEventId("copy"),
        eventType: "copy",
      });
      trackCouponCopied(null, payload(coupon));
    },
    [apiUrl],
  );

  const used = useCallback((coupon: ShopCoupon) => {
    trackCouponCopied(null, payload(coupon));
  }, []);

  return useMemo(() => ({ copied, used, viewed }), [copied, used, viewed]);
}

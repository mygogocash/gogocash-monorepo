import type { CouponData, ResponseCoupon } from "@/types/coupon";

import type { CouponInsightsResponse } from "@/lib/api/couponInsightsApi";

/** Fixed "now" for board tests: 22 Jul 2026 12:00 Bangkok (05:00 UTC). */
export const FIXTURE_NOW = new Date("2026-07-22T05:00:00.000Z");

export const FIXTURE_LIVE: CouponData = {
  __v: 0,
  _id: "c-live",
  code: "SAVE10",
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  description: "Ten percent off",
  disabled: false,
  discount: 10,
  discount_type: "percent",
  eligibility: "all_users",
  end_date: "2026-08-31",
  end_time: "23:59",
  link: "",
  max_cap: "100",
  max_cap_enabled: true,
  max_cap_currency: "THB",
  min_spend: "500",
  min_spend_enabled: true,
  min_spend_currency: "THB",
  name: "Save ten",
  offer_id: {
    _id: "o-shopee",
    offer_name: "Shopee TH",
    offer_name_display: "Shopee TH",
  },
  one_time_use_enabled: true,
  quantity: 100,
  quantity_used: 3,
  start_date: "2026-07-01",
  start_time: "00:00",
  unlimited_amount_enabled: false,
  updatedAt: new Date("2026-07-01T00:00:00.000Z"),
};

export const FIXTURE_STARTS_LATER: CouponData = {
  ...FIXTURE_LIVE,
  _id: "c-later",
  code: "LATER20",
  name: "August twenty",
  start_date: "2026-08-01",
  end_date: "2026-08-31",
  quantity_used: 0,
};

export const FIXTURE_ENDED: CouponData = {
  ...FIXTURE_LIVE,
  _id: "c-ended",
  code: "OLD5",
  name: "June five",
  start_date: "2026-06-01",
  end_date: "2026-06-30",
  quantity_used: 12,
};

export const FIXTURE_LIST: CouponData[] = [
  FIXTURE_LIVE,
  FIXTURE_STARTS_LATER,
  FIXTURE_ENDED,
];

export function couponListResponse(
  data: CouponData[] = FIXTURE_LIST,
): ResponseCoupon {
  return {
    data,
    limit: String(Math.max(data.length, 10)),
    page: "1",
    total: data.length,
    totalPages: 1,
  };
}

export const FIXTURE_NUMBERS: CouponInsightsResponse = {
  coupon: {
    id: "c-live",
    name: "Save ten",
    code: "SAVE10",
    discount: 10,
    offerName: "Shopee TH",
  },
  metrics: {
    detailViews: 40,
    codeCopies: 12,
    // The server sends a percentage with one decimal: 12 of 40 is 30.0.
    copyRate: 30,
    usageAmount: 3,
    usageUnit: "redemptions",
  },
  redemptions: {
    data: [
      {
        id: "r1",
        referenceId: "ord-1001",
        status: "redeemed",
        usedAt: "2026-07-15T10:00:00.000Z",
      },
    ],
    page: 1,
    limit: 25,
    total: 1,
    totalPages: 1,
  },
};

export const FIXTURE_COULD_NOT_LOAD = "The coupons request failed";

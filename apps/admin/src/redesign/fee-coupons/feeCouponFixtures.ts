import type { AdminV2FeeCouponsSummary } from "@gogocash/contracts";

import type { FeeCoupon } from "./feeCouponApi";

export const FIXTURE_CODE_USED = "Coupon code FREEWD12 already exists";

export const FIXTURE_FEE_COUPONS: FeeCoupon[] = [
  {
    _id: "wfc-team-12",
    code: "FREEWD12",
    name: "12 free withdrawals",
    discount_mode: "waive",
    discount_value: 0,
    currency: "THB",
    start_at: "2026-10-01T00:00:00.000Z",
    end_at: "2027-10-01T23:59:59.000Z",
    disabled: false,
    quantity_used: 12,
    unlimited_quantity: true,
    usage_per_user: 12,
  },
  {
    _id: "wfc-percent",
    code: "HALF20",
    name: "Half fee",
    discount_mode: "percent",
    discount_value: 50,
    currency: "THB",
    start_at: "2026-10-01T00:00:00.000Z",
    end_at: "2026-12-31T23:59:59.000Z",
    disabled: false,
    quantity_used: 3,
    unlimited_quantity: true,
    usage_per_user: 2,
  },
  {
    _id: "wfc-ended",
    code: "OLD10",
    name: "Ten baht off",
    discount_mode: "fixed",
    discount_value: 10,
    currency: "THB",
    start_at: "2025-01-01T00:00:00.000Z",
    end_at: "2025-06-01T23:59:59.000Z",
    disabled: false,
    quantity_used: 40,
    unlimited_quantity: true,
    usage_per_user: 1,
  },
  {
    _id: "wfc-system",
    code: "SYS001",
    name: "",
    discount_mode: "waive",
    discount_value: 0,
    currency: "USD",
    start_at: "2026-09-01T00:00:00.000Z",
    end_at: "2027-09-01T23:59:59.000Z",
    disabled: false,
    quantity_used: 1,
    unlimited_quantity: true,
    usage_per_user: 1,
  },
];

/** A percent off with a total uses limit: the one kind an Admin may save (#5158). */
export const FIXTURE_BOUNDED_FEE_COUPON: FeeCoupon = {
  _id: "wfc-bounded",
  code: "PCT20",
  name: "Twenty percent",
  discount_mode: "percent",
  discount_value: 20,
  currency: "THB",
  start_at: "2026-10-31T17:00:00.000Z",
  end_at: "2026-11-30T16:59:59.999Z",
  disabled: false,
  quantity: 50,
  quantity_used: 4,
  unlimited_quantity: false,
  usage_per_user: 1,
};

export const FIXTURE_SUMMARY: AdminV2FeeCouponsSummary = {
  counts: { live: 2, ended: 1, used_this_month: 37 },
  totals: {
    waived_this_month: { amount: 740, currency: "THB" },
  },
  items: {
    "wfc-team-12": {
      counts: { used_this_month: 37 },
      totals: { waived: { amount: 2260, currency: "THB" } },
    },
    "wfc-percent": {
      counts: { used_this_month: 0 },
      totals: { waived: { amount: 40, currency: "THB" } },
    },
  },
  asOf: "2026-11-01T00:00:00.000Z",
};

export const FIXTURE_SAVE_REFUSED = "You cannot save this coupon.";

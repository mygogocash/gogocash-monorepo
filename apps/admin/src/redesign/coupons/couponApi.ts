import client from "@/lib/axios/client";
import {
  getCouponInsights,
  recordCouponRedemption,
  type CouponInsightsResponse,
  type RecordCouponRedemptionInput,
  type RecordCouponRedemptionResponse,
} from "@/lib/api/couponInsightsApi";
import type { CouponSubmitPayload } from "@/lib/couponSubmitPayload";
import type { ResponseCoupon } from "@/types/coupon";

export type ListCouponsParams = {
  search?: string;
  page?: number;
  limit?: number;
};

export async function listCoupons(
  params: ListCouponsParams = {},
): Promise<ResponseCoupon> {
  const { data } = await client.get<ResponseCoupon>("/offer/get-coupon", {
    params: {
      search: params.search ?? "",
      page: params.page ?? 1,
      limit: params.limit ?? 100,
      status: "",
    },
  });
  return data;
}

export async function saveCoupon(
  payload: CouponSubmitPayload,
): Promise<unknown> {
  const { data } = await client.post("/offer/update-coupon", payload);
  return data;
}

export async function deleteCoupon(couponId: string): Promise<unknown> {
  const { data } = await client.delete(
    `/offer/coupons/${encodeURIComponent(couponId)}`,
  );
  return data;
}

export async function loadCouponNumbers(
  couponId: string,
): Promise<CouponInsightsResponse> {
  return getCouponInsights(couponId, { limit: 25, page: 1 });
}

export async function recordUse(
  couponId: string,
  input: RecordCouponRedemptionInput,
): Promise<RecordCouponRedemptionResponse> {
  return recordCouponRedemption(couponId, input);
}

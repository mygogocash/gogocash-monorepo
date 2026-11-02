import client from "@/lib/axios/client";
import { getFeeCouponsSummary } from "@/lib/api/adminV2SharedApi";

export type FeeDiscountMode = "fixed" | "percent" | "waive";

export type FeeCoupon = {
  _id: string;
  code: string;
  name: string;
  discount_mode: FeeDiscountMode;
  discount_value: number;
  currency: string;
  start_at: string;
  end_at: string;
  disabled: boolean;
  quantity?: number;
  quantity_used: number;
  unlimited_quantity: boolean;
  usage_per_user: number;
};

export type FeeCouponListResponse = {
  data: FeeCoupon[];
  total: number;
  page: number;
  limit: number;
};

/** Create/update body. Currency comes from the form — never force THB on edit. */
export type FeeCouponSavePayload = {
  name: string;
  discount_mode: FeeDiscountMode;
  discount_value: number;
  currency: string;
  start_at: string;
  end_at: string;
  unlimited_quantity: boolean;
  quantity?: number;
  usage_per_user: number;
  disabled: boolean;
  applies_to: string[];
  code?: string;
};

/** An edit's PATCH body: only the keys the admin changed, never `code` (#5157). */
export type FeeCouponEditBody = Partial<Omit<FeeCouponSavePayload, "code">>;

export { getFeeCouponsSummary };

export async function listFeeCoupons(params: {
  search?: string;
  page?: number;
  limit?: number;
}): Promise<FeeCouponListResponse> {
  const { data } = await client.get<FeeCouponListResponse>(
    "/admin/withdraw-fee-coupons",
    {
      params: {
        search: params.search || undefined,
        page: params.page ?? 1,
        limit: params.limit ?? 100,
      },
    },
  );
  return data;
}

export async function createFeeCoupon(
  payload: FeeCouponSavePayload,
): Promise<FeeCoupon> {
  const { data } = await client.post<FeeCoupon>(
    "/admin/withdraw-fee-coupons",
    payload,
  );
  return data;
}

/**
 * PATCH exactly `body` (#5157). An edit sends only the keys the admin changed
 * and a row switch sends `{ disabled }` alone, so a stale form cannot rewrite
 * what another admin changed. The API applies only the keys present.
 */
export async function updateFeeCoupon(
  id: string,
  body: FeeCouponEditBody,
): Promise<FeeCoupon> {
  const { data } = await client.patch<FeeCoupon>(
    `/admin/withdraw-fee-coupons/${encodeURIComponent(id)}`,
    body,
  );
  return data;
}

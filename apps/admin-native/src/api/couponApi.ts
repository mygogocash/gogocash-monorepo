/**
 * Coupons.
 *
 * Endpoint is /offer/get-coupon — coupons hang off the OFFER namespace, the
 * same way brands do (/offer/admin). There is no /admin/coupons route;
 * guessing one 404s into an empty list.
 *
 * The envelope is flat, but with a quirk: `page` and `limit` come back as
 * STRINGS while `total` is a number. Nothing here relies on page/limit, and
 * `total` is read defensively rather than trusted to stay numeric.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type CouponRow = {
  _id: string;
  name?: string;
  code?: string;
  end_date?: string;
};

type CouponPage = { data?: CouponRow[]; total?: number | string };

export async function listCoupons(
  client: AdminApiClient,
  query: { page: number; pageSize: number; search: string },
  countrySet?: AdminCountrySet,
): Promise<{ rows: CouponRow[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const params = new URLSearchParams();
  // useListQuery is 0-indexed; the endpoint is 1-indexed.
  params.set("page", String(query.page + 1));
  params.set("limit", String(query.pageSize));
  if (query.search.trim()) params.set("search", query.search.trim());

  const body = await client.request<CouponPage>(
    `/offer/get-coupon?${params.toString()}`,
  );
  // total may arrive as a string alongside page/limit; coerce rather than
  // rendering "NaN total" or silently showing 0.
  const total = Number(body?.total ?? 0);
  return {
    rows: Array.isArray(body?.data) ? body.data : [],
    total: Number.isFinite(total) ? total : 0,
  };
}

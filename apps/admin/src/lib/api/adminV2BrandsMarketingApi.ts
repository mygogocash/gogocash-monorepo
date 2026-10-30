/**
 * Admin redesign v2 Phase 3 pages (#4377): typed calls for the routes in
 * `packages/contracts/src/admin-v2-brands-marketing.ts`. Mock mode answers
 * from `@/lib/mockAdminV2BrandsMarketing`. A refusal rejects with the axios
 * response (the client's interceptor), so `getApiErrorMessage` shows the
 * API's words.
 */
import client from "@/lib/axios/client";
import {
  ADMIN_V2_BRAND_LIST_PATH,
  ADMIN_V2_BRAND_LIST_SUMMARY_PATH,
  ADMIN_V2_CATEGORY_ORDER_PATH,
  type AdminV2BrandListQuery,
  type AdminV2BrandListResponse,
  type AdminV2BrandListSummary,
  type AdminV2BrandListSummaryQuery,
  type AdminV2CategoryOrderRequest,
  type AdminV2CategoryOrderResponse,
  type AdminV2SummaryResponse,
} from "@gogocash/contracts";

export async function getBrandList(
  query: AdminV2BrandListQuery,
): Promise<AdminV2BrandListResponse> {
  const { data } = await client.get<AdminV2BrandListResponse>(
    ADMIN_V2_BRAND_LIST_PATH,
    { params: query },
  );
  return data;
}

export async function getBrandListSummary(
  query: AdminV2BrandListSummaryQuery,
): Promise<AdminV2SummaryResponse<AdminV2BrandListSummary>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2BrandListSummary>
  >(ADMIN_V2_BRAND_LIST_SUMMARY_PATH, { params: query });
  return data;
}

export async function saveCategoryOrder(
  body: AdminV2CategoryOrderRequest,
): Promise<AdminV2CategoryOrderResponse> {
  const { data } = await client.put<AdminV2CategoryOrderResponse>(
    ADMIN_V2_CATEGORY_ORDER_PATH,
    body,
  );
  return data;
}

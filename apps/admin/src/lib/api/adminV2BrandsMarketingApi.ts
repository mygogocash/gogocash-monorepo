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
  ADMIN_V2_FIND_CAMPAIGN_PATH,
  adminV2BrandPath,
  adminV2BrandSwitchPath,
  type AdminV2BrandListQuery,
  type AdminV2BrandListResponse,
  type AdminV2BrandListSummary,
  type AdminV2BrandListSummaryQuery,
  type AdminV2BrandSwitchedOff,
  type AdminV2BrandSwitchRequest,
  type AdminV2BrandSwitchResponse,
  type AdminV2BrandSwitchState,
  type AdminV2CategoryOrderRequest,
  type AdminV2CategoryOrderResponse,
  type AdminV2FindCampaignRequest,
  type AdminV2FindCampaignResponse,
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

/** #3981: switch a brand off (a reason required) or on again. */
export async function switchBrand(
  brandId: string,
  body: AdminV2BrandSwitchRequest,
): Promise<AdminV2BrandSwitchResponse> {
  const { data } = await client.patch<AdminV2BrandSwitchResponse>(
    adminV2BrandSwitchPath(brandId),
    body,
  );
  return data;
}

/**
 * #3981: whether a brand is switched off, and who switched it off, when and
 * why. Read from today's `GET /brand/:id`, which carries both keys.
 */
export async function getBrandSwitchState(
  brandId: string,
): Promise<AdminV2BrandSwitchState> {
  const { data } = await client.get<{
    disabled?: boolean;
    switched_off?: AdminV2BrandSwitchedOff | null;
  }>(adminV2BrandPath(brandId));
  return {
    disabled: data?.disabled === true,
    switched_off: data?.switched_off ?? null,
  };
}

/** #3890: find a partner campaign from a pasted tracking link. */
export async function findCampaign(
  body: AdminV2FindCampaignRequest,
): Promise<AdminV2FindCampaignResponse> {
  const { data } = await client.post<AdminV2FindCampaignResponse>(
    ADMIN_V2_FIND_CAMPAIGN_PATH,
    body,
  );
  return data;
}

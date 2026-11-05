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
  ADMIN_V2_BRAND_JOIN_PATH,
  ADMIN_V2_BRAND_MATCH_PATH,
  ADMIN_V2_BRAND_SHOP_SLUG_CHECK_PATH,
  ADMIN_V2_CATEGORY_ORDER_PATH,
  ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH,
  ADMIN_V2_FIND_CAMPAIGN_PATH,
  ADMIN_V2_INVITE_CODE_JOURNEYS_PATH,
  ADMIN_V2_SEARCH_RULE_CLASH_CHECK_PATH,
  adminV2BrandCountriesPath,
  adminV2BrandJoinUndoPath,
  adminV2BrandPath,
  adminV2BrandSwitchPath,
  adminV2CampaignSendBackPath,
  type AdminV2BrandCountriesRequest,
  type AdminV2BrandCountriesResponse,
  type AdminV2BrandListQuery,
  type AdminV2BrandListResponse,
  type AdminV2BrandListSummary,
  type AdminV2BrandListSummaryQuery,
  type AdminV2BrandJoinRequest,
  type AdminV2BrandJoinResponse,
  type AdminV2BrandMatchRequest,
  type AdminV2BrandMatchResponse,
  type AdminV2BrandShopSlugCheck,
  type AdminV2BrandShopSlugCheckQuery,
  type AdminV2BrandSwitchedOff,
  type AdminV2BrandSwitchRequest,
  type AdminV2BrandSwitchResponse,
  type AdminV2BrandSwitchState,
  type AdminV2CampaignSendBackRequest,
  type AdminV2CampaignSendBackResponse,
  type AdminV2CategoryOrderRequest,
  type AdminV2CategoryOrderResponse,
  type AdminV2CountriesWithRegionsResponse,
  type AdminV2FindCampaignRequest,
  type AdminV2FindCampaignResponse,
  type AdminV2InviteCodeJourneysQuery,
  type AdminV2InviteCodeJourneysResponse,
  type AdminV2SearchRuleClashCheckRequest,
  type AdminV2SearchRuleClashCheckResponse,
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

/**
 * #5486 slice B: our brands per country for a campaign Find returned (board
 * 4B), or the Create new duplicate check with the typed name (4E, 4F).
 */
export async function matchBrands(
  body: AdminV2BrandMatchRequest,
): Promise<AdminV2BrandMatchResponse> {
  const { data } = await client.post<AdminV2BrandMatchResponse>(
    ADMIN_V2_BRAND_MATCH_PATH,
    body,
  );
  return data;
}

/**
 * #5486 slice C: one join of the campaign Find returned to the brand picked
 * in every country of the link (boards 4C, 4F). Send the same `request_id`
 * on a retry; the answer's `undo_id` is what the toast's Undo sends.
 */
export async function joinBrand(
  body: AdminV2BrandJoinRequest,
): Promise<AdminV2BrandJoinResponse> {
  const { data } = await client.post<AdminV2BrandJoinResponse>(
    ADMIN_V2_BRAND_JOIN_PATH,
    body,
  );
  return data;
}

/** #5486 slice C: the toast's Undo of one join. */
export async function undoBrandJoin(
  undoId: string,
): Promise<AdminV2BrandJoinResponse> {
  const { data } = await client.post<AdminV2BrandJoinResponse>(
    adminV2BrandJoinUndoPath(undoId),
  );
  return data;
}

/** #4216: dry-run search rule clash check for the rule being typed. */
export async function checkSearchRuleClash(
  body: AdminV2SearchRuleClashCheckRequest,
): Promise<AdminV2SearchRuleClashCheckResponse> {
  const { data } = await client.post<AdminV2SearchRuleClashCheckResponse>(
    ADMIN_V2_SEARCH_RULE_CLASH_CHECK_PATH,
    body,
  );
  return data;
}

/** #4365: countries grouped by region for the Create brand picker. */
export async function getCountriesWithRegions(): Promise<AdminV2CountriesWithRegionsResponse> {
  const { data } = await client.get<AdminV2CountriesWithRegionsResponse>(
    ADMIN_V2_COUNTRIES_WITH_REGIONS_PATH,
  );
  return data;
}

/** #4365: replace a brand's country list (empty = worldwide). */
export async function saveBrandCountries(
  brandId: string,
  body: AdminV2BrandCountriesRequest,
): Promise<AdminV2BrandCountriesResponse> {
  const { data } = await client.put<AdminV2BrandCountriesResponse>(
    adminV2BrandCountriesPath(brandId),
    body,
  );
  return data;
}

/** #4365: whether Create brand would accept this shop slug. */
export async function checkBrandShopSlug(
  query: AdminV2BrandShopSlugCheckQuery,
): Promise<AdminV2BrandShopSlugCheck> {
  const { data } = await client.get<AdminV2BrandShopSlugCheck>(
    ADMIN_V2_BRAND_SHOP_SLUG_CHECK_PATH,
    { params: query },
  );
  return data;
}

/** #4232 BE-18: send a campaign back to draft with a note. */
export async function sendBackCampaign(
  campaignId: string,
  body: AdminV2CampaignSendBackRequest,
): Promise<AdminV2CampaignSendBackResponse> {
  const { data } = await client.post<AdminV2CampaignSendBackResponse>(
    adminV2CampaignSendBackPath(campaignId),
    body,
  );
  return data;
}

/**
 * #4971 BE-19: one invite code's journeys for the Invite funnel side panel
 * (joined friends only). Each search is access-logged by the API.
 */
export async function getInviteCodeJourneys(
  query: AdminV2InviteCodeJourneysQuery,
): Promise<AdminV2InviteCodeJourneysResponse> {
  const { data } = await client.get<AdminV2InviteCodeJourneysResponse>(
    ADMIN_V2_INVITE_CODE_JOURNEYS_PATH,
    { params: query },
  );
  return data;
}

import type {
  AdminV2FindCampaignRequest,
  AdminV2FindCampaignResponse,
} from "@gogocash/contracts";

import { apiClient, type CanonicalBrandListResponse } from "@/lib/api";
import { findCampaign } from "@/lib/api/adminV2BrandsMarketingApi";

import type { NoOfferFilter } from "./noOfferModel";
import { withoutOfferParam } from "./noOfferModel";

export type ListNoOfferBrandsParams = {
  page: number;
  limit: number;
  search?: string;
  filter: NoOfferFilter;
};

/** Brands parents list — `GET /brand` with optional `without_offer`. */
export async function listNoOfferBrands(
  params: ListNoOfferBrandsParams,
): Promise<CanonicalBrandListResponse> {
  return apiClient.listCanonicalBrands({
    page: params.page,
    limit: params.limit,
    search: params.search?.trim() || undefined,
    without_offer: withoutOfferParam(params.filter),
  });
}

/** #3890 Find — shared with Create brand. */
export async function findPartnerCampaign(
  body: AdminV2FindCampaignRequest,
): Promise<AdminV2FindCampaignResponse> {
  return findCampaign(body);
}

/** Super Admin attach — `POST /brand/:id/integrations`. */
export async function linkProgramToBrand(
  brandId: string,
  body: Parameters<typeof apiClient.attachAffiliateIntegration>[1],
) {
  return apiClient.attachAffiliateIntegration(brandId, body);
}

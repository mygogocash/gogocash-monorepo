import type { CanonicalBrand, CanonicalBrandListResponse } from "@/lib/api";
import type { AdminV2FindCampaignFound } from "@gogocash/contracts";

/** Two Create-Brand-only parents with no offer (live list shape, 27 Oct). */
export const FIXTURE_NO_OFFER_LIST: CanonicalBrandListResponse = {
  data: [
    {
      _id: "brand-aisle",
      brand_name: "Aisle",
      brand_slug: "aisle",
      shop_slug: "aisle",
      default_country: "Thailand",
      variants: [],
    },
    {
      _id: "brand-gomining",
      brand_name: "GoMining",
      brand_slug: "gomining",
      shop_slug: "gomining",
      default_country: "Singapore",
      variants: [],
    },
  ],
  page: 1,
  limit: 10,
  total: 2,
  totalPages: 1,
};

export const FIXTURE_EMPTY_LIST: CanonicalBrandListResponse = {
  data: [],
  page: 1,
  limit: 10,
  total: 0,
  totalPages: 0,
};

export const FIXTURE_COULD_NOT_LOAD =
  "Could not reach the brands service. Try again in a minute.";

export const FIXTURE_AISLE: CanonicalBrand = FIXTURE_NO_OFFER_LIST.data[0]!;

/** Involve Find answer for the shared link step (matches mockAdminV2). */
export const FIXTURE_FOUND_PROGRAM: AdminV2FindCampaignFound = {
  status: "found",
  name: "Shopee TH - CPS",
  campaign_id: "4242",
  rate: "5%",
  countries: ["TH"],
  approved: true,
  tracking_days: 7,
  confirm_days: 45,
  cashback_rule: "allowed",
  cashback_rule_note: null,
};

export const FIXTURE_FIND_LINK = "https://invl.me/aff_c?offer_id=4242";

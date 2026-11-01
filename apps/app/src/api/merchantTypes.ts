import type { OfferDisplayTags } from "@mobile/api/offerDisplayCategory";

// Backend DTO for GET /offer/:id (public): a single offer doc, filtered by the
// API's PUBLIC_OFFER_DETAIL_FIELDS allowlist. The member rate is
// commission_store and the product_type rows; `commissions` holds the
// partner's own terms and is never shown as the member rate (#3129). Only
// consumed fields are typed.
export type MerchantCommission = {
  Commission?: string;
};

export type MerchantOfferResponse = {
  _id: string;
  /** Absent on some live offers (#2840: AccessTrade offer 520 has no name). */
  offer_name?: string;
  banner?: string;
  categories?: string;
  /** Affiliate-network ids — Shop Now needs both to mint a per-user link. */
  offer_id?: number;
  merchant_id?: number;
  /**
   * Network ownership from the public API. Keep the boundary permissive and
   * narrow known values in the mapper so an unexpected backend value cannot
   * break otherwise valid offer payloads.
   */
  source?: string;
  commission_store?: number | string;
  /** Offer currency code from public GET /offer/:id (e.g. THB) — used with max_cap (#955). */
  currency?: string;
  /** Admin Max cap offered to users; public on GET /offer/:id (#955). */
  max_cap?: number | null;
  /** Per-product cashback rows (`Offer.product_type`) — headline fallback (#428). */
  product_type?: Array<Record<string, unknown>>;
  /**
   * When true, shop detail shows a single headline rate (not the product-type
   * list). Absent on older APIs — treat missing as "show rows if present".
   */
  all_product_types?: boolean;
  /** #503 — platform/marketplace brand (Shopee/Lazada/TikTok Shop). Drives the brand-detail suggestion rails. */
  is_platform?: boolean;
  /**
   * Top Brands rail flag (#3885). Detail payload includes it so the shop page
   * can show the "Top brand" tag without a second round-trip.
   */
  extra_store?: boolean;
  /** Upsize event fields from public GET /offer/:id (#471). */
  upsize_start_date?: string | null;
  upsize_end_date?: string | null;
  upsize_start_time?: string | null;
  upsize_end_time?: string | null;
  upsize_special_commission?: number | null;
  upsize_max_cap?: number | null;
  upsize_all_product_types?: boolean;
  upsize_product_types?: Array<Record<string, unknown>>;
  commissions?: MerchantCommission[];
  custom_terms?: string;
  logo?: string;
  logo_circle?: string;
  logo_desktop?: string;
  logo_mobile?: string;
  note_to_user?: string;
  /** Admin-controlled customer category override; partner `categories` remains the feed snapshot. */
  offer_display_tags?: OfferDisplayTags | null;
  offer_name_display?: string;
  policy_category_id?: string;
  /**
   * Detail-only Shopback/Magpie labels from GET /offer/:id.
   * List GET /offer omits competitor_rates and does not send this field.
   */
  competitor_rate_labels?: Array<{
    platform: "shopback" | "magpie";
    net_rate_percent: number;
    as_of: string;
    caveat: "none" | "in_app_only" | "web_excluded";
  }>;
  /** API-derived tracking windows (GET /offer/:id attaches this; raw config stays admin-only). */
  tracking_period?: {
    tracking_days?: number;
    confirm_days?: number;
    /** 'two_step' collapses Tracking+Confirm into one step; absent = three_step (older API). */
    flow_type?: string;
    /** Per-step captions (admin-editable; API sends defaults when unset). */
    tracking_subtitle?: string;
    confirm_subtitle?: string;
  };
};

/** Narrow an unknown backend payload to a single offer doc. */
export function isMerchantOfferResponse(
  payload: unknown,
): payload is MerchantOfferResponse {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return false;
  }
  // #2840 — `offer_name` may be missing on a live offer. Requiring it sent the
  // shop page to the demo shop ("Grocery Galaxy", 26.5%); the mapper gives a
  // nameless offer a neutral name instead. A present but non-string name is
  // still not an offer doc.
  const candidate = payload as { _id?: unknown; offer_name?: unknown };
  return (
    typeof candidate._id === "string" &&
    (candidate.offer_name === undefined ||
      typeof candidate.offer_name === "string")
  );
}

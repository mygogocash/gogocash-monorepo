/**
 * The public Offer contract: the only fields an unauthenticated response may
 * carry. `GET /offer/:id` and `GET /brand/resolve/:slug` both serve offers to
 * anonymous callers, so both filter through this allowlist rather than
 * stripping known-internal fields — a new admin-only field stays private by
 * default.
 */
export const PUBLIC_OFFER_DETAIL_FIELDS = [
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'description',
  'preview_url',
  'currency',
  'logo',
  'categories',
  'countries',
  'commissions',
  'tracking_link',
  'commission_tracking',
  'tracking_type',
  'directory_page',
  'logo_desktop',
  'logo_mobile',
  'offer_name_display',
  'banner',
  'logo_circle',
  'commission_store',
  'max_cap',
  'banner_mobile',
  'extra_store',
  'extra_point',
  'product_type',
  'all_product_types',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'source',
  'brand_id',
  'is_global',
  'is_platform',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'offer_display_tags',
] as const;

export function pickPublicOfferDetail(offer: Record<string, any> | null) {
  if (!offer) return null;
  return PUBLIC_OFFER_DETAIL_FIELDS.reduce<Record<string, any>>(
    (acc, field) => {
      if (offer[field] !== undefined) {
        acc[field] = offer[field];
      }
      return acc;
    },
    {},
  );
}

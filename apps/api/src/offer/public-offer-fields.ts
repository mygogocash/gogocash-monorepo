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
  return pickFields(offer, PUBLIC_OFFER_DETAIL_FIELDS);
}

/**
 * The public Offer LIST contract (`GET /offer`, `GET /offer/extra`,
 * `GET /offer/extra-point`): the only fields a list row may carry.
 *
 * Exactly what the customer app reads from a list row: `OfferRecord`
 * (apps/app/src/api/catalogTypes.ts) through `mapOffersToCatalogBrands`, the
 * logo, cashback and category helpers it calls, the design-mix Home guide
 * (`homeGuideTopRates`), and GoGoLink's own `/offer` search
 * (`GoLinkOfferLike` in apps/app/src/features/golinkResolve.ts).
 * `public-offer.contract.spec.ts` keeps the lists in step.
 *
 * Kept although no current app reader was found, and listed in the PR:
 * - `tracking_link`: typed on `GoLinkOfferLike`; also public on the detail.
 * - `extra_store`: typed on `OfferRecord` (no longer drives the Grab Coupon pill).
 * - `logo_asset`, `banner_asset`: already reduced to `toPublicMediaAsset` by
 *   the Brand presentation projection (#3741).
 *
 * `disabled` and `status` stay because the app's defensive visibility filter
 * reads them; the query itself only returns live offers. Everything else
 * (partner terms, upsize and max-cap economics, policy, provider and sync
 * state, audit timestamps, and any field added to the schema later) stays
 * server-side. The detail route keeps its own, wider allowlist above.
 */
export const PUBLIC_OFFER_LIST_FIELDS = [
  '_id',
  'offer_id',
  'merchant_id',
  'source',
  'offer_name',
  'offer_name_display',
  'lookup_value',
  'categories',
  'countries',
  'is_global',
  'offer_display_tags',
  'commission_store',
  'product_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'logo_asset',
  'banner_asset',
  'tracking_link',
  'extra_store',
  'disabled',
  'status',
] as const;

/**
 * Read from the stored offer only as inputs to the list projection, never
 * returned: `brand_id` links the Brand whose presentation replaces the
 * offer's media (`projectLinkedBrandPresentation`).
 */
const PUBLIC_OFFER_LIST_INPUT_FIELDS = ['brand_id'] as const;

/** Named-field Mongo projection for the public list queries. */
export const PUBLIC_OFFER_LIST_SELECT = [
  ...PUBLIC_OFFER_LIST_FIELDS,
  ...PUBLIC_OFFER_LIST_INPUT_FIELDS,
].join(' ');

/** `GET /offer/extra-point` adds the bonus and its quest task wording. */
export const PUBLIC_OFFER_EXTRA_POINT_FIELDS = [
  'extra_point',
  'quest_task_sort_order',
  'quest_task_wording',
  'quest_task_wording_en',
  'quest_task_wording_th',
] as const;

/** `PUBLIC_OFFER_LIST_SELECT` plus the stored `extra_point` bonus. */
export const PUBLIC_OFFER_EXTRA_POINT_SELECT = `${PUBLIC_OFFER_LIST_SELECT} extra_point`;

/**
 * Allowlist projection for one public list row. A field added to the Offer
 * schema later stays private until it is added to the list on purpose.
 */
export function pickPublicOfferListItem(
  offer: Record<string, any>,
): Record<string, any> {
  return pickFields(offer, PUBLIC_OFFER_LIST_FIELDS);
}

function pickFields(
  offer: Record<string, any>,
  fields: readonly string[],
): Record<string, any> {
  return fields.reduce<Record<string, any>>((acc, field) => {
    if (offer[field] !== undefined) {
      acc[field] = offer[field];
    }
    return acc;
  }, {});
}

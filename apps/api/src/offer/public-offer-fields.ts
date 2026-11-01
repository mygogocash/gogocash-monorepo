/**
 * Raw partner links (#3130): stored on the Offer and never public. None of them
 * carries a member tag, so a purchase through one credits no member, and a
 * signed-out caller could pass it on outside GoGoCash. `preview_url` and
 * `directory_page` hold the affiliate link on admin-created rows;
 * `shop_now_url` and `app_deeplink` are admin-writable to any URL. Shop Now
 * asks the signed-in mint (or `POST /involve/xtra-click`) for a member-tagged
 * link instead. `public-offer.contract.spec.ts` keeps them out of every
 * allowlist below, and the public pickers cut each product-type row to
 * `PUBLIC_PRODUCT_TYPE_ROW_FIELDS` (`toPublicProductTypeRows`), so a row's own
 * deeplink stays out too (#3130 slice A).
 */
export const RAW_PARTNER_LINK_FIELDS = [
  'tracking_link',
  'directory_page',
  'preview_url',
  'shop_now_url',
  'app_deeplink',
] as const;

/**
 * The keys the customer app reads from one stored product-type row
 * (`ProductTypeCashbackRow`, apps/app/src/api/offerCashbackFormat.ts). A stored
 * row can also hold the partner's own `deeplink`, `tracking_link` and `url`,
 * and a deeplink carries no member tag (#3130). The contract spec keeps this
 * list equal to the app type. Routes that apply it: GET /offer, /offer/extra,
 * /offer/extra-point, /offer/:id and /brand/resolve/:slug (through the
 * pickers), and /offer/favorite (through `toPublicProductTypeRows`).
 */
export const PUBLIC_PRODUCT_TYPE_ROW_FIELDS = [
  'is_tagline',
  'pay_in',
  'commission_info',
  'name',
  'minimum',
  'amount',
  'currency',
] as const;

/** The offer fields that hold product-type rows on a public response. */
const PUBLIC_PRODUCT_TYPE_OFFER_FIELDS = [
  'product_type',
  'upsize_product_types',
] as const;

/** A key of `PUBLIC_PRODUCT_TYPE_ROW_FIELDS`. */
type PublicProductTypeRowField =
  (typeof PUBLIC_PRODUCT_TYPE_ROW_FIELDS)[number];

/** Plain data only: a string, a boolean, a finite number, or `null`. */
function isPlainProductTypeValue(
  value: unknown,
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/**
 * One stored product-type row, cut to `PUBLIC_PRODUCT_TYPE_ROW_FIELDS`. Only a
 * plain value survives under an allowed key: an object or an array is dropped,
 * so a raw link cannot ride inside `name` or `commission_info` (#3130).
 * `null` survives too, so a cash row keeps its blank amount, unless `keepNull`
 * is false (GoLink's decision rows have always dropped it). The public rows and
 * GoLink share this reducer, so the two cannot drift apart.
 */
export function toPublicProductTypeRow(
  row: Record<string, unknown>,
  options?: { keepNull?: true },
): Partial<Record<PublicProductTypeRowField, string | number | boolean | null>>;
export function toPublicProductTypeRow(
  row: Record<string, unknown>,
  options: { keepNull: false },
): Partial<Record<PublicProductTypeRowField, string | number | boolean>>;
export function toPublicProductTypeRow(
  row: Record<string, unknown>,
  { keepNull = true }: { keepNull?: boolean } = {},
): Partial<
  Record<PublicProductTypeRowField, string | number | boolean | null>
> {
  const picked: Partial<
    Record<PublicProductTypeRowField, string | number | boolean | null>
  > = {};
  for (const field of PUBLIC_PRODUCT_TYPE_ROW_FIELDS) {
    const value = row[field];
    if (!isPlainProductTypeValue(value)) continue;
    if (value === null && !keepNull) continue;
    picked[field] = value;
  }
  return picked;
}

/**
 * #3130 slice A: the public projection of stored product-type rows. Each row
 * keeps only plain values under `PUBLIC_PRODUCT_TYPE_ROW_FIELDS` (see
 * `toPublicProductTypeRow`). A non-array becomes `[]`, and a non-object row is
 * dropped. Server-side rate maths reads the stored rows before this projection,
 * so it is unaffected.
 */
export function toPublicProductTypeRows(rows: unknown): Record<string, any>[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter(
      (row): row is Record<string, any> =>
        row !== null && typeof row === 'object' && !Array.isArray(row),
    )
    .map((row) => toPublicProductTypeRow(row));
}

/** Projects each product-type field the offer carries. */
function withPublicProductTypeRows(
  offer: Record<string, any>,
): Record<string, any> {
  for (const field of PUBLIC_PRODUCT_TYPE_OFFER_FIELDS) {
    if (offer[field] !== undefined) {
      offer[field] = toPublicProductTypeRows(offer[field]);
    }
  }
  return offer;
}

/**
 * The public Offer contract: the only fields an unauthenticated response may
 * carry. `GET /offer/:id` and `GET /brand/resolve/:slug` both serve offers to
 * anonymous callers, so both filter through this allowlist rather than
 * stripping known-internal fields — a new admin-only field stays private by
 * default. No raw partner link (`RAW_PARTNER_LINK_FIELDS`, #3130), and each
 * product-type row is cut to `PUBLIC_PRODUCT_TYPE_ROW_FIELDS` (#3130 slice A).
 */
export const PUBLIC_OFFER_DETAIL_FIELDS = [
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'description',
  'currency',
  'logo',
  'categories',
  'countries',
  'commissions',
  'commission_tracking',
  'tracking_type',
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
  return withPublicProductTypeRows(
    pickFields(offer, PUBLIC_OFFER_DETAIL_FIELDS),
  );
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
 * `is_platform` and `extra_store` are Brand info's Platform brand and Top
 * brand switches; the app shows them as tags (#5005, #3885).
 *
 * Kept although no current app reader was found, and listed in the PR:
 * - `logo_asset`, `banner_asset`: already reduced to `toPublicMediaAsset` by
 *   the Brand presentation projection (#3741).
 *
 * `disabled` and `status` stay because the app's defensive visibility filter
 * reads them; the query itself only returns live offers. Everything else
 * (raw partner links, #3130; partner terms, upsize and max-cap economics,
 * policy, provider and sync state, audit timestamps, and any field added to
 * the schema later) stays server-side. The detail route keeps its own, wider
 * allowlist above.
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
  'is_platform',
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
  'extra_store',
  'disabled',
  'status',
] as const;

/**
 * Read from the stored offer only as inputs to the list projection, never
 * returned: `brand_id` links the Brand whose presentation replaces the
 * offer's media (`projectLinkedBrandPresentation`). Upsize window fields
 * feed #3984 automatic Extra cashback when `AUTO_BRAND_CARD_TAGS_ENABLED=1`.
 */
const PUBLIC_OFFER_LIST_INPUT_FIELDS = [
  'brand_id',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
] as const;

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
  return withPublicProductTypeRows(pickFields(offer, PUBLIC_OFFER_LIST_FIELDS));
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

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PUBLIC_OFFER_DETAIL_FIELDS,
  PUBLIC_OFFER_EXTRA_POINT_FIELDS,
  PUBLIC_OFFER_LIST_FIELDS,
  PUBLIC_PRODUCT_TYPE_ROW_FIELDS,
  RAW_PARTNER_LINK_FIELDS,
} from './public-offer-fields';

/*
 * The public Offer allowlists are a cross-app contract (follow-up to #2842).
 *
 * The customer app and web read `GET /offer` rows as `OfferRecord` through
 * `mapOffersToCatalogBrands` and its logo, cashback and category helpers, the
 * design-mix Home guide reads them in `homeGuideTopRates`, and GoGoLink reads
 * its own `/offer` search as `GoLinkOfferLike`. `GET /offer/:id` is read as
 * `MerchantOfferResponse` through `mapMerchantOfferToShopDetail`.
 *
 * A field the app reads but an allowlist drops would not fail loudly: the
 * types still compile and the card renders blank, a 0% rate, or a GoGoLink
 * paste matches nothing. Asserted against source on both sides for that
 * reason.
 */

// apps/api/src/offer -> repo root
const repoRoot = resolve(__dirname, '../../../..');

function appSource(path: string): string {
  return readFileSync(resolve(repoRoot, 'apps/app/src', path), 'utf8');
}

/** Field names declared on `export type <name> = { ... }` in `source`. */
function declaredFields(source: string, typeName: string): string[] {
  const start = source.indexOf(`export type ${typeName} = {`);
  expect(start).toBeGreaterThan(-1);
  // Top-level members only: two-space indent, so nested shapes are skipped.
  const end = source.indexOf('\n};', start);
  const body = source.slice(start, end);
  return [...body.matchAll(/^ {2}([a-zA-Z_]+)\??:/gm)].map((m) => m[1]);
}

/** Every distinct `<variable>.<field>` read in `source`, optional chaining included. */
function fieldsRead(source: string, variable: string): string[] {
  const pattern = new RegExp(
    `\\b${variable}\\??\\.([A-Za-z_][A-Za-z0-9_]*)`,
    'g',
  );
  return [...new Set([...source.matchAll(pattern)].map((m) => m[1]))];
}

/** The parameter shape of `export function <name>(offer: { ... })`. */
function parameterFields(source: string, functionName: string): string[] {
  const start = source.indexOf(`export function ${functionName}(`);
  expect(start).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf('})', start));
  return [...body.matchAll(/^ {2}([a-z_]+)\??:/gm)].map((m) => m[1]);
}

const catalogTypes = appSource('api/catalogTypes.ts');
const catalogMapper = appSource('api/catalogMapper.ts');
const offerLogo = appSource('api/offerLogo.ts');
const offerCashbackFormat = appSource('api/offerCashbackFormat.ts');
const offerDisplayCategory = appSource('api/offerDisplayCategory.ts');
const golinkResolve = appSource('features/golinkResolve.ts');
const useGoLinkResolution = appSource('features/useGoLinkResolution.ts');
const homeGuideModel = appSource('screens/guide/home/homeGuideModel.ts');
const merchantTypes = appSource('api/merchantTypes.ts');
const merchantMapper = appSource('api/merchantMapper.ts');

/** Client-side GoGoLink fields set by the app itself, never by `/offer`. */
const GOLINK_CLIENT_ONLY_FIELDS = ['isXtra', 'xtraShopId'];

/** Derived by the detail route on top of `PUBLIC_OFFER_DETAIL_FIELDS`. */
const DETAIL_DERIVED_FIELDS = ['tracking_period', 'competitor_rate_labels'];

/** Stored on the Offer and never public on a list row. */
const PRIVATE_LIST_FIELDS = [
  'brand_id',
  'description',
  'preview_url',
  'currency',
  'commissions',
  'special_commissions',
  'validation_terms',
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'max_cap',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_start_date',
  'upsize_end_date',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'competitor_rates',
  'merchant_domains',
  'countries_iso',
  'categories_normalized',
  'provider_offer_id',
  'provider_merchant_id',
  'provider_external_id',
  'partner_display_name',
  'partner_description',
  'partner_availability',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'sync_mode',
  'cashback_allowed',
  'affiliate_network_id',
  'deeplink_store_id',
  'reviewed_by',
  'reviewed_at',
  'rejection_reason',
  'ops_alerted_at',
  'tracking_hop_class',
  'tracking_liveness_applied_by_label',
  'consecutive_mint_failures',
  'mintability',
  'extra_store_sort',
  'datetime_created',
  'datetime_updated',
  'createdAt',
  'updatedAt',
  '__v',
];

describe('public offer list > customer app contract', () => {
  const allowed: readonly string[] = PUBLIC_OFFER_LIST_FIELDS;

  it('keeps every field the app type OfferRecord declares', () => {
    const fields = declaredFields(catalogTypes, 'OfferRecord');

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'offer_name', 'commission_store']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every offer field the catalog mapper reads', () => {
    const fields = fieldsRead(catalogMapper, 'offer');

    expect(fields).toEqual(
      expect.arrayContaining(['offer_name_display', 'offer_display_tags']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every field the logo, cashback and category helpers take', () => {
    const fields = [
      ...declaredFields(offerLogo, 'OfferLogoFields'),
      ...parameterFields(offerCashbackFormat, 'formatCatalogCashback'),
      ...declaredFields(offerDisplayCategory, 'OfferDisplayCategorySource'),
    ];

    expect(fields).toEqual(
      expect.arrayContaining(['banner_mobile', 'product_type', 'categories']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every offer field the design-mix Home guide reads', () => {
    const fields = fieldsRead(homeGuideModel, 'offer');

    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every field GoGoLink reads from its /offer search', () => {
    const fields = [
      ...declaredFields(golinkResolve, 'GoLinkOfferLike'),
      ...fieldsRead(golinkResolve, 'offer'),
      ...fieldsRead(useGoLinkResolution, 'offer'),
    ].filter((field) => !GOLINK_CLIENT_ONLY_FIELDS.includes(field));

    expect(fields).toEqual(expect.arrayContaining(['lookup_value', 'source']));
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists a field that is private on a list row', () => {
    for (const field of PRIVATE_LIST_FIELDS) {
      expect(allowed).not.toContain(field);
    }
  });

  it('adds only the bonus and quest wording on GET /offer/extra-point', () => {
    expect([...PUBLIC_OFFER_EXTRA_POINT_FIELDS].sort()).toEqual(
      [
        'extra_point',
        'quest_task_sort_order',
        'quest_task_wording',
        'quest_task_wording_en',
        'quest_task_wording_th',
      ].sort(),
    );
  });
});

describe('public offer detail > customer app contract', () => {
  const allowed: readonly string[] = [
    ...PUBLIC_OFFER_DETAIL_FIELDS,
    ...DETAIL_DERIVED_FIELDS,
  ];

  it('keeps every field the app type MerchantOfferResponse declares', () => {
    const fields = declaredFields(merchantTypes, 'MerchantOfferResponse');

    expect(fields).toEqual(
      expect.arrayContaining(['tracking_period', 'max_cap']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every offer field the shop detail mapper reads', () => {
    const fields = fieldsRead(merchantMapper, 'offer');

    expect(fields).toEqual(
      expect.arrayContaining(['upsize_special_commission', 'note_to_user']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists the raw partner terms, competitor rates or audit fields', () => {
    for (const field of [
      'validation_terms',
      'payment_terms',
      'tracking_period_mode',
      'confirm_days',
      'competitor_rates',
      'partner_display_name',
      'reviewed_by',
      'mintability',
      'createdAt',
      'updatedAt',
      '__v',
    ]) {
      expect(PUBLIC_OFFER_DETAIL_FIELDS as readonly string[]).not.toContain(
        field,
      );
    }
  });
});

/*
 * #3130 — no raw partner link in any public offer response. None of them
 * carries the member tag, so a purchase through one credits no member and a
 * signed-out caller could pass it on outside GoGoCash. Shop Now and a coupon's
 * Use ask the signed-in mint (or `POST /involve/xtra-click`) for a tagged link.
 */
describe('public offer > no raw partner link (#3130)', () => {
  const rawLinks: readonly string[] = RAW_PARTNER_LINK_FIELDS;

  it('names every stored raw partner link field', () => {
    expect([...rawLinks].sort()).toEqual(
      [
        'app_deeplink',
        'directory_page',
        'preview_url',
        'shop_now_url',
        'tracking_link',
      ].sort(),
    );
  });

  it.each([
    ['GET /offer/:id', PUBLIC_OFFER_DETAIL_FIELDS],
    ['GET /offer, /offer/extra', PUBLIC_OFFER_LIST_FIELDS],
    ['GET /offer/extra-point', PUBLIC_OFFER_EXTRA_POINT_FIELDS],
  ] as const)('%s never lists one', (_route, fields) => {
    for (const field of rawLinks) {
      expect(fields as readonly string[]).not.toContain(field);
    }
  });

  it('the app offer types declare none of them', () => {
    const fields = [
      ...declaredFields(catalogTypes, 'OfferRecord'),
      ...declaredFields(merchantTypes, 'MerchantOfferResponse'),
      ...declaredFields(golinkResolve, 'GoLinkOfferLike'),
    ];

    expect(fields.length).toBeGreaterThan(0);
    for (const field of rawLinks) {
      expect(fields).not.toContain(field);
    }
  });
});

/*
 * #3130 slice A: a product-type row keeps the app's keys and nothing else, so
 * a row's own partner link (`deeplink`) never reaches a public response. The
 * list is read from the app type, so the two cannot drift apart.
 */
describe('public product-type rows > customer app contract (#3130)', () => {
  it('allows exactly the keys the app type ProductTypeCashbackRow declares', () => {
    const fields = declaredFields(
      offerCashbackFormat,
      'ProductTypeCashbackRow',
    );

    expect([...PUBLIC_PRODUCT_TYPE_ROW_FIELDS].sort()).toEqual(
      [...fields].sort(),
    );
  });

  it('never lists a row link key', () => {
    const appRowFields = declaredFields(
      offerCashbackFormat,
      'ProductTypeCashbackRow',
    );

    for (const field of ['deeplink', 'url', ...RAW_PARTNER_LINK_FIELDS]) {
      expect(PUBLIC_PRODUCT_TYPE_ROW_FIELDS as readonly string[]).not.toContain(
        field,
      );
      expect(appRowFields).not.toContain(field);
    }
  });
});

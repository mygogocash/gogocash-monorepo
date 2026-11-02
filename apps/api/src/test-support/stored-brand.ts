import { Types } from 'mongoose';

const MEDIA = 'https://media.gogocash.co';

function storedAsset(path: string) {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `brand:${path}`,
    owner_attempt_token: `attempt-token-${path}`,
    url: `${MEDIA}/brands/${path}.webp`,
    bucket: 'gogocash-media',
    object_key: `brands/${path}.webp`,
    content_type: 'image/webp',
    sha256: 'f'.repeat(64),
    original_name: `${path}-original.png`,
    uploaded_at: new Date('2026-10-01T00:00:00.000Z'),
  };
}

/** The admin label `brand-pages.service.ts` writes into `main_links[].set_by`. */
export const STORED_MAIN_LINK_SETTER = 'ops.lead@gogocash.co';

/**
 * A Brand as Mongo stores it, with every admin-only, audit and internal field
 * a public response must drop. `updated_by`, `createdBy` and `updatedBy` are
 * not in the schema; they stand for legacy rows and any audit field added
 * later, which an allowlist drops by default.
 */
export function storedBrand(overrides: Record<string, unknown> = {}) {
  const brandId = new Types.ObjectId();
  return {
    _id: brandId,
    brand_name: 'Agoda',
    brand_slug: 'agoda',
    default_country: 'TH',
    is_global: false,
    logo: `${MEDIA}/brands/logo.webp`,
    logo_asset: storedAsset('logo'),
    logo_circle: `${MEDIA}/brands/logo-circle.webp`,
    logo_circle_asset: storedAsset('logo-circle'),
    banner: `${MEDIA}/brands/banner.webp`,
    banner_asset: storedAsset('banner'),
    description: 'Hotels and flights',
    categories: ['Travel'],
    shop_slug: 'agoda-shop',
    shop_status: 'published',
    shop_visible: true,
    fulfillment_owner: 'gogocash',
    support_email: 'help@agoda.example',
    support_url: 'https://agoda.example/help',
    return_policy: 'Internal draft return policy',
    shipping_policy: 'Internal draft shipping policy',
    disabled: false,
    route_mode: 'legacy',
    main_links: [
      {
        country: 'TH',
        offer_id: new Types.ObjectId(),
        set_by: STORED_MAIN_LINK_SETTER,
        set_at: new Date('2026-10-02T00:00:00.000Z'),
      },
    ],
    // #4537: the program order per country is admin-only, like main_links.
    program_orders: [
      {
        country: 'TH',
        offer_ids: [new Types.ObjectId(), new Types.ObjectId()],
        set_by: STORED_MAIN_LINK_SETTER,
        set_at: new Date('2026-10-02T00:00:00.000Z'),
      },
    ],
    // #3981: the switch-off record is admin-only (who, why, which programs).
    switched_off: {
      reason: 'Internal switch-off reason',
      by_id: '65f0c0ffee1234567890abcd',
      by: 'switch.admin@gogocash.co',
      at: new Date('2026-10-30T00:00:00.000Z'),
      offer_ids: [new Types.ObjectId()],
    },
    updated_by: 'catalog.admin@gogocash.co',
    createdBy: 'creator@gogocash.co',
    updatedBy: 'editor@gogocash.co',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-02T00:00:00.000Z'),
    __v: 3,
    ...overrides,
  };
}

/**
 * Field names that must never appear as a JSON key in a public Brand
 * response: admin identity, audit, bookkeeping, internal state, and the
 * storage or write-ownership half of a media asset.
 */
const ADMIN_ONLY_BRAND_FIELDS = [
  'main_links',
  'program_orders',
  'set_by',
  'set_at',
  'updated_by',
  'created_by',
  'updatedBy',
  'createdBy',
  'createdAt',
  'updatedAt',
  '__v',
  'disabled',
  'switched_off',
  'by_id',
  'offer_ids',
  'route_mode',
  'shop_status',
  'shop_visible',
  'fulfillment_owner',
  'return_policy',
  'shipping_policy',
  'owner_key',
  'owner_attempt_token',
  'bucket',
  'object_key',
  'sha256',
  'original_name',
  'provider',
  'ownership',
];

/** Every admin-only field name found as a JSON key anywhere in `value`. */
export function adminOnlyBrandFieldsIn(value: unknown): string[] {
  const json = JSON.stringify(value);
  return ADMIN_ONLY_BRAND_FIELDS.filter((field) =>
    json.includes(`"${field}":`),
  );
}

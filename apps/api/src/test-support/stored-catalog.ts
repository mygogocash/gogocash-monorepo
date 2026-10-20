import { Types } from 'mongoose';

const MEDIA = 'https://media.gogocash.co';

/** The admin email `catalog.service.ts` writes into `created_by`. */
export const STORED_CATALOG_CREATOR = 'catalog.creator@gogocash.co';
/** The admin email `catalog.service.ts` writes into `updated_by`. */
export const STORED_CATALOG_EDITOR = 'catalog.editor@gogocash.co';

/**
 * Audit fields as stored. `createdBy` and `updatedBy` are not in the schema;
 * they stand for legacy rows and any audit field added later, which an
 * allowlist drops by default.
 */
function storedAudit() {
  return {
    created_by: STORED_CATALOG_CREATOR,
    updated_by: STORED_CATALOG_EDITOR,
    createdBy: 'legacy.creator@gogocash.co',
    updatedBy: 'legacy.editor@gogocash.co',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-02T00:00:00.000Z'),
    __v: 4,
  };
}

/** A published CatalogBanner as Mongo stores it. */
export function storedCatalogBanner(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    title: 'Flash sale',
    subtitle: 'This weekend only',
    image_url: `${MEDIA}/catalog/banners/flash-sale.webp`,
    image_alt: 'Flash sale banner',
    placement: 'home_hero',
    locale: 'all',
    device: 'all',
    cta_type: 'product',
    cta_value: 'ggc-tote',
    priority: 7,
    status: 'published',
    starts_at: new Date('2026-10-01T00:00:00.000Z'),
    ends_at: new Date('2099-01-01T00:00:00.000Z'),
    ...storedAudit(),
    ...overrides,
  };
}

/** A published CatalogProduct as Mongo stores it. */
export function storedCatalogProduct(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    title: 'GoGoCash tote',
    slug: 'ggc-tote',
    description: 'Canvas tote bag',
    brand_id: new Types.ObjectId(),
    offer_id: new Types.ObjectId(),
    shop_slug: 'ggc-shop',
    default_sku: 'TOTE-1',
    price_amount: 49900,
    currency: 'THB',
    inventory_quantity: 12,
    reserved_quantity: 2,
    images: [`${MEDIA}/catalog/products/tote.webp`],
    variants: [
      {
        sku: 'TOTE-1',
        title: 'Natural',
        attributes: { colour: 'natural' },
        price_amount: 49900,
        currency: 'THB',
        inventory_quantity: 12,
        reserved_quantity: 2,
        active: true,
      },
    ],
    tags: ['internal-merch-test'],
    status: 'published',
    published_at: new Date('2026-10-01T00:00:00.000Z'),
    scheduled_start_at: new Date('2026-10-01T00:00:00.000Z'),
    scheduled_end_at: new Date('2099-01-01T00:00:00.000Z'),
    seo_title: 'Draft SEO title',
    seo_description: 'Draft SEO description',
    ...storedAudit(),
    ...overrides,
  };
}

/**
 * Field names that must never appear as a JSON key in a public catalogue
 * banner or product: admin identity, audit, bookkeeping, scheduling and
 * internal merchandising state.
 */
const ADMIN_ONLY_CATALOG_FIELDS = [
  'created_by',
  'updated_by',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  '__v',
  'priority',
  'locale',
  'device',
  'starts_at',
  'ends_at',
  'offer_id',
  'variants',
  'tags',
  'published_at',
  'scheduled_start_at',
  'scheduled_end_at',
  'seo_title',
  'seo_description',
];

/** Every admin-only field name found as a JSON key anywhere in `value`. */
export function adminOnlyCatalogFieldsIn(value: unknown): string[] {
  const json = JSON.stringify(value);
  return ADMIN_ONLY_CATALOG_FIELDS.filter((field) =>
    json.includes(`"${field}":`),
  );
}

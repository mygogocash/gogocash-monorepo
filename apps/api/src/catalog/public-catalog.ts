import { trustedMediaUrl } from '../brand/brand-presentation';
import type {
  CatalogBanner,
  CatalogBannerCtaType,
  CatalogBannerPlacement,
} from './schemas/catalog-banner.schema';
import type {
  CatalogProduct,
  CatalogProductStatus,
} from './schemas/catalog-product.schema';

/*
 * The only catalogue banner and product fields an unauthenticated response
 * may carry (`GET /catalog/home`, `GET /catalog/products`,
 * `GET /catalog/products/:slug`).
 *
 * The customer app and web read these as `CustomerCatalogBanner` and
 * `CustomerCatalogProduct` (apps/app/src/catalog/types.ts).
 * `public-catalog.contract.spec.ts` keeps the lists in step. Everything else
 * stays server-side: `created_by` and `updated_by` (the email of the admin who
 * wrote the record), audit and bookkeeping fields (`createdAt`, `updatedAt`,
 * `__v`), scheduling and targeting (`priority`, `locale`, `device`,
 * `starts_at`, `ends_at`, `published_at`, `scheduled_*`), and internal
 * merchandising data (`offer_id`, `variants`, `tags`, `seo_*`). Admin
 * catalogue routes keep the full record behind admin auth.
 *
 * Media passes the same GoGo-origin check as Brand media (`trustedMediaUrl`
 * in brand/brand-presentation.ts): a banner `image_url` or product image that
 * is not an https URL on a trusted GoGo media origin is dropped, and the app
 * shows its placeholder instead. In production that also drops the staging
 * bucket and third-party hosts.
 */

export const PUBLIC_CATALOG_BANNER_FIELDS = [
  '_id',
  'title',
  'subtitle',
  'image_url',
  'image_alt',
  'placement',
  'cta_type',
  'cta_value',
] as const;

export type PublicCatalogBanner = {
  _id: string;
  title: string;
  subtitle?: string;
  image_url?: string;
  image_alt?: string;
  placement: CatalogBannerPlacement;
  cta_type?: CatalogBannerCtaType;
  cta_value?: string;
};

export const PUBLIC_CATALOG_PRODUCT_FIELDS = [
  '_id',
  'title',
  'slug',
  'description',
  'brand_id',
  'shop_slug',
  'default_sku',
  'price_amount',
  'currency',
  'inventory_quantity',
  'reserved_quantity',
  'images',
  'status',
] as const;

export type PublicCatalogProduct = {
  _id: string;
  title: string;
  slug: string;
  description?: string;
  brand_id: string;
  shop_slug?: string;
  default_sku: string;
  price_amount: number;
  currency: string;
  inventory_quantity: number;
  reserved_quantity?: number;
  images: string[];
  status: CatalogProductStatus;
};

function idText(value: unknown): string {
  return value == null ? '' : String(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Allowlist projection for one stored catalogue banner. A field added to the
 * schema later stays private until it is added here on purpose. `image_url` is
 * omitted when it is not on a trusted GoGo media origin.
 */
export function toPublicCatalogBanner(
  banner: CatalogBanner & { _id?: unknown },
): PublicCatalogBanner {
  const subtitle = optionalText(banner.subtitle);
  const imageUrl = trustedMediaUrl(banner.image_url);
  const imageAlt = optionalText(banner.image_alt);
  const ctaType = optionalText(banner.cta_type) as
    CatalogBannerCtaType | undefined;
  const ctaValue = optionalText(banner.cta_value);
  return {
    _id: idText(banner._id),
    title: text(banner.title),
    ...(subtitle ? { subtitle } : {}),
    ...(imageUrl ? { image_url: imageUrl } : {}),
    ...(imageAlt ? { image_alt: imageAlt } : {}),
    placement: text(banner.placement) as CatalogBannerPlacement,
    ...(ctaType ? { cta_type: ctaType } : {}),
    ...(ctaValue ? { cta_value: ctaValue } : {}),
  };
}

/**
 * Allowlist projection for one stored catalogue product. A field added to the
 * schema later stays private until it is added here on purpose. `images` keeps
 * only URLs on a trusted GoGo media origin, in their stored order.
 */
export function toPublicCatalogProduct(
  product: CatalogProduct & { _id?: unknown },
): PublicCatalogProduct {
  const description = optionalText(product.description);
  const shopSlug = optionalText(product.shop_slug);
  const images = Array.isArray(product.images)
    ? product.images
        .map((image) => trustedMediaUrl(image))
        .filter((image): image is string => !!image)
    : [];
  return {
    _id: idText(product._id),
    title: text(product.title),
    slug: text(product.slug),
    ...(description ? { description } : {}),
    brand_id: idText(product.brand_id),
    ...(shopSlug ? { shop_slug: shopSlug } : {}),
    default_sku: text(product.default_sku),
    price_amount: finiteNumber(product.price_amount),
    currency: text(product.currency),
    inventory_quantity: finiteNumber(product.inventory_quantity),
    reserved_quantity: finiteNumber(product.reserved_quantity),
    images,
    status: text(product.status) as CatalogProductStatus,
  };
}

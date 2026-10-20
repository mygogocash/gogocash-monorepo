import type { Brand } from './schemas/brand.schema';
import { projectBrandPresentation } from './brand-presentation';
import {
  toPublicMediaAsset,
  type PublicMediaAsset,
} from '../media/public-media-asset';

/**
 * The only Brand fields an unauthenticated response may carry
 * (`GET /brand/resolve/:slug`, `GET /catalog/shops`, `GET /catalog/home`).
 *
 * The customer app and web read these from `CustomerCatalogShop`
 * (apps/app/src/catalog/types.ts). `public-brand.contract.spec.ts` keeps the
 * two lists in step. Everything else stays server-side: `main_links` (its
 * `set_by` is the label of the admin who set it), audit and bookkeeping fields
 * (`updated_by`, `createdAt`, `updatedAt`, `__v`), and internal state
 * (`disabled`, `route_mode`, `shop_status`, `shop_visible`). Admin Brand
 * routes keep the full record behind admin auth.
 */
export const PUBLIC_BRAND_FIELDS = [
  '_id',
  'brand_name',
  'brand_slug',
  'logo',
  'logo_circle',
  'banner',
  'logo_asset',
  'logo_circle_asset',
  'banner_asset',
  'shop_slug',
  'support_email',
  'support_url',
] as const;

export type PublicBrand = {
  _id: string;
  brand_name: string;
  brand_slug: string;
  logo: string;
  logo_circle: string;
  banner: string;
  logo_asset?: PublicMediaAsset;
  logo_circle_asset?: PublicMediaAsset;
  banner_asset?: PublicMediaAsset;
  shop_slug?: string;
  support_email?: string;
  support_url?: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Allowlist projection for one stored Brand. Media goes through the same
 * GoGo-origin guard as every Brand response (`projectBrandPresentation`), and
 * each asset object is reduced to `toPublicMediaAsset`. A field added to the
 * Brand schema later stays private until it is added here on purpose.
 */
export function toPublicBrand(brand: Brand & { _id?: unknown }): PublicBrand {
  const presented = projectBrandPresentation(brand) as Brand & {
    _id?: unknown;
  };
  const logoAsset = toPublicMediaAsset(presented.logo_asset);
  const logoCircleAsset = toPublicMediaAsset(presented.logo_circle_asset);
  const bannerAsset = toPublicMediaAsset(presented.banner_asset);
  const shopSlug = optionalText(presented.shop_slug);
  const supportEmail = optionalText(presented.support_email);
  const supportUrl = optionalText(presented.support_url);
  return {
    _id: presented._id == null ? '' : String(presented._id),
    brand_name: text(presented.brand_name),
    brand_slug: text(presented.brand_slug),
    logo: text(presented.logo),
    logo_circle: text(presented.logo_circle),
    banner: text(presented.banner),
    ...(logoAsset ? { logo_asset: logoAsset } : {}),
    ...(logoCircleAsset ? { logo_circle_asset: logoCircleAsset } : {}),
    ...(bannerAsset ? { banner_asset: bannerAsset } : {}),
    ...(shopSlug ? { shop_slug: shopSlug } : {}),
    ...(supportEmail ? { support_email: supportEmail } : {}),
    ...(supportUrl ? { support_url: supportUrl } : {}),
  };
}

import {
  projectIntegrationWithBrandPresentation,
  trustedMediaUrl,
} from '../brand/brand-presentation';
import type { Brand } from '../brand/schemas/brand.schema';
import {
  isLegacyGoogleDriveFileId,
  parseGcsPublicUrl,
} from '../media/stored-media.util';
import { resolveCustomerOfferName } from './offer-display-name';
import type { Offer } from './schemas/offer.schema';

/**
 * #2838 — which live shops a customer sees with no logo and/or no cover, and
 * why. Read-only: callers pass rows they already read; nothing here writes.
 *
 * "Missing" is decided by the same projection the public API serves
 * (`projectIntegrationWithBrandPresentation`), and "trusted" by the same
 * check (`trustedMediaUrl`), so the report cannot disagree with the app.
 * `raw_kinds` then labels each stored reference the projection refused.
 */

export type ShopMediaRefKind =
  | 'empty'
  | 'trusted'
  | 'involve_cdn'
  | 'media_staging'
  | 'gcs'
  | 'drive_id'
  | 'untrusted_url';

/**
 * - `upload`: an admin must upload a logo/cover (the stored refs are empty or
 *   on a host the API will never serve).
 * - `rehost_from_staging`: every refused ref is on media-staging; the same
 *   bytes may already be on media.gogocash.co (#2838 found that for the
 *   category cover). An operator can copy rather than source new art.
 * - `name_and_upload`: the shop has no name either (offer 520, #2839).
 */
export type ShopMediaNextStep =
  'upload' | 'rehost_from_staging' | 'name_and_upload';

export type ShopMediaAuditRow = {
  offer_object_id: string;
  offer_id: number | null;
  source: string | null;
  name: string;
  partner_name: string;
  countries: string;
  missing: Array<'logo' | 'cover'>;
  brand_id: string | null;
  raw_kinds: Record<string, ShopMediaRefKind>;
  admin_offer_url: string;
  next_step: ShopMediaNextStep;
};

export type AuditOffer = {
  _id: unknown;
  offer_id?: unknown;
  source?: unknown;
  brand_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  countries?: unknown;
  logo?: unknown;
  logo_desktop?: unknown;
  logo_mobile?: unknown;
  logo_circle?: unknown;
  banner?: unknown;
  banner_mobile?: unknown;
  logo_asset?: { url?: unknown } | null;
  banner_asset?: { url?: unknown } | null;
};

export type AuditBrand = {
  _id: unknown;
  brand_name?: unknown;
  logo?: unknown;
  logo_circle?: unknown;
  banner?: unknown;
  logo_asset?: { url?: unknown } | null;
  logo_circle_asset?: { url?: unknown } | null;
  banner_asset?: { url?: unknown } | null;
};

const PRODUCTION_MEDIA_ORIGIN = 'https://media.gogocash.co';
// Labels only: whether a reference is served is decided by trustedMediaUrl.
const INVOLVE_CDN_HOST = 'img.involve.asia';
const MEDIA_STAGING_HOST = 'media-staging.gogocash.co';

const OFFER_MEDIA_FIELDS = [
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
] as const;
const BRAND_MEDIA_FIELDS = ['logo', 'logo_circle', 'banner'] as const;

/**
 * `trusted` when the customer API would serve the reference
 * (`trustedMediaUrl`, which reads R2_PUBLIC_BASE_URL /
 * R2_TRUSTED_EXTRA_ORIGINS and ignores the extra list in production), else a
 * label saying what kind of reference it refused.
 */
export function classifyShopMediaRef(value: unknown): ShopMediaRefKind {
  if (typeof value !== 'string' || !value.trim()) return 'empty';
  if (trustedMediaUrl(value)) return 'trusted';
  const trimmed = value.trim();
  let url: URL | null = null;
  try {
    url = new URL(trimmed);
  } catch {
    url = null;
  }
  if (url) {
    if (url.hostname === INVOLVE_CDN_HOST) return 'involve_cdn';
    if (url.hostname === MEDIA_STAGING_HOST) return 'media_staging';
    if (parseGcsPublicUrl(trimmed)) return 'gcs';
    return 'untrusted_url';
  }
  if (isLegacyGoogleDriveFileId(trimmed)) return 'drive_id';
  return 'untrusted_url';
}

/**
 * What this process's environment trusts, probed through `trustedMediaUrl`.
 * Production serves media.gogocash.co and never the staging bucket; any other
 * answer means the report would not match what production customers see.
 */
export function describeShopMediaTrust(): {
  production_media_origin_trusted: boolean;
  staging_bucket_trusted: boolean;
} {
  return {
    production_media_origin_trusted: Boolean(
      trustedMediaUrl(`${PRODUCTION_MEDIA_ORIGIN}/`),
    ),
    staging_bucket_trusted: Boolean(
      trustedMediaUrl(`https://${MEDIA_STAGING_HOST}/`),
    ),
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** One report row, or `null` when the customer sees both a logo and a cover. */
export function auditShopMedia(
  offer: AuditOffer,
  brand: AuditBrand | undefined,
  options: { adminOrigin: string },
): ShopMediaAuditRow | null {
  const projected = projectIntegrationWithBrandPresentation(
    (brand ?? {}) as unknown as Brand,
    offer as unknown as Offer,
  ) as unknown as { logo?: string; banner?: string };
  const missing: Array<'logo' | 'cover'> = [];
  if (!text(projected.logo)) missing.push('logo');
  if (!text(projected.banner)) missing.push('cover');
  if (missing.length === 0) return null;

  const raw_kinds: Record<string, ShopMediaRefKind> = {};
  for (const field of OFFER_MEDIA_FIELDS) {
    raw_kinds[`offer.${field}`] = classifyShopMediaRef(offer[field]);
  }
  raw_kinds['offer.logo_asset'] = classifyShopMediaRef(offer.logo_asset?.url);
  raw_kinds['offer.banner_asset'] = classifyShopMediaRef(
    offer.banner_asset?.url,
  );
  if (brand) {
    for (const field of BRAND_MEDIA_FIELDS) {
      raw_kinds[`brand.${field}`] = classifyShopMediaRef(brand[field]);
    }
    raw_kinds['brand.logo_asset'] = classifyShopMediaRef(brand.logo_asset?.url);
    raw_kinds['brand.logo_circle_asset'] = classifyShopMediaRef(
      brand.logo_circle_asset?.url,
    );
    raw_kinds['brand.banner_asset'] = classifyShopMediaRef(
      brand.banner_asset?.url,
    );
  }

  const name = resolveCustomerOfferName({
    brandName: text(brand?.brand_name),
    offer_name_display: text(offer.offer_name_display),
    offer_name: text(offer.offer_name),
  });
  const refused = Object.values(raw_kinds).filter(
    (kind) => kind !== 'empty' && kind !== 'trusted',
  );
  const next_step: ShopMediaNextStep = !name
    ? 'name_and_upload'
    : refused.length > 0 && refused.every((kind) => kind === 'media_staging')
      ? 'rehost_from_staging'
      : 'upload';
  const offerObjectId = String(offer._id);
  const offerId = Number(offer.offer_id);

  return {
    offer_object_id: offerObjectId,
    offer_id: Number.isFinite(offerId) ? offerId : null,
    source: text(offer.source) || null,
    name,
    partner_name: text(offer.offer_name),
    countries: text(offer.countries),
    missing,
    brand_id: offer.brand_id != null ? String(offer.brand_id) : null,
    raw_kinds,
    admin_offer_url: `${options.adminOrigin.replace(/\/+$/, '')}/brands/${encodeURIComponent(offerObjectId)}`,
    next_step,
  };
}

export function summarizeShopMediaAudit(
  liveShopsChecked: number,
  rows: readonly Pick<ShopMediaAuditRow, 'missing' | 'next_step'>[],
) {
  const by_next_step: Partial<Record<ShopMediaNextStep, number>> = {};
  let both = 0;
  let logoOnly = 0;
  let coverOnly = 0;
  for (const row of rows) {
    by_next_step[row.next_step] = (by_next_step[row.next_step] ?? 0) + 1;
    const logo = row.missing.includes('logo');
    const cover = row.missing.includes('cover');
    if (logo && cover) both += 1;
    else if (logo) logoOnly += 1;
    else if (cover) coverOnly += 1;
  }
  return {
    live_shops_checked: liveShopsChecked,
    shops_with_gaps: rows.length,
    no_logo_and_no_cover: both,
    no_logo_only: logoOnly,
    no_cover_only: coverOnly,
    by_next_step,
  };
}

import type { Brand } from './schemas/brand.schema';
import type { Offer } from '../offer/schemas/offer.schema';
import type { CategoryMediaAsset } from '../offer/schemas/category.schema';
import { resolvePublicOfferLogo } from '../offer/offer-logo.util';
import { isProductionDeployment } from '../customer-billing/revenuecat-deployment-environment';
import {
  type PublicMediaAsset,
  toPublicMediaAsset,
} from '../media/public-media-asset';

const GOGOCASH_MEDIA_ORIGIN = 'https://media.gogocash.co';

function configuredMediaOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.R2_PUBLIC_BASE_URL?.trim() || GOGOCASH_MEDIA_ORIGIN;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.origin : GOGOCASH_MEDIA_ORIGIN;
  } catch {
    return GOGOCASH_MEDIA_ORIGIN;
  }
}

/**
 * The bucket's own origin, plus any https origins listed in
 * R2_TRUSTED_EXTRA_ORIGINS (comma separated). The extra list is for display
 * only: a local API writing to the staging bucket can still show the
 * production images already in its database. A production deployment
 * ignores the list, so it can never widen the hosts production trusts.
 */
function trustedMediaOrigins(
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const origins = new Set([configuredMediaOrigin(env)]);
  if (isProductionDeployment(env)) return origins;
  for (const raw of (env.R2_TRUSTED_EXTRA_ORIGINS ?? '').split(',')) {
    try {
      const url = new URL(raw.trim());
      if (url.protocol === 'https:') origins.add(url.origin);
    } catch {
      // Not a URL: ignored, never trusted.
    }
  }
  return origins;
}

/**
 * The value when it is an https URL on a trusted GoGo media origin (the
 * configured bucket origin plus R2_TRUSTED_EXTRA_ORIGINS), else undefined.
 * In production that drops staging-bucket and third-party URLs.
 */
export function trustedMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && trustedMediaOrigins().has(url.origin)
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A stored media asset reduced to its public fields (`toPublicMediaAsset`),
 * or undefined when its URL is not on a trusted GoGo media origin. The stored
 * asset also holds R2 storage and write-ownership material (`owner_key`,
 * `owner_attempt_token`, `bucket`, `object_key`, `sha256`, `original_name`,
 * `provider`, `ownership`) that must never reach a response.
 */
function trustedAsset(
  asset: { url?: unknown } | undefined,
): PublicMediaAsset | undefined {
  return toPublicMediaAsset(asset, trustedMediaUrl(asset?.url));
}

function firstTrusted(...values: unknown[]): string | undefined {
  for (const value of values) {
    const url = trustedMediaUrl(value);
    if (url) return url;
  }
  return undefined;
}

/**
 * Removes non-GoGo media origins from a Brand API response. The database can
 * retain legacy pointers during migration, but neither admin nor customer APIs
 * may render a provider/CDN logo as GoGo-owned presentation.
 */
export function projectBrandPresentation<T extends Brand>(brand: T): T {
  const logoAsset = trustedAsset(brand.logo_asset);
  const logoCircleAsset = trustedAsset(brand.logo_circle_asset);
  const bannerAsset = trustedAsset(brand.banner_asset);
  const banner = firstTrusted(bannerAsset?.url, brand.banner) ?? '';
  const logo =
    firstTrusted(
      resolvePublicOfferLogo({
        logo_desktop: firstTrusted(logoAsset?.url, brand.logo),
        logo_circle: firstTrusted(logoCircleAsset?.url, brand.logo_circle),
        banner,
      }),
    ) ?? '';
  const circle =
    firstTrusted(
      resolvePublicOfferLogo({
        logo_circle: firstTrusted(logoCircleAsset?.url, brand.logo_circle),
        banner,
      }),
    ) ?? '';
  const projectedLogoAsset = logoAsset?.url === logo ? logoAsset : undefined;
  const projectedCircleAsset =
    logoCircleAsset?.url === circle ? logoCircleAsset : undefined;
  return {
    ...brand,
    logo,
    logo_circle: circle,
    banner,
    ...(projectedLogoAsset
      ? { logo_asset: projectedLogoAsset }
      : { logo_asset: undefined }),
    ...(projectedCircleAsset
      ? { logo_circle_asset: projectedCircleAsset }
      : { logo_circle_asset: undefined }),
    ...(bannerAsset
      ? { banner_asset: bannerAsset }
      : { banner_asset: undefined }),
  } as T;
}

/**
 * Keeps the legacy Offer-shaped public contract while making Brand the source
 * of presentation. A trusted legacy Offer asset is fallback-only until the
 * guarded Brand-media recovery completes.
 */
export function projectIntegrationWithBrandPresentation<T extends Offer>(
  brand: Brand,
  integration: T,
): T {
  const {
    partner_display_name: _partnerDisplayName,
    partner_description: _partnerDescription,
    logo_asset: _rawLogoAsset,
    banner_asset: _rawBannerAsset,
    ...safeIntegration
  } = integration as T & Record<string, unknown>;
  const canonical = projectBrandPresentation(brand);
  const legacyLogo = firstTrusted(
    resolvePublicOfferLogo({
      logo_desktop: firstTrusted(
        integration.logo_asset?.url,
        integration.logo_desktop,
      ),
      logo_mobile: integration.logo_mobile,
      logo_circle: integration.logo_circle,
      logo: integration.logo,
      banner: integration.banner,
      banner_mobile: integration.banner_mobile,
    }),
  );
  const legacyBanner = firstTrusted(
    integration.banner_asset?.url,
    integration.banner,
    integration.banner_mobile,
  );
  const logo =
    firstTrusted(canonical.logo, canonical.logo_circle, legacyLogo) ?? '';
  const circle = firstTrusted(canonical.logo_circle, logo) ?? '';
  const banner = firstTrusted(canonical.banner, legacyBanner) ?? '';
  return {
    ...safeIntegration,
    logo,
    logo_desktop: logo,
    logo_mobile: logo,
    logo_circle: circle,
    banner,
    banner_mobile: banner,
    ...(canonical.logo_asset
      ? { logo_asset: canonical.logo_asset as CategoryMediaAsset }
      : { logo_asset: undefined }),
    ...(canonical.banner_asset
      ? { banner_asset: canonical.banner_asset as CategoryMediaAsset }
      : { banner_asset: undefined }),
  } as T;
}

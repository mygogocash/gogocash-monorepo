import { slugifyBrandName } from 'src/brand/brand-slug';
import { resolveCustomerOfferName } from 'src/offer/offer-display-name';
import {
  type OfferLogoFields,
  resolvePublicOfferLogo,
} from 'src/offer/offer-logo.util';
import { resolveOfferCashbackLabel } from 'src/offer/top-brand.contract';
import type { LeanMerchant } from './gototrack.port';

export interface PublicMerchant {
  merchant_id?: string;
  merchant_name?: string;
  brand_id?: string;
  brand_slug?: string;
  android_packages?: string[];
  domains?: string[];
  cashback_rate?: string;
  affiliate_network?: string;
  supported_platforms?: string[];
  enabled?: boolean;
  logo_url?: string;
}

/**
 * Client-facing merchant shape.
 *
 * An ALLOWLIST, not a denylist: the client needs the detection signals
 * (packages, domains) and display fields, but `offer_id` /
 * `network_merchant_id` are our affiliate-network identifiers and
 * `confidence_threshold` is our detection tuning — neither has a client use
 * now that the server derives the mint identity itself (see
 * `GototrackService.resolveMintIdentity`). Allowlisting means a field added to
 * the schema later is not silently published.
 */
export function toPublicMerchant(
  merchant: LeanMerchant,
  logoUrl?: string,
): PublicMerchant {
  const normalizedLogo = logoUrl?.trim();
  return {
    merchant_id: merchant.merchant_id,
    merchant_name: merchant.merchant_name,
    brand_id: merchant.brand_id,
    brand_slug: merchant.brand_slug,
    android_packages: merchant.android_packages,
    domains: merchant.domains,
    cashback_rate: merchant.cashback_rate,
    affiliate_network: merchant.affiliate_network,
    supported_platforms: merchant.supported_platforms,
    enabled: merchant.enabled,
    ...(normalizedLogo ? { logo_url: normalizedLogo } : {}),
  };
}

/** The fields of a live offer the GoGoTrack catalogue reads. */
export type LiveCatalogOffer = OfferLogoFields & {
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  source?: string;
  preview_url?: string;
  /** #3129: the member-rate fields; the partner's `commissions` are never read. */
  commission_store?: unknown;
  product_type?: unknown;
};

const CATALOG_PLATFORMS = ['android', 'ios', 'web', 'line'];

/** One key per (network, offer): offer_id is only unique within a network. */
export function catalogOfferKey(
  source: string | undefined,
  offerId: unknown,
): string {
  return `${source || 'involve'}:${String(offerId)}`;
}

/**
 * A live catalogue offer with no mapped GoGoTrack merchant row (owner,
 * 2026-10-19: GoGoTrack lists every live brand). It carries no Android
 * packages, so the native detector never matches it, and detect/activate never
 * see it (`listMerchants` reads only the mapped rows). Members start these
 * brands with GoGoLink, which tracks any live offer. `null` when the offer has
 * no usable name or id.
 */
export function toOfferCatalogMerchant(
  offer: LiveCatalogOffer,
): PublicMerchant | null {
  const name = resolveCustomerOfferName({
    offer_name_display: offer.offer_name_display,
    offer_name: offer.offer_name,
  });
  const offerId = Number(offer.offer_id);
  if (!name || !Number.isFinite(offerId) || offerId <= 0) return null;
  const source = offer.source || 'involve';
  const domain = storeDomain(offer.preview_url);
  const logoUrl = resolvePublicOfferLogo(offer);
  return {
    merchant_id: `offer-${source}-${offerId}`,
    merchant_name: name,
    brand_slug: slugifyBrandName(name),
    android_packages: [],
    domains: domain ? [domain] : [],
    cashback_rate: resolveOfferCashbackLabel(offer) || undefined,
    affiliate_network: source,
    supported_platforms: [...CATALOG_PLATFORMS],
    enabled: true,
    ...(logoUrl ? { logo_url: logoUrl } : {}),
  };
}

function storeDomain(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase() || null;
  } catch {
    return null;
  }
}

import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * In-place Involve tracking retarget.
 *
 * The brand card stays: same `_id`, name, logos, commissions, status, shop URL.
 * Only the live Involve tracking identity moves onto that card:
 * `tracking_link`, `provider_offer_id`, `provider_merchant_id`.
 *
 * Catalog `offer_id` / `merchant_id` stay put so an in-flight Shop Now that
 * still mints the old pair keeps resolving, and so we never insert a second
 * pending Trip.com row.
 */

export type InvolveTrackingCatalogRow = {
  offer_id?: unknown;
  offer_name?: unknown;
  preview_url?: unknown;
  provider_offer_id?: unknown;
};

export type InvolveTrackingFeedRow = {
  offer_id?: unknown;
  merchant_id?: unknown;
  offer_name?: unknown;
  preview_url?: unknown;
  tracking_link?: unknown;
};

export type InvolveTrackingRelinkPatch = {
  tracking_link: string;
  provider_offer_id: number;
  provider_merchant_id: number;
  partner_availability: 'available';
  partner_last_sync_state: 'succeeded';
  partner_last_sync_error: null;
  partner_last_synced_at: Date;
};

function finitePositiveId(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function normalizeInvolveBrandName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return normalized || null;
}

export function involvePreviewHost(value: unknown): string | null {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function unusedFeedRows(
  catalog: InvolveTrackingCatalogRow,
  feed: readonly InvolveTrackingFeedRow[],
): InvolveTrackingFeedRow[] {
  const catalogId = finitePositiveId(catalog.offer_id);
  const alreadyBound = finitePositiveId(catalog.provider_offer_id);
  return feed.filter((row) => {
    const id = finitePositiveId(row.offer_id);
    if (id == null) return false;
    if (catalogId != null && id === catalogId) return false;
    if (alreadyBound != null && id === alreadyBound) return false;
    return true;
  });
}

/**
 * Unique replacement for a catalog brand whose Involve campaign id is gone.
 *
 * Match order (fail closed on ambiguity):
 *  1. same preview host AND same normalized offer name
 *  2. else the only unused feed row on that preview host
 */
export function findUniqueInvolveTrackingReplacement(
  catalog: InvolveTrackingCatalogRow,
  feed: readonly InvolveTrackingFeedRow[],
): InvolveTrackingFeedRow | null {
  const host = involvePreviewHost(catalog.preview_url);
  const name = normalizeInvolveBrandName(catalog.offer_name);
  if (!host || !name) return null;

  const unused = unusedFeedRows(catalog, feed);
  const nameHostHits = unused.filter(
    (row) =>
      involvePreviewHost(row.preview_url) === host &&
      normalizeInvolveBrandName(row.offer_name) === name,
  );
  if (nameHostHits.length === 1) return nameHostHits[0];
  if (nameHostHits.length > 1) return null;

  const hostHits = unused.filter(
    (row) => involvePreviewHost(row.preview_url) === host,
  );
  return hostHits.length === 1 ? hostHits[0] : null;
}

export function buildInPlaceInvolveTrackingRelinkPatch(
  replacement: InvolveTrackingFeedRow,
  now = new Date(),
): InvolveTrackingRelinkPatch | null {
  const providerOfferId = finitePositiveId(replacement.offer_id);
  const providerMerchantId =
    finitePositiveId(replacement.merchant_id) ?? providerOfferId;
  const trackingLink = safeTrackingUrlOrNull(replacement.tracking_link);
  if (
    providerOfferId == null ||
    providerMerchantId == null ||
    trackingLink == null
  ) {
    return null;
  }
  return {
    tracking_link: trackingLink,
    provider_offer_id: providerOfferId,
    provider_merchant_id: providerMerchantId,
    partner_availability: 'available',
    partner_last_sync_state: 'succeeded',
    partner_last_sync_error: null,
    partner_last_synced_at: now,
  };
}

export function liveInvolveGenerateIds(catalog: {
  offer_id?: unknown;
  merchant_id?: unknown;
  provider_offer_id?: unknown;
  provider_merchant_id?: unknown;
}): { offer_id: number; merchant_id: number } | null {
  const catalogOfferId = finitePositiveId(catalog.offer_id);
  const catalogMerchantId =
    finitePositiveId(catalog.merchant_id) ?? catalogOfferId;
  const providerOfferId = finitePositiveId(catalog.provider_offer_id);
  const providerMerchantId = finitePositiveId(catalog.provider_merchant_id);
  if (providerOfferId != null && providerMerchantId != null) {
    return { offer_id: providerOfferId, merchant_id: providerMerchantId };
  }
  if (catalogOfferId == null || catalogMerchantId == null) return null;
  return { offer_id: catalogOfferId, merchant_id: catalogMerchantId };
}

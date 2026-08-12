import type { BrandDetailSourceSection } from "@gogocash/analytics-schema";

import { trackBrandDetailOpened } from "@mobile/analytics/events";

const INTERNAL_SHOP_PATH = /^\/shop\/([^/]+)$/;

/**
 * Resolve only one relative `/shop/:offerId` segment. Query/hash data stays
 * available to navigation but is never returned to analytics.
 */
export function resolveBrandDetailOfferId(href: string): string | null {
  const path = href.split(/[?#]/, 1)[0] ?? "";
  const encodedOfferId = INTERNAL_SHOP_PATH.exec(path)?.[1];
  if (!encodedOfferId) {
    return null;
  }

  try {
    const offerId = decodeURIComponent(encodedOfferId);
    return trackableOfferId(offerId) ? offerId : null;
  } catch {
    return null;
  }
}

function trackableOfferId(offerId: string): boolean {
  return (
    offerId.length > 0 &&
    offerId.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(offerId)
  );
}

/** Track one validated internal brand-detail navigation. */
export function trackBrandDetailNavigation({
  href,
  sourceSection,
}: {
  href: string;
  sourceSection: BrandDetailSourceSection;
}): boolean {
  const brandId = resolveBrandDetailOfferId(href);
  if (!brandId) {
    return false;
  }

  return trackBrandDetailOpened(null, { brandId, sourceSection });
}

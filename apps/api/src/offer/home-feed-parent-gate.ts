import mongoose from 'mongoose';
/**
 * The parent-offer gate shared by the v2 engagement cards that open
 * `/shop/{brandId}`: the "More from GoGoCash" feed (S13) and the Flash Sale
 * bar and page (S14).
 *
 * `OfferService.findOne`, which backs the shop page, 404s a manual row and any
 * row whose mint triple cannot resolve. A card must never open a page that
 * dead-ends, so every card query carries the same predicates, and the rows are
 * re-checked in memory for anything a loose query or stale read returns.
 */

/**
 * Spread into an offer filter next to `ACTIVE_OFFER_FILTER`. `$type: 'number'`
 * is the server alias for int, long, double or decimal; the driver's filter
 * typing does not list it, so a query spreading this casts its filter, as
 * `OfferService.findOne` does.
 */
export const SHOP_DETAIL_GATE_FILTER = {
  source: mongoose.trusted({ $ne: 'manual' }),
  offer_id: mongoose.trusted({ $type: 'number', $gt: 0 }),
  merchant_id: mongoose.trusted({ $type: 'number', $gt: 0 }),
} as const;

/** The in-memory half of `SHOP_DETAIL_GATE_FILTER`. */
export function passesShopDetailGate(offer: Record<string, unknown>): boolean {
  if (offer.source === 'manual') return false;
  for (const field of ['offer_id', 'merchant_id'] as const) {
    const value = offer[field];
    if (typeof value !== 'number' || !(value > 0)) return false;
  }
  return true;
}

/**
 * The Brand fields `projectIntegrationWithBrandPresentation` reads to replace
 * an offer's legacy media with the Brand's own media-host assets.
 */
export const BRAND_PRESENTATION_SELECT =
  'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset';

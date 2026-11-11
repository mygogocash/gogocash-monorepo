import mongoose, { Types } from 'mongoose';

import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';

/**
 * #3112 — machine code of the 409 a programme delete returns while the
 * programme has history. On the SanitisedExceptionFilter allowlist so the
 * admin can tell it apart from other conflicts and offer "Switch off".
 */
export const OFFER_DELETE_BLOCKED = 'OFFER_DELETE_BLOCKED';

/** The stored programme fields that decide where its history lives. */
type OfferHistoryIdentity = {
  source?: unknown;
  offer_id?: unknown;
};

type HistoryFilter = Record<string, unknown>;

/**
 * One filter per kind of history a programme can have (#3112). A null filter
 * means that kind cannot exist for this programme, so it is not read.
 *
 * - orders: `conversions`, keyed the way the wallet joins them. A manual
 *   programme owns its orders through the catalogue identity; every other
 *   network through `source + offer_id`, where legacy Involve rows carry no
 *   source.
 * - taps: `tracking_taps` (#2873, 90-day TTL), plus `deeplinks`, the older
 *   record of each member's saved link with every tap time in `click_date`.
 *   Xtra clicks are Involve offer ids under their own source. Manual
 *   programmes never write deeplinks (their clicks are activation events).
 * - claims: `missionorders`, which point at the programme row itself.
 */
export function offerHistoryFilters(
  offerObjectId: Types.ObjectId,
  offer: OfferHistoryIdentity,
): {
  orders: HistoryFilter | null;
  trackingTaps: HistoryFilter | null;
  savedLinks: HistoryFilter | null;
  claims: HistoryFilter;
} {
  const claims = { offer_id: offerObjectId };
  const offerId = offer.offer_id;
  if (typeof offerId !== 'number' || !Number.isFinite(offerId)) {
    return { orders: null, trackingTaps: null, savedLinks: null, claims };
  }
  const source =
    typeof offer.source === 'string' && offer.source ? offer.source : 'involve';
  if (source === 'manual') {
    return {
      orders: { catalog_offer_source: 'manual', catalog_offer_id: offerId },
      trackingTaps: { offer_id: offerId, partner: 'manual' },
      savedLinks: null,
      claims,
    };
  }
  const involve = source === 'involve';
  return {
    orders: {
      offer_id: offerId,
      source: involve ? mongoose.trusted({ $in: ['involve', null] }) : source,
    },
    trackingTaps: { offer_id: offerId, partner: source },
    savedLinks: {
      offer_id: offerId,
      source: involve
        ? mongoose.trusted({ $in: ['involve', null, XTRA_CLICK_SOURCE] })
        : source,
    },
    claims,
  };
}

function listInWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The 409 body. The admin shows `message` as is, so it names what the
 * programme has and what to do instead.
 */
export function offerDeleteBlockedBody(found: {
  orders: boolean;
  taps: boolean;
  claims: boolean;
}) {
  const kinds = [
    found.orders ? 'orders' : null,
    found.taps ? 'Shop now taps' : null,
    found.claims ? 'missing-order claims' : null,
  ].filter((kind): kind is string => kind !== null);
  return {
    statusCode: 409,
    code: OFFER_DELETE_BLOCKED,
    message: `This programme cannot be deleted because it has ${listInWords(kinds)}. Deleting it would break those records. Switch it Off instead: members stop seeing it and its history stays.`,
  };
}

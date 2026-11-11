import mongoose from 'mongoose';
import {
  CASHBACK_ALLOWED_CLAUSE,
  isCashbackAllowedOffer,
} from './cashback-allowed';
import type { OfferStatus, PartnerAvailability } from './schemas/offer.schema';

/**
 * The catalogue's liveness rule — the single definition of "this offer may be
 * served and may mint". Spread into any Mongoose filter.
 *
 * This lives in its own module, depending on nothing but the schema's field
 * types, because both the customer-facing offer reads and the affiliate mint
 * depend on it and neither may own it. It was
 * previously declared in `offer.service.ts` AND hand-written inline in
 * `affiliate-tracking.service.ts`: two copies of the money path's liveness rule
 * that nothing forced to agree.
 *
 * `status` is intentionally matched with `$nin` rather than an equality on
 * `'approved'`. Legacy rows predate the field, and `$nin` matches documents
 * where it is absent, so an offer with no `status` is live. Changing this to a
 * positive match would silently delist a large slice of the catalogue.
 */
/**
 * The literal types are annotated rather than inferred. Written inline inside a
 * `findOne({ ... })` call these narrowed for free, because `FilterQuery<Offer>`
 * supplied the context; extracted to a standalone constant there is no context,
 * so `'pending_review'` widens to `string` and the object stops being assignable
 * to a filter. `offer.service.ts` masked that by casting its call sites `as any`;
 * annotating here means the mint can spread this constant without any such cast.
 * Those existing casts in `offer.service.ts` are now unnecessary, but removing
 * them is out of scope here.
 */
export const ACTIVE_OFFER_FILTER = {
  disabled: mongoose.trusted({ $ne: true }),
  status: mongoose.trusted({
    $nin: ['pending_review', 'rejected'] as OfferStatus[],
  }),
  partner_availability: mongoose.trusted({
    $ne: 'unavailable' as PartnerAvailability,
  }),
  // #2874: the partner does not allow cashback on this programme.
  ...CASHBACK_ALLOWED_CLAUSE,
};

/**
 * In-memory twin of `ACTIVE_OFFER_FILTER`: true exactly when a row would match
 * it. Keep the two in step. The go-live gates read it to tell whether a write
 * puts a row live, before the write runs (#3825).
 */
export function isActiveOffer(offer: {
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
}): boolean {
  return (
    offer.disabled !== true &&
    offer.status !== 'pending_review' &&
    offer.status !== 'rejected' &&
    offer.partner_availability !== 'unavailable' &&
    isCashbackAllowedOffer(offer)
  );
}

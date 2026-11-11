import mongoose from 'mongoose';
import { countryEligibilityClause } from 'src/utils/country';

import { CASHBACK_ALLOWED_CLAUSE } from './cashback-allowed';

/**
 * The customer catalogue's "live" rule. OfferService.findAll applies it to
 * every non-admin read, and GoGoTrack lists the same set, so what a member can
 * browse and what GoGoTrack offers never drift apart.
 */
export function customerLiveOfferClauses() {
  return {
    disabled: mongoose.trusted({ $ne: true }),
    // Hide pending/rejected offers from the customer app. Legacy Involve docs
    // default to `status: 'approved'` via the Offer schema, so they remain visible.
    status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
    partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
    // #2874: the partner does not allow cashback on this programme.
    ...CASHBACK_ALLOWED_CLAUSE,
  };
}

/** The live rule plus the catalogue's country eligibility (#1891, #728). */
export function customerLiveOfferFilter(country: string | null | undefined) {
  const countryClause = countryEligibilityClause(country);
  return countryClause
    ? { ...customerLiveOfferClauses(), $and: [countryClause] }
    : customerLiveOfferClauses();
}

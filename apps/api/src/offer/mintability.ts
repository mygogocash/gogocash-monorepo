/** Why an offer cannot mint a tracking link, or `'ok'`. Display-only. */
export type MintabilityReason =
  | 'ok'
  | 'no_provider_for_source'
  | 'disabled'
  | 'pending_review'
  | 'rejected'
  | 'partner_unavailable';

/**
 * `can_mint` is authoritative: it comes from MongoDB evaluating
 * `ACTIVE_OFFER_FILTER`, the same definition the mint's own query uses, ANDed
 * with the presence of a registered provider for the row's source.
 *
 * `reason` is advisory. The asymmetry is deliberate — a wrong reason mislabels a
 * badge that is still correctly shown, whereas a wrong boolean would hide the
 * badge entirely, which is the invisible-failure mode this exists to prevent.
 */
export type Mintability = { can_mint: boolean; reason: MintabilityReason };

/** The subset of an offer the reason mapping reads. */
export type MintabilityInput = {
  source?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
};

/**
 * Total: every input maps to some reason, `'ok'` included. An unrecognised or
 * absent `source` yields `'no_provider_for_source'` rather than throwing, so a
 * malformed row degrades to a visible warning instead of a 500 on the admin
 * list.
 *
 * Order is deliberate. `'no_provider_for_source'` ranks first because it is the
 * only cause an operator cannot fix by flipping a flag on this row — it needs a
 * managed integration attached. `'partner_unavailable'` ranks last because it is
 * partner-driven and self-heals on the next successful sync.
 *
 * A missing `status` is NOT pending: `ACTIVE_OFFER_FILTER` matches it with
 * `$nin`, which matches absent fields, so such a row is live and this must say
 * so or it contradicts the authoritative boolean.
 */
export function reasonFor(
  offer: MintabilityInput,
  hasProvider: boolean,
): MintabilityReason {
  if (!hasProvider) return 'no_provider_for_source';
  if (offer.disabled === true) return 'disabled';
  if (offer.status === 'pending_review') return 'pending_review';
  if (offer.status === 'rejected') return 'rejected';
  if (offer.partner_availability === 'unavailable') {
    return 'partner_unavailable';
  }
  return 'ok';
}

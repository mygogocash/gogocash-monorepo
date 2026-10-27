import { reviewedMerchantAuthorities } from '../affiliate/merchant-authorities';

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
/**
 * Which hostnames an offer's product URLs are checked against.
 *
 * `'preview_url_fallback'` means the offer has no usable `merchant_domains`.
 *
 * The NAME is now historical and the value is deliberately not renamed: it is a
 * published API value that `MintabilityBadge` reads, and churning it would break
 * the admin client for no gain. What changed underneath is the consequence.
 * Until #1516 such an offer authorized product URLs against the partner-supplied
 * `preview_url` (or, for Accesstrade, against nothing). The mint now authorizes
 * NOTHING at product level for any source — see `reviewedMerchantAuthorities`
 * for why an uncurated partner field must not be a routing authority.
 *
 * Still reported separately from `can_mint`, and still not a blocker: a general
 * click-out on such an offer mints normally, because authorities are only
 * consulted when the caller supplied a product URL. What it now means is
 * sharper than before — every product-level link on this offer is rejected, not
 * merely the ones whose host differs from the preview link. #3111: on
 * AccessTrade it also blocks general click-outs, which need a reviewed domain
 * for their member-tagged landing page; the admin "Needs merchant domains"
 * badge is the operator's signal for that too.
 *
 * #1835 measured this as the state of ALL 262 production offers; the reviewed
 * backfill has since brought that to zero, so today this value marks a newly
 * synced offer awaiting review rather than the catalogue-wide default.
 */
export type ProductAuthority = 'reviewed' | 'preview_url_fallback';

export type Mintability = {
  can_mint: boolean;
  reason: MintabilityReason;
  product_authority: ProductAuthority;
};

/** The subset of an offer the product-authority derivation reads. */
export type ProductAuthorityInput = {
  merchant_domains?: string[];
  preview_url?: string;
  source?: unknown;
};

/**
 * Derived from `reviewedMerchantAuthorities` — the SAME function the mint calls
 * — rather than re-checking `merchant_domains` here.
 *
 * That is the whole point. A second implementation would drift from the first,
 * and the drift would be invisible in exactly the direction that hurts: the
 * badge would report an offer as configured while the mint threw its entries
 * away and rejected the member's URL. #1516 is that bug, one layer down.
 */
export function productAuthorityFor(
  offer: ProductAuthorityInput,
): ProductAuthority {
  const { fellBack } = reviewedMerchantAuthorities(
    offer.source as Parameters<typeof reviewedMerchantAuthorities>[0],
    {
      merchant_domains: offer.merchant_domains,
      preview_url: offer.preview_url ?? '',
    } as Parameters<typeof reviewedMerchantAuthorities>[1],
  );
  return fellBack ? 'preview_url_fallback' : 'reviewed';
}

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
 * hidden by the partner, by the mint circuit or by an admin. It returns only
 * through the auto-return, for a hide that saved a reason (the partner lists it
 * again, its link opens the shop and it passes the go-live checks), or through
 * an admin un-hide.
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

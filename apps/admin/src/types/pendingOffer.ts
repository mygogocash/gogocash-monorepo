import type { Offer } from "@/types/api";

/**
 * An offer awaiting admin review, as rendered by the pending-review screens.
 *
 * `submitted_at` is a view concern rather than a stored field: the API returns the
 * offer's `createdAt`, and these screens want one normalised ISO string to format.
 * Kept as its own type (previously it lived in the deleted mock fixture module) so
 * the review components do not depend on where the row came from.
 */
export type PendingOfferRow = Offer & { submitted_at: string };

/** Normalise an API offer into the row shape the review screens render. */
export function toPendingOfferRow(offer: Offer): PendingOfferRow {
  const created =
    (offer as { createdAt?: string; created_at?: string }).createdAt ??
    (offer as { createdAt?: string; created_at?: string }).created_at ??
    "";
  return {
    ...offer,
    offer_name:
      offer.offer_name?.trim() || offer.partner_display_name?.trim() || "",
    submitted_at: created,
  };
}

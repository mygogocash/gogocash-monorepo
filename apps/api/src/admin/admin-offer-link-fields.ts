/**
 * The three link fields an admin edit must move together (#1516).
 *
 * `create` writes `tracking_link`, `preview_url` and `directory_page` from one
 * URL, so a new offer's three fields agree. `updateOffer` moved only
 * `tracking_link`, so the first admin edit silently split them — and
 * `preview_url` is not decoration. `reviewedMerchantAuthorities` falls back to it
 * when a row has no `merchant_domains`, and the mint path selects it, so a stale
 * `preview_url` authorizes and routes to a stale destination while the operator
 * sees their edit saved and sticking.
 *
 * WHY A SHARED HELPER. `updateOfferLegacy` and `updateOfferWithIntegrity` build
 * their update documents separately and identically, which is exactly how
 * `tracking_link` came to be moved in both while `preview_url` was moved in
 * neither. One helper means the next link-shaped field cannot be added to one
 * path and forgotten in the other.
 *
 * WHY ONLY ON A REAL EDIT. Both callers fall back to `offer.tracking_link` when
 * the payload omits it, so a partial save — media, T&C, display tags — still
 * writes a `tracking_link`. Mirroring on every save would let an unrelated edit
 * retroactively overwrite a `preview_url` that legitimately differs, which is a
 * different bug in the opposite direction. The mirror fires only when the admin
 * actually supplies a link.
 */

export type AdminOfferLinkFields = {
  tracking_link?: string;
  preview_url?: string;
  directory_page?: string;
};

/**
 * Resolve the link fields for one admin offer update.
 *
 * Returns `tracking_link` always — both callers already persist it
 * unconditionally and rely on the stored-value fallback — and adds
 * `preview_url` / `directory_page` only when this save carries an
 * operator-authored link.
 */
export function resolveAdminOfferLinkFields(
  offer: {
    tracking_link?: unknown;
    preview_url?: unknown;
    directory_page?: unknown;
  },
  updateData: { tracking_link?: unknown },
): AdminOfferLinkFields {
  const storedTrackingLink =
    typeof offer.tracking_link === 'string' ? offer.tracking_link : undefined;
  const edited =
    typeof updateData.tracking_link === 'string' &&
    updateData.tracking_link.trim()
      ? updateData.tracking_link.trim()
      : null;

  if (!edited) {
    return { tracking_link: storedTrackingLink };
  }

  // The operator authored this link, so it becomes the single source for all
  // three fields — the same shape `create` writes on day one.
  return {
    tracking_link: edited,
    preview_url: edited,
    directory_page: edited,
  };
}

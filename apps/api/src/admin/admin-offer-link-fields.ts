/**
 * Which link fields an admin offer edit may write — and, more importantly, which
 * it must not (#1516).
 *
 * THE ANSWER IS: `tracking_link` ONLY. This module exists to make that explicit
 * and to stop it being "fixed" again.
 *
 * #1516 reported that `create` writes `tracking_link`, `preview_url` and
 * `directory_page` from one URL while `updateOffer` moves only `tracking_link`,
 * and proposed mirroring all three on edit. That was implemented (#1833) and is
 * WRONG for every row in production. Measured on 2026-08-15:
 *
 *   - 198 managed offers: `tracking_link` hosts are affiliate networks
 *     (invl.me, invl.us, miniurl.app) and `preview_url` hosts are merchant
 *     storefronts (shopee.co.id, tiktok.com, shein.com, traveloka.com).
 *   - 64 non-managed offers: 0 of 64 had all three fields equal.
 *
 * They are different things, not a field that drifted. Mirroring would replace a
 * merchant storefront with an affiliate redirect on every edit — and because
 * `reviewedMerchantAuthorities` falls back to `preview_url` when a row has no
 * `merchant_domains`, that hands MERCHANT AUTHORITY to the affiliate network on
 * the exact field the mint routes against. Strictly worse than the reported bug.
 *
 * The real #1516 defect — a managed resync reverting an operator's link — is
 * fixed on the sync side instead: `preview_url` is seeded via `$setOnInsert` and
 * never `$set` over an existing row (see `affiliate-commercial-sync.ts`).
 *
 * If `preview_url` should stop being a routing authority at all, that is a change
 * to `reviewedMerchantAuthorities`, not to what an admin edit writes.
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

  // An admin edit moves `tracking_link` and NOTHING ELSE. See the mirror
  // post-mortem above: copying it onto preview_url would replace a merchant
  // storefront with an affiliate redirect and hand merchant authority to the
  // network.
  return { tracking_link: edited ?? storedTrackingLink };
}

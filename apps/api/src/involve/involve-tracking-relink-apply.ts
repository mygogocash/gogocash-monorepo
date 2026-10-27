import type { ClientSession, Types } from 'mongoose';

import { PARTNER_HIDDEN_CLEARED } from 'src/affiliate/catalogue-visibility';

import {
  buildInPlaceInvolveTrackingRelinkPatch,
  findUniqueInvolveTrackingReplacement,
  type InvolveTrackingFeedRow,
  type InvolveTrackingRelinkPatch,
} from './involve-tracking-identity-relink';

export type RelinkCatalogRow = {
  _id: Types.ObjectId;
  offer_id?: number;
  offer_name?: string;
  preview_url?: string;
  tracking_link?: string;
  provider_offer_id?: number;
  provider_merchant_id?: number;
  /** Read by the go-live gate of the admin relink scan (#3825). */
  disabled?: boolean;
  status?: string;
  partner_availability?: string;
  cashback_allowed?: boolean | null;
  commission_store?: number | null;
  product_type?: unknown;
};

type OfferWriter = {
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { session?: ClientSession },
  ) => Promise<unknown>;
};

/**
 * Unique-match Class A retarget. Never GETs. Monthly persist passes the
 * integrity session; admin relink-scan does not.
 *
 * `mayRevive` (#3825) decides whether the write may also set
 * `partner_availability: 'available'`. When it resolves false the link is still
 * repaired, the row keeps its availability, and the provider id is still
 * claimed. Without it the write revives the row, as before. Any write that
 * revives also clears the saved hide reason (#4108).
 */
export async function relinkMissingInvolveTrackingIdentities(
  offerModel: OfferWriter,
  rows: readonly RelinkCatalogRow[],
  feed: readonly InvolveTrackingFeedRow[],
  now: Date,
  session?: ClientSession,
  mayRevive?: (
    row: RelinkCatalogRow,
    patch: InvolveTrackingRelinkPatch,
  ) => Promise<boolean>,
): Promise<Set<number>> {
  const claimedFeedOfferIds = new Set<number>();
  const writeOptions = session ? { session } : undefined;
  for (const row of rows) {
    const catalogId = Number(row.offer_id);
    const alreadyInFeed =
      Number.isFinite(catalogId) &&
      catalogId > 0 &&
      feed.some((item) => Number(item.offer_id) === catalogId);
    if (alreadyInFeed) continue;
    const bound = Number(row.provider_offer_id);
    if (
      Number.isFinite(bound) &&
      bound > 0 &&
      feed.some((item) => Number(item.offer_id) === bound)
    ) {
      claimedFeedOfferIds.add(bound);
      continue;
    }
    const replacement = findUniqueInvolveTrackingReplacement(row, feed);
    if (!replacement) continue;
    const patch = buildInPlaceInvolveTrackingRelinkPatch(replacement, now);
    if (!patch) continue;
    const set: Partial<InvolveTrackingRelinkPatch> = { ...patch };
    if (mayRevive && !(await mayRevive(row, patch))) {
      delete set.partner_availability;
    }
    // A write that revives the row also clears its saved hide reason (#4108).
    const setFields =
      set.partner_availability === 'available'
        ? { ...set, ...PARTNER_HIDDEN_CLEARED }
        : set;
    await offerModel.updateOne(
      { _id: row._id },
      { $set: setFields },
      writeOptions,
    );
    claimedFeedOfferIds.add(patch.provider_offer_id);
  }
  return claimedFeedOfferIds;
}

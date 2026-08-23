import type { ClientSession, Types } from 'mongoose';

import {
  buildInPlaceInvolveTrackingRelinkPatch,
  findUniqueInvolveTrackingReplacement,
  type InvolveTrackingFeedRow,
} from './involve-tracking-identity-relink';

export type RelinkCatalogRow = {
  _id: Types.ObjectId;
  offer_id?: number;
  offer_name?: string;
  preview_url?: string;
  tracking_link?: string;
  provider_offer_id?: number;
  provider_merchant_id?: number;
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
 */
export async function relinkMissingInvolveTrackingIdentities(
  offerModel: OfferWriter,
  rows: readonly RelinkCatalogRow[],
  feed: readonly InvolveTrackingFeedRow[],
  now: Date,
  session?: ClientSession,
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
    await offerModel.updateOne({ _id: row._id }, { $set: patch }, writeOptions);
    claimedFeedOfferIds.add(patch.provider_offer_id);
  }
  return claimedFeedOfferIds;
}

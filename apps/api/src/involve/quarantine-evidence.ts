/**
 * Click evidence behind one `unmatched_attribution` quarantine (#1874, #2889).
 *
 * Moved out of `scripts/review-quarantined-attribution.ts` so the review script
 * and the admin Held-conversions screen bucket rows with ONE implementation.
 * The buckets and what they can and cannot prove are documented in that
 * script's header; in short:
 *
 *   same_offer              the member minted a deeplink for THIS offer.
 *   same_brand_other_offer  a deeplink for a sibling offer of the same brand.
 *   other_brand_only        click-outs to other brands only.
 *   no_deeplink             no recorded click-out for any brand.
 *   no_user                 the row names no member at all.
 *
 * Evidence informs the operator's decision. It never decides it: absence of a
 * deeplink is expected for a legitimate pre-#711 Xtra purchase.
 */

import { Types } from 'mongoose';

export type QuarantineEvidenceBucket =
  | 'same_offer'
  | 'same_brand_other_offer'
  | 'other_brand_only'
  | 'no_deeplink'
  | 'no_user';

export const QUARANTINE_EVIDENCE_BUCKETS: readonly QuarantineEvidenceBucket[] =
  [
    'same_offer',
    'same_brand_other_offer',
    'other_brand_only',
    'no_deeplink',
    'no_user',
  ];

/** Minimal read surface of a native Mongo collection. */
export type QuarantineEvidenceCollection = {
  find(
    filter: Record<string, unknown>,
    options?: { projection?: Record<string, 0 | 1> },
  ): { toArray(): Promise<Record<string, unknown>[]> };
};

export type QuarantineEvidenceLookups = {
  /**
   * Every deeplink the member (any id form) minted: its offer_id and its
   * clicks (#5185). Each click adds an entry to the link's `click_date`; a
   * link that records none counts once, since it was minted on a click.
   */
  linkedOffers(
    candidateUserIds: unknown[],
  ): Promise<Array<{ offer_id: unknown; clicks: number }>>;
  /** brand_id per offer_id, for the given offers. */
  offerBrands(
    offerIds: unknown[],
  ): Promise<Array<{ offer_id: unknown; brand_id: unknown }>>;
};

/** #5185: the Held page's click counts, from the read that buckets the row. */
export type QuarantineClicks = {
  /** Clicks on the member's links for the row's offer. */
  this_shop_clicks: number;
  /** Clicks on the member's links for every other offer. */
  other_clicks: number;
};

/** The bucket, and the click counts (null when the row names no member). */
export type QuarantineEvidence = {
  bucket: QuarantineEvidenceBucket;
  clicks: QuarantineClicks | null;
};

/** Last 6 of an id — enough to look up, not enough to identify. */
export function maskQuarantineRef(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

/**
 * The member behind a quarantined row: `user_id` when ingest resolved one,
 * otherwise the `user_id:<hex>` tag the network echoes back on `aff_sub1`.
 */
export function resolveQuarantineUserId(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): string | null {
  if (row.user_id) return String(row.user_id);
  const match = /user_id[:=]([0-9a-fA-F]{24})/.exec(String(row.aff_sub1 ?? ''));
  return match ? match[1] : null;
}

export function collectionQuarantineEvidenceLookups(collections: {
  deeplinks: QuarantineEvidenceCollection;
  offers: QuarantineEvidenceCollection;
}): QuarantineEvidenceLookups {
  return {
    async linkedOffers(candidateUserIds) {
      const links = await collections.deeplinks
        .find(
          {
            $or: [
              { user_id: { $in: candidateUserIds } },
              { owner_id: { $in: candidateUserIds } },
            ],
          },
          { projection: { offer_id: 1, click_date: 1 } },
        )
        .toArray();
      return links.map((link) => ({
        offer_id: link.offer_id,
        clicks:
          Array.isArray(link.click_date) && link.click_date.length > 0
            ? link.click_date.length
            : 1,
      }));
    },
    async offerBrands(offerIds) {
      const rows = await collections.offers
        .find(
          { offer_id: { $in: offerIds } },
          { projection: { offer_id: 1, brand_id: 1 } },
        )
        .toArray();
      return rows.map((row) => ({
        offer_id: row.offer_id,
        brand_id: row.brand_id,
      }));
    },
  };
}

export async function classifyQuarantineEvidence(
  row: { offer_id?: unknown; user_id?: unknown; aff_sub1?: unknown },
  lookups: QuarantineEvidenceLookups,
): Promise<QuarantineEvidenceBucket> {
  return (await readQuarantineEvidence(row, lookups)).bucket;
}

/**
 * The bucket and the click counts (#5185) from ONE read of the member's
 * links, so the Held page's click proof and its evidence always agree.
 */
export async function readQuarantineEvidence(
  row: { offer_id?: unknown; user_id?: unknown; aff_sub1?: unknown },
  lookups: QuarantineEvidenceLookups,
): Promise<QuarantineEvidence> {
  const userId = resolveQuarantineUserId(row);
  if (!userId) return { bucket: 'no_user', clicks: null };

  const candidateIds: unknown[] = [userId];
  if (Types.ObjectId.isValid(userId) && /^[0-9a-fA-F]{24}$/.test(userId)) {
    candidateIds.push(new Types.ObjectId(userId));
  }

  const links = await lookups.linkedOffers(candidateIds);
  const clicks: QuarantineClicks = { this_shop_clicks: 0, other_clicks: 0 };
  for (const link of links) {
    if (String(link.offer_id) === String(row.offer_id)) {
      clicks.this_shop_clicks += link.clicks;
    } else {
      clicks.other_clicks += link.clicks;
    }
  }
  const linkedOfferIds = links.map((link) => link.offer_id);
  if (linkedOfferIds.length === 0) return { bucket: 'no_deeplink', clicks };
  if (linkedOfferIds.some((id) => String(id) === String(row.offer_id))) {
    return { bucket: 'same_offer', clicks };
  }

  const distinct = [...new Set(linkedOfferIds.map((id) => String(id)))].map(
    (id) => linkedOfferIds.find((candidate) => String(candidate) === id),
  );
  const brands = await lookups.offerBrands([row.offer_id, ...distinct]);
  const convertingBrand = brands.find(
    (offer) => String(offer.offer_id) === String(row.offer_id),
  )?.brand_id;
  const sameBrand =
    convertingBrand != null &&
    brands.some(
      (offer) =>
        String(offer.offer_id) !== String(row.offer_id) &&
        offer.brand_id != null &&
        String(offer.brand_id) === String(convertingBrand),
    );
  return {
    bucket: sameBrand ? 'same_brand_other_offer' : 'other_brand_only',
    clicks,
  };
}

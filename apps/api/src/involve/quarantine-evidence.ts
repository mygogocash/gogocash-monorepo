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

import mongoose, { Types } from 'mongoose';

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
   * Every deeplink the member (any id form) minted, with its id (#5185) and,
   * when the lookups read clicks, when each one was clicked.
   */
  linkedOffers(candidateUserIds: unknown[]): Promise<QuarantineLink[]>;
  /** brand_id per offer_id, for the given offers. */
  offerBrands(
    offerIds: unknown[],
  ): Promise<Array<{ offer_id: unknown; brand_id: unknown }>>;
};

/**
 * #5185: one of the member's links. `clickTimes` holds one time per click:
 * each `click_date` entry, or the link's mint time when it records none (a
 * link is minted on a click). A time that is not a date is left out. Empty
 * when the lookups do not read clicks.
 */
export type QuarantineLink = {
  id: string;
  offer_id: unknown;
  clickTimes: Date[];
};

/** The bucket, and the member's links (null when the row names no member). */
export type QuarantineEvidence = {
  bucket: QuarantineEvidenceBucket;
  links: QuarantineLink[] | null;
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

/** #5185: when each click on a stored link happened (see QuarantineLink). */
function clickTimesOf(link: Record<string, unknown>): Date[] {
  const recorded: unknown[] = Array.isArray(link.click_date)
    ? link.click_date
    : [];
  return (recorded.length > 0 ? recorded : [link.createdAt])
    .map((at) =>
      at instanceof Date ? at : typeof at === 'string' ? new Date(at) : null,
    )
    .filter((at): at is Date => at !== null && Number.isFinite(at.getTime()));
}

export function collectionQuarantineEvidenceLookups(
  collections: {
    deeplinks: QuarantineEvidenceCollection;
    offers: QuarantineEvidenceCollection;
  },
  /**
   * #5185: `clicks` also reads when each link was clicked, for the Held
   * page's click proof. Without it the read asks for offer ids only.
   */
  options: { clicks?: boolean } = {},
): QuarantineEvidenceLookups {
  return {
    async linkedOffers(candidateUserIds) {
      const links = await collections.deeplinks
        .find(
          {
            $or: [
              { user_id: mongoose.trusted({ $in: candidateUserIds }) },
              { owner_id: mongoose.trusted({ $in: candidateUserIds }) },
            ],
          },
          {
            projection: options.clicks
              ? { offer_id: 1, click_date: 1, createdAt: 1 }
              : { offer_id: 1 },
          },
        )
        .toArray();
      return links.map((link) => ({
        id: String(link._id),
        offer_id: link.offer_id,
        clickTimes: options.clicks ? clickTimesOf(link) : [],
      }));
    },
    async offerBrands(offerIds) {
      const rows = await collections.offers
        .find(
          { offer_id: mongoose.trusted({ $in: offerIds }) },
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
 * The bucket and the member's links (#5185) from ONE read of them, so the
 * Held page counts its clicks on the very links the evidence reads.
 */
export async function readQuarantineEvidence(
  row: { offer_id?: unknown; user_id?: unknown; aff_sub1?: unknown },
  lookups: QuarantineEvidenceLookups,
): Promise<QuarantineEvidence> {
  const userId = resolveQuarantineUserId(row);
  if (!userId) return { bucket: 'no_user', links: null };

  const candidateIds: unknown[] = [userId];
  if (Types.ObjectId.isValid(userId) && /^[0-9a-fA-F]{24}$/.test(userId)) {
    candidateIds.push(new Types.ObjectId(userId));
  }

  const links = await lookups.linkedOffers(candidateIds);
  const linkedOfferIds = links.map((link) => link.offer_id);
  if (linkedOfferIds.length === 0) return { bucket: 'no_deeplink', links };
  if (linkedOfferIds.some((id) => String(id) === String(row.offer_id))) {
    return { bucket: 'same_offer', links };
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
    links,
  };
}

/**
 * #5185: the clicks on `links` from `from` to `to`, both included, split into
 * the order's own shop and every other link. `isThisShop` is the hold's shop
 * rule, which the caller supplies; it is never the bucket's offer-id test.
 */
export function countQuarantineClicks(
  links: readonly QuarantineLink[],
  isThisShop: (link: QuarantineLink) => boolean,
  from: Date,
  to: Date,
): { this_shop_clicks: number; other_clicks: number } {
  const counts = { this_shop_clicks: 0, other_clicks: 0 };
  for (const link of links) {
    const clicks = link.clickTimes.filter(
      (at) => at.getTime() >= from.getTime() && at.getTime() <= to.getTime(),
    ).length;
    if (isThisShop(link)) {
      counts.this_shop_clicks += clicks;
    } else {
      counts.other_clicks += clicks;
    }
  }
  return counts;
}

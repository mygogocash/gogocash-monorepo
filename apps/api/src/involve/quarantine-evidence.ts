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
  /** offer_id of every deeplink the member (any id form) minted. */
  linkedOfferIds(candidateUserIds: unknown[]): Promise<unknown[]>;
  /** brand_id per offer_id, for the given offers. */
  offerBrands(
    offerIds: unknown[],
  ): Promise<Array<{ offer_id: unknown; brand_id: unknown }>>;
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
    async linkedOfferIds(candidateUserIds) {
      const links = await collections.deeplinks
        .find(
          {
            $or: [
              { user_id: { $in: candidateUserIds } },
              { owner_id: { $in: candidateUserIds } },
            ],
          },
          { projection: { offer_id: 1 } },
        )
        .toArray();
      return links.map((link) => link.offer_id);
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
  const userId = resolveQuarantineUserId(row);
  if (!userId) return 'no_user';

  const candidateIds: unknown[] = [userId];
  if (Types.ObjectId.isValid(userId) && /^[0-9a-fA-F]{24}$/.test(userId)) {
    candidateIds.push(new Types.ObjectId(userId));
  }

  const linkedOfferIds = await lookups.linkedOfferIds(candidateIds);
  if (linkedOfferIds.length === 0) return 'no_deeplink';
  if (linkedOfferIds.some((id) => String(id) === String(row.offer_id))) {
    return 'same_offer';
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
  return sameBrand ? 'same_brand_other_offer' : 'other_brand_only';
}

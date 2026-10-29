import type { Model, Types } from 'mongoose';

import {
  offerTermsOf,
  type OfferTerms,
} from '../withdraw/brand-terms-versions';
import type { BrandTermsVersion } from '../withdraw/schemas/brand-terms-version.schema';

/**
 * #3106: one brand's terms history for the admin brand page: every save that
 * moved its Max cap or member rate (`brand_terms_versions`, scope `offer`),
 * newest first, with when it took effect, the values before and after, and
 * who saved it. Read only.
 *
 * The read matches the key the purchase stamp joins on
 * (`loadTermsReplacedAfter`): the offer's `source ?? 'involve'` and its
 * `offer_id` (null when the offer has no numeric one), exactly as
 * `offerTermsVersionRecord` writes them, so the read uses the collection's
 * index. That key is not unique: an offer stored without a source and an
 * 'involve' offer with the same `offer_id` share it, and so do all offers
 * without a numeric `offer_id`. The offer's `_id`, which every offer version
 * carries as `offer_ref`, narrows the read to this offer's own history.
 */

/** The newest versions one page lists; `total` says how many there are. */
const OFFER_TERMS_HISTORY_LIMIT = 50;

export interface OfferTermsHistoryEntry {
  id: string;
  /** When the version took effect (the save time), ISO; null when unreadable. */
  effective_from: string | null;
  actor: { id: string | null; label: string | null; role: string | null };
  before: OfferTerms;
  after: OfferTerms;
}

export interface OfferTermsHistory {
  data: OfferTermsHistoryEntry[];
  /** Every version recorded for the offer; `data` holds the newest 50. */
  total: number;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function isoOrNull(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function toOfferTermsHistoryEntry(
  row: Record<string, unknown>,
): OfferTermsHistoryEntry {
  return {
    id: String(row._id),
    effective_from: isoOrNull(row.effective_from),
    actor: {
      id: textOrNull(row.actor_id),
      label: textOrNull(row.actor_label),
      role: textOrNull(row.actor_role),
    },
    before: offerTermsOf(row.before),
    after: offerTermsOf(row.after),
  };
}

/**
 * The offer's versions, newest first (ties newest `_id` first), at most 50,
 * and how many there are. An offer without a numeric `offer_id` is read under
 * a null `offer_id`, because `offerTermsVersionRecord` records its saves that
 * way, with the offer's `_id` as `offer_ref`.
 */
export async function listOfferTermsHistory(
  model: Pick<Model<BrandTermsVersion>, 'find' | 'countDocuments'>,
  offer: { _id: Types.ObjectId; source?: unknown; offer_id?: unknown },
): Promise<OfferTermsHistory> {
  const offerId = offer.offer_id;
  const filter = {
    scope: 'offer' as const,
    offer_source: String(offer.source ?? 'involve'),
    offer_id:
      typeof offerId === 'number' && Number.isFinite(offerId) ? offerId : null,
    offer_ref: offer._id,
  };
  const [rows, total] = await Promise.all([
    model
      .find(filter)
      .sort({ effective_from: -1, _id: -1 })
      .limit(OFFER_TERMS_HISTORY_LIMIT)
      .lean(),
    model.countDocuments(filter),
  ]);
  return {
    data: (rows as unknown as Record<string, unknown>[]).map(
      toOfferTermsHistoryEntry,
    ),
    total,
  };
}

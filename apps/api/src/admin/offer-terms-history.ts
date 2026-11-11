import mongoose from 'mongoose';
import type { Model, Types } from 'mongoose';

import {
  offerTermsOf,
  type OfferTerms,
} from '../withdraw/brand-terms-versions';
import { cutMoney2 } from '../withdraw/cut-money';
import type { BrandTermsVersion } from '../withdraw/schemas/brand-terms-version.schema';

/**
 * #3106: one brand's terms history for the admin brand page: every save that
 * moved its Max cap or member rate (`brand_terms_versions`, scope `offer`) in
 * a way the card shows, newest first, with when it took effect, the values
 * before and after, and who saved it. A recorded none-to-0 (or cut-same)
 * version stays in the collection for the purchase stamp and is left out of
 * this list and its `total` (#4554). Read only.
 *
 * The read matches the key the purchase stamp joins on
 * (`loadTermsReplacedAfter`): the offer's `source ?? 'involve'` and its
 * `offer_id` (null when the offer has no numeric one), as
 * `offerTermsVersionRecord` writes them, so the read uses the collection's
 * index. That key is not unique: an offer stored without a source and an
 * 'involve' offer with the same `offer_id` share it, and so do all offers
 * without a numeric `offer_id`. The offer's `_id`, which every offer version
 * carries as `offer_ref`, narrows the read to this offer's own history. A
 * numeric string `offer_id` is written two ways: the admin save reads the offer
 * through the Offer schema and writes the number, the brand save reads the raw
 * document and writes null, so the read takes both keys.
 */

/** Page size for listed changes; `total` is how many listed versions exist. */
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
  /** Listed changes for the offer (not hidden none-to-0); `data` is the newest 50. */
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
 * The number an admin save records for a stored `offer_id`. The admin save
 * reads the offer through the Offer schema, so Mongoose's Number cast runs
 * first (a numeric string becomes its number, '' becomes null), and
 * `offerTermsVersionRecord` keeps only a finite number.
 */
function recordedOfferIdOf(stored: unknown): number | null {
  const cast =
    typeof stored === 'string' && stored !== '' ? Number(stored) : stored;
  return typeof cast === 'number' && Number.isFinite(cast) ? cast : null;
}

/**
 * The `offer_id` to read for a stored one. A numeric string was written two
 * ways: as its number by the admin save, and as null by the brand save, which
 * reads the raw document. Both keys are read, so neither save's version goes
 * missing, and `offer_ref` keeps them to this offer.
 */
function offerIdKeyOf(
  stored: unknown,
): number | null | { $in: (number | null)[] } {
  const recorded = recordedOfferIdOf(stored);
  return typeof stored === 'string' && recorded !== null
    ? mongoose.trusted({ $in: [recorded, null] })
    : recorded;
}

/**
 * How the brand card reads a Max cap: above 0 is On, cut to 2 decimals;
 * 0, below 0, or none is Off (#4110).
 */
function listedMaxCap(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? cutMoney2(value)
    : null;
}

/**
 * How the brand card reads a member rate: above 0 is set, cut to 2 decimals;
 * 0, below 0, or none is Not set (#3129).
 */
function listedMemberRate(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? cutMoney2(value)
    : null;
}

/**
 * Whether the card would list this version: at least one term reads
 * differently before and after. A none-to-0 Max cap or member rate, or a
 * move that only lives past 2 decimals, does not list.
 */
function offerTermsHistoryShows(
  before: OfferTerms,
  after: OfferTerms,
): boolean {
  return (
    listedMaxCap(before.max_cap) !== listedMaxCap(after.max_cap) ||
    listedMemberRate(before.member_rate) !== listedMemberRate(after.member_rate)
  );
}

/**
 * #5438 slice 3, review round 3, M1: a version saved before #5438 slice 2
 * recorded no caps' currency on either side. The currency in force before a
 * version is the one it recorded as `before.cap_currency`, so a side with
 * none reads the nearest newer version's recorded `before.cap_currency`. With
 * no newer record the side stays null and the card prints the amount with no
 * code: never the program's currency now, which a partner sync may have moved
 * since. A side a version recorded is never replaced. Takes every version,
 * listed or not, newest first.
 */
function withCapCurrencyFilled(
  entries: readonly OfferTermsHistoryEntry[],
): OfferTermsHistoryEntry[] {
  let newerBefore: OfferTerms['cap_currency'] = null;
  return entries.map((entry) => {
    const filled = {
      ...entry,
      before: {
        ...entry.before,
        cap_currency: entry.before.cap_currency ?? newerBefore,
      },
      after: {
        ...entry.after,
        cap_currency: entry.after.cap_currency ?? newerBefore,
      },
    };
    newerBefore = entry.before.cap_currency ?? newerBefore;
    return filled;
  });
}

/**
 * The offer's listed versions, newest first (ties newest `_id` first), at
 * most 50, and how many listed versions there are. Reads one offer's history
 * without a pre-filter limit so a hidden none-to-0 row cannot fill the page
 * or the total. The `offer_id` keys are the ones `offerIdKeyOf` gives for
 * the stored id, and the offer's `_id` is the `offer_ref`.
 */
export async function listOfferTermsHistory(
  model: Pick<Model<BrandTermsVersion>, 'find'>,
  offer: { _id: Types.ObjectId; source?: unknown; offer_id?: unknown },
): Promise<OfferTermsHistory> {
  const filter = {
    scope: 'offer' as const,
    offer_source: String(offer.source ?? 'involve'),
    offer_id: offerIdKeyOf(offer.offer_id),
    offer_ref: offer._id,
  };
  const rows = await model
    .find(filter)
    .sort({ effective_from: -1, _id: -1 })
    .lean();
  const shown = withCapCurrencyFilled(
    (rows as unknown as Record<string, unknown>[]).map(
      toOfferTermsHistoryEntry,
    ),
  ).filter((entry) => offerTermsHistoryShows(entry.before, entry.after));
  return {
    data: shown.slice(0, OFFER_TERMS_HISTORY_LIMIT),
    total: shown.length,
  };
}

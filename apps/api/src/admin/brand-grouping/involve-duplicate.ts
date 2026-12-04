import type { ClientSession, Types } from 'mongoose';

/**
 * #5549: one Involve campaign can be stored twice: the synced row
 * (`source: 'involve'`) and a legacy row with no source, both with the
 * campaign's `offer_id` (the unique `{ source, offer_id }` index allows one
 * of each). Find, the brand match and the join read them as one campaign.
 *
 * Rule: the two rows are never in two different brands. Grouping and Attach
 * refuse to put a row in a brand while its duplicate row is in another
 * brand; the join already refuses a campaign any of whose rows is in a brand.
 * Refusing was chosen over moving both rows together: putting the legacy
 * row in a brand would make it one of the brand's links (counted, shown and
 * able to become a country's main link), which customers would feel.
 */

/**
 * Who sends the reads and writes (#6402 Part 39): the admin brand grouping
 * sends them from its adapter (`MongoBrandGroupingAdapter`), with the filter
 * and the decisions below. `rowsSplitFromDuplicate` and
 * `holdInvolveDuplicates` still take an offer model only because
 * `brand.service.ts` (Attach, founder-locked, #6464) calls them with its own;
 * they go when that call moves behind the brand module's port.
 *
 * brand.service injects `Model<OfferDocument>`. Mongoose 9.11's projection
 * generics made model types invariant, so this is only the chain these
 * helpers use: find, select, session, lean, exec, and an updatedAt touch.
 */
type InvolveOfferQuery = {
  select(fields: string): InvolveOfferQuery;
  session(session: ClientSession | null): InvolveOfferQuery;
  lean(): InvolveOfferQuery;
  exec(): Promise<unknown>;
};

type InvolveOfferModel = {
  find(filter: Record<string, unknown>): InvolveOfferQuery;
  updateOne(
    filter: Record<string, unknown>,
    update: { $set: { updatedAt: Date } },
    options?: { session: ClientSession },
  ): PromiseLike<{ matchedCount: number }>;
};

/** An offer row as these checks read it. */
export type InvolveRow = {
  _id: Types.ObjectId | string;
  source?: unknown;
  offer_id?: unknown;
};

/** The rows Involve's campaign rows can carry as `source`. */
const INVOLVE_SOURCES = ['involve', null];

/** The campaign id when the row is an Involve campaign row; else null. */
function involveCampaignId(row: InvolveRow): number | null {
  const isInvolve =
    row.source === 'involve' || row.source === null || row.source === undefined;
  if (!isInvolve) return null;
  const id = Number(row.offer_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The other Involve rows of the same campaigns as `rows`, leaving out
 * `rows` themselves (a row moved with its duplicate is not split from it).
 * Null when none of `rows` is an Involve campaign row.
 */
export function involveDuplicateFilter(
  rows: readonly InvolveRow[],
): Record<string, unknown> | null {
  const ids = [
    ...new Set(
      rows.map(involveCampaignId).filter((id): id is number => id !== null),
    ),
  ];
  if (ids.length === 0) return null;
  return {
    source: { $in: INVOLVE_SOURCES },
    offer_id: { $in: ids },
    _id: { $nin: rows.map((row) => row._id) },
  };
}

/**
 * The ids of `rows` whose duplicate row is in a brand other than
 * `brandId` (any brand when `brandId` is null). Read only: the preview's
 * blocker. Apply and Attach then hold the duplicates in their write unit
 * (`holdInvolveDuplicates`).
 */
export async function rowsSplitFromDuplicate(
  offerModel: InvolveOfferModel,
  rows: readonly InvolveRow[],
  brandId: Types.ObjectId | string | null,
): Promise<Set<string>> {
  const filter = involveDuplicateFilter(rows);
  if (!filter) return new Set();
  const duplicates = (await offerModel
    .find(filter)
    .select('offer_id brand_id')
    .lean()
    .exec()) as unknown as InvolveDuplicateRead[];
  return rowsSplitFromDuplicateOf(rows, duplicates, brandId);
}

/**
 * #6402 Part 39: the decision of `rowsSplitFromDuplicate`. The ids of
 * `rows` whose duplicate is in a brand other than `brandId` (any brand when
 * `brandId` is null). `duplicates` are the rows `involveDuplicateFilter(rows)`
 * found, read as `offer_id brand_id`; the read itself is the caller's.
 */
export function rowsSplitFromDuplicateOf(
  rows: readonly InvolveRow[],
  duplicates: readonly InvolveDuplicateRead[],
  brandId: Types.ObjectId | string | null,
): Set<string> {
  const held = new Set(
    duplicates
      .filter(
        (row) =>
          row.brand_id !== undefined &&
          row.brand_id !== null &&
          (brandId === null || String(row.brand_id) !== String(brandId)),
      )
      .map((row) => Number(row.offer_id)),
  );
  return new Set(
    rows
      .filter((row) => {
        const id = involveCampaignId(row);
        return id !== null && held.has(id);
      })
      .map((row) => String(row._id)),
  );
}

/**
 * Holds every duplicate row of `rows` for `brandId` in the caller's write
 * unit: a write that matches only while the duplicate is in no brand or in
 * `brandId`. Writing it, not just reading it, makes a racing grouping,
 * Attach or join of the duplicate conflict with this unit, so the campaign
 * is never split. Only `updatedAt` changes. False when a duplicate is held
 * by another brand (nothing is written to it).
 */
export async function holdInvolveDuplicates(
  offerModel: InvolveOfferModel,
  rows: readonly InvolveRow[],
  brandId: Types.ObjectId,
  session?: ClientSession,
): Promise<boolean> {
  const filter = involveDuplicateFilter(rows);
  if (!filter) return true;
  const duplicates = (await offerModel
    .find(filter)
    .select('_id')
    .session(session ?? null)
    .lean()
    .exec()) as unknown as Array<{ _id: Types.ObjectId }>;
  for (const duplicate of duplicates) {
    const res = await offerModel.updateOne(
      { _id: duplicate._id, brand_id: { $in: [null, brandId] } } as Record<
        string,
        unknown
      >,
      { $set: { updatedAt: new Date() } },
      session ? { session } : undefined,
    );
    if (res.matchedCount !== 1) return false;
  }
  return true;
}

/**
 * A duplicate row as `rowsSplitFromDuplicateOf` and `duplicateHeldElsewhereOf`
 * read it (`offer_id brand_id`).
 */
export type InvolveDuplicateRead = {
  _id?: unknown;
  offer_id?: unknown;
  brand_id?: unknown;
};

/**
 * #5549 review: which of `rows` would be split from its duplicate in
 * `brandId`, and where that duplicate is, as ids for a refusal's words
 * (ObjectIds only). Null when none is. `duplicates` are the rows
 * `involveDuplicateFilter(rows)` found; the read itself is the caller's.
 */
export function duplicateHeldElsewhereOf(
  rows: readonly InvolveRow[],
  duplicates: readonly InvolveDuplicateRead[],
  brandId: Types.ObjectId,
): { row: string; duplicate: string; brand: string } | null {
  for (const duplicate of duplicates) {
    if (duplicate.brand_id === undefined || duplicate.brand_id === null) {
      continue;
    }
    if (String(duplicate.brand_id) === String(brandId)) continue;
    const row = rows.find(
      (candidate) =>
        involveCampaignId(candidate) === Number(duplicate.offer_id),
    );
    if (!row) continue;
    return {
      row: String(row._id),
      duplicate: String(duplicate._id),
      brand: String(duplicate.brand_id),
    };
  }
  return null;
}

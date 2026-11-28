import type { Types } from 'mongoose';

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

/** A duplicate row as the brand reads select it (`offer_id brand_id`). */
export type InvolveDuplicateRead = {
  _id?: unknown;
  offer_id?: unknown;
  brand_id?: unknown;
};

/**
 * The ids of `rows` whose duplicate row, among `duplicates` (the rows
 * `involveDuplicateFilter(rows)` found), is in a brand other than `brandId`
 * (any brand when `brandId` is null). The decision of the preview's blocker;
 * the read itself is the caller's. Apply and Attach then hold the duplicates
 * in their write unit.
 */
export function rowsSplitFromDuplicates(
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
 * #5549 review: which of `rows` would be split from its duplicate in
 * `brandId`, and where that duplicate is, as ids for a refusal's words
 * (ObjectIds only). Null when none is. `duplicates` are the rows
 * `involveDuplicateFilter(rows)` found.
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

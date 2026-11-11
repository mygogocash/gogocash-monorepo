import mongoose from 'mongoose';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';

/**
 * "Most popular" for quest brand auto-fill means MOST CONVERSIONS, all time.
 *
 * The catalogue fallback used to rank by `extra_point` — how much a brand pays
 * per order. That ranks by what a brand is willing to pay rather than by what
 * members actually shop, so a brand paying well but converting rarely could
 * take a task slot from one members use constantly.
 *
 * All-time rather than a trailing window is deliberate (chosen 1 Sep 2026): the
 * ordering stays stable month to month, so a single promotion cannot reshuffle
 * next month's quest, and no scheduled recount is needed to keep it honest.
 *
 * Only APPROVED conversions count. Pending and rejected rows are not evidence
 * that members completed a purchase, and counting them would let a brand with
 * heavy rejection rates outrank one that genuinely converts.
 */
export const DEFAULT_BRAND_POPULARITY_LIMIT = 25;

export type BrandPopularityRow = { _id: number; conversions: number };

/**
 * Aggregation counting approved conversions per merchant, most first.
 *
 * `excludeMerchantIds` carries the brands already present on the quest so the
 * caller asks only for replacements — the operator's own choices are never
 * re-suggested, and a brand already holding a slot cannot take a second one.
 */
export function mostConvertingMerchantsPipeline(
  options: {
    limit?: number;
    excludeMerchantIds?: readonly number[];
  } = {},
): Record<string, unknown>[] {
  const limit = Math.max(
    1,
    Math.floor(options.limit ?? DEFAULT_BRAND_POPULARITY_LIMIT),
  );
  const excluded = [
    ...new Set(
      (options.excludeMerchantIds ?? []).filter((id) =>
        Number.isFinite(Number(id)),
      ),
    ),
  ].map(Number);

  const match: Record<string, unknown> = {
    conversion_status: approvedConversionStatusMongoMatch(),
    merchant_id:
      excluded.length > 0
        ? mongoose.trusted({ $nin: excluded })
        : mongoose.trusted({ $ne: null }),
  };

  return [
    { $match: match },
    {
      $group: {
        _id: '$merchant_id',
        conversions: mongoose.trusted({ $sum: 1 }),
      },
    },
    // `_id` is the tie-break so two brands on equal counts keep a stable order
    // between requests. Without it Mongo may return either first and the quest
    // task list would shuffle for no visible reason.
    { $sort: { conversions: -1, _id: 1 } },
    { $limit: limit },
  ];
}

/**
 * Merchant ids in popularity order, filtered to the ones an Offer exists for.
 *
 * Kept separate from the pipeline so the ordering rule can be tested without a
 * database, and so callers that already hold conversion counts (a report, a
 * cached ranking) can reuse the same ordering.
 */
export function rankMerchantsByPopularity(
  rows: readonly BrandPopularityRow[],
): number[] {
  return [...rows]
    .filter((row) => Number.isFinite(Number(row?._id)))
    .sort(
      (left, right) =>
        Number(right.conversions ?? 0) - Number(left.conversions ?? 0) ||
        Number(left._id) - Number(right._id),
    )
    .map((row) => Number(row._id));
}

/**
 * Fill a quest's brand slots up to `target`, keeping what the operator chose.
 *
 * The operator's list always comes first and is never reordered — auto-fill
 * tops up, it does not take over. Candidates already present are skipped, so
 * asking for ten when nine are already chosen adds exactly one: the highest
 * ranked brand not already in the quest.
 */
export function fillBrandSlots(
  chosenMerchantIds: readonly number[],
  rankedCandidates: readonly number[],
  target: number,
): number[] {
  const chosen = chosenMerchantIds.filter((id) => Number.isFinite(Number(id)));
  const seen = new Set(chosen.map(Number));
  const filled = chosen.map(Number);
  for (const candidate of rankedCandidates) {
    if (filled.length >= target) break;
    const id = Number(candidate);
    if (!Number.isFinite(id) || seen.has(id)) continue;
    seen.add(id);
    filled.push(id);
  }
  return filled;
}

/**
 * Per-merchant resolution of quest brand-purchase bonus points.
 *
 * Replaces the all-or-nothing rule this codebase used before: `merchantBonuses`
 * (quest-provisional-score.service.ts) and `getQuestExtraPointTasksForRange`
 * (point.service.ts) both took `configured.length > 0 ? configured : offers`,
 * so a SINGLE matching task suppressed the Offer fallback for that user
 * entirely — a user who shopped at one task merchant and one offer merchant
 * scored only the task.
 *
 * The overlay resolves each merchant independently: a stored task prices its
 * own merchant, and every other merchant keeps pricing from the live Offer
 * catalogue. Two consequences, both deliberate:
 *
 *   - New offers still auto-join a running quest, which is the behaviour the
 *     campaign is operated on today. A per-quest price book (issue #1300's
 *     `questEconomicsPriceBook`) would have frozen the merchant set instead.
 *   - A task price becomes an admin-editable override of one merchant rather
 *     than an all-or-nothing switch over the whole catalogue.
 *
 * SAFETY CONTRACT — pinned by quest-merchant-bonus-overlay.spec.ts:
 *   - With zero stored tasks this is byte-identical to the previous rule, which
 *     is the state of the live campaign.
 *   - With tasks seeded at their offers' prices it is still identical, which is
 *     what makes seeding a running quest a no-op.
 * It differs only for a quest that already had PARTIAL task coverage, where a
 * mixed basket now scores higher. Count those before shipping.
 */

/**
 * The first moment a quest pays extra points from its own task brands only:
 * 1 January 2027 00:00 Bangkok (UTC+7), the start of the January 2027 GGQ.
 *
 * Business rule (product owner, 6 Dec 2026): each monthly GGQ has its own set of
 * task brands, and there is no default set. A member earns extra points only
 * for an order at one of that month's task brands, once per brand per month.
 * A brand's own `extra_point` field is never a source of quest extra points
 * for a quest starting on or after this instant.
 *
 * Quests that start earlier keep the overlay below unchanged, so no running or
 * closed month (and no frozen payout manifest) is rescored.
 *
 * Never move this constant once a quest starting on or after it has closed.
 * The rule is read again on every request, closed quests included, so a later
 * constant would re-price months that are already closed and paid, using
 * brand numbers nobody maintains any more. To end the rule, add an upper bound
 * in `taskBrandsOnlyAt` (or a per-quest flag) that leaves every closed quest
 * on the side it was paid on.
 */
export const TASK_BRANDS_ONLY_FROM = new Date('2026-12-31T17:00:00.000Z');

/**
 * Whether an instant falls in the task-brands-only era. Every reader of the
 * rule comes through here, so this is the one place an end bound would go.
 */
export function taskBrandsOnlyAt(instant: Date): boolean {
  const ms = instant.getTime();
  if (!Number.isFinite(ms)) return false;
  return ms >= TASK_BRANDS_ONLY_FROM.getTime();
}

/**
 * Whether this quest takes its extra points from its own task brands only.
 *
 * Decided from the quest's own start date, never from the clock, so a closed
 * month keeps the rule it was paid under however long after it is read. A
 * missing or unreadable start date answers false: such a quest keeps the
 * behaviour it was scored with before this rule.
 */
export function questPaysTaskBrandsOnly(
  quest: { start_date?: unknown } | null | undefined,
): boolean {
  const raw = quest?.start_date;
  if (raw === undefined || raw === null || raw === '') return false;
  const start = raw instanceof Date ? raw : new Date(raw as string | number);
  return taskBrandsOnlyAt(start);
}

/**
 * The same rule for a range that no quest covers (a missed covering quest, or
 * the gap between two GGQs), decided by the range's start.
 *
 * The board's route carries Bangkok day strings (`YYYY-MM-DD`). Read as a
 * date, such a string is UTC midnight of that day, which falls on the same
 * side of `TASK_BRANDS_ONLY_FROM` (a Bangkok midnight) as the Bangkok day it
 * names, so no offset is needed. An unreadable start answers false, as before
 * this rule.
 */
export function rangeStartPaysTaskBrandsOnly(start: string): boolean {
  if (typeof start !== 'string' || start === '') return false;
  return taskBrandsOnlyAt(new Date(start));
}

/** A merchant's live Offer price. Narrowed to what pricing needs. */
export type OfferPrice = {
  merchant_id: number;
  extra_point: number;
};

/**
 * Mirrors the task predicate the previous rule used, minus its per-user filter.
 *
 * Exported so the divergence audit measures coverage with the SAME predicate
 * production prices with. A private copy there would let the audit report a
 * quest as safe that the scorer treats as covered, or the reverse.
 */
export function isPricedBrandTask(task: Record<string, unknown>): boolean {
  return (
    task.enabled !== false &&
    (task.task_type === undefined || task.task_type === 'brand_purchase') &&
    Number(task.points ?? task.extra_point) > 1
  );
}

/**
 * Highest price wins per merchant, matching the `Math.max` fold the previous
 * rule applied after collecting candidates.
 */
function taskPricesByMerchant(
  tasks: readonly Record<string, unknown>[],
): Map<number, number> {
  const byMerchant = new Map<number, number>();
  for (const task of tasks) {
    if (!isPricedBrandTask(task)) continue;
    const merchantId = Number(task.merchant_id);
    const points = Number(task.points ?? task.extra_point);
    if (!Number.isFinite(merchantId) || !Number.isFinite(points)) continue;
    byMerchant.set(
      merchantId,
      Math.max(byMerchant.get(merchantId) ?? 0, points),
    );
  }
  return byMerchant;
}

function offerPricesByMerchant(
  offers: readonly OfferPrice[],
): Map<number, number> {
  const byMerchant = new Map<number, number>();
  for (const offer of offers) {
    const merchantId = Number(offer.merchant_id);
    const points = Number(offer.extra_point);
    // `> 1` matches the `extra_point: { $gt: 1 }` filter every caller queries with.
    if (
      !Number.isFinite(merchantId) ||
      !Number.isFinite(points) ||
      points <= 1
    ) {
      continue;
    }
    byMerchant.set(
      merchantId,
      Math.max(byMerchant.get(merchantId) ?? 0, points),
    );
  }
  return byMerchant;
}

/**
 * Total bonus points for the merchants a user converted at.
 *
 * `offers` must already be the qualifying, active Offer set — this function
 * does not know how to filter by status, only by price.
 */
export function resolveMerchantBonusPoints(
  tasks: readonly Record<string, unknown>[],
  offers: readonly OfferPrice[],
  userMerchantIds: readonly number[],
): number {
  if (userMerchantIds.length === 0) return 0;

  const taskPrices = taskPricesByMerchant(tasks);
  const offerPrices = offerPricesByMerchant(offers);

  let total = 0;
  // A merchant repeated by the caller must be priced once, so fold to a set first.
  for (const merchantId of new Set(userMerchantIds.map(Number))) {
    const price = taskPrices.get(merchantId) ?? offerPrices.get(merchantId);
    if (price !== undefined && price > 0) {
      total += price;
    }
  }
  return total;
}

/**
 * The catalogue form of the overlay, for callers that need the priced merchant
 * LIST rather than one user's total — `getQuestExtraPointTasksForRange`
 * (point.service.ts) returns exactly this into the legacy leaderboard
 * aggregation.
 *
 * A stored task shadows its own merchant's offer; every other qualifying offer
 * survives. Both inputs must already be filtered and ordered by the caller,
 * and order is preserved: the caller's list is `sort_order`-ordered, and the
 * two no-op cases hold by shape as well as by content:
 *
 *   - no tasks              -> `offerPrices`, in its original order
 *   - tasks covering every offer merchant -> `taskPrices`, unchanged
 *
 * A merchant offered but not covered by a task is the deliberate divergence:
 * it now joins the catalogue where the old all-or-nothing rule suppressed it.
 *
 * EACH MERCHANT APPEARS ONCE, at its highest price. The consumer sums this
 * list entry by entry — `getQuestRankListOfPoint` builds
 * `$sum: catalogue.map(o => $cond[$in[o.merchant_id, unique_merchants], ...])`
 * — and its own comment says the bonus is awarded once, so a merchant listed
 * twice double-pays. Two qualifying offers for one brand is enough to trigger
 * it. Every other pricing path here already folds max-per-merchant; this one
 * did not.
 */
export function mergeMerchantPriceCatalogue(
  taskPrices: readonly OfferPrice[],
  offerPrices: readonly OfferPrice[],
): OfferPrice[] {
  const covered = new Set(taskPrices.map((task) => Number(task.merchant_id)));
  const candidates = [
    ...taskPrices,
    ...offerPrices.filter((offer) => !covered.has(Number(offer.merchant_id))),
  ];

  // A Map keeps the position of the first insertion when a key is re-set, so
  // first appearance fixes the slot and the highest price fills it.
  const byMerchant = new Map<number, OfferPrice>();
  for (const entry of candidates) {
    const merchantId = Number(entry.merchant_id);
    const incumbent = byMerchant.get(merchantId);
    if (
      !incumbent ||
      Number(entry.extra_point) > Number(incumbent.extra_point)
    ) {
      byMerchant.set(merchantId, entry);
    }
  }
  return [...byMerchant.values()];
}

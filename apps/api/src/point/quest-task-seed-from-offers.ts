/**
 * Plans the one-way repair that turns a legacy quest's synthesised offer rows
 * into real, editable `Quest.tasks`.
 *
 * Every production quest stores zero tasks (verified 2026-08-01), because the
 * economics freeze blocks authoring the FIRST task just as hard as the tenth.
 * The catalogue and the scorer both paper over that by falling back to the live
 * Offer catalogue, so the rows a customer sees have no record behind them and
 * `editable_fields` is empty.
 *
 * Seeding is safe only because it is a no-op at seed time: each task carries
 * the price of the offer it came from, so neither the rendered catalogue nor
 * the payout manifest moves. With the overlay in place
 * (`quest-merchant-bonus-overlay`), offers added later still join both.
 *
 * This module only PLANS. Nothing here writes.
 */

import mongoose, { Types } from 'mongoose';

import { CASHBACK_ALLOWED_CLAUSE } from '../offer/cashback-allowed';
import {
  effectiveQuestRewardModel,
  stableLegacyTaskKey,
} from './quest-task.contract';

export type SeededQuestTask = {
  task_key: string;
  task_type: 'brand_purchase';
  offer: Types.ObjectId;
  offer_id: number;
  merchant_id: number;
  points: number;
  extra_point: number;
  sort_order: number;
  enabled: true;
  wording_en: string;
  wording_th: string;
};

export type QuestSeed = {
  quest_id: string;
  title: string;
  /** The value the write must compare and set against, so a concurrent edit loses. */
  expected_config_revision: number;
  tasks: SeededQuestTask[];
};

export type QuestSeedPlan = {
  scanned: number;
  skipped: Array<{ quest_id: string; reason: string }>;
  rejected_offers: Array<{ offer: string; reason: string }>;
  seeds: QuestSeed[];
};

/**
 * The offers the seed plans from. The script queries with these, so the query
 * and the planner read the same set. `SEED_OFFER_FILTER` mirrors the local
 * ACTIVE_OFFER_FILTER in point.service.ts, which prices legacy quest points.
 * `SEED_OFFER_FIELDS` names every field the planner reads.
 */
export const SEED_OFFER_FILTER = {
  disabled: mongoose.trusted({ $ne: true }),
  status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
  // #3118: a programme the partner forbids cashback on is not priced or seeded.
  ...CASHBACK_ALLOWED_CLAUSE,
};

export const SEED_OFFER_FIELDS =
  '_id offer_id merchant_id extra_point offer_name offer_name_display cashback_allowed';

/**
 * Mirrors `offerName` in quest-task-catalog.service.ts, which is module-private
 * there. Seeded wording has to match what the catalogue synthesises today or a
 * customer sees the copy change the moment a quest is seeded.
 */
function offerDisplayName(offer: Record<string, unknown>): string {
  return (
    String(offer.offer_name_display ?? '').trim() ||
    String(offer.offer_name ?? '').trim() ||
    'GoGoCash partner'
  );
}

/**
 * Mirrors the validation in `decodeCanonicalCatalogTask`. A task that would not
 * survive being read back is never worth writing, so reject it here — loudly,
 * with a reason — rather than storing a row the catalogue then refuses.
 */
function rejectionReason(offer: Record<string, unknown>): string | null {
  const raw = offer._id;
  const id = raw instanceof Types.ObjectId ? raw.toHexString() : String(raw);
  if (!Types.ObjectId.isValid(id)) return 'invalid_offer_object_id';

  const offerId = Number(offer.offer_id);
  if (!Number.isSafeInteger(offerId) || offerId < 1) return 'invalid_offer_id';

  const merchantId = Number(offer.merchant_id);
  if (!Number.isSafeInteger(merchantId) || merchantId < 1) {
    return 'invalid_merchant_id';
  }

  const points = Number(offer.extra_point);
  if (!Number.isSafeInteger(points) || points < 2 || points > 10_000) {
    return 'points_out_of_range';
  }
  // #3118: a programme the partner forbids cashback on is never seeded: a
  // stored task keeps pricing on the legacy board, so seeding it would start
  // paying quest points for a brand the board no longer prices. The query
  // already leaves these rows out; this keeps the plan safe if it ever stops
  // doing so.
  if (offer.cashback_allowed === false) return 'cashback_not_allowed';
  return null;
}

/**
 * One offer per merchant, highest price winning — the same `Math.max` fold
 * scoring applies. Two tasks for one merchant would render a duplicate brand.
 * Insertion order is preserved so `sort_order` follows the catalogue's own
 * ordering, which the caller supplies.
 */
function bestOfferPerMerchant(
  offers: readonly Record<string, unknown>[],
): Map<number, Record<string, unknown>> {
  const byMerchant = new Map<number, Record<string, unknown>>();
  for (const offer of offers) {
    const merchantId = Number(offer.merchant_id);
    const incumbent = byMerchant.get(merchantId);
    if (
      !incumbent ||
      Number(offer.extra_point) > Number(incumbent.extra_point)
    ) {
      byMerchant.set(merchantId, offer);
    }
  }
  return byMerchant;
}

function seedTask(
  questId: string,
  offer: Record<string, unknown>,
  sortOrder: number,
): SeededQuestTask {
  const offerObjectId = new Types.ObjectId(String(offer._id));
  const points = Number(offer.extra_point);
  const name = offerDisplayName(offer);
  return {
    task_key: stableLegacyTaskKey(questId, offerObjectId),
    task_type: 'brand_purchase',
    offer: offerObjectId,
    offer_id: Number(offer.offer_id),
    merchant_id: Number(offer.merchant_id),
    // `decodeCanonicalCatalogTask` requires extra_point === points exactly.
    points,
    extra_point: points,
    sort_order: sortOrder,
    enabled: true,
    wording_en: `Make an order on ${name}`,
    wording_th: `สั่งซื้อที่ ${name}`,
  };
}

/**
 * The settlement fence, and the reason this plan is not simply "every quest
 * with no tasks".
 *
 * A finished quest's leaderboard is recomputed from whatever
 * `getQuestExtraPointTasksForRange` returns for its window. Seeding it with
 * TODAY's offer prices would reprice a campaign that has already paid out — so
 * a closed window is refused, and an absent `end_date` is treated as closed
 * rather than guessed open.
 *
 * NOTE `hasWindowClosed` in quest-economic-mutation-policy.service.ts reads an
 * absent `end_date` the OPPOSITE way, as not closed. Both are conservative in
 * their own direction — that predicate decides whether to FREEZE editing, so
 * guessing closed would lock a running campaign; this one decides whether to
 * WRITE, so guessing open would reprice a campaign nobody can date. Change
 * either and check the other.
 */
function windowClosed(quest: Record<string, unknown>, now: Date): boolean {
  const endDate = quest.end_date;
  const end =
    endDate instanceof Date ? endDate : new Date(String(endDate ?? ''));
  return Number.isNaN(end.getTime()) || end.getTime() < now.getTime();
}

export function planQuestTaskSeed(
  quests: readonly Record<string, unknown>[],
  offers: readonly Record<string, unknown>[],
  now: Date = new Date(),
): QuestSeedPlan {
  const skipped: QuestSeedPlan['skipped'] = [];
  const rejected: QuestSeedPlan['rejected_offers'] = [];
  const seeds: QuestSeed[] = [];

  const usable: Record<string, unknown>[] = [];
  for (const offer of offers) {
    const reason = rejectionReason(offer);
    if (reason) {
      rejected.push({ offer: String(offer._id), reason });
      continue;
    }
    usable.push(offer);
  }

  for (const quest of quests) {
    const questId = String(quest._id ?? '');
    if (effectiveQuestRewardModel(quest.reward_model) === 'task_v2') {
      skipped.push({ quest_id: questId, reason: 'task_v2' });
      continue;
    }
    // The guard: a one-way repair, never an editing primitive.
    const storedTasks = Array.isArray(quest.tasks) ? quest.tasks : [];
    if (storedTasks.length > 0) {
      skipped.push({ quest_id: questId, reason: 'already_has_tasks' });
      continue;
    }
    if (windowClosed(quest, now)) {
      skipped.push({ quest_id: questId, reason: 'window_closed' });
      continue;
    }
    const tasks = [...bestOfferPerMerchant(usable).values()].map(
      (offer, index) => seedTask(questId, offer, index),
    );
    if (tasks.length === 0) {
      skipped.push({ quest_id: questId, reason: 'no_qualifying_offers' });
      continue;
    }
    seeds.push({
      quest_id: questId,
      title: String(quest.title ?? ''),
      expected_config_revision: Number(quest.config_revision ?? 0),
      tasks,
    });
  }

  return {
    scanned: quests.length,
    skipped,
    rejected_offers: rejected,
    seeds,
  };
}

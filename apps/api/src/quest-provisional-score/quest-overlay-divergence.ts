/**
 * Read-only audit that answers the one question gating the overlay wiring:
 * against the REAL database, how many quests would score differently, and
 * which merchants would newly price for them?
 *
 * The unit tests prove both no-op cases against synthetic data. They cannot
 * prove that production contains no quest with PARTIAL task coverage — the
 * single shape where the overlay diverges from the all-or-nothing rule. Only a
 * scan of the actual corpus can, and `getQuestExtraPointTasksForRange` feeds
 * payout manifests, so that scan is a precondition and not a formality.
 *
 * Deliberately reuses `mergeMerchantPriceCatalogue` and `isPricedBrandTask`
 * rather than restating them: an audit that reimplements the logic it audits
 * can disagree with production and report a false all-clear.
 */

import { effectiveQuestRewardModel } from '../point/quest-task.contract';
import {
  isPricedBrandTask,
  mergeMerchantPriceCatalogue,
  OfferPrice,
  questPaysTaskBrandsOnly,
} from './quest-merchant-bonus-overlay';

/** The projection the audit script reads. Everything else on a quest is noise. */
export type DivergenceQuestInput = {
  _id?: unknown;
  title?: unknown;
  reward_model?: unknown;
  tasks?: unknown;
  start_date?: unknown;
};

export type QuestOverlayDivergence = {
  quest_id: string;
  title: string;
  reward_model: string;
  /** Merchants a stored task already prices — unchanged by the overlay. */
  task_merchant_ids: number[];
  /** Merchants the overlay newly prices, which the old rule suppressed. */
  added_merchant_ids: number[];
};

export type QuestOverlayDivergencePlan = {
  scanned: number;
  with_stored_tasks: number;
  task_v2_skipped: number;
  /** Quests starting on or after TASK_BRANDS_ONLY_FROM: no overlay applies. */
  task_brands_only_skipped: number;
  divergent: QuestOverlayDivergence[];
};

function storedTasks(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

function ascending(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

export function planQuestOverlayDivergence(
  quests: readonly DivergenceQuestInput[],
  offers: readonly OfferPrice[],
): QuestOverlayDivergencePlan {
  let withStoredTasks = 0;
  let taskV2Skipped = 0;
  let taskBrandsOnlySkipped = 0;
  const divergent: QuestOverlayDivergence[] = [];

  for (const quest of quests) {
    const tasks = storedTasks(quest.tasks);
    if (tasks.length > 0) withStoredTasks += 1;

    const rewardModel = effectiveQuestRewardModel(quest.reward_model);
    // task_v2 never takes the Offer fallback, so the overlay cannot add to it.
    if (rewardModel === 'task_v2') {
      taskV2Skipped += 1;
      continue;
    }
    // From the January 2027 GGQ the board prices task brands only, so the
    // overlay never adds a merchant and there is nothing to diverge.
    if (questPaysTaskBrandsOnly(quest)) {
      taskBrandsOnlySkipped += 1;
      continue;
    }

    const taskPrices = tasks.filter(isPricedBrandTask).map((task) => ({
      merchant_id: Number(task.merchant_id),
      extra_point: Number(task.points ?? task.extra_point),
    }));
    // Zero priced tasks means the overlay is the identity: offers already won.
    if (taskPrices.length === 0) continue;

    const covered = new Set(taskPrices.map((price) => price.merchant_id));
    const added = ascending(
      mergeMerchantPriceCatalogue(taskPrices, offers)
        .map((entry) => Number(entry.merchant_id))
        .filter((merchantId) => !covered.has(merchantId)),
    );
    if (added.length === 0) continue;

    divergent.push({
      quest_id: String(quest._id ?? ''),
      title: String(quest.title ?? ''),
      reward_model: rewardModel,
      task_merchant_ids: ascending(covered),
      added_merchant_ids: added,
    });
  }

  return {
    scanned: quests.length,
    with_stored_tasks: withStoredTasks,
    task_v2_skipped: taskV2Skipped,
    task_brands_only_skipped: taskBrandsOnlySkipped,
    divergent,
  };
}

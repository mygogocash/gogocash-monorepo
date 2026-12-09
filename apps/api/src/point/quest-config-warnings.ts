import { isActiveQuestRecord } from './quest-active-filter';
import { normalizeQuestType } from './quest-type';
import { questPaysTaskBrandsOnly } from '../quest-provisional-score/quest-merchant-bonus-overlay';

export const QUEST_LIVE_WITHOUT_TASKS = 'QUEST_LIVE_WITHOUT_TASKS';
export const QUEST_LIVE_WITHOUT_REWARDS = 'QUEST_LIVE_WITHOUT_REWARDS';
export const QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING =
  'QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING';

export type QuestConfigWarning = {
  code:
    | typeof QUEST_LIVE_WITHOUT_TASKS
    | typeof QUEST_LIVE_WITHOUT_REWARDS
    | typeof QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING;
  message: string;
};

/**
 * Problems an operator must see on a quest that is ALREADY running.
 *
 * GGQ September 2026 went live with zero stored tasks. Nothing failed loudly:
 * the customer catalogue filled the screen from qualifying brands, the admin
 * task count read 0 beside an effective count of 7, and the quest looked
 * healthy from every angle for hours. The fallback that kept customers seeing
 * a working quest is the same fallback that hid the fault from the only people
 * who could fix it.
 *
 * These warnings exist for exactly that gap. They are advisory — nothing is
 * blocked, because a live quest cannot be un-launched — and they describe the
 * customer-visible consequence rather than the internal state, so the operator
 * can tell at a glance whether it is urgent.
 *
 * Deliberately scoped to LIVE quests. A scheduled quest with no tasks yet is
 * mid-setup and perfectly normal; warning about it would train operators to
 * ignore the banner, which is worse than not having one.
 */
export function questConfigWarnings(
  quest: Record<string, unknown> | null | undefined,
  now = new Date(),
): QuestConfigWarning[] {
  if (!quest) return [];
  if (!isActiveQuestRecord(quest as Record<string, any>, now)) return [];

  const warnings: QuestConfigWarning[] = [];

  const tasks = Array.isArray(quest.tasks)
    ? (quest.tasks as Array<Record<string, unknown>>)
    : [];
  // A task switched off is invisible to a customer, so a quest whose every
  // task is disabled is empty in the only sense that matters here.
  if (tasks.filter((task) => task?.enabled !== false).length === 0) {
    warnings.push({
      code: QUEST_LIVE_WITHOUT_TASKS,
      // From the January 2027 GGQ there is no automatic brand list: a quest
      // with no tasks shows no brands and pays no extra points.
      message: questPaysTaskBrandsOnly(quest)
        ? 'This quest is live with no tasks. Customers see no brands to shop for this quest, and no extra points pay. Add tasks now.'
        : 'This quest is live with no tasks. Customers are seeing an automatic brand list instead of yours. Add tasks now.',
    });
  }

  const rewards = Array.isArray(quest.rewards)
    ? (quest.rewards as unknown[])
    : [];
  if (rewards.length === 0) {
    warnings.push({
      code: QUEST_LIVE_WITHOUT_REWARDS,
      message:
        'This quest is live with no prizes. Members are earning points with nothing to win. Add a prize now.',
    });
  }

  if (shouldWarnMissingProvisionalScoring(quest)) {
    warnings.push({
      code: QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING,
      message:
        'This quest is live without tracked-pending scoring. Customers see an empty leaderboard because pending shops do not count yet. Turn on tracked-pending scoring for this month.',
    });
  }

  return warnings;
}

function shouldWarnMissingProvisionalScoring(
  quest: Record<string, unknown>,
): boolean {
  // task_v2 ranks from its own ledger prefix; sponsor quests are not the
  // monthly GGQ allowlist. Neither uses tracked-pending scoring.
  if (quest.reward_model === 'task_v2') return false;
  if (normalizeQuestType(quest.quest_type) === 'sponsor') return false;
  const scoring =
    quest.provisional_scoring && typeof quest.provisional_scoring === 'object'
      ? (quest.provisional_scoring as { state?: unknown })
      : null;
  return scoring?.state !== 'live' && scoring?.state !== 'frozen';
}

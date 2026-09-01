import { isActiveQuestRecord } from './quest-active-filter';

export const QUEST_LIVE_WITHOUT_TASKS = 'QUEST_LIVE_WITHOUT_TASKS';
export const QUEST_LIVE_WITHOUT_REWARDS = 'QUEST_LIVE_WITHOUT_REWARDS';

export type QuestConfigWarning = {
  code: typeof QUEST_LIVE_WITHOUT_TASKS | typeof QUEST_LIVE_WITHOUT_REWARDS;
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
      message:
        'This quest is live with no tasks. Customers are seeing an automatic brand list instead of yours. Add tasks now.',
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

  return warnings;
}

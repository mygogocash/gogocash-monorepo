import { normalizeQuestType, type QuestType } from './quest-type';

/**
 * The customer's list of quests running right now.
 *
 * Until sponsor quests existed there was nothing to list: every customer
 * surface asked for THE active quest and the server picked the only one. With
 * more than one live at a time the app needs a list, and the list needs an
 * order that does not move.
 */

/** The kind of a quest as the customer list sees it. Absent means GGQ. */
export function liveQuestKind(quest: { quest_type?: unknown }): QuestType {
  return normalizeQuestType(quest.quest_type);
}

function startedAt(quest: { start_date?: unknown }): number {
  const value = quest.start_date;
  if (value === undefined || value === null) return Number.NEGATIVE_INFINITY;
  const time = new Date(value as string | Date).getTime();
  // An unparseable or absent date sorts LAST rather than throwing: rows older
  // than the required-window rule still have to render in the list.
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * GGQ leads, sponsor quests follow newest-first.
 *
 * The monthly campaign is the one everyone is already playing, so it is the
 * card people expect at the top; a sponsor quest that has just launched is
 * what the sponsor is paying for, so newer runs ahead of older.
 *
 * Ties break on `_id`, and the input is copied rather than sorted in place.
 * Both matter for the same reason: this list is re-fetched on pull-to-refresh,
 * and an order that differs between two identical responses moves a card out
 * from under a thumb mid-tap.
 */
export function orderLiveQuests<
  T extends { quest_type?: unknown; start_date?: unknown; _id?: unknown },
>(quests: readonly T[]): T[] {
  return [...quests].sort((left, right) => {
    const leftKind = liveQuestKind(left) === 'ggq' ? 0 : 1;
    const rightKind = liveQuestKind(right) === 'ggq' ? 0 : 1;
    if (leftKind !== rightKind) return leftKind - rightKind;
    const byStart = startedAt(right) - startedAt(left);
    if (byStart !== 0 && Number.isFinite(byStart)) return byStart;
    if (byStart !== 0)
      return startedAt(right) === Number.NEGATIVE_INFINITY ? -1 : 1;
    return String(left._id).localeCompare(String(right._id));
  });
}

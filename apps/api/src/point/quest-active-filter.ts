import mongoose from 'mongoose';
import { questTypeMatch, type QuestType } from './quest-type';

/**
 * @param options.questType Narrow to one kind of campaign. Customer-facing
 * reads pass 'ggq': they each take a SINGLE quest sorted by newest start, so
 * once sponsor quests exist (which overlap the monthly campaign on purpose) an
 * unpinned read could hand the Quest page, the shop bonus or the task list to
 * a sponsor quest instead — silently, exactly like the two-GGQ failure the
 * window rule was written to stop. Admin reads and the auto-close sweep want
 * every kind and leave it unset.
 */
export function activeQuestFilter(
  now = new Date(),
  options: { questType?: QuestType } = {},
): Record<string, any> {
  return {
    ...(options.questType ? questTypeMatch(options.questType) : {}),
    publication_status: mongoose.trusted({ $ne: 'draft' }),
    status: mongoose.trusted({ $ne: 'close' }),
    $and: [
      {
        $or: [
          { start_date: mongoose.trusted({ $exists: false }) },
          { start_date: null },
          { start_date: mongoose.trusted({ $lte: now }) },
        ],
      },
      {
        $or: [
          { end_date: mongoose.trusted({ $exists: false }) },
          { end_date: null },
          { end_date: mongoose.trusted({ $gte: now }) },
        ],
      },
    ],
  };
}

export function isActiveQuestRecord(
  quest: Record<string, any>,
  now = new Date(),
): boolean {
  const start =
    quest.start_date === undefined || quest.start_date === null
      ? null
      : new Date(quest.start_date);
  const end =
    quest.end_date === undefined || quest.end_date === null
      ? null
      : new Date(quest.end_date);
  return (
    quest.publication_status !== 'draft' &&
    quest.status !== 'close' &&
    (start === null ||
      Number.isNaN(start.getTime()) ||
      start.getTime() <= now.getTime()) &&
    (end === null ||
      Number.isNaN(end.getTime()) ||
      end.getTime() >= now.getTime())
  );
}

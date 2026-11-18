import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import {
  QuestTaskActivityPort,
  type QuestTaskEngagementRange,
  type QuestTaskEngagementRow,
} from './quest-task-activity.port';
import { QuestTaskActivity } from './schemas/quest-task-activity.schema';

/**
 * `QuestTaskActivityPort` on MongoDB (#6403 Part 2a). It sends the
 * aggregation the insights read sent before the move, call for call: the
 * same `$match` (the quest id as an ObjectId, then `occurred_at` only when an
 * end is set, `$gte` before `$lte`), the same two `$group` stages, no option,
 * and the same awaited `aggregate`. A store error is rethrown as it came.
 */
@Injectable()
export class MongoQuestTaskActivityAdapter extends QuestTaskActivityPort {
  constructor(
    @InjectModel(QuestTaskActivity.name)
    private readonly activityModel: Model<QuestTaskActivity>,
  ) {
    super();
  }

  async engagementByTask(
    questId: string,
    range: QuestTaskEngagementRange,
  ): Promise<QuestTaskEngagementRow[]> {
    const match: Record<string, unknown> = {
      quest_id: new Types.ObjectId(questId),
    };
    if (range.from || range.to) {
      const occurredAt: Record<string, Date> = {};
      if (range.from) occurredAt.$gte = range.from;
      if (range.to) occurredAt.$lte = range.to;
      match.occurred_at = occurredAt;
    }

    return (await this.activityModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            task_key: '$task_key',
            event_type: '$event_type',
            actor_key: '$actor_key',
            actor_kind: '$actor_kind',
          },
          task_type: { $first: '$task_type' },
          occurrences: { $sum: '$occurrences' },
        },
      },
      {
        $group: {
          _id: {
            task_key: '$_id.task_key',
            event_type: '$_id.event_type',
          },
          task_type: { $first: '$task_type' },
          totalOccurrences: { $sum: '$occurrences' },
          people: { $sum: 1 },
          peopleAuthed: {
            $sum: {
              $cond: [{ $eq: ['$_id.actor_kind', 'user'] }, 1, 0],
            },
          },
        },
      },
    ])) as QuestTaskEngagementRow[];
  }
}

export const QUEST_TASK_ACTIVITY_PORT_PROVIDER: Provider = {
  provide: QuestTaskActivityPort,
  useClass: MongoQuestTaskActivityAdapter,
};

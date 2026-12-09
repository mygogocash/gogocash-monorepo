import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import type {
  QuestCatalogRow,
  QuestTaskOfferCountries,
} from './quest-task-catalog.port';
import {
  QuestTaskInsightsPort,
  type QuestTaskEventRow,
} from './quest-task-insights.port';
import { QuestTaskActivity } from './schemas/quest-task-activity.schema';
import { Quest } from './schemas/quest.schema';

@Injectable()
export class MongoQuestTaskInsightsAdapter extends QuestTaskInsightsPort {
  constructor(
    @InjectModel(QuestTaskActivity.name)
    private readonly activityModel: Model<QuestTaskActivity>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  async questById(
    id: Types.ObjectId,
    { taskOfferCountries }: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null> {
    const query = this.questModel.findById(id);
    if (taskOfferCountries) {
      query.populate({
        path: 'tasks.offer',
        select: 'countries_iso countries',
      });
    }
    return await query.lean();
  }

  async recordEvent(row: QuestTaskEventRow): Promise<'counted' | 'duplicate'> {
    try {
      await this.activityModel.updateOne(
        { dedupe_key: row.dedupe_key },
        {
          $setOnInsert: row,
          $inc: { occurrences: 1 },
          $max: { last_occurred_at: row.occurred_at },
        },
        { upsert: true },
      );
      return 'counted';
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 11000
      ) {
        // The concurrent insert has already counted this bucket.
        return 'duplicate';
      }
      throw error;
    }
  }
}

export const QUEST_TASK_INSIGHTS_PORT_PROVIDER: Provider = {
  provide: QuestTaskInsightsPort,
  useClass: MongoQuestTaskInsightsAdapter,
};

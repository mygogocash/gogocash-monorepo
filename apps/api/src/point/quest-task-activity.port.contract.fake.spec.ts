import { Types } from 'mongoose';

import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { describeQuestTaskActivityPortContract } from './quest-task-activity.port.contract';
import { fakeAggregationModel } from './testing/fake-aggregation-model';

/**
 * The quest task activity port contract on an in-memory fake of the
 * QuestTaskActivity model (#6403 Part 2a). CI runs this file;
 * `quest-task-activity.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI. The real adapter runs over the fake. A quest
 * id is stored as an ObjectId and the fake never casts, so a quest id sent as
 * text matches nothing here, as on MongoDB.
 */
describe('MongoQuestTaskActivityAdapter over the in-memory fake', () => {
  let stored: Array<Record<string, unknown>> = [];

  describeQuestTaskActivityPortContract('in-memory fake', () => ({
    port: () =>
      new MongoQuestTaskActivityAdapter(
        fakeAggregationModel(() => stored) as never,
      ),
    brokenPort: () =>
      new MongoQuestTaskActivityAdapter(
        fakeAggregationModel(() => stored, { down: true }) as never,
      ),
    reset: async () => {
      stored = [];
    },
    storeActivities: async (rows) => {
      stored.push(
        ...rows.map((row) => ({
          ...row,
          quest_id: new Types.ObjectId(String(row.quest_id)),
        })),
      );
    },
  }));
});

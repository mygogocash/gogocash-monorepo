import { createConnection, mongo, type Collection } from 'mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import type { QuestReferralEarningsSeed } from './quest-referral-earnings.port.contract';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function refused(): Error {
  return Object.assign(new Error('fixture read refused'), { code: 2 });
}

/**
 * A collection stand-in under the real Mongoose model: the adapter's queries
 * are built, cast and populated by Mongoose as on MongoDB, and the rows are
 * read here without any cast. It answers `find`, `findOne` and
 * `countDocuments`, honours an inclusion projection and a limit, and refuses
 * any sort (the reads it serves have none). A broken stand-in refuses every
 * read with code 2, as the failing view does on MongoDB.
 */
function standIn(collection: Collection, broken: boolean) {
  const rows: Row[] = [];
  function read(
    filter: Row,
    options?: { sort?: unknown; projection?: unknown; limit?: number },
  ): Row[] {
    if (broken) throw refused();
    if (options?.sort && Object.keys(options.sort).length) {
      throw new Error('stand-in serves unsorted reads only');
    }
    const found = rows.filter((row) => mongoFilterMatches(row, filter ?? {}));
    const limit = options?.limit ?? 0;
    return (limit > 0 ? found.slice(0, limit) : found).map((row) =>
      copy(options?.projection ? projectFields(row, options.projection)! : row),
    );
  }

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(
      async (filter, options) =>
        read(filter as Row, { ...options, limit: 1 })[0] ?? null,
    );
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => read(filter as Row, options),
      }) as never,
  );
  jest
    .spyOn(collection, 'countDocuments')
    .mockImplementation(async (filter, options) => {
      if (options && Object.keys(options).length) {
        throw new Error('stand-in counts without options only');
      }
      return read(filter as Row).length;
    });
  return rows;
}

/** The referral earnings models over in-memory collections. */
export function fakeQuestReferralEarningsStore(broken = false) {
  const connection = createConnection();
  const quest = connection.model(Quest.name, QuestSchema);
  const offer = connection.model(Offer.name, OfferSchema);
  const user = connection.model(User.name, UserSchema);
  const progress = connection.model(
    QuestTaskProgress.name,
    QuestTaskProgressSchema,
  );
  const stored = {
    quests: standIn(quest.collection, broken),
    offers: standIn(offer.collection, broken),
    users: standIn(user.collection, broken),
    progress: standIn(progress.collection, broken),
  };

  return {
    models: { quest, offer, user, progress },
    close: () => connection.close(),
    async reset() {
      for (const rows of Object.values(stored)) rows.length = 0;
    },
    async seed(seed: QuestReferralEarningsSeed) {
      for (const key of Object.keys(stored) as Array<keyof typeof stored>) {
        stored[key].push(...(seed[key] ?? []).map(copy));
      }
    },
  };
}

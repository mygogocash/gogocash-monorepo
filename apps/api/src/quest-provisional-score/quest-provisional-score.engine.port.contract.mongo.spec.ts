import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.mongo.adapter';
import {
  describeEnginePortContract,
  ENGINE_STORE_DOWN,
  type EngineCollection,
  type EngineContractHarness,
  type EngineStoreFault,
} from './quest-provisional-score.engine.port.contract';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventSchema,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateSchema,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

/**
 * #6403 Part 6: the engine port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The lease and the score event keep their unique indexes, so a second
 * insert of the same key is the server's own duplicate.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS: Record<EngineCollection, string> = {
  quests: 'quests',
  conversions: 'conversions',
  points: 'points',
  offers: 'offers',
  events: 'quest_conversion_score_events',
  states: 'quest_conversion_score_states',
  projections: 'quest_user_score_projections',
  leases: 'quest_provisional_score_leases',
};

type Row = Record<string, unknown>;

function storeDown(): Error {
  return Object.assign(new Error(ENGINE_STORE_DOWN), { code: 91 });
}

describeLocalMongo(
  'MongoQuestProvisionalScoreEngineAdapter on a real MongoDB (#6403)',
  () => {
    jest.setTimeout(60_000);
    const database = `quest_provisional_score_p6_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: {
      quest: Model<Quest>;
      conversion: Model<Conversion>;
      point: Model<Point>;
      offer: Model<Offer>;
      event: Model<QuestConversionScoreEvent>;
      state: Model<QuestConversionScoreState>;
      projection: Model<QuestUserScoreProjection>;
      lease: Model<QuestProvisionalScoreLease>;
    };
    const restore: Array<() => void> = [];

    const adapter = () =>
      new MongoQuestProvisionalScoreEngineAdapter(
        models.quest as never,
        models.conversion as never,
        models.point as never,
        models.offer as never,
        models.event as never,
        models.state as never,
        models.projection as never,
        models.lease as never,
      );

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = {
        quest: connection.model(Quest.name, QuestSchema),
        conversion: connection.model(Conversion.name, ConversionSchema),
        point: connection.model(Point.name, PointSchema),
        offer: connection.model(Offer.name, OfferSchema),
        event: connection.model(
          QuestConversionScoreEvent.name,
          QuestConversionScoreEventSchema,
        ),
        state: connection.model(
          QuestConversionScoreState.name,
          QuestConversionScoreStateSchema,
        ),
        projection: connection.model(
          QuestUserScoreProjection.name,
          QuestUserScoreProjectionSchema,
        ),
        lease: connection.model(
          QuestProvisionalScoreLease.name,
          QuestProvisionalScoreLeaseSchema,
        ),
      };
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): EngineContractHarness => ({
      port: () => adapter(),
      reset: async () => {
        for (const undo of restore) undo();
        restore.length = 0;
        for (const name of Object.values(COLLECTIONS)) {
          await connection.collection(name).deleteMany({});
        }
      },
      seed: async (collection, rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(COLLECTIONS[collection])
          .insertMany(rows as never[]);
      },
      rows: async (collection) =>
        (await connection
          .collection(COLLECTIONS[collection])
          .find({})
          .toArray()) as Row[],
      transactions: () => new MongoTransactionAdapter(connection),
      broken: (fault) => {
        const target = faultTarget(fault);
        const original = target.model[target.method];
        target.model[target.method] = () => Promise.reject(storeDown());
        restore.push(() => {
          target.model[target.method] = original;
        });
        return adapter();
      },
      isStoreFailure: (error) =>
        (error as { code?: unknown } | null)?.code === 91,
    });

    function faultTarget(fault: EngineStoreFault): {
      model: Record<string, (...args: unknown[]) => unknown>;
      method: string;
    } {
      if (fault === 'event')
        return { model: models.event as never, method: 'create' };
      if (fault === 'state-update') {
        return { model: models.state as never, method: 'updateOne' };
      }
      if (fault === 'state-create') {
        return { model: models.state as never, method: 'create' };
      }
      if (fault === 'projection') {
        return {
          model: models.projection as never,
          method: 'findOneAndUpdate',
        };
      }
      return { model: models.lease as never, method: 'findOneAndUpdate' };
    }

    describeEnginePortContract('MongoDB', harness);
  },
);

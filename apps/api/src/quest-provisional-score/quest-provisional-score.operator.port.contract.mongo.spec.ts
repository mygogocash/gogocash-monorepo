import mongoose, { type Connection, type Model } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import {
  Quest,
  QuestSchema,
  type QuestDocument,
} from 'src/point/schemas/quest.schema';
import {
  Conversion,
  ConversionSchema,
  type ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.mongo.adapter';
import {
  canarySeed,
  describeOperatorEvidenceContract,
  OPERATOR_EVIDENCE_COLLECTIONS,
  type EvidenceCollection,
  type SeedCollection,
} from './quest-provisional-score.operator.port.contract';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventSchema,
  type QuestConversionScoreEventDocument,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateSchema,
  type QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

const baseUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = baseUri ? describe : describe.skip;

/** The fields of each seed collection's unique index, as a refusal names them. */
const UNIQUE_KEYS: Record<SeedCollection, string> = {
  events: 'event_key',
  states: 'conversion_id,projection_version,quest_id',
};

describeMongo('operator evidence on a MongoDB replica set', () => {
  let connection: Connection;
  let projection: Model<QuestUserScoreProjection>;
  let quests: Model<QuestDocument>;
  let conversions: Model<ConversionDocument>;
  let events: Model<QuestConversionScoreEventDocument>;
  let states: Model<QuestConversionScoreStateDocument>;
  let broken: MongoQuestProvisionalScoreOperatorAdapter;

  beforeAll(async () => {
    const uri = localMongoDatabaseUri(
      baseUri!,
      `quest_score_operator_port_${process.pid}`,
    );
    const options = {
      autoIndex: false,
      autoCreate: false,
      bufferCommands: false,
    };
    connection = await mongoose.createConnection(uri, options).asPromise();
    projection = connection.model(
      QuestUserScoreProjection.name,
      QuestUserScoreProjectionSchema,
    );
    await projection.createCollection();
    await projection.createIndexes();
    quests = connection.model<QuestDocument>(Quest.name, QuestSchema);
    conversions = connection.model<ConversionDocument>(
      Conversion.name,
      ConversionSchema,
    );
    events = connection.model<QuestConversionScoreEventDocument>(
      QuestConversionScoreEvent.name,
      QuestConversionScoreEventSchema,
    );
    states = connection.model<QuestConversionScoreStateDocument>(
      QuestConversionScoreState.name,
      QuestConversionScoreStateSchema,
    );
    // The unique fences the seed write meets, as production declares them.
    for (const model of [events, states]) {
      await model.createCollection();
      await model.createIndexes();
    }
    const indexed = new Set(
      [projection, events, states].map((model) => model.collection.name),
    );
    for (const name of Object.values(OPERATOR_EVIDENCE_COLLECTIONS)) {
      if (!indexed.has(name)) {
        await connection.db!.createCollection(name);
      }
    }

    const disconnected = await mongoose
      .createConnection(uri, options)
      .asPromise();
    broken = new MongoQuestProvisionalScoreOperatorAdapter(
      disconnected,
      disconnected.model(
        QuestUserScoreProjection.name,
        QuestUserScoreProjectionSchema,
      ),
      disconnected.model<QuestDocument>(Quest.name, QuestSchema),
      disconnected.model<ConversionDocument>(Conversion.name, ConversionSchema),
      disconnected.model<QuestConversionScoreEventDocument>(
        QuestConversionScoreEvent.name,
        QuestConversionScoreEventSchema,
      ),
      disconnected.model<QuestConversionScoreStateDocument>(
        QuestConversionScoreState.name,
        QuestConversionScoreStateSchema,
      ),
    );
    await disconnected.close();
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  function collection(key: EvidenceCollection) {
    return connection.db!.collection(OPERATOR_EVIDENCE_COLLECTIONS[key]);
  }

  describeOperatorEvidenceContract('MongoDB', () => ({
    port: () =>
      new MongoQuestProvisionalScoreOperatorAdapter(
        connection,
        projection,
        quests,
        conversions,
        events,
        states,
      ),
    reset: async () => {
      for (const key of Object.keys(
        OPERATOR_EVIDENCE_COLLECTIONS,
      ) as EvidenceCollection[]) {
        await collection(key).deleteMany({});
      }
    },
    seed: async (fixtures) => {
      for (const [key, rows] of Object.entries(fixtures)) {
        await collection(key as EvidenceCollection).insertMany(rows);
      }
    },
    withAbortedSeed: async (fixtures, read) => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        for (const [key, rows] of Object.entries(fixtures)) {
          await collection(key as EvidenceCollection).insertMany(rows, {
            session,
          });
        }
        await read(mongoTokenFor(session));
      } finally {
        await session.abortTransaction();
        await session.endSession();
      }
    },
    withFailedMoneyRead: async (key, read) => {
      const db = connection.db!;
      const name = OPERATOR_EVIDENCE_COLLECTIONS[key];
      const parked = `${name}_parked`;
      await db.renameCollection(name, parked);
      try {
        await db.createCollection(name, {
          viewOn: parked,
          // Keep the failure in a predicate so the read's projection cannot omit it.
          pipeline: [{ $match: { $expr: { $eq: [{ $divide: [1, 0] }, 1] } } }],
        });
        try {
          await read(/divide by zero/);
        } finally {
          await db.dropCollection(name);
        }
      } finally {
        await db.renameCollection(parked, name);
      }
    },
    brokenPort: () => broken,
    isStoreFailure: (error) =>
      error instanceof Error &&
      /must be connected|before initial connection/.test(error.message),
    transaction: async (write, end) => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        await write(mongoTokenFor(session));
        if (end === 'commit') await session.commitTransaction();
      } finally {
        if (session.inTransaction()) await session.abortTransaction();
        await session.endSession();
      }
    },
    stored: async (key) =>
      collection(key).find({}).sort({ _id: 1 }).toArray() as Promise<
        Record<string, unknown>[]
      >,
    isDuplicate: (error, key) =>
      error instanceof mongoose.mongo.MongoServerError &&
      error.code === 11000 &&
      Object.keys(error.keyValue ?? {})
        .sort()
        .join(',') === UNIQUE_KEYS[key],
    isRefusedRow: (error) => error instanceof mongoose.Error.ValidationError,
  }));

  // Money Part: two operator runs seed one conversion at once. MongoDB lets
  // one transaction keep the seed and refuses the other's first write, so the
  // conversion gets one event and one state, never two.
  describe('two open transactions seed one conversion', () => {
    const conversionId = new mongoose.Types.ObjectId(
      '0000000000000000000000c1',
    );

    beforeEach(async () => {
      for (const key of ['events', 'states'] as const) {
        await collection(key).deleteMany({});
      }
    });

    it.each([
      ['the same seed', 'fixture-race-1', 'fixture-race-1'],
      ['seeds with different event keys', 'fixture-race-2', 'fixture-race-3'],
    ])('keeps one event and one state for %s', async (_name, first, second) => {
      const port = new MongoQuestProvisionalScoreOperatorAdapter(
        connection,
        projection,
        quests,
        conversions,
        events,
        states,
      );
      const winner = await connection.startSession();
      const loser = await connection.startSession();
      try {
        winner.startTransaction();
        loser.startTransaction();
        await port.insertLegacyCanarySeed(
          canarySeed(first, conversionId),
          mongoTokenFor(winner),
        );
        const refusal = await port
          .insertLegacyCanarySeed(
            canarySeed(second, conversionId),
            mongoTokenFor(loser),
          )
          .then(
            () => null,
            (error: unknown) => error,
          );
        expect(refusal).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(
          (refusal as InstanceType<typeof mongoose.mongo.MongoServerError>)
            .errorLabels,
        ).toContain('TransientTransactionError');
        await winner.commitTransaction();
      } finally {
        for (const session of [winner, loser]) {
          if (session.inTransaction()) await session.abortTransaction();
          await session.endSession();
        }
      }

      const storedEvents = await collection('events').find({}).toArray();
      const storedStates = await collection('states').find({}).toArray();
      expect(storedEvents.map((row) => row.event_key)).toEqual([first]);
      expect(storedStates.map((row) => String(row.conversion_id))).toEqual([
        String(conversionId),
      ]);
    });
  });
});

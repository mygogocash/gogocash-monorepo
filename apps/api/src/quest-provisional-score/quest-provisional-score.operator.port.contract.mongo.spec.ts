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
  describeOperatorEvidenceContract,
  OPERATOR_EVIDENCE_COLLECTIONS,
  type EvidenceCollection,
} from './quest-provisional-score.operator.port.contract';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

const baseUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = baseUri ? describe : describe.skip;

describeMongo('operator evidence on a MongoDB replica set', () => {
  let connection: Connection;
  let projection: Model<QuestUserScoreProjection>;
  let quests: Model<QuestDocument>;
  let conversions: Model<ConversionDocument>;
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
    for (const name of Object.values(OPERATOR_EVIDENCE_COLLECTIONS)) {
      if (name !== projection.collection.name) {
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
  }));
});

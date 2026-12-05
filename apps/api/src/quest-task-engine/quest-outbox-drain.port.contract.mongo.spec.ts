import { randomUUID } from 'node:crypto';

import {
  createConnection,
  mongo,
  type ClientSession,
  type Collection,
  type Connection,
  type Model,
  type Types,
} from 'mongoose';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestOutboxDrainAdapter } from './quest-outbox-drain.mongo.adapter';
import {
  describeQuestOutboxDrainPortContract,
  type QuestOutboxDrainHarness,
} from './quest-outbox-drain.port.contract';
import {
  QuestEventIngestion,
  QuestEventIngestionSchema,
} from './schemas/quest-event-ingestion.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

type Row = Record<string, unknown>;

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('QuestOutboxDrainPort on real MongoDB', () => {
  let connection: Connection;
  let transaction: MongoTransactionAdapter;
  let outboxModel: Model<QuestOutbox>;
  let ingestionModel: Model<QuestEventIngestion>;
  let pointModel: Model<Point>;
  let port: MongoQuestOutboxDrainAdapter;
  let brokenPort: MongoQuestOutboxDrainAdapter;
  /** A duplicate key the server raised, for the refused-upsert case. */
  let serverDuplicate: unknown;

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `outbox_drain_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    outboxModel = connection.model(QuestOutbox.name, QuestOutboxSchema);
    ingestionModel = connection.model(
      QuestEventIngestion.name,
      QuestEventIngestionSchema,
    );
    pointModel = connection.model(Point.name, PointSchema);
    for (const model of [
      outboxModel,
      ingestionModel,
      pointModel,
    ] as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    transaction = new MongoTransactionAdapter(connection);
    port = new MongoQuestOutboxDrainAdapter(
      outboxModel,
      ingestionModel,
      pointModel,
    );

    const broken = await Promise.all(
      (
        [
          [QuestOutbox.name, QuestOutboxSchema, outboxModel],
          [QuestEventIngestion.name, QuestEventIngestionSchema, ingestionModel],
          [Point.name, PointSchema, pointModel],
        ] as const
      ).map(async ([name, schema, model]) => {
        const view = `broken_${name}`;
        await createFailingView(connection, model.collection.name, view);
        return connection.model(view, schema as never, view);
      }),
    );
    brokenPort = new MongoQuestOutboxDrainAdapter(
      broken[0] as never,
      broken[1] as never,
      broken[2] as never,
    );

    const scratch = connection.db!.collection('scratch_duplicate');
    await scratch.insertOne({ _id: 'one' as never });
    serverDuplicate = await scratch
      .insertOne({ _id: 'one' as never })
      .catch((error: unknown) => error);
    await scratch.drop();
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });

  function stored(collection: Collection) {
    return async () =>
      (await collection.find({}).sort({ _id: 1 }).toArray()).map((row) => {
        const copy: Row = { ...row };
        delete copy.updatedAt;
        return copy;
      });
  }

  function storedWithStamps(collection: Collection) {
    return async (): Promise<Row[]> =>
      (await collection.find({}).sort({ _id: 1 }).toArray()) as Row[];
  }

  function insert(collection: Collection) {
    return async (rows: Row[], tx?: TransactionToken) => {
      if (!rows.length) return;
      const session: ClientSession | undefined = tx
        ? mongoSessionOf(tx)
        : undefined;
      await collection.insertMany(rows, { session });
    };
  }

  function harness(): QuestOutboxDrainHarness {
    const outbox = outboxModel.collection;
    const ingestions = ingestionModel.collection;
    const points = pointModel.collection;
    return {
      port: () => port,
      brokenPort: () => brokenPort,
      // The failing view: a read fails on its pipeline (code 2), and a write
      // is refused because the collection is a view (code 166).
      isStoreFailure: (error) =>
        error instanceof mongo.MongoServerError &&
        (error.code === 2 || error.code === 166),
      async reset() {
        for (const collection of [outbox, ingestions, points]) {
          await collection.deleteMany({});
        }
        jest.restoreAllMocks();
      },
      run: transaction.run.bind(transaction),
      insertOutbox: insert(outbox),
      async setLeaseToken(id: Types.ObjectId, token, tx) {
        await outbox.updateOne(
          { _id: id },
          { $set: { lease_token: token } },
          { session: mongoSessionOf(tx) },
        );
      },
      insertIngestions: insert(ingestions),
      insertPoints: insert(points),
      storedOutbox: stored(outbox),
      storedIngestions: stored(ingestions),
      storedIngestionsWithStamps: storedWithStamps(ingestions),
      storedPoints: stored(points),
      refuseNextIngestionUpsert(kind) {
        const error =
          kind === 'duplicate'
            ? serverDuplicate
            : new mongo.MongoServerError({
                message: 'operation exceeded time limit',
                code: 50,
              });
        const spy = jest.spyOn(ingestions, 'updateOne');
        spy.mockImplementationOnce(async () => {
          spy.mockRestore();
          throw error;
        });
      },
    };
  }

  describeQuestOutboxDrainPortContract('shared contract', harness);

  it('reads and writes the collections and unique keys the drain has always used', async () => {
    expect([
      outboxModel.collection.name,
      ingestionModel.collection.name,
      pointModel.collection.name,
    ]).toStrictEqual(['quest_outbox', 'quest_event_ingestions', 'points']);
    expect(serverDuplicate).toMatchObject({
      name: 'MongoServerError',
      code: 11000,
    });
    const keys = async (model: Model<never>) =>
      (await model.collection.indexes())
        .filter((index) => index.unique)
        .map((index) => index.key);
    expect(await keys(outboxModel as never)).toStrictEqual([
      { source_type: 1, source_event_id: 1 },
    ]);
    expect(await keys(ingestionModel as never)).toStrictEqual([
      { source_type: 1, source_event_id: 1 },
    ]);
  });
});

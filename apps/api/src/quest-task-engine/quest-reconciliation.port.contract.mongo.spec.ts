import { randomUUID } from 'node:crypto';

import { createConnection, mongo, type Connection, type Model } from 'mongoose';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoQuestReconciliationAdapter } from './quest-reconciliation.mongo.adapter';
import {
  describeQuestReconciliationPortContract,
  type QuestReconciliationHarness,
} from './quest-reconciliation.port.contract';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';

type Row = Record<string, unknown>;

const CURSORS = 'quest_reconciliation_cursors';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('QuestReconciliationPort on real MongoDB', () => {
  let connection: Connection;
  let accounts: Model<QuestAccountTransition>;
  let conversions: Model<QuestConversionTransition>;
  let quarantine: Model<QuestConversionQuarantine>;
  let orders: Model<Conversion>;
  let fees: Model<FeeRate>;
  let port: MongoQuestReconciliationAdapter;
  let brokenPort: MongoQuestReconciliationAdapter;

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `quest_reconciliation_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    accounts = connection.model(
      QuestAccountTransition.name,
      QuestAccountTransitionSchema,
    );
    conversions = connection.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    );
    quarantine = connection.model(
      QuestConversionQuarantine.name,
      QuestConversionQuarantineSchema,
    );
    orders = connection.model(Conversion.name, ConversionSchema);
    fees = connection.model(FeeRate.name, FeeRateSchema);
    const all = [accounts, conversions, quarantine, orders, fees];
    for (const model of all as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    await connection.db!.createCollection(CURSORS);
    port = new MongoQuestReconciliationAdapter(
      connection,
      accounts as never,
      conversions as never,
      quarantine as never,
      orders as never,
      fees,
    );

    const failing = async <T>(model: Model<T>, schema: unknown) => {
      const view = `broken_${model.collection.name}`;
      await createFailingView(connection, model.collection.name, view);
      return connection.model(view, schema as never, view);
    };
    const brokenCursors = `broken_${CURSORS}`;
    await createFailingView(connection, CURSORS, brokenCursors);
    brokenPort = new MongoQuestReconciliationAdapter(
      {
        db: { collection: () => connection.db!.collection(brokenCursors) },
      } as never,
      (await failing(accounts, QuestAccountTransitionSchema)) as never,
      (await failing(conversions, QuestConversionTransitionSchema)) as never,
      (await failing(quarantine, QuestConversionQuarantineSchema)) as never,
      (await failing(orders, ConversionSchema)) as never,
      (await failing(fees, FeeRateSchema)) as never,
    );
  });

  afterAll(async () => {
    if (!connection) return;
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  });

  function insert(collection: () => mongo.Collection) {
    return async (rows: Row[]) => {
      if (rows.length) await collection().insertMany(rows as never);
    };
  }

  function stored(collection: () => mongo.Collection) {
    return async (): Promise<Row[]> =>
      (await collection().find({}).sort({ _id: 1 }).toArray()).map((row) => {
        const copy: Row = { ...row };
        delete copy.updatedAt;
        return copy;
      });
  }

  function harness(): QuestReconciliationHarness {
    const cursors = () => connection.db!.collection(CURSORS);
    return {
      port: () => port,
      brokenPort: () => brokenPort,
      // The failing view: a read fails on its pipeline (code 2), and a write
      // is refused because the collection is a view (code 166).
      isStoreFailure: (error) =>
        error instanceof mongo.MongoServerError &&
        (error.code === 2 || error.code === 166),
      async reset() {
        for (const model of [accounts, conversions, quarantine, orders, fees]) {
          await (model as Model<unknown>).collection.deleteMany({});
        }
        await cursors().deleteMany({});
      },
      insertQuarantine: insert(() => quarantine.collection),
      insertAccountTransitions: insert(() => accounts.collection),
      insertConversionTransitions: insert(() => conversions.collection),
      insertCursors: insert(cursors),
      insertOrders: insert(() => orders.collection),
      insertFeeStructures: insert(() => fees.collection),
      storedQuarantine: stored(() => quarantine.collection),
      storedCursors: stored(cursors),
      storedOrders: stored(() => orders.collection),
    };
  }

  describeQuestReconciliationPortContract('shared contract', harness);

  it('reads and writes the collections the reconciliation has always used', () => {
    expect([
      accounts.collection.name,
      conversions.collection.name,
      quarantine.collection.name,
      orders.collection.name,
      fees.collection.name,
    ]).toStrictEqual([
      'quest_account_transitions',
      'quest_conversion_transitions',
      'quest_conversion_quarantine',
      'conversions',
      'feerates',
    ]);
  });
});

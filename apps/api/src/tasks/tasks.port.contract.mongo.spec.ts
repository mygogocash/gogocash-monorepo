import mongoose, { type Connection, Types } from 'mongoose';

import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoTasksAdapter } from './tasks.mongo.adapter';
import {
  describeTasksPortContract,
  type TasksContractHarness,
} from './tasks.port.contract';

/**
 * #6401 Part 10a: the tasks port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). Both collections
 * are made with their production indexes, so the unique keys a seed must obey
 * are the server's own.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'tasks_failing_rows';
const FAILING_CONVERSIONS = 'tasks_failing_conversions';
const FAILING_TRANSITIONS = 'tasks_failing_transitions';

/** The row as the store keeps it: `_id` and `user_id` are ObjectIds, not text. */
function stored(row: Row): Row {
  const copy = structuredClone(row);
  for (const field of ['_id', 'user_id']) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

describeLocalMongo('MongoTasksAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_tasks_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let adapter: MongoTasksAdapter;
  let brokenAdapter: MongoTasksAdapter;

  const conversions = () => connection.collection('conversions');
  const transitions = () =>
    connection.collection('quest_conversion_transitions');

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    const conversionModel = connection.model(Conversion.name, ConversionSchema);
    const transitionModel = connection.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    );
    for (const model of [conversionModel, transitionModel]) {
      await model.createCollection();
      await model.createIndexes();
    }
    adapter = new MongoTasksAdapter(
      conversionModel as never,
      transitionModel as never,
    );

    await connection
      .collection(FAILING_ROWS)
      .insertOne({ _id: 'seed' } as never);
    for (const view of [FAILING_CONVERSIONS, FAILING_TRANSITIONS]) {
      await createFailingView(connection, FAILING_ROWS, view);
    }
    brokenAdapter = new MongoTasksAdapter(
      connection.model(
        `${Conversion.name}Failing`,
        ConversionSchema,
        FAILING_CONVERSIONS,
      ) as never,
      connection.model(
        `${QuestConversionTransition.name}Failing`,
        QuestConversionTransitionSchema,
        FAILING_TRANSITIONS,
      ) as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness = (): TasksContractHarness => ({
    port: () => adapter,
    reset: async () => {
      await conversions().deleteMany({});
      await transitions().deleteMany({});
    },
    storeConversions: async (rows) => {
      if (rows.length > 0) {
        await conversions().insertMany(rows.map(stored) as never);
      }
    },
    storeTransitions: async (rows) => {
      if (rows.length > 0) {
        await transitions().insertMany(rows.map(stored) as never);
      }
    },
    storedConversion: async (hexId) =>
      (await conversions().findOne({
        _id: new Types.ObjectId(hexId),
      })) as Row | null,
    idOf: (hexId) => new Types.ObjectId(hexId),
    updateStampField: 'updatedAt',
    brokenPort: () => brokenAdapter,
  });

  describeTasksPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const oid = (n: number) =>
      new Types.ObjectId(`6561b${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      await conversions().deleteMany({});
      await transitions().deleteMany({});
    });

    it('keeps the collection names the service always used', () => {
      expect(conversions().collectionName).toBe('conversions');
      expect(transitions().collectionName).toBe('quest_conversion_transitions');
    });

    it("stamps the row's updatedAt with the word, as the schema's timestamps did", async () => {
      const earlier = new Date('2026-10-20T05:00:00.000Z');
      await conversions().insertOne({
        _id: oid(1),
        conversion_id: 1,
        conversion_status: 'paid',
        updatedAt: earlier,
      } as never);

      await expect(
        adapter.keepPartnerPaidWord(oid(1), 'paid', {
          partner_status: 'paid',
        }),
      ).resolves.toBeUndefined();

      const row = await conversions().findOne({ _id: oid(1) });
      expect(row?.partner_status).toBe('paid');
      const stamp = row?.updatedAt as Date | undefined;
      expect(stamp).toBeInstanceOf(Date);
      expect(stamp!.getTime()).toBeGreaterThan(earlier.getTime());
    });
  });
});

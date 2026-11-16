import mongoose, { type Connection, type Model } from 'mongoose';

import { EMAIL_COUNT_REQUIRED_INDEXES } from 'src/notification/email-count-index.migration';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOpsAlertDeliveryAdapter } from './ops-alert-delivery.mongo.adapter';
import { describeOpsAlertDeliveryPortContract } from './ops-alert-delivery.port.contract';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from './schemas/ops-alert-delivery.schema';

/**
 * #6400 Part 6: the ops alert delivery port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoOpsAlertDeliveryAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_ops_delivery_${process.pid}_${Date.now()}`;
    const EVENT_INDEX = EMAIL_COUNT_REQUIRED_INDEXES[1];
    let connection: Connection;
    let alerts: Model<OpsAlertDelivery>;
    let unindexed: Model<OpsAlertDelivery>;
    let narrowed: Model<OpsAlertDelivery>;
    let missing: Model<OpsAlertDelivery>;
    let broken: Model<OpsAlertDelivery>;
    let key = 0;

    const model = (suffix: string) =>
      connection.model(
        `${OpsAlertDelivery.name}${suffix}`,
        OpsAlertDeliverySchema,
        `opsalertdeliveries_${suffix.toLowerCase()}`,
      ) as never as Model<OpsAlertDelivery>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      alerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      ) as never;
      // The event index is the schema's own, as a deploy builds it.
      await alerts.createCollection();
      await alerts.createIndexes();
      unindexed = model('Unindexed');
      await unindexed.createCollection();
      narrowed = model('Narrowed');
      await narrowed.createCollection();
      await narrowed.collection.createIndex(
        { ...EVENT_INDEX.key },
        { name: 'narrowed', partialFilterExpression: { status: 'sent' } },
      );
      missing = model('Missing');
      await createFailingView(
        connection,
        alerts.collection.name,
        'opsalertdeliveries_failing',
      );
      broken = connection.model(
        `${OpsAlertDelivery.name}Failing`,
        OpsAlertDeliverySchema,
        'opsalertdeliveries_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOpsAlertDeliveryPortContract('MongoDB', () => ({
      countReads: () => ({
        rowFor: (seed) => ({
          recipient: 'ops-mailbox@example.com',
          idempotency_key: `${seed.event_key}:${seed.channel}:${(key += 1)}`,
          updatedAt: seed.createdAt,
          ...seed,
        }),
        read: (query, options) =>
          new MongoOpsAlertDeliveryAdapter(alerts).outcomeCountsByAlert(
            query,
            options,
          ),
        readBroken: (query, options) =>
          new MongoOpsAlertDeliveryAdapter(broken).outcomeCountsByAlert(
            query,
            options,
          ),
        reset: async () => {
          await alerts.deleteMany({});
        },
        seed: async (rows) => {
          await alerts.collection.insertMany(rows);
        },
      }),
      countIndex: () => ({
        indexed: () =>
          new MongoOpsAlertDeliveryAdapter(alerts).countIndexReady(),
        unindexed: () =>
          new MongoOpsAlertDeliveryAdapter(unindexed).countIndexReady(),
        narrowed: () =>
          new MongoOpsAlertDeliveryAdapter(narrowed).countIndexReady(),
        missing: () =>
          new MongoOpsAlertDeliveryAdapter(missing).countIndexReady(),
        broken: () =>
          new MongoOpsAlertDeliveryAdapter(broken).countIndexReady(),
      }),
    }));

    it('keeps the opsalertdeliveries collection and the event index by its fields', async () => {
      expect(alerts.collection.name).toBe('opsalertdeliveries');
      expect(await alerts.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { ...EVENT_INDEX.key } }),
        ]),
      );
    });
  },
);

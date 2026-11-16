import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { describeAlertLedgerPortContract } from './alert-ledger.port.contract';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from './schemas/ops-alert-delivery.schema';

/**
 * #6401 Part 4: the alert-ledger port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const COLLECTION = 'opsalertdeliveries';

describeLocalMongo('MongoAlertLedgerAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_alert_ledger_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let deliveries: Model<OpsAlertDelivery>;
  let broken: Model<OpsAlertDelivery>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    deliveries = connection.model(
      OpsAlertDelivery.name,
      OpsAlertDeliverySchema,
    ) as never;
    await deliveries.createCollection();
    await deliveries.createIndexes();
    await createFailingView(
      connection,
      COLLECTION,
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

  const stored = () =>
    connection
      .collection(COLLECTION)
      .find({}, { projection: { __v: 0 } })
      .toArray();

  describeAlertLedgerPortContract('MongoDB', () => ({
    port: () => new MongoAlertLedgerAdapter(deliveries),
    reset: async () => {
      await deliveries.deleteMany({});
    },
    stored,
    store: async (row) => {
      await connection.collection(COLLECTION).insertOne({ ...row });
    },
    brokenPort: () => new MongoAlertLedgerAdapter(broken),
  }));

  it('keeps the partial unique idempotency index', async () => {
    expect(deliveries.collection.name).toBe(COLLECTION);
    expect(await deliveries.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_ops_alert_delivery_idempotency_key',
          unique: true,
          key: { idempotency_key: 1 },
          partialFilterExpression: {
            idempotency_key: { $type: 'string', $gt: '' },
          },
        }),
        expect.objectContaining({ key: { event_key: 1, createdAt: -1 } }),
      ]),
    );
  });
});

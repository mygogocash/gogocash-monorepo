import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoPartnerEventReceiptAdapter } from './partner-event-receipt.mongo.adapter';
import { describePartnerEventReceiptPortContract } from './partner-event-receipt.port.contract';
import {
  PartnerEventReceipt,
  PartnerEventReceiptSchema,
  type PartnerEventReceiptDocument,
} from './schemas/partner-event-receipt.schema';

/**
 * The partner event receipts' port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPartnerEventReceiptAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_partner_receipt_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let receipts: Model<PartnerEventReceiptDocument>;
  let broken: Model<PartnerEventReceiptDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    receipts = connection.model(
      PartnerEventReceipt.name,
      PartnerEventReceiptSchema,
    ) as never;
    await receipts.createCollection();
    // The unique (partner_key, event_id) index the migration builds: it makes a duplicate.
    await receipts.createIndexes();
    await createFailingView(
      connection,
      receipts.collection.name,
      'receipts_failing',
    );
    broken = connection.model(
      `${PartnerEventReceipt.name}Failing`,
      PartnerEventReceiptSchema,
      'receipts_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePartnerEventReceiptPortContract('MongoDB', () => ({
    port: () => new MongoPartnerEventReceiptAdapter(receipts),
    reset: async () => {
      await receipts.deleteMany({});
    },
    stored: () => storedRows(connection, receipts.collection.name),
    brokenPort: () => new MongoPartnerEventReceiptAdapter(broken),
    store: async (row) => {
      const { createdAt, ...rest } = row;
      const doc = await receipts.create(rest);
      if (createdAt) {
        await receipts.collection.updateOne(
          { _id: doc._id },
          { $set: { createdAt } },
        );
      }
      return doc._id;
    },
  }));

  it('keeps the receipts collection and its unique (partner_key, event_id) index', async () => {
    expect(receipts.collection.name).toBe('partner_event_receipts');
    const indexes = await receipts.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_partner_event',
          key: { partner_key: 1, event_id: 1 },
          unique: true,
        }),
      ]),
    );
  });
});

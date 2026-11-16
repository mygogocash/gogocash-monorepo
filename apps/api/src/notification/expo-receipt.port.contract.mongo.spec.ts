import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoExpoReceiptAdapter } from './expo-receipt.mongo.adapter';
import { describeExpoReceiptPortContract } from './expo-receipt.port.contract';
import {
  ExpoPushReceipt,
  ExpoPushReceiptSchema,
  type ExpoPushReceiptDocument,
} from './schemas/expo-push-receipt.schema';

/**
 * #6400 Part 12: the Expo receipt port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** A receipt id the test collection's validator refuses to store. */
const REFUSED = 'receipt-the-store-refuses';

describeLocalMongo('MongoExpoReceiptAdapter on a real MongoDB (#6400)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_expo_receipt_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let receipts: Model<ExpoPushReceiptDocument>;
  let broken: Model<ExpoPushReceiptDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    receipts = connection.model(
      ExpoPushReceipt.name,
      ExpoPushReceiptSchema,
    ) as never;
    // A validator refuses one receipt id, so a bulk write can fail in the
    // middle (the `ordered` case) on the server, not in Mongoose.
    await receipts.createCollection({
      validator: { receipt_id: { $ne: REFUSED } },
    });
    // The indexes are the schema's own, as in production.
    await receipts.createIndexes();
    await createFailingView(
      connection,
      receipts.collection.name,
      'expo_push_receipts_failing',
    );
    broken = connection.model(
      `${ExpoPushReceipt.name}Failing`,
      ExpoPushReceiptSchema,
      'expo_push_receipts_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeExpoReceiptPortContract('MongoDB', () => ({
    port: () => new MongoExpoReceiptAdapter(receipts),
    reset: async () => {
      await receipts.deleteMany({});
    },
    seed: async (rows) => {
      const ids = [];
      for (const [index, stored] of rows.entries()) {
        const { available_at, ...rest } = stored;
        const doc = {
          device_id: new mongoose.Types.ObjectId(),
          receipt_id: `contract-receipt-${Date.now()}-${index}-${Math.random()}`,
          ...rest,
          ...(available_at === null ? {} : { available_at }),
          createdAt: stored.createdAt ?? new Date(),
          updatedAt: stored.createdAt ?? new Date(),
        };
        const result = await receipts.collection.insertOne(doc);
        ids.push(result.insertedId);
      }
      return ids as never;
    },
    stored: async () =>
      (await receipts.collection.find({}).toArray()) as Array<
        Record<string, unknown>
      >,
    refusedReceiptId: REFUSED,
    brokenPort: () => new MongoExpoReceiptAdapter(broken),
  }));

  it('ensureIndexes rejects when a duplicate receipt_id is already stored, and deletes nothing', async () => {
    const scratch = connection.model(
      `${ExpoPushReceipt.name}Scratch`,
      ExpoPushReceiptSchema,
      'expo_push_receipts_scratch',
    ) as unknown as Model<ExpoPushReceiptDocument>;
    await scratch.createCollection();
    const device = new mongoose.Types.ObjectId();
    await scratch.collection.insertMany([
      { receipt_id: 'dup', device_id: device, status: 'pending', attempts: 0 },
      { receipt_id: 'dup', device_id: device, status: 'pending', attempts: 0 },
    ]);
    await expect(
      new MongoExpoReceiptAdapter(scratch).ensureIndexes(),
    ).rejects.toThrow();
    expect(await scratch.collection.countDocuments({})).toBe(2);
  });

  it('keeps the expo_push_receipts collection and its three indexes', async () => {
    expect(receipts.collection.name).toBe('expo_push_receipts');
    expect(await receipts.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_expo_push_receipt_id',
          key: { receipt_id: 1 },
          unique: true,
        }),
        expect.objectContaining({
          name: 'expo_push_receipt_reconcile',
          key: { status: 1, available_at: 1, lease_expires_at: 1 },
        }),
        expect.objectContaining({
          name: 'expo_push_receipt_retention',
          key: { status: 1, completed_at: 1 },
        }),
      ]),
    );
  });
});

import mongoose, { type Connection, type Model, type Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoExpoPushReceiptAdapter } from './expo-push-receipt.mongo.adapter';
import { describeExpoPushReceiptPortContract } from './expo-push-receipt.port.contract';
import type { ExpoPushReceiptRow } from './expo-push-receipt.port';
import {
  ExpoPushReceipt,
  ExpoPushReceiptSchema,
  type ExpoPushReceiptDocument,
} from './schemas/expo-push-receipt.schema';

/**
 * The Expo receipt port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoExpoPushReceiptAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_expo_push_receipts_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let rows: Model<ExpoPushReceiptDocument>;
  let broken: Model<ExpoPushReceiptDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    rows = connection.model(
      ExpoPushReceipt.name,
      ExpoPushReceiptSchema,
    ) as never;
    await rows.createCollection();
    await rows.createIndexes();
    await createFailingView(
      connection,
      rows.collection.name,
      'receipts_failing',
    );
    broken = connection.model(
      `${ExpoPushReceipt.name}Failing`,
      ExpoPushReceiptSchema,
      'receipts_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeExpoPushReceiptPortContract('MongoDB', () => ({
    port: () => new MongoExpoPushReceiptAdapter(rows),
    reset: async () => {
      await rows.deleteMany({});
    },
    stored: async () =>
      (await storedRows(connection, rows.collection.name)).map(
        ({ createdAt: _c, updatedAt: _u, ...rest }) => rest,
      ),
    store: async (fields: Partial<ExpoPushReceiptRow>) => {
      const created = await rows.collection.insertOne({
        receipt_id: `store-${new mongoose.Types.ObjectId()}`,
        device_id: new mongoose.Types.ObjectId(),
        status: 'pending',
        attempts: 0,
        available_at: new Date('2026-11-01T09:00:00.000Z'),
        ...fields,
      });
      return created.insertedId as Types.ObjectId;
    },
    read: async (id: Types.ObjectId) =>
      (await rows.collection.findOne({ _id: id })) as ExpoPushReceiptRow | null,
    brokenPort: () => new MongoExpoPushReceiptAdapter(broken),
  }));

  it('keeps the receipt collection and its unique receipt id', async () => {
    expect(rows.collection.name).toBe('expo_push_receipts');
    const indexes = await rows.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_expo_push_receipt_id',
          key: { receipt_id: 1 },
          unique: true,
        }),
      ]),
    );
  });

  it('builds the indexes when asked, and throws when the database fails', async () => {
    await rows.collection.dropIndexes();
    await new MongoExpoPushReceiptAdapter(rows).ensureStorage();
    const names = (await rows.collection.indexes()).map((i) => i.name);
    expect(names).toContain('uniq_expo_push_receipt_id');
    await expect(
      new MongoExpoPushReceiptAdapter(broken).ensureStorage(),
    ).rejects.toThrow();
  });
});

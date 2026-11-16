import mongoose, { type Connection, type Model, type Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoPushOutboxAdapter } from './push-outbox.mongo.adapter';
import { describePushOutboxPortContract } from './push-outbox.port.contract';
import type { PushOutboxRow } from './push-outbox.port';
import {
  PushOutbox,
  PushOutboxSchema,
  type PushOutboxDocument,
} from './schemas/push-outbox.schema';

/**
 * The push outbox port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPushOutboxAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_push_outbox_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let rows: Model<PushOutboxDocument>;
  let broken: Model<PushOutboxDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    rows = connection.model(PushOutbox.name, PushOutboxSchema) as never;
    await rows.createCollection();
    await rows.createIndexes();
    await createFailingView(connection, rows.collection.name, 'outbox_failing');
    broken = connection.model(
      `${PushOutbox.name}Failing`,
      PushOutboxSchema,
      'outbox_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePushOutboxPortContract('MongoDB', () => ({
    port: () => new MongoPushOutboxAdapter(rows),
    reset: async () => {
      await rows.deleteMany({});
    },
    stored: async () =>
      (await storedRows(connection, rows.collection.name)).map(
        ({ createdAt: _c, updatedAt: _u, ...rest }) => rest,
      ),
    store: async (fields: Partial<PushOutboxRow>) => {
      const created = await rows.collection.insertOne({
        user_id: new mongoose.Types.ObjectId(),
        device_id: new mongoose.Types.ObjectId(),
        transport: 'expo',
        idempotency_key: `store-${new mongoose.Types.ObjectId()}`,
        payload: { title: 'Paid' },
        locale: 'th',
        status: 'retryable',
        attempts: 0,
        available_at: new Date('2026-11-01T09:00:00.000Z'),
        ...fields,
      });
      return created.insertedId as Types.ObjectId;
    },
    read: async (id: Types.ObjectId) =>
      (await rows.collection.findOne({ _id: id })) as PushOutboxRow | null,
    brokenPort: () => new MongoPushOutboxAdapter(broken),
  }));

  it('keeps the outbox collection and its unique idempotency key', async () => {
    expect(rows.collection.name).toBe('push_outbox');
    const indexes = await rows.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_push_outbox_idempotency_key',
          key: { idempotency_key: 1 },
          unique: true,
        }),
      ]),
    );
  });

  it('builds the indexes when asked, and throws when the database fails', async () => {
    await rows.collection.dropIndexes();
    await new MongoPushOutboxAdapter(rows).ensureStorage();
    const names = (await rows.collection.indexes()).map((i) => i.name);
    expect(names).toContain('uniq_push_outbox_idempotency_key');
    await expect(
      new MongoPushOutboxAdapter(broken).ensureStorage(),
    ).rejects.toThrow();
  });
});

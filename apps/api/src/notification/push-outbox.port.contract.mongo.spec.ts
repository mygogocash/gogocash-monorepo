import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPushOutboxAdapter } from './push-outbox.mongo.adapter';
import { describePushOutboxPortContract } from './push-outbox.port.contract';
import {
  PushOutbox,
  PushOutboxSchema,
  type PushOutboxDocument,
} from './schemas/push-outbox.schema';

/**
 * #6400 Part 10: the push outbox port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPushOutboxAdapter on a real MongoDB (#6400)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_push_outbox_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let outbox: Model<PushOutboxDocument>;
  let broken: Model<PushOutboxDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    outbox = connection.model(PushOutbox.name, PushOutboxSchema) as never;
    // The indexes are the schema's own, as in production.
    await outbox.createCollection();
    await outbox.createIndexes();
    await createFailingView(
      connection,
      outbox.collection.name,
      'push_outbox_failing',
    );
    broken = connection.model(
      `${PushOutbox.name}Failing`,
      PushOutboxSchema,
      'push_outbox_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePushOutboxPortContract('MongoDB', () => ({
    port: () => new MongoPushOutboxAdapter(outbox),
    reset: async () => {
      await outbox.deleteMany({});
    },
    seed: async (rows) => {
      const ids = [];
      for (const [index, stored] of rows.entries()) {
        const { available_at, ...rest } = stored;
        const doc = {
          user_id: new mongoose.Types.ObjectId(),
          device_id: new mongoose.Types.ObjectId(),
          transport: 'expo',
          idempotency_key: `contract:push:${Date.now()}:${index}:${Math.random()}`,
          ...rest,
          ...(available_at === null ? {} : { available_at }),
          createdAt: stored.createdAt ?? new Date(),
          updatedAt: stored.createdAt ?? new Date(),
        };
        const result = await outbox.collection.insertOne(doc);
        ids.push(result.insertedId);
      }
      return ids as never;
    },
    stored: async () =>
      (await outbox.collection.find({}).toArray()) as Array<
        Record<string, unknown>
      >,
    brokenPort: () => new MongoPushOutboxAdapter(broken),
  }));

  it('keeps the push_outbox collection and its three indexes', async () => {
    expect(outbox.collection.name).toBe('push_outbox');
    expect(await outbox.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_push_outbox_idempotency_key',
          key: { idempotency_key: 1 },
          unique: true,
        }),
        expect.objectContaining({
          name: 'push_outbox_dispatch',
          key: {
            status: 1,
            available_at: 1,
            lease_expires_at: 1,
            createdAt: 1,
          },
        }),
        expect.objectContaining({
          name: 'push_outbox_retention',
          key: { status: 1, completed_at: 1 },
        }),
      ]),
    );
  });
});
